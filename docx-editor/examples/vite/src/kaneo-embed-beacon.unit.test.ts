/*
 * Copyright (c) 2026 Casual Office. All rights reserved.
 */

import { describe, expect, test } from 'bun:test';

import {
  beaconKaneoNotFound,
  beaconKaneoRoute,
  beaconKaneoUnknown,
  initKaneoEmbedBeacon,
  isKaneoEmbedGated,
  beaconKaneoFileNotFound,
  reportKaneoParsedRoute,
  KANEO_EMBED_CHANNEL,
  KANEO_EMBED_ORIGIN,
  resetKaneoEmbedBeacon,
} from './kaneo-embed-beacon';
import { parseRoute } from './router';

/**
 * The beacon must stay silent unless a verified Kaneo hello was received:
 * guest share pages embedded by anyone else never announce themselves, and
 * only same-window/same-origin Kaneo contexts get the route stream.
 * bun:test has no DOM, so the module's injectable window surface carries a
 * minimal fake.
 */
type SentMessage = { payload: unknown; targetOrigin: string };

function makeFakeWindow(opts: { framed: boolean; href?: string }) {
  const listeners: Array<(event: MessageEvent) => void> = [];
  const sent: SentMessage[] = [];
  const win = {
    addEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === 'message') listeners.push(listener);
    },
    removeEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type !== 'message') return;
      const i = listeners.indexOf(listener);
      if (i >= 0) listeners.splice(i, 1);
    },
    location: { href: opts.href ?? 'https://docs.quoc.app/document/f-0000000000000001' },
    parent: null as unknown,
    postMessage(message: unknown, targetOrigin: string) {
      sent.push({ payload: message, targetOrigin });
    },
    receive(event: Record<string, unknown>) {
      for (const listener of [...listeners]) listener(event as unknown as MessageEvent);
    },
  };
  win.parent = opts.framed ? { postMessage: (m: unknown, t: string) => sent.push({ payload: m, targetOrigin: t }) } : win;
  return { win, sent, listeners };
}

const ROUTE_URL = 'https://docs.quoc.app/document/f-0000000000000001';

describe('kaneo-embed-beacon (SPEC-2026-12-04 Revision 1 T-r3)', () => {
  test('unframed window is inert: no listener, no sends, hello changes nothing', () => {
    const { win, sent, listeners } = makeFakeWindow({ framed: false });
    const cleanup = initKaneoEmbedBeacon(win as never);
    expect(listeners).toHaveLength(0);

    win.receive({ origin: KANEO_EMBED_ORIGIN, data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' } });
    beaconKaneoRoute(win as never);
    beaconKaneoNotFound(win as never);

    expect(sent).toHaveLength(0);
    expect(isKaneoEmbedGated()).toBe(false);
    cleanup();
  });

  test('hello from Kaneo gates the beacon and replies route with the current URL', () => {
    const { win, sent } = makeFakeWindow({ framed: true, href: ROUTE_URL });
    const cleanup = initKaneoEmbedBeacon(win as never);
    beaconKaneoRoute(win as never);

    win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: win.parent,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });

    expect(isKaneoEmbedGated()).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].targetOrigin).toBe(KANEO_EMBED_ORIGIN);
    expect(sent[0].payload).toEqual({
      channel: KANEO_EMBED_CHANNEL,
      type: 'route',
      url: ROUTE_URL,
    });
    cleanup();
  });

  test('route beacons re-fire on every route change and carry the live href', () => {
    const { win, sent } = makeFakeWindow({ framed: true, href: ROUTE_URL });
    const cleanup = initKaneoEmbedBeacon(win as never);
    beaconKaneoRoute(win as never);
    win.receive({ origin: KANEO_EMBED_ORIGIN, source: win.parent, data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' } });
    sent.length = 0;

    win.location.href = 'https://docs.quoc.app/home';
    beaconKaneoRoute(win as never);
    expect(sent).toHaveLength(1);
    expect(sent[0].payload).toEqual({
      channel: KANEO_EMBED_CHANNEL,
      type: 'route',
      url: 'https://docs.quoc.app/home',
    });
    cleanup();
  });

  test('beacon strips unapproved query values and fragments but preserves room/file IDs', () => {
    const { win, sent } = makeFakeWindow({
      framed: true,
      href: 'https://docs.quoc.app/?room=r-0123456789abcdef12&file=f-0000000000000002&token=query-secret#access_token=fragment-secret',
    });
    const cleanup = initKaneoEmbedBeacon(win as never);
    beaconKaneoRoute(win as never);
    win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: win.parent,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });

    expect(sent.at(-1)?.payload).toEqual({
      channel: KANEO_EMBED_CHANNEL,
      type: 'route',
      url: 'https://docs.quoc.app/?room=r-0123456789abcdef12&file=f-0000000000000002',
    });
    expect(JSON.stringify(sent)).not.toContain('query-secret');
    expect(JSON.stringify(sent)).not.toContain('fragment-secret');
    cleanup();
  });

  test('64-hex document-shaped paths are not forwarded as Docs file IDs', () => {
    const token = 'a'.repeat(64);
    const { win, sent } = makeFakeWindow({
      framed: true,
      href: `https://docs.quoc.app/document/${token}`,
    });
    const cleanup = initKaneoEmbedBeacon(win as never);
    beaconKaneoRoute(win as never);
    win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: win.parent,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });
    expect(sent).toHaveLength(0);
    expect(JSON.stringify(sent)).not.toContain(token);
    cleanup();
  });

  test('share-token paths and query values are never forwarded, even as not-found', () => {
    const { win, sent } = makeFakeWindow({
      framed: true,
      href: 'https://docs.quoc.app/share/bearer-secret?share=query-secret',
    });
    const cleanup = initKaneoEmbedBeacon(win as never);
    beaconKaneoRoute(win as never);
    win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: win.parent,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });
    expect(sent).toHaveLength(0);

    beaconKaneoNotFound(win as never);
    expect(sent).toHaveLength(0);
    expect(JSON.stringify(sent)).not.toContain('bearer-secret');
    expect(JSON.stringify(sent)).not.toContain('query-secret');
    cleanup();
  });

  test('unknown document load before hello stays silent until confirmed route', () => {
    const { win, sent } = makeFakeWindow({ framed: true, href: ROUTE_URL });
    const cleanup = initKaneoEmbedBeacon(win as never);
    beaconKaneoUnknown();
    win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: win.parent,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });
    expect(sent).toHaveLength(0);

    beaconKaneoRoute(win as never);
    expect(sent.at(-1)?.payload).toMatchObject({ type: 'route', url: ROUTE_URL });
    cleanup();
  });

  test('not-found beacon does not clear restore state for an unknown route', () => {
    const { win, sent } = makeFakeWindow({ framed: true, href: 'https://docs.quoc.app/does-not-exist' });
    const cleanup = initKaneoEmbedBeacon(win as never);
    beaconKaneoRoute(win as never);
    win.receive({ origin: KANEO_EMBED_ORIGIN, source: win.parent, data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' } });
    sent.length = 0;

    beaconKaneoNotFound(win as never);
    expect(sent).toHaveLength(0);
    cleanup();
  });

  test('App route classification keeps the previous restore URL for unknown paths', () => {
    const savedUrl = ROUTE_URL;
    let persistedUrl: string | null = savedUrl;
    const { win, sent } = makeFakeWindow({
      framed: true,
      href: 'https://docs.quoc.app/future-route',
    });
    const cleanup = initKaneoEmbedBeacon(win as never);

    // This is the exact parseRoute → App reporting path. The simulated parent
    // applies any received route/not-found message as EmbeddedFrame does.
    const route = parseRoute('/future-route', '');
    reportKaneoParsedRoute(route, win as never);
    win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: win.parent,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });
    for (const message of sent) {
      const payload = message.payload as { type?: string; url?: string };
      if (payload.type === 'route' && payload.url) persistedUrl = payload.url;
      if (payload.type === 'not-found') persistedUrl = null;
    }

    expect(route.kind).toBe('unknown');
    expect(sent).toHaveLength(0);
    expect(persistedUrl).toBe(savedUrl);
    cleanup();
  });

  test('canonical file 404 clears restore; conflicting identity stays unknown', () => {
    const makePersisted = () => {
      let persistedUrl: string | null = ROUTE_URL;
      return {
        apply(messages: SentMessage[]) {
          for (const message of messages) {
            const payload = message.payload as { type?: string; url?: string };
            if (payload.type === 'route' && payload.url) persistedUrl = payload.url;
            if (payload.type === 'not-found') persistedUrl = null;
          }
        },
        get value() {
          return persistedUrl;
        },
      };
    };

    // Canonical /document/<id> 404 for the opened file: destructive is correct.
    const canonical = makePersisted();
    const canonicalWin = makeFakeWindow({
      framed: true,
      href: 'https://docs.quoc.app/document/f-0000000000000001',
    });
    const cleanupCanonical = initKaneoEmbedBeacon(canonicalWin.win as never);
    canonicalWin.win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: canonicalWin.win.parent,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });
    beaconKaneoFileNotFound('f-0000000000000001', canonicalWin.win as never);
    canonical.apply(canonicalWin.sent);
    expect(canonical.value).toBeNull();
    cleanupCanonical();

    // ?file= opens a file while the path names another document: the URL the
    // user could restore is NOT the URL that 404'd, so nothing may clear it.
    for (const href of [
      'https://docs.quoc.app/home?file=f-0000000000000042',
      'https://docs.quoc.app/document/f-0000000000000001?file=f-0000000000000042',
      'https://docs.quoc.app/document/f-0000000000000042?file=f-0000000000000001',
    ]) {
      const conflicting = makePersisted();
      const conflictingWin = makeFakeWindow({ framed: true, href });
      const cleanupConflicting = initKaneoEmbedBeacon(conflictingWin.win as never);
      conflictingWin.win.receive({
        origin: KANEO_EMBED_ORIGIN,
        source: conflictingWin.win.parent,
        data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
      });
      beaconKaneoFileNotFound('f-0000000000000042', conflictingWin.win as never);
      conflicting.apply(conflictingWin.sent);
      expect(conflicting.value).toBe(ROUTE_URL);
      expect(conflictingWin.sent).toHaveLength(0);
      cleanupConflicting();
    }

    // Canonical room reopen with exactly one room + one file: 404 is real.
    const room = makePersisted();
    const roomWin = makeFakeWindow({
      framed: true,
      href: 'https://docs.quoc.app/?room=r-0123456789abcdef12&file=f-0000000000000001',
    });
    const cleanupRoom = initKaneoEmbedBeacon(roomWin.win as never);
    roomWin.win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: roomWin.win.parent,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });
    beaconKaneoFileNotFound('f-0000000000000001', roomWin.win as never);
    room.apply(roomWin.sent);
    expect(room.value).toBeNull();
    cleanupRoom();

    // Duplicate room params are not a canonical room identity.
    const duplicate = makePersisted();
    const duplicateWin = makeFakeWindow({
      framed: true,
      href: 'https://docs.quoc.app/?room=r-0123456789abcdef12&room=r-ffffffffffffffffff&file=f-0000000000000001',
    });
    const cleanupDuplicate = initKaneoEmbedBeacon(duplicateWin.win as never);
    duplicateWin.win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: duplicateWin.win.parent,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });
    beaconKaneoFileNotFound('f-0000000000000001', duplicateWin.win as never);
    duplicate.apply(duplicateWin.sent);
    expect(duplicate.value).toBe(ROUTE_URL);
    cleanupDuplicate();
  });

  test('silence for non-kaneo origins, wrong channel/type, and before any hello', () => {
    const { win, sent } = makeFakeWindow({ framed: true });
    const cleanup = initKaneoEmbedBeacon(win as never);

    // Wrong origin hello.
    win.receive({ origin: 'https://evil.example', source: win.parent, data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' } });
    // Right origin, wrong channel and wrong type.
    win.receive({ origin: KANEO_EMBED_ORIGIN, source: win.parent, data: { channel: 'other', type: 'hello' } });
    win.receive({ origin: KANEO_EMBED_ORIGIN, source: win.parent, data: { channel: KANEO_EMBED_CHANNEL, type: 'route' } });
    win.receive({ origin: KANEO_EMBED_ORIGIN, source: win.parent, data: null });

    expect(isKaneoEmbedGated()).toBe(false);
    beaconKaneoRoute(win as never);
    beaconKaneoNotFound(win as never);
    expect(sent).toHaveLength(0);
    cleanup();
  });

  test('cleanup removes the listener and drops the gate', () => {
    const { win, sent, listeners } = makeFakeWindow({ framed: true });
    const cleanup = initKaneoEmbedBeacon(win as never);
    cleanup();

    expect(listeners).toHaveLength(0);
    win.receive({ origin: KANEO_EMBED_ORIGIN, source: win.parent, data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' } });
    expect(isKaneoEmbedGated()).toBe(false);
    beaconKaneoRoute(win as never);
    expect(sent).toHaveLength(0);
  });

  test('reset returns the module to ungated state', () => {
    const { win } = makeFakeWindow({ framed: true });
    const cleanup = initKaneoEmbedBeacon(win as never);
    win.receive({ origin: KANEO_EMBED_ORIGIN, source: win.parent, data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' } });
    expect(isKaneoEmbedGated()).toBe(true);
    resetKaneoEmbedBeacon();
    expect(isKaneoEmbedGated()).toBe(false);
    cleanup();
  });
});

describe('kaneo-embed-beacon pending state and source gate (Revision 1 review S2/B2)', () => {
  test('not-found before hello is remembered; a later route replaces it', () => {
    const missing = makeFakeWindow({
      framed: true,
      href: 'https://docs.quoc.app/document/f-0000000000000009',
    });
    const cleanupMissing = initKaneoEmbedBeacon(missing.win as never);
    beaconKaneoNotFound(missing.win as never);
    expect(missing.sent).toHaveLength(0);
    missing.win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: missing.win.parent,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });
    expect(missing.sent.at(-1)?.payload).toMatchObject({ type: 'not-found' });
    cleanupMissing();

    // A later page/route resolves to a valid document and replaces the old
    // pending state before its hello arrives.
    const valid = makeFakeWindow({ framed: true, href: ROUTE_URL });
    const cleanupValid = initKaneoEmbedBeacon(valid.win as never);
    beaconKaneoRoute(valid.win as never);
    valid.win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: valid.win.parent,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });
    expect(valid.sent.at(-1)?.payload).toMatchObject({ type: 'route', url: ROUTE_URL });
    cleanupValid();
  });
  test('hello from a window that is not the real parent stays silent forever', () => {
    const { win, sent } = makeFakeWindow({ framed: true, href: ROUTE_URL });
    const cleanup = initKaneoEmbedBeacon(win as never);
    const impostor = { postMessage: () => {} };

    win.receive({
      origin: KANEO_EMBED_ORIGIN,
      source: impostor,
      data: { channel: KANEO_EMBED_CHANNEL, type: 'hello' },
    });
    beaconKaneoRoute(win as never);

    expect(isKaneoEmbedGated()).toBe(false);
    expect(sent).toHaveLength(0);
    cleanup();
  });
});
