import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILD_DIR = path.resolve(__dirname, '../build');
const ICONSET_DIR = path.join(BUILD_DIR, 'icon.iconset');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function roundedRectSdf(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  const outDist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inDist = Math.min(Math.max(dx, dy), 0);
  return outDist + inDist - r;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const wx = px - x1;
  const wy = py - y1;
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return Math.hypot(px - x1, py - y1);
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return Math.hypot(px - x2, py - y2);
  const t = c1 / c2;
  return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));
}

function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const c = size / 2;
  const hw = size * 0.43;
  const hh = size * 0.43;
  const radius = size * 0.19;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const sdf = roundedRectSdf(x + 0.5, y + 0.5, c, c, hw, hh, radius);

      if (sdf > 1.5) {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
        continue;
      }

      const alpha = Math.max(0, Math.min(1, 1 - (sdf + 0.5) / 2.0));
      const gy = y / size;
      const gx = x / size;

      // Deep slate/navy vertical gradient
      let r = 11 + gy * 12;
      let g = 18 + gy * 18;
      let b = 36 + gx * 22;

      // Subtle glowing electric-blue inner border
      if (sdf > -size * 0.025 && sdf <= 0.5) {
        r = 56;
        g = 130;
        b = 246;
      }

      // Draw crisp terminal chevron '>'
      const d1 = distToSegment(x, y, size * 0.28, size * 0.35, size * 0.47, size * 0.50);
      const d2 = distToSegment(x, y, size * 0.47, size * 0.50, size * 0.28, size * 0.65);
      const chevronDist = Math.min(d1, d2);

      // Draw crisp underscore '_'
      const d3 = distToSegment(x, y, size * 0.53, size * 0.65, size * 0.72, size * 0.65);

      // Draw cluster dispatch node dot in top-right of inner badge
      const dotDist = Math.hypot(x - size * 0.72, y - size * 0.33);

      const strokeW = size * 0.042;
      if (chevronDist < strokeW) {
        r = 96;
        g = 185;
        b = 255;
      } else if (d3 < strokeW * 0.92) {
        r = 52;
        g = 211;
        b = 153;
      } else if (dotDist < size * 0.048) {
        r = 52;
        g = 211;
        b = 153;
      }

      buf[idx] = Math.round(r);
      buf[idx + 1] = Math.round(g);
      buf[idx + 2] = Math.round(b);
      buf[idx + 3] = Math.round(alpha * 255);
    }
  }
  return buf;
}

async function main() {
  await fs.mkdir(ICONSET_DIR, { recursive: true });
  const basePngPath = path.join(BUILD_DIR, 'icon-1024.png');
  const rgba = renderIconRgba(1024);
  await fs.writeFile(basePngPath, encodeRgbaPng(1024, 1024, rgba));

  const sizes = [
    [16, 'icon_16x16.png'],
    [32, 'icon_16x16@2x.png'],
    [32, 'icon_32x32.png'],
    [64, 'icon_32x32@2x.png'],
    [128, 'icon_128x128.png'],
    [256, 'icon_128x128@2x.png'],
    [256, 'icon_256x256.png'],
    [512, 'icon_256x256@2x.png'],
    [512, 'icon_512x512.png'],
    [1024, 'icon_512x512@2x.png']
  ];

  for (const [px, filename] of sizes) {
    const outPath = path.join(ICONSET_DIR, filename);
    await execFileAsync('sips', ['-z', String(px), String(px), basePngPath, '--out', outPath]);
  }

  const icnsPath = path.join(BUILD_DIR, 'icon.icns');
  await execFileAsync('iconutil', ['-c', 'icns', ICONSET_DIR, '-o', icnsPath]);
  console.log(`Generated macOS icon: ${icnsPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
