// ホーム画面のアイコン（PNG）を作る。使い方: node tools/make-icons.js
// 深い赤の地に、白いお皿とナイフ・フォーク。
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BG = [0xA3, 0x24, 0x2F];
const FG = [0xFF, 0xFF, 0xFF];

function inside(x, y) { // x, y: 0..1
  const cx = 0.5, cy = 0.5;
  const d = Math.hypot(x - cx, y - cy);
  if (d <= 0.335 && d >= 0.300) return 1;          // お皿のふち
  if (d <= 0.215) return 0.92;                       // お皿の内側
  const bar = (bx, y0, y1, w) => Math.abs(x - bx) <= w / 2 && y >= y0 && y <= y1;
  if (bar(0.125, 0.30, 0.70, 0.032)) return 1;       // ナイフ
  if (bar(0.875, 0.42, 0.70, 0.032)) return 1;       // フォークの柄
  for (const dx of [-0.03, 0, 0.03]) if (bar(0.875 + dx, 0.30, 0.43, 0.014)) return 1; // フォークの先
  if (Math.abs(x - 0.875) <= 0.045 && y >= 0.41 && y <= 0.44) return 1;
  return 0;
}

function png(size) {
  const S = 4; // 細かく塗ってなめらかにする
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let py = 0; py < size; py++) {
    raw[py * (size * 3 + 1)] = 0;
    for (let px = 0; px < size; px++) {
      let a = 0;
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        a += inside((px + (sx + 0.5) / S) / size, (py + (sy + 0.5) / S) / size);
      }
      a /= S * S;
      const o = py * (size * 3 + 1) + 1 + px * 3;
      for (let c = 0; c < 3; c++) raw[o + c] = Math.round(BG[c] * (1 - a) + FG[c] * a);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xFFFFFFFF; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8); return c ^ 0xFFFFFFFF; }

const out = path.join(__dirname, '..', 'app', 'icons');
fs.mkdirSync(out, { recursive: true });
for (const s of [180, 192, 512]) {
  fs.writeFileSync(path.join(out, `icon-${s}.png`), png(s));
  console.log('icon-' + s + '.png');
}
