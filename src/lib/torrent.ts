import { normalizeUrl } from './url';

const MAGNET = /^magnet:\?/i;

/** A `.torrent` file on this computer, by its full path. */
const TORRENT_PATH = /^(?:[a-z]:[\\/]|\\\\).+\.torrent$/i;

export function isMagnet(source: string): boolean {
  return MAGNET.test(source.trim());
}

/**
 * Whether this is a torrent: a magnet link, or the path or the address of a
 * `.torrent` file. Mirrors `is_torrent_source` in `downloader/torrent.rs`.
 */
export function isTorrentSource(source: string): boolean {
  const trimmed = source.trim();
  if (isMagnet(trimmed) || TORRENT_PATH.test(trimmed)) return true;
  const url = normalizeUrl(trimmed);
  return url !== null && new URL(url).pathname.toLowerCase().endsWith('.torrent');
}

/** What was typed or pasted, as something the app can be given: an address, a
 *  magnet link or the path of a `.torrent` file. Null for anything else. */
export function normalizeSource(raw: string): string | null {
  // Explorer's "Copy as path" puts quotes around it.
  const trimmed = raw.trim().replace(/^"(.*)"$/, '$1');
  if (isMagnet(trimmed) || TORRENT_PATH.test(trimmed)) return trimmed;
  return normalizeUrl(trimmed);
}

/** What a magnet link or a torrent file is called before it has been read. */
export function torrentName(source: string): string {
  const trimmed = source.trim();
  if (isMagnet(trimmed)) {
    const params = new URLSearchParams(trimmed.slice(trimmed.indexOf('?') + 1));
    const name = params.get('dn')?.trim();
    if (name) return name;
    return params.get('xt')?.split(':').pop() || trimmed;
  }
  const last = trimmed.split(/[?#]/)[0]?.split(/[\\/]/).pop();
  return last || trimmed;
}
