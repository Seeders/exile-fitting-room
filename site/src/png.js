// Minimal PNG encoder (RGBA8, Sub filter) using the platform's CompressionStream (browsers + Node 18+).
// Not canvas: canvas premultiplies alpha and would wipe colour under transparent texels.
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflate(data) {
  const cs = new CompressionStream('deflate');
  const stream = new Blob([data]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function encodePng(rgba, w, h) {
  const row = w * 4 + 1;
  const raw = new Uint8Array(row * h);
  for (let y = 0; y < h; y++) {
    const s = y * w * 4, d = y * row;
    raw[d] = 1;  // Sub
    for (let i = 0; i < 4 && i < w * 4; i++) raw[d + 1 + i] = rgba[s + i];
    for (let i = 4; i < w * 4; i++) raw[d + 1 + i] = (rgba[s + i] - rgba[s + i - 4]) & 0xff;
  }
  const idat = await deflate(raw);
  const chunks = [['IHDR', (() => {
    const b = new Uint8Array(13), v = new DataView(b.buffer);
    v.setUint32(0, w); v.setUint32(4, h); b[8] = 8; b[9] = 6;  // 8-bit RGBA
    return b;
  })()], ['IDAT', idat], ['IEND', new Uint8Array(0)]];
  const size = 8 + chunks.reduce((a, [, d]) => a + 12 + d.length, 0);
  const out = new Uint8Array(size), dv = new DataView(out.buffer);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let o = 8;
  for (const [type, d] of chunks) {
    dv.setUint32(o, d.length);
    for (let i = 0; i < 4; i++) out[o + 4 + i] = type.charCodeAt(i);
    out.set(d, o + 8);
    dv.setUint32(o + 8 + d.length, crc32(out, o + 4, o + 8 + d.length));
    o += 12 + d.length;
  }
  return out;
}
