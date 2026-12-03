import { describe, expect, test } from 'bun:test';

import { parseRoute } from './router';

/**
 * `/?room=<id>` must classify as the room surface, not home: the collab
 * editor boots on that URL, and browser back into a stack entry that
 * carries it would otherwise sync the view to 'home' while the collab
 * session stayed mounted (URL/view desync regression, 2026-12-03).
 */
describe('parseRoute room-vs-home', () => {
  test('`/` with a room param is a room route', () => {
    const r = parseRoute('/', '?room=r-abc&file=f-123');
    expect(r.kind).toBe('room');
    expect(r.id).toBe('r-abc');
  });

  test('`/` without params stays home', () => {
    expect(parseRoute('/', '').kind).toBe('home');
    expect(parseRoute('/', '?wordCompat=1').kind).toBe('home');
  });

  test('`/home` stays home even with unrelated params', () => {
    expect(parseRoute('/home', '?x=1').kind).toBe('home');
  });

  test('legacy /r/<id> still parses as room', () => {
    const r = parseRoute('/r/r-xyz', '');
    expect(r.kind).toBe('room');
    expect(r.id).toBe('r-xyz');
  });

  test('document paths unchanged', () => {
    expect(parseRoute('/document/f-123', '').kind).toBe('document');
    expect(parseRoute('/document/new', '').kind).toBe('document-draft');
  });
});
