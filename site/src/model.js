// PoE2 skinned meshes (.sm/.smd), skeletons (.ast), materials and clips -> glTF binary (port of tools/poe_model.py).
// Formats: see docs/FORMATS.md. Every function takes a GameFS (fs.readFile / fs.readText).
import * as Ooz from 'ooz-wasm';
import { decodeDds } from './dds.js';
import { encodePng } from './png.js';


// ------------------------------------------------------------------ small math (column-major 4x4)
function mul(a, b) {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}
function invert(m) {
  const inv = new Float64Array(16);
  inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
  inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
  inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
  inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
  inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
  inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
  inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
  inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
  inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
  inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
  inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
  inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
  inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
  inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
  inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
  inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
  const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
  for (let i = 0; i < 16; i++) inv[i] /= det;
  return inv;
}

/** AST bone matrix (16 floats = column-major M) -> glTF T, R(xyzw), S. */
function matToTrs(m) {
  const t = [m[12], m[13], m[14]];
  const col = (j) => [m[j * 4], m[j * 4 + 1], m[j * 4 + 2]];
  const s = [0, 1, 2].map(j => Math.hypot(...col(j)));
  const r = [0, 1, 2].map(j => col(j).map(v => v / (s[j] || 1)));  // r[col][row]
  const det = r[0][0] * (r[1][1] * r[2][2] - r[2][1] * r[1][2]) - r[1][0] * (r[0][1] * r[2][2] - r[2][1] * r[0][2]) + r[2][0] * (r[0][1] * r[1][2] - r[1][1] * r[0][2]);
  if (det < 0) { s[0] = -s[0]; r[0] = r[0].map(v => -v); }
  const R = (i, j) => r[j][i];  // row i, col j
  const tr = R(0, 0) + R(1, 1) + R(2, 2);
  let q;
  if (tr > 0) { const S = Math.sqrt(tr + 1) * 2; q = [(R(2, 1) - R(1, 2)) / S, (R(0, 2) - R(2, 0)) / S, (R(1, 0) - R(0, 1)) / S, 0.25 * S]; }
  else if (R(0, 0) > R(1, 1) && R(0, 0) > R(2, 2)) { const S = Math.sqrt(1 + R(0, 0) - R(1, 1) - R(2, 2)) * 2; q = [0.25 * S, (R(0, 1) + R(1, 0)) / S, (R(0, 2) + R(2, 0)) / S, (R(2, 1) - R(1, 2)) / S]; }
  else if (R(1, 1) > R(2, 2)) { const S = Math.sqrt(1 + R(1, 1) - R(0, 0) - R(2, 2)) * 2; q = [(R(0, 1) + R(1, 0)) / S, 0.25 * S, (R(1, 2) + R(2, 1)) / S, (R(0, 2) - R(2, 0)) / S]; }
  else { const S = Math.sqrt(1 + R(2, 2) - R(0, 0) - R(1, 1)) * 2; q = [(R(0, 2) + R(2, 0)) / S, (R(1, 2) + R(2, 1)) / S, 0.25 * S, (R(1, 0) - R(0, 1)) / S]; }
  const n = Math.hypot(...q);
  return [t, q.map(v => v / n), s];
}

// ------------------------------------------------------------------ readers
export function readSm(text) {
  const smd = /SkinnedMeshData\s+"([^"]+)"/.exec(text)[1];
  const mats = [...text.matchAll(/"([^"]+\.mat)"\s+(\d+)/g)].map(m => [m[1], Number(m[2])]);
  return { smd, mats };
}

function f16(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}

/**
 * Older .smd (version byte < 3, PoE1-era art such as many wings and capes): u8 version, u32 tris, u32 verts,
 * u8, u16 shapes, u32 name bytes, bbox f32x6, shapes (u32 name bytes, u32 first tri), the UTF-16 names
 * back to back, indices, then 32-byte vertices laid out as in the newer format.
 */
function readOldSmd(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const tri = dv.getUint32(1, true), nv = dv.getUint32(5, true), ns = dv.getUint16(10, true), nameBytes = dv.getUint32(12, true);
  const start = d[0] >= 2 ? 0x2c : 0x28;  // version 2 has one more u32 first
  let o = start;
  const recs = [];
  for (let i = 0; i < ns; i++, o += 8) recs.push([dv.getUint32(o, true), dv.getUint32(o + 4, true)]);
  const names = recs.map(([n]) => { let t = ''; for (let k = 0; k < n; k += 2) t += String.fromCharCode(dv.getUint16(o + k, true)); o += n; return t; });
  if (o !== start + ns * 8 + nameBytes) throw new Error('unexpected old smd layout');
  const shapes = recs.map(([, first], i) => [first * 3, ((recs[i + 1]?.[1] ?? tri) - first) * 3]);
  const idx = new Uint32Array(tri * 3);
  if (nv > 0xffff) { for (let i = 0; i < idx.length; i++) idx[i] = dv.getUint32(o + 4 * i, true); o += 4 * idx.length; }
  else { for (let i = 0; i < idx.length; i++) idx[i] = dv.getUint16(o + 2 * i, true); o += 2 * idx.length; }
  if (o + nv * 32 > d.length) throw new Error('unexpected old smd layout');
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), uv = new Float32Array(nv * 2);
  const joints = new Uint8Array(nv * 4), wts = new Float32Array(nv * 4);
  for (let i = 0; i < nv; i++) {
    const b = o + i * 32;
    for (let k = 0; k < 3; k++) pos[i * 3 + k] = dv.getFloat32(b + 4 * k, true);
    const nx = dv.getInt8(b + 12) / 127, ny = dv.getInt8(b + 13) / 127, nz = dv.getInt8(b + 14) / 127;
    const nl = Math.max(Math.hypot(nx, ny, nz), 1e-6);
    nrm[i * 3] = nx / nl; nrm[i * 3 + 1] = ny / nl; nrm[i * 3 + 2] = nz / nl;
    uv[i * 2] = f16(dv.getUint16(b + 20, true)); uv[i * 2 + 1] = f16(dv.getUint16(b + 22, true));
    let sum = 0;
    for (let k = 0; k < 4; k++) { joints[i * 4 + k] = d[b + 24 + k]; sum += d[b + 28 + k]; }
    for (let k = 0; k < 4; k++) wts[i * 4 + k] = d[b + 28 + k] / Math.max(sum, 1);
  }
  return { shapes, idx, pos, nrm, uv, joints, wts, names };
}

export function readSmd(d, header) {
  if (d[0] < 3 && String.fromCharCode(...d.subarray(0x20, 0x24)) !== 'DOLm') return readOldSmd(d);
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const shapeCount = dv.getUint16(2, true);
  if (String.fromCharCode(...d.subarray(0x20, 0x24)) !== 'DOLm') throw new Error('unexpected smd layout');
  let o = 0x24 + 3;
  const nShapes = dv.getUint16(o, true); o += 2;
  if (nShapes !== shapeCount) throw new Error('smd shape count mismatch');
  const vfmt = dv.getUint32(o, true); o += 4;
  // one (tri, vert) count pair per LOD (byte 0x26), then LOD 0's shapes, indices and vertices
  const tri = dv.getUint32(o, true), nv = dv.getUint32(o + 4, true); o += 8 * Math.max(1, d[0x26]);
  const shapes = [];
  for (let i = 0; i < nShapes; i++) shapes.push([dv.getUint32(o + 8 * i, true), dv.getUint32(o + 8 * i + 4, true)]);
  o += 8 * nShapes;
  const nIdx = tri * 3, idx = new Uint32Array(nIdx);
  if (nv > 0xffff) { for (let i = 0; i < nIdx; i++) idx[i] = dv.getUint32(o + 4 * i, true); o += 4 * nIdx; }
  else { for (let i = 0; i < nIdx; i++) idx[i] = dv.getUint16(o + 2 * i, true); o += 2 * nIdx; }
  if (vfmt & ~0x27f) throw new Error(`unknown vertex format bits 0x${vfmt.toString(16)}`);
  const stride = 32 + (vfmt & 1 ? 4 : 0) + (vfmt & 2 ? 4 : 0) + (vfmt & 0x40 ? 4 : 0);  // 0x40: 4 more bytes
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), uv = new Float32Array(nv * 2);
  const joints = new Uint8Array(nv * 4), wts = new Float32Array(nv * 4);
  for (let i = 0; i < nv; i++) {
    const b = o + i * stride;
    for (let k = 0; k < 3; k++) {
      const p = dv.getFloat32(b + 4 * k, true);
      if (!Number.isFinite(p) || Math.abs(p) > 1e5) throw new Error(`bad vertex layout (format 0x${vfmt.toString(16)})`);
      pos[i * 3 + k] = p;
    }
    let nx = dv.getInt8(b + 12) / 127, ny = dv.getInt8(b + 13) / 127, nz = dv.getInt8(b + 14) / 127;
    const nl = Math.max(Math.hypot(nx, ny, nz), 1e-6);
    nrm[i * 3] = nx / nl; nrm[i * 3 + 1] = ny / nl; nrm[i * 3 + 2] = nz / nl;
    uv[i * 2] = f16(dv.getUint16(b + 20, true)); uv[i * 2 + 1] = f16(dv.getUint16(b + 22, true));
    let sum = 0;
    for (let k = 0; k < 4; k++) { joints[i * 4 + k] = d[b + 24 + k]; sum += d[b + 28 + k]; }
    for (let k = 0; k < 4; k++) wts[i * 4 + k] = d[b + 28 + k] / Math.max(sum, 1);
  }
  return { shapes, idx, pos, nrm, uv, joints, wts, names: shapeNames(header, shapes) };
}

function shapeNames(h, shapes) {
  if (!h) return shapes.map((_, i) => `shape${i}`);
  const dv = new DataView(h.buffer, h.byteOffset, h.byteLength);
  const names = [];
  let cur = 0;
  shapes.forEach(([off, cnt], i) => {
    let k = -1;
    for (let j = cur; j + 8 <= h.length; j++) if (dv.getUint32(j, true) === off && dv.getUint32(j + 4, true) === cnt) { k = j; break; }
    if (k < 0) { names.push(`shape${i}`); return; }
    const ln = dv.getUint32(k + 8, true);
    if (ln > 200) { names.push(`shape${i}`); return; }
    names.push(String.fromCharCode(...h.subarray(k + 16, k + 16 + ln)));
    cur = k + 16 + ln;
  });
  return names;
}

export function readAstBones(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const nb = d[1];
  let o = 8;
  const bones = [];
  for (let i = 0; i < nb; i++) {
    const sib = d[o], child = d[o + 1];
    const m = new Float64Array(16);
    for (let k = 0; k < 16; k++) m[k] = dv.getFloat32(o + 2 + 4 * k, true);
    o += 66;
    let name;
    if (d[0] < 9) {  // old (v6) skeletons: u8 name length (v9+: u16), names like 'skinned_idle_X|root_jntBnd'
      const ln = d[o];
      name = String.fromCharCode(...d.subarray(o + 1, o + 1 + ln)).split('|').at(-1);
      o += 1 + ln;
    } else {
      const ln = dv.getUint16(o, true);
      name = String.fromCharCode(...d.subarray(o + 2, o + 2 + ln));
      o += 2 + ln;
    }
    bones.push({ name, sib, child, m, parent: -1 });
  }
  bones.forEach((b, i) => { for (let c = b.child; c !== 255; c = bones[c].sib) bones[c].parent = i; });
  return { bones, end: o };
}

/** In-memory bundle (e.g. the clip data embedded in an .ast) -> decompressed bytes. */
export function decompressBundle(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const size = dv.getInt32(0, true), count = dv.getInt32(36, true), gran = dv.getInt32(40, true);
  const out = new Uint8Array(size);
  let o = 60 + count * 4;
  for (let i = 0; i < count; i++) {
    const cs = dv.getInt32(60 + i * 4, true), raw = i === count - 1 ? size - i * gran : gran;
    out.set(Ooz.decompressUnsafe(b.subarray(o, o + cs), raw), i * gran);
    o += cs;
  }
  return out;
}

// ------------------------------------------------------------------ materials + textures
export function materialTextures(text) {
  const out = {};
  let j;
  try { j = JSON.parse(text); } catch { return out; }
  const gis = j.graphinstances || [];
  const graphs = gis.map(g => g.parent || '').join(' ').toLowerCase();
  out.alpha = graphs.includes('opaque') ? 'OPAQUE' : (graphs.includes('alphatest') || graphs.includes('forcealpha')) ? 'MASK' : null;
  out.shader = String(j.shadertype || '').toLowerCase();  // e.g. flowingwater
  out.fur = graphs.includes('fur');
  out.cutout_water = graphs.includes('watercutout');  // masks water out (inside boats): draw nothing
  out.water = !out.cutout_water && /water|ocean/.test(out.shader + ' ' + graphs);
  for (const gi of gis) for (const cp of gi.custom_parameters || []) {
    if (cp.name === 'Hair Colour' && cp.parameters?.length && Array.isArray(cp.parameters[0].value)) out.hair_colour = cp.parameters[0].value.slice(0, 3);
  }
  for (const gi of gis) for (const cp of gi.custom_parameters || []) for (const prm of cp.parameters || []) {
    if (!prm.path) continue;
    if (cp.name === 'Hair Mask') out.hair_mask = prm.path;
    else if ((cp.name.startsWith('Albedo') || cp.name === 'base_color_texture') && !out.albedo) out.albedo = prm.path;
    else if (cp.name.startsWith('NormalGloss') && !out.normal) out.normal = prm.path;
  }
  if (!out.albedo) out.albedo = (j.textures || []).map(t => t.filename || '').find(f => /(colou?r|albedo|diffuse)/i.test(f));  // first colour-looking texture
  return out;
}

export class ModelKit {
  constructor(fs, { maxTexture = 2048 } = {}) {
    this.fs = fs;
    this.maxTexture = maxTexture;  // biggest mip used
    this.textures = new Map();   // albedo|mask -> Promise<{ png, mode }>
    this.matInfo = new Map();
  }

  async matTextures(path) {
    const k = path.toLowerCase();
    if (!this.matInfo.has(k)) this.matInfo.set(k, this.fs.readText(path).then(t => t ? materialTextures(t) : {}));
    return this.matInfo.get(k);
  }

  async rgba(path) {
    const b = await this.fs.readFile(path);
    return b ? decodeDds(b, this.maxTexture) : null;
  }

  /** Albedo (+ hair mask as alpha) -> { png, mode } where mode guesses MASK/OPAQUE from the alpha. */
  texture(albedo, mask) {
    const key = `${albedo}|${mask || ''}`.toLowerCase();
    if (!this.textures.has(key)) {
      this.textures.set(key, (async () => {
        const img = await this.rgba(albedo);
        if (!img) return null;
        const { width: w, height: h, data } = img;
        if (mask) {
          const m = await this.rgba(mask);
          if (m) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const mx = Math.min(m.width - 1, (x * m.width / w) | 0), my = Math.min(m.height - 1, (y * m.height / h) | 0);
            data[(y * w + x) * 4 + 3] = m.data[(my * m.width + mx) * 4 + 1];
          }
        }
        let holes = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] < 128) holes++;
        holes /= w * h;
        return { rgba: data, w, h, mode: holes > 0.01 && holes < 0.8 ? 'MASK' : 'OPAQUE', enc: new Map() };
      })());
    }
    return this.textures.get(key);
  }

  async readSkinned(smPath, rig = null) {
    const sm = readSm(await this.fs.readText(smPath));
    const [smdBytes, header] = await Promise.all([this.fs.readFile(sm.smd), this.fs.readFile(sm.smd + '.header')]);
    if (!smdBytes) throw new Error(`missing ${sm.smd}`);
    const mesh = readSmd(smdBytes, header);
    return { ...sm, mesh: this.adapt ? await this.adapt(smPath, mesh, rig) : mesh };
  }

  async bones(astPath) {
    const d = await this.fs.readFile(astPath);
    if (!d) throw new Error(`missing ${astPath}`);
    return readAstBones(d).bones;
  }

  /** Clip table + decompressed key data of an .ast (port of tools/ast_anims.mjs + read_clips). */
  async clips(astPath) {
    const d = await this.fs.readFile(astPath);
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const nb = d[1], nAnim = dv.getUint16(3, true);
    let o = 8;
    for (let i = 0; i < nb; i++) { o += 66; o += 2 + dv.getUint16(o, true); }
    const table = [];
    const str = (a, b) => String.fromCharCode(...d.subarray(a, b));
    for (let i = 0; i < nAnim; i++) {
      const fps = d[o + 2], nl = d[o + 5], pl = d[o + 6];
      const off = dv.getUint32(o + 7, true), size = dv.getUint32(o + 11, true); o += 15;
      const name = str(o, o + nl); o += nl;
      const parent = str(o, o + pl); o += pl;
      table.push({ name, parent: parent || null, fps, off, size });
    }
    const data = decompressBundle(d.subarray(o));
    const ddv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const KEY_FLOATS = [4, 5, 4, 4, 5, 4];
    return table.map(c => {
      let p = c.off;
      const end = c.off + c.size, tracks = [];
      while (p < end) {
        const flag = data[p];
        const h = []; for (let k = 0; k < 8; k++) h.push(ddv.getUint32(p + 1 + 4 * k, true));
        p += 33;
        const keys = [];
        for (let kind = 0; kind < 6; kind++) {
          const n = h[1 + kind], nf = KEY_FLOATS[kind];
          if (!n) { keys.push(null); continue; }
          const rows = [];
          for (let r = 0; r < n; r++) { const row = []; for (let f = 0; f < nf; f++) row.push(ddv.getFloat32(p + 4 * (r * nf + f), true)); rows.push(row); }
          keys.push(rows);
          p += n * nf * 4;
        }
        tracks.push({ flag, bone: h[0], scale: keys[0], rot: keys[1], pos: keys[2] });
      }
      if (p !== end) throw new Error(`${c.name}: parsed to ${p}, expected ${end}`);
      return { name: c.name, parent: c.parent, fps: c.fps, tracks };
    });
  }

  /**
   * GLB: skeleton from astPath, skinned meshes from smPaths, optional clips from animAsts.
   * convertRoot=false keeps PoE space (for parts parented to a bone of another rig).
   * -> { glb: Uint8Array, bones: [names], meshes: [{ sm, shapes }], clips }
   */
  async exportGlb(astPath, smPaths = [], { convertRoot = true, splitShapes = false, animations = [], name } = {}) {
    const bones = await this.bones(astPath);
    const g = new Glb();
    const { node0, skin } = g.addSkeleton(bones);
    const meshNodes = [], stats = [];
    for (const sm of smPaths) {
      const { nodes, stat } = await this.addSkinnedMesh(g, sm, { skin, rig: astPath }, splitShapes);
      meshNodes.push(...nodes); stats.push(stat);
    }
    const root = { name: name || (smPaths[0] ? smPaths[0].split('/').pop().replace(/\.sm$/i, '') : 'rig'), children: [node0, ...meshNodes] };
    if (convertRoot) Object.assign(root, WORLD_ROOT);
    g.g.nodes.push(root);
    g.g.scenes[0].nodes = [g.g.nodes.length - 1];
    let nClips = 0;
    for (const a of animations) nClips += addClips(g, composeClips(await this.clips(a)), bones, node0);
    return { glb: g.write(), bones: bones.map(b => b.name), meshes: stats, clips: nClips };
  }

  async addSkinnedMesh(glb, smPath, skin, splitShapes) {
    const g = glb.g;
    const rig = skin.rig; skin = skin.skin;
    const { mats, mesh } = await this.readSkinned(smPath, rig);
    const attrs = {
      POSITION: glb.acc(mesh.pos, 'VEC3', 5126, 34962, 3, true),
      NORMAL: glb.acc(mesh.nrm, 'VEC3', 5126, 34962, 3),
      TEXCOORD_0: glb.acc(mesh.uv, 'VEC2', 5126, 34962, 2),
      JOINTS_0: glb.acc(mesh.joints, 'VEC4', 5121, 34962, 4),
      WEIGHTS_0: glb.acc(mesh.wts, 'VEC4', 5126, 34962, 4),
    };
    // materials own consecutive runs of shapes
    const shapeMat = [];
    for (const [m, n] of mats) for (let i = 0; i < n; i++) shapeMat.push(m);
    while (shapeMat.length < mesh.shapes.length) shapeMat.push(mats.length ? mats.at(-1)[0] : null);
    const skip = new Set();
    for (let i = 0; i < mesh.shapes.length; i++) if (shapeMat[i] && (await this.matTextures(shapeMat[i])).fur) skip.add(i);

    const prim = async (ids, matPath) => {
      let n = 0;
      for (const i of ids) n += mesh.shapes[i][1];
      const idx = new Uint32Array(n);
      let o = 0;
      for (const i of ids) { const [s, c] = mesh.shapes[i]; idx.set(mesh.idx.subarray(s, s + c), o); o += c; }
      const p = { attributes: attrs, indices: glb.acc(idx, 'SCALAR', 5125, 34963, 1) };
      if (matPath) p.material = await this.material(glb, matPath);
      return p;
    };
    const nodes = [];
    const base = smPath.split('/').pop().replace(/\.sm$/i, '');
    if (splitShapes) {
      for (let i = 0; i < mesh.names.length; i++) {
        if (mesh.shapes[i][1] === 0 || skip.has(i)) continue;
        g.meshes.push({ name: mesh.names[i], primitives: [await prim([i], shapeMat[i])] });
        g.nodes.push({ name: mesh.names[i], mesh: g.meshes.length - 1, skin });
        nodes.push(g.nodes.length - 1);
      }
    } else {
      const order = [];
      shapeMat.forEach((m, i) => {
        if (mesh.shapes[i][1] === 0 || skip.has(i)) return;
        if (order.length && order.at(-1)[0] === m) order.at(-1)[1].push(i); else order.push([m, [i]]);
      });
      const prims = [];
      for (const [m, ids] of order) prims.push(await prim(ids, m));
      g.meshes.push({ name: base, primitives: prims });
      g.nodes.push({ name: base, mesh: g.meshes.length - 1, skin });
      nodes.push(g.nodes.length - 1);
    }
    return { nodes, stat: { sm: smPath, verts: mesh.pos.length / 3, tris: mesh.idx.length / 3, shapes: mesh.names } };
  }

  async material(glb, matPath) {
    const key = matPath.toLowerCase();
    if (glb.mats.has(key)) return glb.mats.get(key);
    const tex = await this.matTextures(matPath);
    const mat = { name: matPath.split('/').pop(), doubleSided: true, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.8 } };
    if (tex.cutout_water) {
      mat.pbrMetallicRoughness.baseColorFactor = [0, 0, 0, 0]; mat.alphaMode = 'BLEND';
    } else if ((tex.water && !tex.albedo) || tex.shader.includes('water')) {
      const deep = tex.shader.includes('ocean');
      Object.assign(mat.pbrMetallicRoughness, { baseColorFactor: deep ? [0.04, 0.1, 0.12, 0.88] : [0.08, 0.13, 0.12, 0.8], roughnessFactor: 0.1 });
      mat.alphaMode = 'BLEND';
    } else if (tex.albedo) {
      const t = await this.texture(tex.albedo, tex.hair_mask);
      if (tex.hair_colour) mat.pbrMetallicRoughness.baseColorFactor = [...tex.hair_colour.map(c => Math.min(1, c * 1.5)), 1];
      if (t) {
        const mask = (tex.alpha || t.mode) === 'MASK';
        mat.pbrMetallicRoughness.baseColorTexture = { index: glb.image(await encodeImage(t, !mask)) };
        if (mask) { mat.alphaMode = 'MASK'; mat.alphaCutoff = 0.5; }
      }
    }
    glb.g.materials.push(mat);
    glb.mats.set(key, glb.g.materials.length - 1);
    return glb.mats.get(key);
  }
}

/** Texture -> { bytes, mime }. Opaque: alpha dropped (it holds metalness etc.; browsers premultiply it to black),
 * stored as JPEG where the platform can encode one (OffscreenCanvas in browsers), else PNG. */
async function encodeImage(t, opaque) {
  const key = opaque ? 'o' : 'a';
  if (!t.enc.has(key)) t.enc.set(key, (async () => {
    if (!opaque) return { bytes: await encodePng(t.rgba, t.w, t.h), mime: 'image/png' };
    const rgba = t.rgba.slice();
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    if (typeof OffscreenCanvas !== 'undefined') {
      const c = new OffscreenCanvas(t.w, t.h);
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer), t.w, t.h), 0, 0);
      return { bytes: new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.88 })).arrayBuffer()), mime: 'image/jpeg' };
    }
    return { bytes: await encodePng(rgba, t.w, t.h), mime: 'image/png' };
  })());
  return t.enc.get(key);
}

// PoE uses -Z as up (feet at z=0, head at z=-189), centimetres, left-handed:
// rotate to glTF Y-up, scale to metres and mirror source Y.
export const WORLD_ROOT = { rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], scale: [0.01, -0.01, 0.01] };

// ------------------------------------------------------------------ glb writer
export class Glb {
  constructor() {
    this.parts = []; this.len = 0; this.mats = new Map(); this.imgs = new Map();
    this.g = { asset: { version: '2.0', generator: 'PoE2Dummy' }, buffers: [], bufferViews: [], accessors: [], meshes: [], nodes: [],
      skins: [], materials: [], textures: [], images: [], samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
      scenes: [{ nodes: [] }], scene: 0 };
  }
  view(bytes, target) {
    const pad = (4 - this.len % 4) % 4;
    if (pad) { this.parts.push(new Uint8Array(pad)); this.len += pad; }
    const bv = { buffer: 0, byteOffset: this.len, byteLength: bytes.byteLength };
    if (target) bv.target = target;
    this.parts.push(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    this.len += bytes.byteLength;
    this.g.bufferViews.push(bv);
    return this.g.bufferViews.length - 1;
  }
  acc(arr, type, comp, target, width, minmax = false) {
    const a = { bufferView: this.view(arr, target), componentType: comp, count: arr.length / width, type };
    if (minmax) {
      const mn = Array(width).fill(Infinity), mx = Array(width).fill(-Infinity);
      for (let i = 0; i < arr.length; i++) { const k = i % width; if (arr[i] < mn[k]) mn[k] = arr[i]; if (arr[i] > mx[k]) mx[k] = arr[i]; }
      a.min = mn.map(Math.fround); a.max = mx.map(Math.fround);
    }
    this.g.accessors.push(a);
    return this.g.accessors.length - 1;
  }
  image({ bytes, mime }) {
    if (this.imgs.has(bytes)) return this.imgs.get(bytes);
    this.g.images.push({ bufferView: this.view(bytes), mimeType: mime });
    this.g.textures.push({ sampler: 0, source: this.g.images.length - 1 });
    this.imgs.set(bytes, this.g.textures.length - 1);
    return this.g.textures.length - 1;
  }
  addSkeleton(bones) {
    const g = this.g, node0 = g.nodes.length;
    for (const b of bones) {
      const [translation, rotation, scale] = matToTrs(b.m);
      g.nodes.push({ name: b.name, translation, rotation, scale });
    }
    const world = [];
    bones.forEach((b, i) => { world[i] = b.parent < 0 ? b.m : mul(world[b.parent], b.m); });
    bones.forEach((b, i) => {
      const ch = []; bones.forEach((c, j) => { if (c.parent === i) ch.push(node0 + j); });
      if (ch.length) g.nodes[node0 + i].children = ch;
    });
    const ibm = new Float32Array(bones.length * 16);
    world.forEach((w, i) => ibm.set(invert(w), i * 16));
    g.skins.push({ joints: bones.map((_, i) => node0 + i), inverseBindMatrices: this.acc(ibm, 'MAT4', 5126, undefined, 16), skeleton: node0 });
    return { node0, skin: g.skins.length - 1 };
  }
  write() {
    const pad = (4 - this.len % 4) % 4;
    if (pad) { this.parts.push(new Uint8Array(pad)); this.len += pad; }
    const g = this.g;
    g.buffers = [{ byteLength: this.len }];
    for (const k of Object.keys(g)) if (Array.isArray(g[k]) && !g[k].length) delete g[k];
    if (!g.images) delete g.samplers;
    let js = new TextEncoder().encode(JSON.stringify(g));
    const jpad = (4 - js.length % 4) % 4;
    if (jpad) { const t = new Uint8Array(js.length + jpad).fill(0x20); t.set(js); js = t; }
    const total = 12 + 8 + js.length + 8 + this.len;
    const out = new Uint8Array(total), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
    dv.setUint32(12, js.length, true); dv.setUint32(16, 0x4e4f534a, true); out.set(js, 20);
    let o = 20 + js.length;
    dv.setUint32(o, this.len, true); dv.setUint32(o + 4, 0x004e4942, true); o += 8;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

// ------------------------------------------------------------------ animations
function interp(keys, f) {  // keys: [[t, ...v]] sorted by t; clamps like np.interp
  if (f <= keys[0][0]) return keys[0].slice(1);
  const last = keys.at(-1);
  if (f >= last[0]) return last.slice(1);
  let lo = 0, hi = keys.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (keys[mid][0] <= f) lo = mid; else hi = mid; }
  const a = keys[lo], b = keys[hi], t = (f - a[0]) / (b[0] - a[0] || 1);
  return a.slice(1).map((v, i) => v + (b[i + 1] - v) * t);
}
const sample = (keys, frames) => keys.length === 1 ? frames.map(() => keys[0].slice(1)) : frames.map(f => interp(keys, f));
const qnorm = (q) => { const n = Math.hypot(...q) || 1; return q.map(v => v / n); };
const qmul = ([ax, ay, az, aw], [bx, by, bz, bw]) => [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];

/** Clips with a parent store per-bone deltas from it: bake them into full poses (see poe_model.compose_clips). */
export function composeClips(clips) {
  const by = new Map(clips.map(c => [c.name, c]));
  const done = new Map();
  const full = (c) => {
    if (done.has(c.name)) return done.get(c.name);
    const p0 = c.parent ? by.get(c.parent) : null;
    if (!p0) { done.set(c.name, c); return c; }
    const p = full(p0);
    const ptr = new Map(p.tracks.map(t => [t.bone, t]));
    const tracks = c.tracks.map(t => {
      const pt = ptr.get(t.bone);
      if (!pt) return t;
      const nt = { ...t };
      for (const k of ['scale', 'rot', 'pos']) {
        const a = pt[k], b = t[k];
        if (!a || !b) { nt[k] = b ?? a; continue; }
        const bEnd = b.at(-1)[0];
        const frames = [...new Set([...b.map(r => r[0]), ...a.map(r => r[0]).filter(x => x <= bEnd)])].sort((x, y) => x - y);
        const av = sample(a, frames), bv = sample(b, frames);
        nt[k] = frames.map((f, i) => {
          let v;
          if (k === 'rot') v = qmul(qnorm(av[i]), qnorm(bv[i]));
          else if (k === 'pos') v = av[i].map((x, j) => x + bv[i][j]);
          else v = av[i].map((x, j) => x * bv[i][j]);
          return [f, ...v];
        });
      }
      return nt;
    });
    const out = { ...c, tracks };
    done.set(c.name, out);
    return out;
  };
  const parents = new Set(clips.filter(c => c.parent).map(c => c.parent));
  const isStatic = (c) => c.tracks.every(t => [t.rot, t.pos].every(k => !k || k.length <= 2));
  return clips.filter(c => !(parents.has(c.name) && !c.parent && isStatic(c))).map(full);
}

function addClips(glb, clips, bones, node0) {
  const g = glb.g;
  g.animations ??= [];
  for (const clip of clips) {
    const channels = [], samplers = [];
    for (const tr of clip.tracks) {
      if (tr.bone >= bones.length) continue;
      for (const [path, k, type, w] of [['scale', tr.scale, 'VEC3', 3], ['rotation', tr.rot, 'VEC4', 4], ['translation', tr.pos, 'VEC3', 3]]) {
        if (!k || !k.length) continue;
        const t = new Float32Array(k.map(r => r[0] / clip.fps));
        const vals = new Float32Array(k.length * w);
        k.forEach((r, i) => { const v = path === 'rotation' ? qnorm(r.slice(1)) : r.slice(1); vals.set(v, i * w); });
        samplers.push({ input: glb.acc(t, 'SCALAR', 5126, undefined, 1, true), output: glb.acc(vals, type, 5126, undefined, w), interpolation: 'LINEAR' });
        channels.push({ sampler: samplers.length - 1, target: { node: node0 + tr.bone, path } });
      }
    }
    g.animations.push({ name: clip.name, channels, samplers });
  }
  return clips.length;
}
