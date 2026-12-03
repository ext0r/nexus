import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function distSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function makePng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const cornerR = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const cx = Math.min(Math.max(x + 0.5, cornerR), size - cornerR);
      const cy = Math.min(Math.max(y + 0.5, cornerR), size - cornerR);
      const outside = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - cornerR;

      if (outside > 0.75) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
      }

      const alphaBg = Math.round(Math.max(0, Math.min(1, 0.75 - outside)) * 255);
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;

      const t = Math.min(1, Math.max(0, (u + v) * 0.5));
      let r = Math.round(99 + (124 - 99) * t);
      let g = Math.round(102 + (58 - 102) * t);
      let b = Math.round(241 + (237 - 241) * t);

      if (outside > -2.5) {
        r = Math.min(255, r + 26);
        g = Math.min(255, g + 26);
        b = Math.min(255, b + 26);
      }

      const strokeW = 0.068;
      const d1 = distSeg(u, v, 0.3, 0.72, 0.3, 0.28);
      const d2 = distSeg(u, v, 0.3, 0.28, 0.7, 0.72);
      const d3 = distSeg(u, v, 0.7, 0.72, 0.7, 0.28);
      const d = Math.min(d1, d2, d3);
      if (d < strokeW) {
        const blend = Math.min(1, (strokeW - d) / 0.015);
        r = Math.round(r + (255 - r) * blend);
        g = Math.round(g + (255 - g) * blend);
        b = Math.round(b + (255 - b) * blend);
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = alphaBg;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

function makeIcoFromPng(png256) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry[0] = 0;
  entry[1] = 0;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png256.length, 8);
  entry.writeUInt32LE(22, 12);
  return Buffer.concat([header, entry, png256]);
}

const outDir = path.resolve(import.meta.dirname, "..", "assets");
fs.mkdirSync(outDir, { recursive: true });
const png256 = makePng(256);
fs.writeFileSync(path.join(outDir, "icon.png"), png256);
fs.writeFileSync(path.join(outDir, "icon.ico"), makeIcoFromPng(png256));
console.log(
  "Generated icons:",
  fs.statSync(path.join(outDir, "icon.png")).size,
  fs.statSync(path.join(outDir, "icon.ico")).size
);
