// Set the app's version everywhere it is written:
//
//   node scripts/set-version.mjs 1.2.0

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2] ?? '';

// The MSI installer accepts nothing but numbers, within these limits.
const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
if (!parts || parts[0] > 255 || parts[1] > 255 || parts[2] > 65535) {
  console.error(`"${version}" is not a version like 1.2.0`);
  process.exit(1);
}

function set(file, pattern, count = 1) {
  const path = join(root, file);
  let text = readFileSync(path, 'utf8');
  let found = 0;
  text = text.replace(new RegExp(pattern, 'gm'), (match, before, after) => {
    found += 1;
    return found <= count ? `${before}${version}${after}` : match;
  });
  if (found < count) throw new Error(`no version found in ${file}`);
  writeFileSync(path, text);
  console.log(`  ${file}`);
}

set('package.json', '^(  "version": ")[^"]*(")');
// The lock file names the app twice: at the top and as the root package.
set('package-lock.json', '("name": "universal-downloader",\\r?\\n\\s*"version": ")[^"]*(")', 2);
set('src-tauri/tauri.conf.json', '^(  "version": ")[^"]*(")');
set('src-tauri/Cargo.toml', '^(version = ")[^"]*(")');
set('src-tauri/Cargo.lock', '(name = "universal-downloader"\\r?\\nversion = ")[^"]*(")');
