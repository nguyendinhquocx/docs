/*
 * Copyright (c) 2026 Casual Office. All rights reserved.
 */

/**
 * Kaneo embed beacon (SPEC-2026-12-04 Revision 1 T-r3).
 *
 * When the personal-mode SPA is framed by the Kaneo workspace shell
 * (https://kaneo.quoc.app), tell the shell which route is open so it can
 * restore the exact document across tab switches and full page reloads:
 *
 *   kaneo → iframe: { channel: "kaneo-embed", type: "hello" }
 *   iframe → kaneo: { channel: "kaneo-embed", type: "route" | "not-found", url }
 *
 * Hard gates, in order:
 * - `window.parent === window` (not framed) → the module is inert: no
 *   listener, no state, nothing is ever sent.
 * - Nothing is sent until a verified Kaneo `hello` was received (exact
 *   channel, exact type, exact origin). A guest share page embedded
 *   somewhere else stays silent forever.
 * - Replies go to the verified hello's `event.source` (falling back to
 *   `window.parent`) with the Kaneo origin as targetOrigin, so the payload
 *   can never be delivered to a different ancestor.
 *
 * `initKaneoEmbedBeacon` runs once at app boot; `reportKaneoParsedRoute` is
 * called from the route→view sync effect in App.tsx. Only an allowlisted route
 * or an authoritative file-open 404 can update the restore target. Every
 * failure is swallowed — the beacon must never break the editor.
 */

export const KANEO_EMBED_CHANNEL = 'kaneo-embed';
export const KANEO_EMBED_ORIGIN = 'https://kaneo.quoc.app';

export type KaneoEmbedBeaconType = 'route' | 'not-found';

/** Structural window surface the beacon needs — injectable so bun:test can
 * run the module without a DOM. */
export interface KaneoBeaconWindow {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: string, listener: (event: MessageEvent) => void): void;
  location: { href: string };
  parent: unknown;
  postMessage(message: unknown, targetOrigin: string): void;
}

let kaneoGated = false;
let kaneoReplyTarget: { postMessage: (message: unknown, targetOrigin: string) => void } | null = null;
// Preserve the latest parsed route until hello arrives. In particular, a 404
// or unknown route may resolve before Kaneo's iframe load event sends hello;
// dropping that signal would make hello reply with a false route for the dead
// URL and keep it persisted. Latest route replaces earlier pending state.
let pendingBeacon: KaneoEmbedBeaconType | null = null;

function safeBeaconUrl(
  type: KaneoEmbedBeaconType,
  win: KaneoBeaconWindow,
): string | null {
  const url = new URL(win.location.href);
  if (url.origin !== 'https://docs.quoc.app') return null;
  url.username = '';
  url.password = '';

  // Only known Docs owner routes may enter restore storage. Document IDs and
  // room/file IDs have server-issued formats; a future /share/<token> path or
  // any unknown path must never be forwarded as a credential-bearing URL.
  const safePath =
    url.pathname === '/' ||
    url.pathname === '/home' ||
    url.pathname === '/embed' ||
    url.pathname === '/document/new' ||
    /^\/document\/f-[0-9a-f]{16}$/i.test(url.pathname);
  if (!safePath || url.searchParams.has('share')) return null;

  // Room reopen requires only these stable IDs. Never persist or send share
  // bearer tokens / auth codes carried in query or fragment strings.
  const safeParams = new URLSearchParams();
  for (const key of ['room', 'file']) {
    for (const value of url.searchParams.getAll(key)) {
      if (key === 'room' && !/^r-[0-9a-f]{18}$/i.test(value)) return null;
      if (key === 'file' && !/^f-[0-9a-f]{16}$/i.test(value)) return null;
      safeParams.append(key, value);
    }
  }
  url.search = safeParams.toString();
  url.hash = '';
  return url.toString();
}

function postBeacon(type: KaneoEmbedBeaconType, win: KaneoBeaconWindow): void {
  if (!kaneoGated) return;
  const target = kaneoReplyTarget ?? win.parent;
  if (!target || typeof (target as KaneoBeaconWindow).postMessage !== 'function') return;
  try {
    const url = safeBeaconUrl(type, win);
    if (!url) return;
    (target as KaneoBeaconWindow).postMessage(
      { channel: KANEO_EMBED_CHANNEL, type, url },
      KANEO_EMBED_ORIGIN,
    );
  } catch {
    /* the parent may be gone or refuse the origin — beacon stays best-effort */
  }
}

function setPendingBeacon(type: KaneoEmbedBeaconType, win: KaneoBeaconWindow): void {
  pendingBeacon = type;
  // If hello already arrived, send this route transition immediately. If it
  // has not, onMessage will reply with the latest pending state later.
  if (kaneoGated) postBeacon(type, win);
}

/** Classify the exact route shape used by App.tsx before sending a beacon.
 * Unknown routes and file-backed routes awaiting a successful open remain
 * unknown; they never imply that the previously restored file was deleted. */
export function reportKaneoParsedRoute(
  route: { kind: string; search?: string },
  win: KaneoBeaconWindow = window,
): void {
  if (route.kind === 'unknown') {
    beaconKaneoUnknown();
    return;
  }
  const fileRoutePending =
    route.kind === 'document' ||
    (route.kind === 'room' && new URLSearchParams(route.search ?? '').has('file'));
  if (fileRoutePending) {
    beaconKaneoUnknown();
    return;
  }
  beaconKaneoRoute(win);
}

/** Route changed (or the app booted): tell Kaneo where we are. */
export function beaconKaneoRoute(win: KaneoBeaconWindow = window): void {
  setPendingBeacon('route', win);
}

/** A confirmed 404 for an allowlisted owner file route; tell Kaneo to clear
 * its restore target. Unknown paths and transient open failures must not call
 * this, because they do not establish that the saved file was deleted. */
export function beaconKaneoNotFound(win: KaneoBeaconWindow = window): void {
  setPendingBeacon('not-found', win);
}

/** A confirmed 404 for the file that was actually opened. Only the canonical
 * document path naming that exact file, or a canonical room URL whose single
 * `file` param is that file, may clear the restore target. `/home?file=<id>`
 * or a document path naming a different file stays unknown, because the URL
 * the user could restore is not the URL that 404'd (round-8 review). */
export function beaconKaneoFileNotFound(
  fileId: string,
  win: KaneoBeaconWindow = window,
): void {
  try {
    const url = new URL(win.location.href);
    if (url.origin !== 'https://docs.quoc.app') return;
    const params = url.searchParams;
    const docMatch = /^\/document\/([^/]+)$/.exec(url.pathname);
    if (docMatch) {
      const pathId = decodeURIComponent(docMatch[1]);
      const noConflictingQuery =
        !params.has('file') && !params.has('room') && !params.has('share');
      if (pathId === fileId && noConflictingQuery) {
        beaconKaneoNotFound(win);
        return;
      }
      return;
    }
    if (url.pathname === '/' && !params.has('share')) {
      const rooms = params.getAll('room');
      const files = params.getAll('file');
      const canonicalRoom =
        rooms.length === 1 &&
        /^r-[0-9a-f]{18}$/i.test(rooms[0] ?? '') &&
        files.length === 1 &&
        files[0] === fileId;
      if (canonicalRoom) {
        beaconKaneoNotFound(win);
      }
    }
  } catch {
    /* unparseable location — stay unknown, never destructive */
  }
}

/** A document route is still loading, is unknown, or failed transiently. Keep
 * the previous persisted URL in Kaneo, but do not claim this new route is valid
 * or that an existing document was deleted. */
export function beaconKaneoUnknown(): void {
  pendingBeacon = null;
}

/** Whether a verified Kaneo hello has gated this context. */
export function isKaneoEmbedGated(): boolean {
  return kaneoGated;
}

/** Drop the gate — used by the cleanup returned from init and by tests. */
export function resetKaneoEmbedBeacon(): void {
  kaneoGated = false;
  kaneoReplyTarget = null;
  pendingBeacon = null;
}

/**
 * Install the hello listener. Returns a cleanup that removes it. Inert
 * (returns a no-op cleanup) when the window is not framed.
 */
export function initKaneoEmbedBeacon(win: KaneoBeaconWindow = window): () => void {
  if (win.parent === win) return () => {};

  const onMessage = (event: MessageEvent) => {
    if (event.origin !== KANEO_EMBED_ORIGIN) return;
    // Only the real parent may light the beacon up (Revision 1 review S2):
    // a sibling/opener window holding a frame reference must stay inert.
    if (event.source !== win.parent) return;
    const data = event.data as { channel?: unknown; type?: unknown } | null;
    if (!data || typeof data !== 'object') return;
    if (data.channel !== KANEO_EMBED_CHANNEL || data.type !== 'hello') return;
    kaneoGated = true;
    kaneoReplyTarget =
      event.source && typeof (event.source as KaneoBeaconWindow).postMessage === 'function'
        ? (event.source as KaneoBeaconWindow)
        : null;
    // Reply with the latest route resolved by App.tsx. If the route hasn't
    // resolved yet, stay silent rather than inventing a valid document URL.
    if (pendingBeacon) postBeacon(pendingBeacon, win);
  };

  win.addEventListener('message', onMessage);
  return () => {
    win.removeEventListener('message', onMessage);
    resetKaneoEmbedBeacon();
  };
}
