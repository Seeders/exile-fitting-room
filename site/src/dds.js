// DDS -> RGBA8 decoding in plain JS (BC1, BC3, BC4, BC5, BC7, and uncompressed 32-bit).
// sRGB variants decode to the same bytes as their UNORM twins (no colour-space conversion), as Pillow does.
// decodeDds(bytes, maxSize) picks the first mip level whose larger side is <= maxSize.

const W2 = [0, 21, 43, 64];
const W3 = [0, 9, 18, 27, 37, 46, 55, 64];
const W4 = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];
const WEIGHTS = { 2: W2, 3: W3, 4: W4 };

// BC7 partition sets (DirectX spec). Two subsets as 16-bit masks (bit i set = pixel i in subset 1).
const P2 = [0xcccc, 0x8888, 0xeeee, 0xecc8, 0xc880, 0xfeec, 0xfec8, 0xec80, 0xc800, 0xffec, 0xfe80, 0xe800, 0xffe8, 0xff00,
  0xfff0, 0xf000, 0xf710, 0x008e, 0x7100, 0x08ce, 0x008c, 0x7310, 0x3100, 0x8cce, 0x088c, 0x3110, 0x6666, 0x366c, 0x17e8,
  0x0ff0, 0x718e, 0x399c, 0xaaaa, 0xf0f0, 0x5a5a, 0x33cc, 0x3c3c, 0x55aa, 0x9696, 0xa55a, 0x73ce, 0x13c8, 0x324c, 0x3bdc,
  0x6996, 0xc33c, 0x9966, 0x0660, 0x0272, 0x04e4, 0x4e40, 0x2720, 0xc936, 0x936c, 0x39c6, 0x639c, 0x9336, 0x9cc6, 0x817e,
  0xe718, 0xccf0, 0x0fcc, 0x7744, 0xee22];
const P3 = [
  '0011001102212222', '0001001122112221', '0000200122112211', '0222002200110111', '0000000011221122', '0011001100220022',
  '0022002211111111', '0011001122112211', '0000000011112222', '0000111111112222', '0000111122222222', '0012001200120012',
  '0112011201120112', '0122012201220122', '0011011211221222', '0011200122002220', '0001001101121122', '0111001120012200',
  '0000112211221122', '0022002200221111', '0111011102220222', '0001000122212221', '0000001101220122', '0000110022102210',
  '0122012200110000', '0012001211222222', '0110122112210110', '0000011012211221', '0022110211020022', '0110011020022222',
  '0011012201220011', '0000200022112221', '0000000211221222', '0222002200120011', '0011001200220222', '0120012001200120',
  '0000111122220000', '0120120120120120', '0120201212010120', '0011220011220011', '0011112222000011', '0101010122222222',
  '0000000021212121', '0022112200221122', '0022001100220011', '0220122102201221', '0101222222220101', '0000212121212121',
  '0101010101012222', '0222011102220111', '0002111200021112', '0000211221122112', '0222011101110222', '0002111211120002',
  '0110011001102222', '0000000021122112', '0110011022222222', '0022001100110022', '0022112211220022', '0000000000002112',
  '0002000100020001', '0222122202221222', '0101222222222222', '0111201122012220'].map(s => [...s].map(Number));
const A2 = [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2,
  15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2, 2, 15, 15, 15, 15, 15, 2, 2, 15];
const A3a = [3, 3, 15, 15, 8, 3, 15, 15, 8, 8, 6, 6, 6, 5, 3, 3, 3, 3, 8, 15, 3, 3, 6, 10, 5, 8, 8, 6, 8, 5, 15, 15,
  8, 15, 3, 5, 6, 10, 8, 15, 15, 3, 15, 5, 15, 15, 15, 15, 3, 15, 5, 5, 5, 8, 5, 10, 5, 10, 8, 13, 15, 12, 3, 3];
const A3b = [15, 8, 8, 3, 15, 15, 3, 8, 15, 15, 15, 15, 15, 15, 15, 8, 15, 8, 15, 3, 15, 8, 15, 8, 3, 15, 6, 10, 15, 15, 10, 8,
  15, 3, 15, 10, 10, 8, 9, 10, 6, 15, 8, 15, 3, 6, 6, 8, 15, 3, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 3, 15, 15, 8];

// mode: [subsets, partition bits, rotation bits, index-select bits, colour bits, alpha bits, endpoint pbits, shared pbits, index bits, index2 bits]
const MODES = [
  [3, 4, 0, 0, 4, 0, 1, 0, 3, 0], [2, 6, 0, 0, 6, 0, 0, 1, 3, 0], [3, 6, 0, 0, 5, 0, 0, 0, 2, 0], [2, 6, 0, 0, 7, 0, 1, 0, 2, 0],
  [1, 0, 2, 1, 5, 6, 0, 0, 2, 3], [1, 0, 2, 0, 7, 8, 0, 0, 2, 2], [1, 0, 0, 0, 7, 7, 1, 0, 4, 0], [2, 6, 0, 0, 5, 5, 1, 0, 2, 0]];

function bc7Block(src, so, out, stride, x0, y0, w, h) {
  // 128-bit little-endian bit reader over src[so..so+16)
  let pos = 0;
  const bits = (n) => {
    let v = 0;
    for (let i = 0; i < n; i++, pos++) v |= ((src[so + (pos >> 3)] >> (pos & 7)) & 1) << i;
    return v;
  };
  let mode = 0;
  while (mode < 8 && !bits(1)) mode++;
  const px = new Uint8Array(64);
  if (mode === 8) {  // reserved: transparent black
    writeBlock(px, out, stride, x0, y0, w, h);
    return;
  }
  const [ns, pb, rb, isb, cb, ab, epb, spb, ib, ib2] = MODES[mode];
  const part = bits(pb), rot = bits(rb), isel = bits(isb);
  const ne = ns * 2;
  const ep = [];  // ep[e] = [r,g,b,a]
  for (let e = 0; e < ne; e++) ep.push([0, 0, 0, 255]);
  for (let c = 0; c < 3; c++) for (let e = 0; e < ne; e++) ep[e][c] = bits(cb);
  if (ab) for (let e = 0; e < ne; e++) ep[e][3] = bits(ab);
  let cbits = cb, abits = ab;
  if (epb) {
    for (let e = 0; e < ne; e++) {
      const p = bits(1);
      for (let c = 0; c < 3; c++) ep[e][c] = (ep[e][c] << 1) | p;
      if (ab) ep[e][3] = (ep[e][3] << 1) | p;
    }
    cbits++; if (ab) abits++;
  } else if (spb) {
    for (let s = 0; s < ns; s++) {
      const p = bits(1);
      for (const e of [2 * s, 2 * s + 1]) for (let c = 0; c < 3; c++) ep[e][c] = (ep[e][c] << 1) | p;
    }
    cbits++;
  }
  for (const e of ep) {
    for (let c = 0; c < 3; c++) e[c] = (e[c] << (8 - cbits)) | (e[c] >> (2 * cbits - 8));
    if (ab) e[3] = (e[3] << (8 - abits)) | (e[3] >> (2 * abits - 8));
  }
  const subset = (i) => ns === 1 ? 0 : ns === 2 ? ((P2[part] >> i) & 1) : P3[part][i];
  const anchor = (i) => i === 0 || (ns === 2 && i === A2[part]) || (ns === 3 && (i === A3a[part] || i === A3b[part]));
  const idx1 = new Uint8Array(16), idx2 = new Uint8Array(16);
  for (let i = 0; i < 16; i++) idx1[i] = bits(anchor(i) ? ib - 1 : ib);
  if (ib2) for (let i = 0; i < 16; i++) idx2[i] = bits(i === 0 ? ib2 - 1 : ib2);
  for (let i = 0; i < 16; i++) {
    const s = subset(i), e0 = ep[2 * s], e1 = ep[2 * s + 1];
    let ci = idx1[i], ai = idx1[i], cw = WEIGHTS[ib], aw = WEIGHTS[ib];
    if (ib2) {
      if (isel) { ci = idx2[i]; cw = WEIGHTS[ib2]; } else { ai = idx2[i]; aw = WEIGHTS[ib2]; }
    }
    const o = i * 4;
    for (let c = 0; c < 3; c++) px[o + c] = ((64 - cw[ci]) * e0[c] + cw[ci] * e1[c] + 32) >> 6;
    px[o + 3] = ((64 - aw[ai]) * e0[3] + aw[ai] * e1[3] + 32) >> 6;
    if (rot) { const t = px[o + 3]; px[o + 3] = px[o + rot - 1]; px[o + rot - 1] = t; }
  }
  writeBlock(px, out, stride, x0, y0, w, h);
}

function writeBlock(px, out, stride, x0, y0, w, h) {
  for (let y = 0; y < 4 && y0 + y < h; y++) {
    for (let x = 0; x < 4 && x0 + x < w; x++) {
      const d = ((y0 + y) * stride + x0 + x) * 4, s = (y * 4 + x) * 4;
      out[d] = px[s]; out[d + 1] = px[s + 1]; out[d + 2] = px[s + 2]; out[d + 3] = px[s + 3];
    }
  }
}

function bc1Colors(src, so, fourAlways) {
  const c0 = src[so] | src[so + 1] << 8, c1 = src[so + 2] | src[so + 3] << 8;
  const rgb = (c) => [((c >> 11) & 31) * 255 / 31 + 0.5 | 0, ((c >> 5) & 63) * 255 / 63 + 0.5 | 0, (c & 31) * 255 / 31 + 0.5 | 0];
  const a = rgb(c0), b = rgb(c1);
  const pal = [[...a, 255], [...b, 255]];
  if (c0 > c1 || fourAlways) {
    pal.push([0, 1, 2].map(i => (2 * a[i] + b[i]) / 3 | 0).concat(255));
    pal.push([0, 1, 2].map(i => (a[i] + 2 * b[i]) / 3 | 0).concat(255));
  } else {
    pal.push([0, 1, 2].map(i => (a[i] + b[i]) / 2 | 0).concat(255));
    pal.push([0, 0, 0, 0]);
  }
  return pal;
}

function bc4Values(src, so, signed) {
  let a0 = src[so], a1 = src[so + 1];
  if (signed) { a0 = ((a0 << 24 >> 24) + 128); a1 = ((a1 << 24 >> 24) + 128); }
  const v = [a0, a1];
  if (a0 > a1) for (let i = 1; i < 7; i++) v.push(((7 - i) * a0 + i * a1) / 7 | 0);
  else { for (let i = 1; i < 5; i++) v.push(((5 - i) * a0 + i * a1) / 5 | 0); v.push(0, 255); }
  // 48 bits of 3-bit indices
  const lo = src[so + 2] | src[so + 3] << 8 | src[so + 4] << 16, hi = src[so + 5] | src[so + 6] << 8 | src[so + 7] << 16;
  const idx = new Uint8Array(16);
  for (let i = 0; i < 8; i++) { idx[i] = (lo >> (3 * i)) & 7; idx[i + 8] = (hi >> (3 * i)) & 7; }
  return [v, idx];
}

const FMT = {  // dxgi -> [kind, block bytes]
  71: 'bc1', 72: 'bc1', 70: 'bc1', 77: 'bc3', 78: 'bc3', 76: 'bc3', 80: 'bc4', 79: 'bc4', 81: 'bc4s', 83: 'bc5', 82: 'bc5', 84: 'bc5s',
  98: 'bc7', 99: 'bc7', 97: 'bc7', 28: 'rgba', 29: 'rgba', 27: 'rgba', 87: 'bgra', 91: 'bgra', 88: 'bgrx', 93: 'bgrx' };
const BLOCK = { bc1: 8, bc3: 16, bc4: 8, bc4s: 8, bc5: 16, bc5s: 16, bc7: 16 };

/** -> { width, height, data: Uint8Array RGBA } or null for unsupported formats. */
export function decodeDds(buf, maxSize = 4096) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x20534444) return null;  // 'DDS '
  let h = dv.getUint32(12, true), w = dv.getUint32(16, true);
  const mips = Math.max(1, dv.getUint32(28, true));
  const fourcc = String.fromCharCode(buf[84], buf[85], buf[86], buf[87]);
  let kind = null, o = 128;
  if (fourcc === 'DX10') { kind = FMT[dv.getUint32(128, true)]; o = 148; }
  else if (fourcc === 'DXT1') kind = 'bc1';
  else if (fourcc === 'DXT5' || fourcc === 'DXT4') kind = 'bc3';
  else if (fourcc === 'ATI1' || fourcc === 'BC4U') kind = 'bc4';
  else if (fourcc === 'ATI2' || fourcc === 'BC5U') kind = 'bc5';
  else if (dv.getUint32(80, true) & 0x40 && dv.getUint32(88, true) === 32) {  // uncompressed RGB(A) with masks
    const rm = dv.getUint32(92, true);
    kind = rm === 0xff ? (dv.getUint32(104, true) ? 'rgba' : 'rgbx') : (dv.getUint32(104, true) ? 'bgra' : 'bgrx');
  }
  if (!kind) return null;
  const bb = BLOCK[kind];
  const levelSize = (lw, lh) => bb ? Math.max(1, (lw + 3) >> 2) * Math.max(1, (lh + 3) >> 2) * bb : lw * lh * 4;
  for (let m = 0; m < mips - 1 && Math.max(w, h) > maxSize; m++) {
    o += levelSize(w, h);
    w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
  }
  if (o + levelSize(w, h) > buf.length) return null;
  const out = new Uint8Array(w * h * 4);
  if (!bb) {
    for (let i = 0; i < w * h; i++) {
      const s = o + i * 4, d = i * 4;
      if (kind[0] === 'b') { out[d] = buf[s + 2]; out[d + 1] = buf[s + 1]; out[d + 2] = buf[s]; }
      else { out[d] = buf[s]; out[d + 1] = buf[s + 1]; out[d + 2] = buf[s + 2]; }
      out[d + 3] = kind.endsWith('x') ? 255 : buf[s + 3];
    }
    return { width: w, height: h, data: out };
  }
  const px = new Uint8Array(64);
  const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++, o += bb) {
      if (kind === 'bc7') { bc7Block(buf, o, out, w, bx * 4, by * 4, w, h); continue; }
      if (kind === 'bc1' || kind === 'bc3') {
        const co = kind === 'bc3' ? o + 8 : o;
        const pal = bc1Colors(buf, co, kind === 'bc3');
        const bits = dv.getUint32(co + 4, true);
        for (let i = 0; i < 16; i++) px.set(pal[(bits >>> (2 * i)) & 3], i * 4);
        if (kind === 'bc3') { const [v, idx] = bc4Values(buf, o, false); for (let i = 0; i < 16; i++) px[i * 4 + 3] = v[idx[i]]; }
      } else if (kind.startsWith('bc4')) {
        const [v, idx] = bc4Values(buf, o, kind === 'bc4s');
        for (let i = 0; i < 16; i++) { const g = v[idx[i]]; px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = g; px[i * 4 + 3] = 255; }
      } else {  // bc5: red + green, blue 0
        const s = kind === 'bc5s';
        const [rv, ri] = bc4Values(buf, o, s), [gv, gi] = bc4Values(buf, o + 8, s);
        for (let i = 0; i < 16; i++) { px[i * 4] = rv[ri[i]]; px[i * 4 + 1] = gv[gi[i]]; px[i * 4 + 2] = 0; px[i * 4 + 3] = 255; }
      }
      writeBlock(px, out, w, bx * 4, by * 4, w, h);
    }
  }
  return { width: w, height: h, data: out };
}
