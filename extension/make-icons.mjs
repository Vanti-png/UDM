// The extension's toolbar icons.
//
// The application's mark, in the same geometry as scripts/generate_icon.py;
// keep the two in sync.
//
// The PNG encoder is here rather than from a package because the repository has
// no image library on the JavaScript side and four small icons are not worth
// adding one; node:zlib already does the only hard part.
//
// Run:  node extension/make-icons.mjs

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = join(dirname(fileURLToPath(import.meta.url)), 'icons');
const SIZES = [16, 32, 48, 128];

// Supersampled and box-filtered afterwards; a disc and its diagonal seams drawn
// by testing pixel centres have visibly ragged edges at 16px otherwise. Eight
// rather than four because the seams are the whole point of the mark and a
// coarse grid quantises their width into a stair.
const SAMPLES = 8;

// The disc's share of the square, matching generate_icon.py.
const MARK_FILL = 0.92;
// Seam band edges, as fractions of the disc's radius: R/10 wide, centred on R/3.
const SEAM_IN = 1 / 3 - 1 / 20;
const SEAM_OUT = 1 / 3 + 1 / 20;

const COLOR = [0xff, 0x40, 0x00];

const COS30 = Math.sqrt(3) / 2;

// Distance along each seam's normal, keyed by its angle; y grows downwards.
const along = {
  0: (x, y) => x,
  60: (x, y) => 0.5 * x + COS30 * y,
  120: (x, y) => -0.5 * x + COS30 * y,
  180: (x, y) => -x,
  300: (x, y) => 0.5 * x - COS30 * y,
};

// A blade is the disc beyond one seam and short of the next. The top-right
// blade's left side is the channel |x| < SEAM_OUT that replaces the top blade.
function onBlade(x, y) {
  const [d0, d60, d120, d180, d300] = [0, 60, 120, 180, 300].map((a) => along[a](x, y));
  return (
    (d60 >= SEAM_OUT && d0 <= SEAM_IN) || // bottom
    (d0 >= SEAM_OUT && d300 <= SEAM_IN) || // right
    (d300 >= SEAM_OUT && d0 >= SEAM_OUT) || // top right
    (d180 >= SEAM_OUT && d120 <= SEAM_IN) || // top left
    (d120 >= SEAM_OUT && d60 <= SEAM_IN) // left
  );
}

function apertureSampler(size) {
  const centre = size / 2;
  const radius = (size * MARK_FILL) / 2;

  return (px, py) => {
    const x = (px - centre) / radius;
    const y = (py - centre) / radius;
    if (x * x + y * y > 1) return null;
    return onBlade(x, y) ? COLOR : null;
  };
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const step = 1 / SAMPLES;
  const sample = apertureSampler(size);

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let covered = 0;

      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const colour = sample(px + (sx + 0.5) * step, py + (sy + 0.5) * step);
          if (!colour) continue;
          r += colour[0];
          g += colour[1];
          b += colour[2];
          covered += 1;
        }
      }

      const offset = (py * size + px) * 4;
      const total = SAMPLES * SAMPLES;
      if (covered === 0) continue;
      // Averaged over the covered samples, not over all of them: dividing by
      // the full count would darken every edge pixel towards black instead of
      // fading it towards transparent.
      pixels[offset] = Math.round(r / covered);
      pixels[offset + 1] = Math.round(g / covered);
      pixels[offset + 2] = Math.round(b / covered);
      pixels[offset + 3] = Math.round((covered / total) * 255);
    }
  }

  return pixels;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // truecolour with alpha
  // Compression 0, filter 0, interlace 0 are the only values PNG defines.

  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    const line = y * (size * 4 + 1);
    raw[line] = 0; // no per-scanline filter; these images are tiny
    pixels.copy(raw, line + 1, y * size * 4, (y + 1) * size * 4);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(outDir, { recursive: true });
for (const size of SIZES) {
  const path = join(outDir, `icon${size}.png`);
  writeFileSync(path, png(size, render(size)));
  console.log(`make-icons: wrote ${path}`);
}
