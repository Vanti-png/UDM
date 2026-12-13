import { describe, expect, it } from 'vitest';

import { isTorrentSource, normalizeSource, torrentName } from './torrent';
import { displayLink } from './url';

const MAGNET =
  'magnet:?xt=urn:btih:cab507494d02ebb1178b38f2e9d7be299c86b862&dn=Big+Buck+Bunny&tr=udp%3A%2F%2Ftracker.example%3A80';

describe('torrent links', () => {
  it('are told from any other link', () => {
    expect(isTorrentSource(MAGNET)).toBe(true);
    expect(isTorrentSource('https://example.com/a.TORRENT?key=1')).toBe(true);
    expect(isTorrentSource('C:\\Users\\a\\b.torrent')).toBe(true);
    expect(isTorrentSource('\\\\nas\\share\\b.torrent')).toBe(true);
    expect(isTorrentSource('https://example.com/?f=a.torrent')).toBe(false);
    expect(isTorrentSource('b.torrent')).toBe(false);
    expect(isTorrentSource('')).toBe(false);
  });

  it('pass through as they are, where an address is completed', () => {
    expect(normalizeSource(` ${MAGNET} `)).toBe(MAGNET);
    expect(normalizeSource('"C:\\a b\\c.torrent"')).toBe('C:\\a b\\c.torrent');
    expect(normalizeSource('example.com/a')).toBe('https://example.com/a');
    expect(normalizeSource('just words')).toBe(null);
  });

  it('have a name before they are read', () => {
    expect(torrentName(MAGNET)).toBe('Big Buck Bunny');
    expect(torrentName('magnet:?xt=urn:btih:abc')).toBe('abc');
    expect(torrentName('C:\\a\\b.torrent')).toBe('b.torrent');
    expect(torrentName('https://example.com/x/y.torrent?k=1')).toBe('y.torrent');
  });

  it('read as more than a scheme in a row', () => {
    expect(displayLink(MAGNET)).toBe('magnet: Big Buck Bunny');
    expect(displayLink('C:\\a\\b.torrent')).toBe('C:\\a\\b.torrent');
  });
});
