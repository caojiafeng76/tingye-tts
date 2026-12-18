// 生成扩展图标：橙色圆底 + 白色声波条。用法：node scripts/make-icons.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

function png(size) {
  const S = 4; // 超采样抗锯齿
  const bars = [0.42, 0.7, 1, 0.7, 0.42]; // 声波条相对高度
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let circle = 0;
      let bar = 0;
      for (let sy = 0; sy < S; sy++)
        for (let sx = 0; sx < S; sx++) {
          // 商店的 128 px 图标留出透明边距，工具栏小图标保持原大小。
          const padding = size === 128 ? 16 : 0;
          const u = (x + (sx + 0.5) / S - padding) / (size - 2 * padding);
          const v = (y + (sy + 0.5) / S - padding) / (size - 2 * padding);
          if ((u - 0.5) ** 2 + (v - 0.5) ** 2 <= 0.25) {
            circle++;
            const slot = (u - 0.2) / 0.6;
            const i = Math.floor(slot * 5);
            const f = slot * 5 - i;
            if (i >= 0 && i < 5 && f > 0.22 && f < 0.78 && Math.abs(v - 0.5) <= bars[i] * 0.24) bar++;
          }
        }
      const a = circle / (S * S);
      const w = circle ? bar / circle : 0;
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = Math.round(232 + (255 - 232) * w);
      raw[o + 1] = Math.round(89 + (255 - 89) * w);
      raw[o + 2] = Math.round(12 + (255 - 12) * w);
      raw[o + 3] = Math.round(a * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const dir = new URL('../public/icon/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const size of [16, 32, 48, 128]) writeFileSync(new URL(`${size}.png`, dir), png(size));
console.log('icons written to public/icon/');
