import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = path.resolve(__dirname, '../icons');

// CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function insideShield(nx, ny) {
  // Normalized coordinates [-1, 1], shield silhouette
  if (ny < -0.82 || ny > 0.88) return false;
  const ax = Math.abs(nx);
  if (ny <= 0.05) {
    // Upper shield body with slight top bevel
    const topCurve = -0.82 + 0.14 * ax * ax;
    return ny >= topCurve && ax <= 0.76;
  }
  // Tapered bottom point
  const t = (ny - 0.05) / 0.83; // 0..1
  const maxX = 0.76 * (1 - t * t * 0.96);
  return ax <= maxX;
}

function insideSlashBolt(nx, ny) {
  // Clean geometric white shield inner emblem (horizontal stop bar / lightning check)
  // Draw a crisp diagonal slash-block emblem inside the shield
  const distBar = Math.abs(ny - 0.02);
  if (distBar < 0.13 && Math.abs(nx) < 0.42) return true;
  const distVert = Math.abs(nx);
  if (distVert < 0.12 && ny > -0.34 && ny < 0.38) return false;
  return false;
}

function renderShieldIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = 4; // 4x4 supersampling for crisp edges

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const nx = ((x + (sx + 0.5) / samples) / size) * 2 - 1;
          const ny = ((y + (sy + 0.5) / samples) / size) * 2 - 1;

          if (insideShield(nx, ny)) {
            const inner = insideShield(nx * 1.14, ny * 1.14);
            const emblem = insideSlashBolt(nx, ny);
            let r, g, b;
            if (emblem) {
              r = 255; g = 255; b = 255;
            } else if (!inner) {
              // Crisp darker border
              r = 29; g = 78; b = 216;
            } else {
              // Subtle vertical gradient (#3b82f6 -> #1d4ed8)
              const grad = (ny + 0.82) / 1.7;
              r = Math.round(59 - 22 * grad);
              g = Math.round(130 - 52 * grad);
              b = Math.round(246 - 30 * grad);
            }
            rSum += r;
            gSum += g;
            bSum += b;
            aSum += 255;
          }
        }
      }

      const n = samples * samples;
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(rSum / n);
      rgba[idx + 1] = Math.round(gSum / n);
      rgba[idx + 2] = Math.round(bSum / n);
      rgba[idx + 3] = Math.round(aSum / n);
    }
  }

  return encodePng(size, size, rgba);
}

fs.mkdirSync(ICONS_DIR, { recursive: true });
for (const size of [16, 48, 128]) {
  const out = path.join(ICONS_DIR, `icon-${size}.png`);
  fs.writeFileSync(out, renderShieldIcon(size));
  console.log(`Generated ${out} (${size}x${size})`);
}
