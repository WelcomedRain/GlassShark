'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Standard CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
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

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// 32-bit BGRA DIB (BITMAPINFOHEADER + bottom-up pixels + AND mask) for maximum NSIS & Windows compatibility
function encodeIcoBmpFrame(width, height, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(width, 4); // biWidth
  header.writeInt32LE(height * 2, 8); // biHeight (XOR + AND)
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // BI_RGB
  const xorSize = width * height * 4;
  const andRowBytes = Math.ceil(width / 32) * 4;
  const andSize = andRowBytes * height;
  header.writeUInt32LE(xorSize + andSize, 20);

  const xorMask = Buffer.alloc(xorSize);
  const andMask = Buffer.alloc(andSize, 0);

  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y; // bottom-up
    for (let x = 0; x < width; x++) {
      const srcIdx = (srcY * width + x) * 4;
      const dstIdx = (y * width + x) * 4;
      const r = rgba[srcIdx];
      const g = rgba[srcIdx + 1];
      const b = rgba[srcIdx + 2];
      const a = rgba[srcIdx + 3];
      xorMask[dstIdx] = b;
      xorMask[dstIdx + 1] = g;
      xorMask[dstIdx + 2] = r;
      xorMask[dstIdx + 3] = a;
      if (a < 16) {
        const byteIdx = y * andRowBytes + (x >> 3);
        andMask[byteIdx] |= 0x80 >> (x & 7);
      }
    }
  }

  return Buffer.concat([header, xorMask, andMask]);
}

function encodeIco(frames) {
  const count = frames.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(frame.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += frame.data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...frames.map((f) => f.data)]);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return Math.hypot(px - ax, py - ay);
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return Math.hypot(px - bx, py - by);
  const b = c1 / c2;
  return Math.hypot(px - (ax + b * vx), py - (ay + b * vy));
}

function renderGlassSharkIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 1.5 / size;

  const blend = (idx, r, g, b, alpha) => {
    const a = clamp(alpha, 0, 1);
    if (a <= 0) return;
    const dstA = rgba[idx + 3] / 255;
    const outA = a + dstA * (1 - a);
    if (outA <= 0) return;
    rgba[idx] = Math.round((r * a + rgba[idx] * dstA * (1 - a)) / outA);
    rgba[idx + 1] = Math.round((g * a + rgba[idx + 1] * dstA * (1 - a)) / outA);
    rgba[idx + 2] = Math.round((b * a + rgba[idx + 2] * dstA * (1 - a)) / outA);
    rgba[idx + 3] = Math.round(outA * 255);
  };

  // Telemetry waveform polyline points (normalized 0..1)
  const wavePts = [
    [0.14, 0.72],
    [0.29, 0.72],
    [0.37, 0.63],
    [0.44, 0.76],
    [0.53, 0.54],
    [0.62, 0.74],
    [0.71, 0.67],
    [0.86, 0.67],
  ];

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size;
      const idx = (y * size + x) * 4;

      // Rounded squircle SDF
      const cx = Math.abs(nx - 0.5);
      const cy = Math.abs(ny - 0.5);
      const half = 0.46;
      const radius = 0.14;
      const qx = Math.max(cx - (half - radius), 0);
      const qy = Math.max(cy - (half - radius), 0);
      const sdf = Math.hypot(qx, qy) - radius;

      const bgAlpha = 1 - smoothstep(-aa, aa, sdf);
      if (bgAlpha <= 0) continue;

      // Deep ocean slate gradient
      const bgR = 9 + ny * 9;
      const bgG = 16 + ny * 18;
      const bgB = 34 + ny * 26;
      blend(idx, bgR, bgG, bgB, bgAlpha);

      // Subtle cyan radial glow behind dorsal fin
      const glowDist = Math.hypot(nx - 0.52, ny - 0.44);
      const glow = Math.max(0, 1 - glowDist / 0.42);
      if (glow > 0) {
        blend(idx, 14, 165, 233, glow * glow * 0.28 * bgAlpha);
      }

      // Crisp luminous border ring
      const borderBand =
        (1 - smoothstep(-aa, aa, Math.abs(sdf + 0.018) - 0.014)) * bgAlpha;
      if (borderBand > 0) {
        blend(idx, 56, 189, 248, borderBand * 0.85);
      }

      // Stylized geometric shark dorsal fin (swept curved triangle)
      // Left leading curve: from (0.24, 0.61) sweeping up to apex (0.61, 0.21)
      // Right trailing concave notch: from apex (0.61, 0.21) curving down to (0.71, 0.61)
      if (ny >= 0.19 && ny <= 0.63) {
        const t = clamp((ny - 0.21) / (0.61 - 0.21), 0, 1);
        const leftEdge = 0.61 - 0.37 * Math.pow(t, 0.72);
        const rightEdge = 0.61 + 0.12 * t - 0.06 * Math.sin(t * Math.PI);
        const inFinX =
          smoothstep(leftEdge - aa * 1.4, leftEdge + aa * 1.4, nx) *
          (1 - smoothstep(rightEdge - aa * 1.4, rightEdge + aa * 1.4, nx));
        const inFinY =
          smoothstep(0.21 - aa, 0.21 + aa, ny) *
          (1 - smoothstep(0.61 - aa, 0.61 + aa, ny));
        const finAlpha = inFinX * inFinY * bgAlpha;
        if (finAlpha > 0) {
          // Cyan-to-sky gradient on the shark fin
          const fr = 30 + (1 - t) * 42;
          const fg = 175 + (1 - t) * 52;
          const fb = 246;
          blend(idx, fr, fg, fb, finAlpha * 0.96);
        }
      }

      // Live emerald-cyan telemetry waveform across lower third
      let minWaveDist = 999;
      for (let i = 0; i < wavePts.length - 1; i++) {
        const d = distToSegment(
          nx,
          ny,
          wavePts[i][0],
          wavePts[i][1],
          wavePts[i + 1][0],
          wavePts[i + 1][1]
        );
        if (d < minWaveDist) minWaveDist = d;
      }
      const strokeHalf = size <= 32 ? 0.036 : 0.022;
      const waveAlpha = (1 - smoothstep(strokeHalf - aa, strokeHalf + aa, minWaveDist)) * bgAlpha;
      if (waveAlpha > 0) {
        blend(idx, 52, 211, 153, waveAlpha);
      }
    }
  }

  return rgba;
}

function ensureIcons(rootDir) {
  const projectRoot = rootDir || path.join(__dirname, '..');
  const buildDir = path.join(projectRoot, 'build');
  const iconPngPath = path.join(buildDir, 'icon.png');
  const trayPngPath = path.join(buildDir, 'tray-icon.png');
  const iconIcoPath = path.join(buildDir, 'icon.ico');

  fs.mkdirSync(buildDir, { recursive: true });

  const hasValidFile = (p) => {
    try {
      return fs.existsSync(p) && fs.statSync(p).size > 200;
    } catch {
      return false;
    }
  };

  if (hasValidFile(iconPngPath) && hasValidFile(trayPngPath) && hasValidFile(iconIcoPath)) {
    return;
  }

  const rgba256 = renderGlassSharkIcon(256);
  const rgba48 = renderGlassSharkIcon(48);
  const rgba32 = renderGlassSharkIcon(32);

  const png256 = encodePng(256, 256, rgba256);
  const png32 = encodePng(32, 32, rgba32);

  const icoBuffer = encodeIco([
    { size: 32, data: encodeIcoBmpFrame(32, 32, rgba32) },
    { size: 48, data: encodeIcoBmpFrame(48, 48, rgba48) },
    { size: 256, data: png256 },
  ]);

  if (!hasValidFile(iconPngPath)) fs.writeFileSync(iconPngPath, png256);
  if (!hasValidFile(trayPngPath)) fs.writeFileSync(trayPngPath, png32);
  if (!hasValidFile(iconIcoPath)) fs.writeFileSync(iconIcoPath, icoBuffer);

  console.log('Generated GlassShark Windows icon assets in build/ (icon.ico, icon.png, tray-icon.png).');
}

if (require.main === module) {
  ensureIcons();
}

module.exports = { ensureIcons };
