// PoE2 rooms -> one glTF backdrop, cropped to a radius around a spawn point (port of PoE2Cinematics
// tools/poe_terrain.py: tiles .tgt/.tgm/.tdt/.tst/.tsi, rooms .arm, ground materials .mtd, scatter .dlp, decals,
// doodads .ao/.fmt, lights, area .env). Formats: PoE2Cinematics docs/FORMATS.md "Terrain".
// All geometry is in game units (x, y on the ground, -z up) under one WORLD_ROOT node, like the characters.
import { decodeText } from './gamefs.js';
import { readSm, readSmd, Glb, WORLD_ROOT } from './model.js';
import { readTable } from './tables.js';

const SUB = 250;                 // sub-tile edge in game units
const GRID = SUB / 23;           // doodad/decal coordinates are in 1/23 sub-tile steps
const WATER = '<water>';
const SKIP_MATS = /(shadowonly|^blackc?\.mat|transparent|abyss_fade|canopy)/i;
const SKIP_DOODADS = /(\/Tools\/|\/Effects\/|\/Lights\/|\/NPC\/|\/Critters\/|marker)/i;
const base = (p) => p.split('/').pop();
const dirname = (p) => p.slice(0, p.lastIndexOf('/'));
const norm = (p) => p ? p.toLowerCase().replace(/\\/g, '/') : null;

function rng(seed) {  // mulberry32
  let a = seed >>> 0;
  const r = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  r.int = (n) => Math.floor(r() * n);
  r.choice = (xs) => xs[r.int(xs.length)];
  r.poisson = (l) => {
    if (l > 30) return Math.max(0, Math.round(l + Math.sqrt(l) * Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r())));
    let k = 0, p = 1; const L = Math.exp(-l);
    do { k++; p *= r(); } while (p > L);
    return k - 1;
  };
  return r;
}

// ------------------------------------------------------------------ binary meshes
function f16(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}

/** Terrain / fixed-mesh DOLm: pos f32x3, normal i8x4, tangent i8x4, then bit3 uv f16x2, bit0 uv2, bit1 colour. */
function readDolm(d, k) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (String.fromCharCode(d[k], d[k + 1], d[k + 2], d[k + 3]) !== 'DOLm') throw new Error('no DOLm at ' + k);
  let o = k + 4;
  const lods = d[o + 2]; o += 3;
  const nshapes = dv.getUint16(o, true); o += 2;
  const vfmt = dv.getUint32(o, true); o += 4;
  // one (tri, vert) count pair per LOD, then LOD 0's shapes, indices and vertices: only LOD 0 is read
  const tri = dv.getUint32(o, true), vc = dv.getUint32(o + 4, true); o += 8 * lods;
  if (lods < 1) throw new Error(`DOLm lods ${lods}`);
  if (vfmt & ~0x23b || (vfmt & 0x30) !== 0x30) throw new Error(`unknown terrain vertex format 0x${vfmt.toString(16)}`);
  const shapes = [];
  for (let i = 0; i < nshapes; i++) shapes.push([dv.getUint32(o + 8 * i, true), dv.getUint32(o + 8 * i + 4, true)]);
  o += 8 * nshapes;
  const idx = new Uint32Array(tri * 3);
  if (vc > 0xffff) { for (let i = 0; i < idx.length; i++) idx[i] = dv.getUint32(o + 4 * i, true); o += 4 * idx.length; }
  else { for (let i = 0; i < idx.length; i++) idx[i] = dv.getUint16(o + 2 * i, true); o += 2 * idx.length; }
  const hasUv = !!(vfmt & 8);
  const stride = 20 + (hasUv ? 4 : 0) + (vfmt & 1 ? 4 : 0) + (vfmt & 2 ? 4 : 0);
  const pos = new Float32Array(vc * 3), nrm = new Float32Array(vc * 3), uv = hasUv ? new Float32Array(vc * 2) : null;
  for (let i = 0; i < vc; i++) {
    const b = o + i * stride;
    pos[i * 3] = dv.getFloat32(b, true); pos[i * 3 + 1] = dv.getFloat32(b + 4, true); pos[i * 3 + 2] = dv.getFloat32(b + 8, true);
    nrm[i * 3] = dv.getInt8(b + 12) / 127; nrm[i * 3 + 1] = dv.getInt8(b + 13) / 127; nrm[i * 3 + 2] = dv.getInt8(b + 14) / 127;
    if (hasUv) { uv[i * 2] = f16(dv.getUint16(b + 20, true)); uv[i * 2 + 1] = f16(dv.getUint16(b + 22, true)); }
  }
  return { vfmt, idx, pos, nrm, uv, shapes, end: o + vc * stride };
}

/**
 * Older .fmt (version byte < 9, no DOLm block; PoE1-era item art): u8 version, u32 tris, u32 verts, u16 shapes,
 * u8 points, u16 extra vec3s, u8, bbox f32x6; shapes (u32 name, [v8: u32], u32 material, u32 first tri) as char offsets
 * into the trailing UTF-16 string table; points (u8, u8, u32 name); indices; vertices of 24 bytes (pos f32x3,
 * normal i8x4, tangent i8x4, uv f16x2); the extra vec3s; u32 string-table length in chars; the strings.
 */
function readOldFmt(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (d[0] > 8) throw new Error(`unknown fmt version ${d[0]}`);
  const tri = dv.getUint32(1, true), vc = dv.getUint32(5, true), ns = dv.getUint16(9, true), np = d[11], nq = dv.getUint16(12, true);
  let o = 15 + 24;
  const recs = [];
  const rl = d[0] >= 8 ? 16 : 12;  // version 8 adds a u32 after the name
  for (let i = 0; i < ns; i++, o += rl) recs.push([dv.getUint32(o + rl - 8, true), dv.getUint32(o + rl - 4, true)]);
  o += 6 * np;
  const idx = new Uint32Array(tri * 3);
  if (vc > 0xffff) { for (let i = 0; i < idx.length; i++) idx[i] = dv.getUint32(o + 4 * i, true); o += 4 * idx.length; }
  else { for (let i = 0; i < idx.length; i++) idx[i] = dv.getUint16(o + 2 * i, true); o += 2 * idx.length; }
  const strAt = o + vc * 24 + nq * 12;
  if (strAt + 4 > d.length || strAt + 4 + dv.getUint32(strAt, true) * 2 !== d.length) throw new Error('unexpected old fmt layout');
  const pos = new Float32Array(vc * 3), nrm = new Float32Array(vc * 3), uv = new Float32Array(vc * 2);
  for (let i = 0; i < vc; i++) {
    const b = o + i * 24;
    pos[i * 3] = dv.getFloat32(b, true); pos[i * 3 + 1] = dv.getFloat32(b + 4, true); pos[i * 3 + 2] = dv.getFloat32(b + 8, true);
    nrm[i * 3] = dv.getInt8(b + 12) / 127; nrm[i * 3 + 1] = dv.getInt8(b + 13) / 127; nrm[i * 3 + 2] = dv.getInt8(b + 14) / 127;
    uv[i * 2] = f16(dv.getUint16(b + 20, true)); uv[i * 2 + 1] = f16(dv.getUint16(b + 22, true));
  }
  const str = (ch) => { let e = strAt + 4 + ch * 2, t = ''; while (e + 1 < d.length && (d[e] || d[e + 1])) { t += String.fromCharCode(dv.getUint16(e, true)); e += 2; } return t; };
  const shapes = recs.map(([, first], i) => [first * 3, ((recs[i + 1]?.[1] ?? tri) - first) * 3]);
  return { m: { idx, pos, nrm, uv, shapes }, mats: recs.map(([mat]) => str(mat)) };
}

/** Pieces of a DOLm shape: only the vertices its triangles use, re-indexed (np.unique(..., return_inverse)). */
function piece(m, start, count, off = [0, 0, 0]) {
  const tri = m.idx.subarray(start, start + count);
  const remap = new Map();
  const idx = new Uint32Array(tri.length);
  for (let i = 0; i < tri.length; i++) {
    let r = remap.get(tri[i]);
    if (r === undefined) { r = remap.size; remap.set(tri[i], r); }
    idx[i] = r;
  }
  const n = remap.size, pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  for (const [v, r] of remap) {
    for (let k = 0; k < 3; k++) { pos[r * 3 + k] = m.pos[v * 3 + k] + off[k]; nrm[r * 3 + k] = m.nrm[v * 3 + k]; }
    if (m.uv) { uv[r * 2] = m.uv[v * 2]; uv[r * 2 + 1] = m.uv[v * 2 + 1]; }
  }
  return { pos, nrm, uv: m.uv ? uv : planarUv(pos), idx };
}
function planarUv(pos) {
  const uv = new Float32Array(pos.length / 3 * 2);
  for (let i = 0; i < pos.length / 3; i++) { uv[i * 2] = pos[i * 3] / SUB; uv[i * 2 + 1] = pos[i * 3 + 1] / SUB; }
  return uv;
}

export class Terrain {
  constructor(fs, kit) {
    this.fs = fs; this.kit = kit;
    this.model = kit.areaModel;
    this.text = new Map();
  }

  async read(p) {
    const k = norm(p);
    if (!this.text.has(k)) this.text.set(k, this.fs.readFile(p).then(b => b ? decodeText(b).replace(/^﻿/, '').replace(/\r/g, '') : null));
    return this.text.get(k);
  }
  async mustRead(p) { const t = await this.read(p); if (t == null) throw new Error(`missing ${p}`); return t; }

  async readTgt(p) {
    const t = await this.mustRead(p);
    const size = /Size (\d+) (\d+)/.exec(t).slice(1).map(Number);
    const root = /TileMeshRoot "([^"]+)"/.exec(t)[1];
    const mats = [...t.split('SubTileMaterialIndices')[0].matchAll(/"([^"]+\.mat)"/g)].map(m => m[1]);
    const sub = [];
    if (t.includes('SubTileMaterialIndices')) {
      for (const line of t.split('SubTileMaterialIndices')[1].replace(/^\n+|\n+$/g, '').split('\n')) {
        const nums = line.split(/\s+/).filter(Boolean).map(Number);
        if (!nums.length) break;
        const out = [];
        for (let i = 0; i < nums[0] && 2 + 2 * i < nums.length; i++) for (let c = 0; c < nums[2 + 2 * i]; c++) out.push(nums[1 + 2 * i]);
        sub.push(out);
      }
    }
    return { size, root, materials: mats, shapeMaterials: sub };
  }

  async readTgm(p) {
    const d = await this.fs.readFile(p);
    if (!d) throw new Error(`missing ${p}`);
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    if (d[0] !== 15) throw new Error(`tgm version ${d[0]}`);
    const w = dv.getUint16(1, true), h = dv.getUint16(3, true), nb = dv.getUint16(5, true);
    let o = 7;
    const subs = [];
    for (let si = 0; si < w * h; si++) {
      if (d[o] & ~3) { while (subs.length < w * h) subs.push({ mask: 0, entries: [] }); break; }
      const mask = d[o]; o += 1;
      if (!mask) { subs.push({ mask: 0, entries: [] }); continue; }
      o += 24;  // bbox
      const space = dv.getUint16(o, true); o += 2;
      const ents = [];
      for (const [bit, kind] of [[1, 'detail'], [2, 'ground']]) {
        if (!(mask & bit)) continue;
        const blk = dv.getUint16(o, true), ns = dv.getUint16(o + 2, true), cnt = dv.getUint32(o + 8, true), st = dv.getUint32(o + 12, true), vf = dv.getUint32(o + 20, true);
        o += 24;
        if (vf & ~0x23b || (vf & 0x230) !== 0x230) throw new Error(`${p}: sub-tile ${si} bad entry`);
        ents.push({ kind, block: blk, nshapes: ns, start: st, count: cnt, shapes: [] });
      }
      for (const e of ents) {
        let pos = e.start;
        for (let k = 0; k < e.nshapes; k++) {
          const extra = e.kind === 'detail' ? 4 : 0;
          const st = dv.getUint32(o + 2 + extra + 24, true), cnt = dv.getUint32(o + 2 + extra + 28, true);
          if (dv.getUint16(o, true) !== k || st !== pos) throw new Error(`${p}: sub-tile ${si} shape ${k} out of step`);
          e.shapes.push([st, cnt]); pos += cnt; o += 2 + extra + 32;
        }
      }
      subs.push({ mask, space, entries: ents });
    }
    const blocks = [];
    let k = o;
    for (let i = 0; i < nb; i++) {
      while (k + 4 <= d.length && !(d[k] === 0x44 && d[k + 1] === 0x4f && d[k + 2] === 0x4c && d[k + 3] === 0x6d)) k++;
      const b = readDolm(d, k);
      blocks.push(b); k = b.end;
    }
    return { size: [w, h], blocks, subtiles: subs };
  }

  /** One tile's pieces in tile-local game units: [{ mat, pos, nrm, uv, idx, sub (ground sub-tile or null) }]. */
  async tileMeshes(tgtPath, groundMat, water) {
    const tg = await this.readTgt(tgtPath);
    const [w] = tg.size;
    const m = await this.readTgm(tg.root.replace(/\\/g, '/') + '.tgm');
    const mats = tg.materials, out = [];
    m.subtiles.forEach((sub, si) => {
      const off = [(si % w) * SUB, Math.floor(si / w) * SUB, 0];
      const smats = tg.shapeMaterials[si] || [];
      let detail = 0;
      for (const e of sub.entries) {
        const blk = m.blocks[e.block];
        const ground = e.kind === 'ground';
        for (const [start, count] of e.shapes) {
          if (!count) continue;
          let mi = 0;
          if (!ground) { mi = detail < smats.length ? smats[detail] : 0; detail++; }
          const pc = piece(blk, start, count, off);
          if (ground) pc.uv = planarUv(pc.pos);
          let mat = mi < mats.length ? mats[mi] : (mats[0] ?? null);
          if (ground && groundMat) mat = groundMat(si);
          if (water && mat && /^blackc?\.mat$/i.test(base(mat))) mat = WATER;  // sea/lake bed under the game's water shader
          else if (mat && SKIP_MATS.test(base(mat))) continue;
          out.push({ mat, ...pc, sub: ground ? si : null });
        }
      }
    });
    return out;
  }

  async readTdt(p) {
    const d = await this.fs.readFile(p);
    if (!d) throw new Error(`missing ${p}`);
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const n = dv.getUint32(4, true);
    const tab = new TextDecoder('utf-16le').decode(d.subarray(8, 8 + 2 * n));
    const sAt = (off) => off === 0xffffffff || off >= tab.length ? null : tab.slice(off, tab.indexOf('\0', off) < 0 ? undefined : tab.indexOf('\0', off));
    let o = 8 + 2 * n;
    const parent = sAt(dv.getUint32(o, true));
    let tgt, tag, edges, w, h, grounds;
    if (parent && parent.toLowerCase().endsWith('.tdt')) {
      const flags = d[o + 4]; o += 5;
      tgt = null;
      if (flags & 1) { tgt = sAt(dv.getUint32(o, true)); o += 4; }
      tag = sAt(dv.getUint32(o, true)); o += 4;
      edges = [0, 1, 2, 3].map(i => dv.getUint32(o + 4 * i, true)); o += 16;
      w = d[o]; h = d[o + 1]; o += 2;
      grounds = [0, 1, 2, 3].map(i => dv.getUint32(o + 4 * i, true));
      if (!tgt) tgt = (await this.readTdt(parent)).tgt;
    } else {
      const u = [0, 1, 2, 3, 4, 5, 6].map(i => dv.getUint32(o + 4 * i, true)); o += 28;
      w = d[o]; h = d[o + 1]; o += 2;
      grounds = [0, 1, 2, 3].map(i => dv.getUint32(o + 4 * i, true));
      tgt = sAt(u[1]); tag = sAt(u[2]); edges = u.slice(3, 7);
    }
    return { path: p, tgt: tgt || null, tag: tag || null, edges: edges.map(x => sAt(x) || null), size: [w, h], grounds: grounds.map(x => sAt(x) || null) };
  }

  async readArm(p) {
    const t = await this.mustRead(p);
    const lines = t.split('\n');
    const nstr = Number(lines[1]);
    const strings = lines.slice(2, 2 + nstr).map(s => s.trim().replace(/^"|"$/g, ''));
    const S = (i) => i > 0 ? strings[i - 1] : null;
    const rest = lines.slice(2 + nstr);
    const root = rest.find(l => /^[knfso]( |$)/.test(l)).split(/\s+/);
    let W, H;
    if (root[0] === 'k') { W = Number(root[1]); H = Number(root[2]); } else [W, H] = rest[1].split(/\s+/).map(Number);
    const slots = (tokens) => {
      const out = [];
      for (let i = 0; i < tokens.length;) {
        const c = tokens[i++];
        if (c === 'k') {
          const nums = tokens.slice(i, i + 23).map(Number); i += 23;
          let origin = 0;
          if (i < tokens.length && /^-?\d+$/.test(tokens[i])) origin = Number(tokens[i++]);
          out.push({ kind: 'k', w: nums[0], h: nums[1], edges: nums.slice(2, 6).map(S), exits: nums.slice(6, 14), grounds: nums.slice(14, 18).map(S),
            heights: nums.slice(18, 22), tag: S(nums[22]), origin });
        } else if (c === 'f') out.push({ kind: 'f', fill: S(Number(tokens[i++])) });
        else out.push({ kind: c });
      }
      return out;
    };
    let grid = null;
    for (let a = 0; a + H <= rest.length && !grid; a++) {
      const rows = [];
      for (const line of rest.slice(a, a + H)) {
        const tk = line.split(/\s+/).filter(Boolean);
        if (!tk.length || !'knfso'.includes(tk[0]) || tk[0].length !== 1) break;
        const r = slots(tk);
        if (r.length !== W) break;
        rows.push(r);
      }
      if (rows.length === H) grid = rows;
    }
    const doodads = [], decals = [], spawns = {};
    for (const line of lines) {
      let m = /^(-?\d+) (-?\d+) (.*?) "([^"]+\.ao)" "([^"]*)"/.exec(line);
      if (m) {
        const x = Number(m[1]), y = Number(m[2]);
        let n = m[3].split(/\s+/).filter(Boolean).map(Number);
        let pos = [x * GRID, y * GRID];
        if (n.length && n[0] === 1) { pos = [n[1], n[2]]; n = n.slice(3); } else n = n.slice(1);
        const [rot, quat] = n.length >= 5 ? [n[0], n.slice(1, 5)] : [0, [0, 0, 0, 1]];
        doodads.push({ pos, rot, quat, scale: n.length ? n.at(-1) : 1, ao: m[4], type: m[5] });
        continue;
      }
      m = /^(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (?:(\d) )?(-?[\d.]+)\s+"([^"]+\.atlas)" "([^"]*)"/.exec(line);
      if (m) { decals.push({ x: Number(m[1]), y: Number(m[2]), rot: Number(m[3]), size: Number(m[5]), atlas: m[6], tag: m[7] }); continue; }
      m = /^(\d+) (\d+) (-?[\d.]+) "(\w+)"\s*$/.exec(line.trim());
      if (m && !(m[4] in spawns)) spawns[m[4]] = [Number(m[1]) * GRID, Number(m[2]) * GRID, Number(m[3])];
    }
    return { strings, size: [W, H], grid, doodads, decals, spawns };
  }

  static transforms(tdt) {
    const out = [];
    for (const mirror of [false, true]) {
      let e = [...tdt.edges], c = [...tdt.grounds];
      const [w, h] = tdt.size;
      if (mirror) { e = [e[0], e[3], e[2], e[1]]; c = [c[1], c[0], c[3], c[2]]; }
      for (let r = 0; r < 4; r++) {
        out.push([r, mirror, r % 2 === 0 ? [w, h] : [h, w], [...e], [...c]]);
        e = [e[3], ...e.slice(0, 3)]; c = [c[3], ...c.slice(0, 3)];
      }
    }
    return out;
  }

  static matchTile(slot, tiles) {
    const we = slot.edges.map(norm).join('|'), wc = slot.grounds.map(norm).join('|');
    const hits = [];
    for (const [t] of tiles) {
      if (norm(t.tag) !== norm(slot.tag)) continue;
      for (const [r, mirror, size, e, c] of Terrain.transforms(t)) {
        if (size[0] === slot.w && size[1] === slot.h && e.map(norm).join('|') === we && c.map(norm).join('|') === wc) hits.push([t, r, mirror]);
      }
    }
    return hits;
  }

  async loadTileset(tsiPath) {
    const b = dirname(tsiPath);
    const t = await this.mustRead(tsiPath);
    let tst = /TileSet\s+"([^"]+)"/.exec(t)[1];
    tst = tst.includes('/') ? tst : `${b}/${tst}`;
    const out = [];
    for (const line of (await this.mustRead(tst)).split('\n')) {
      const m = /^\s*(?:(\d+)\s+)?"([^"]+\.tdt)"\s*(.*)/.exec(line);
      if (!m) continue;
      try { out.push([await this.readTdt(m[2]), m[3].split(/\s+/).filter(Boolean)]); } catch { /* tile missing */ }
    }
    return out;
  }

  async gtName(p) { try { return (await this.read(p))?.split('\n')[0].trim() || null; } catch { return null; } }

  async readGft(p) {
    const groups = {};
    let cur = null;
    for (const line of (await this.read(p) || '').split('\n')) {
      let m = /^\s*"([^"]+)"\s*$/.exec(line);
      if (m) { cur = (groups[m[1]] ??= []); continue; }
      m = /^\s*(\d+)\s+"([^"]+\.tdt)"/.exec(line);
      if (m && cur) cur.push([Number(m[1]), m[2]]);
    }
    return groups;
  }

  async readMtd(p) {
    const groups = { '': [] };
    let cur = groups[''];
    for (let line of (await this.read(p) || '').split('\n')) {
      line = line.split('//')[0];
      const m = /^\s*"([^"]+)"\s+\d+/.exec(line);
      if (m && !m[1].toLowerCase().endsWith('.mat')) { cur = (groups[m[1]] ??= []); continue; }
      const qs = [...line.matchAll(/"([^"]+)"/g)].map(x => x[1]);
      if (qs.length && qs[0].toLowerCase().endsWith('.mat')) cur.push([qs[0], qs.slice(1).filter(x => x.toLowerCase().endsWith('.dlp'))]);
    }
    return groups;
  }

  async readDlp(p) {
    const lines = (await this.mustRead(p)).split('\n').map(x => x.trim()).filter(Boolean);
    const out = { scale: [1, 1], maxRot: 360, entries: [] };
    if (lines[0]?.startsWith('version') && Number(lines[0].split(/\s+/)[1]) < 3 && lines.length > 1) {
      const h = lines[1].split(/\s+/).map(Number);
      if (Number.isFinite(h[0]) && Number.isFinite(h[1])) out.scale = [h[0], h[1]];
    }
    for (const x of lines) {
      let m = /-\s*RandomScale\s+([\d.]+)\s+([\d.]+)/.exec(x);
      if (m) out.scale = [Number(m[1]), Number(m[2])];
      m = /-\s*MaxRotation\s+([\d.]+)/.exec(x);
      if (m) out.maxRot = Number(m[1]);
      m = /"([^"]+\.fmt)"\s+([\d.]+)(.*)/.exec(x);
      if (m) out.entries.push([m[1], Number(m[2]), [...m[3].matchAll(/[(\[]\s*([-\d.]+)[ ,]\s*([-\d.]+)\s*[)\]]/g)].length]);
    }
    return out;
  }

  /** Tile placements for the room's k/s/f slots: [tdt, rot, mirror, [x, y]]. */
  async planRoom(arm, tsiPath, seed = 1) {
    const r = rng(seed);
    const tiles = await this.loadTileset(tsiPath);
    const tsi = await this.mustRead(tsiPath);
    const gft = /FillTiles\s+"([^"]+)"/.exec(tsi);
    const fills = gft ? await this.readGft(`${dirname(tsiPath)}/${gft[1]}`) : {};
    const out = [];
    for (let y = 0; y < arm.grid.length; y++) for (let x = 0; x < arm.grid[y].length; x++) {
      const s = arm.grid[y][x];
      if (s.kind !== 'k') continue;
      const hits = Terrain.matchTile(s, tiles);
      if (hits.length) { const [t, rot, m] = r.choice(hits); out.push([t, rot, m, [x, y]]); continue; }
      const gs = new Set(s.grounds.map(norm));
      const group = gs.size === 1 && s.grounds[0] && !s.edges.some(Boolean) ? fills[await this.gtName(s.grounds[0])] : null;
      const cands = (group || []).map(g => g[1]).filter(p => !p.toLowerCase().includes('blank'));
      if (!cands.length) continue;
      const covered = new Set();
      for (let dy = 0; dy < s.h; dy++) for (let dx = 0; dx < s.w; dx++) {
        if (covered.has(`${dx},${dy}`)) continue;
        let t;
        try { t = await this.readTdt(r.choice(cands)); } catch { continue; }
        const [tw, th] = t.size;
        out.push([t, tw === th ? r.int(4) : 0, false, [x + dx, y + dy]]);
        for (let i = 0; i < tw; i++) for (let j = 0; j < th; j++) covered.add(`${dx + i},${dy + j}`);
      }
    }
    // 's' slots: open ground the game fills itself; 'f' slots: a 1x1 tile from their fill group, else flat ground
    let blank = null;
    try { blank = await this.readTdt('Metadata/Terrain/Blank.tdt'); } catch { /* no blank tile */ }
    if (blank) for (let y = 0; y < arm.grid.length; y++) for (let x = 0; x < arm.grid[y].length; x++) {
      const sl = arm.grid[y][x];
      if (sl.kind === 's') out.push([blank, 0, false, [x, y]]);
      else if (sl.kind === 'f') {
        const cands = (fills[sl.fill || ''] || []).map(g => g[1]).filter(p => !p.toLowerCase().includes('blank'));
        let t = null;
        if (cands.length) { try { t = await this.readTdt(r.choice(cands)); } catch { t = null; } }
        out.push([t && t.size[0] === 1 && t.size[1] === 1 ? t : blank, t ? r.int(4) : 0, false, [x, y]]);
      }
    }
    return out;
  }

  static placeMatrix([w, h], rot, mirror, [cx, cy]) {
    // row-major 4x4 ops, returned column-major (glTF)
    const mm = (A, B) => A.map((row, i) => B[0].map((_, j) => row.reduce((s, _v, k) => s + A[i][k] * B[k][j], 0)));
    let M = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
    if (mirror) M = mm([[-1, 0, 0, w * SUB], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], M);
    let cw = w * SUB, ch = h * SUB;
    for (let i = 0; i < rot % 4; i++) { M = mm([[0, -1, 0, ch], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], M); [cw, ch] = [ch, cw]; }
    M[0][3] += cx * SUB; M[1][3] += cy * SUB;
    const out = [];
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out.push(M[r][c]);
    return out;
  }

  // ---------------------------------------------------------------- doodads
  async readFmt(p) {
    const d = await this.fs.readFile(p);
    if (!d) throw new Error(`missing ${p}`);
    let k = 0;
    while (k + 4 <= d.length && !(d[k] === 0x44 && d[k + 1] === 0x4f && d[k + 2] === 0x4c && d[k + 3] === 0x6d)) k++;
    if (k + 4 > d.length) return readOldFmt(d);
    const m = readDolm(d, k);
    const tail = String.fromCharCode(...d.subarray(m.end, Math.min(d.length, m.end + 65536)));
    const mats = [...tail.matchAll(/((?:[\x20-\x7e]\x00)+?\.\x00m\x00a\x00t\x00)/g)].map(x => x[1].replace(/\x00/g, ''));
    return { m, mats };
  }

  async fmtMeshes(p) {
    let f;
    try { f = await this.readFmt(p); } catch { return []; }
    const shapes = f.m.shapes.length ? f.m.shapes : [[0, f.m.idx.length]];
    const out = [];
    shapes.forEach(([st, cnt], i) => {
      if (!cnt) return;
      const mat = f.mats.length ? f.mats[Math.min(i, f.mats.length - 1)] : null;
      if (mat && SKIP_MATS.test(base(mat))) return;
      out.push({ mat, ...piece(f.m, st, cnt) });
    });
    return out;
  }

  /** Static parts of a doodad .ao in its own space: fixed meshes, else skinned meshes in bind pose. */
  async aoMeshes(ao) {
    const txt = await this.read(ao);
    if (txt == null) return [];
    const out = [];
    for (const m of txt.matchAll(/fixed_mesh\s*=\s*"([^"]+\.fmt)"/gi)) out.push(...await this.fmtMeshes(m[1]));
    if (out.length) return out;
    const r = await this.kit.ao.resolve(ao);
    for (const sm of r.skins) {
      let mesh, mats;
      try {
        const text = await this.read(sm);
        ({ mats } = readSm(text));
        const smd = readSm(text).smd;
        mesh = readSmd(await this.fs.readFile(smd), null);
      } catch { continue; }
      const shapeMat = mats.flatMap(([mp, c]) => Array(c).fill(mp));
      for (let i = 0; i < mesh.shapes.length; i++) {
        const [st, cnt] = mesh.shapes[i];
        if (!cnt) continue;
        const mat = shapeMat[i] ?? shapeMat.at(-1) ?? null;
        if (mat && (SKIP_MATS.test(base(mat)) || (await this.model.matTextures(mat)).fur)) continue;
        out.push({ mat, ...piece({ idx: mesh.idx, pos: mesh.pos, nrm: mesh.nrm, uv: mesh.uv }, st, cnt) });
      }
    }
    return out;
  }

  async aoLights(ao, depth = 0) {
    const txt = await this.read(ao);
    if (txt == null) return [];
    const out = [];
    const ext = /extends\s+"([^"]+)"/.exec(txt);
    if (ext && ext[1].toLowerCase() !== 'nothing' && depth < 8) out.push(...await this.aoLights(/\.ao$/i.test(ext[1]) ? ext[1] : ext[1] + '.ao', depth + 1));
    const m = /\bLights\s*\{([\s\S]*?)\n\t\}/.exec(txt);
    if (!m) return out;
    let cur = null;
    for (const line of m[1].split('\n')) {
      const kv = /^\s*(\w+)\s*=\s*"?([^"]*)"?\s*$/.exec(line);
      if (!kv) continue;
      const [, k, v] = kv;
      if (k === 'light') { cur = { type: v }; out.push(cur); }
      else if (cur && k === 'state') cur.state ??= v;
      else if (cur && ['colour', 'position', 'direction'].includes(k)) cur[k] = v.trim().split(/\s+/).map(Number);
      else if (cur && ['radius', 'intensity'].includes(k) && Number.isFinite(Number(v))) cur[k] = Number(v);
    }
    return out;
  }

  // ---------------------------------------------------------------- environment
  async areaEnvPath(armPath) {
    const [wa, top, env] = await Promise.all([
      readTable(this.fs, this.kit.schema, 'WorldAreas', ['Topologies', 'Environment']),
      readTable(this.fs, this.kit.schema, 'Topologies', ['DGRFile']),
      readTable(this.fs, this.kit.schema, 'Environments', ['Base_ENVFile'])]);
    const folder = dirname(dirname(armPath)).toLowerCase() + '/';
    for (const a of wa) for (const t of a.Topologies || []) {
      if ((top[t]?.DGRFile || '').toLowerCase().startsWith(folder) && a.Environment != null) {
        const f = env[a.Environment]?.Base_ENVFile;
        if (f) return f;
      }
    }
    return null;
  }

  async readEnv(p) {
    const j = JSON.parse(await this.mustRead(p));
    const lut = j.post_transform?.texture;
    if (lut) {
      const d = await this.fs.readFile(lut);
      if (d) {
        const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
        const w = dv.getUint32(16, true), dep = dv.getUint32(24, true);
        if (dv.getUint32(84, true) === 0 && dv.getUint32(88, true) === 32 && w === dep) j.lut = { size: w, rgba: d.slice(128, 128 + w ** 3 * 4) };
      }
    }
    return j;
  }

  // ---------------------------------------------------------------- the backdrop
  /**
   * Room around a spawn point, cropped to `radius` game units.
   * -> { glb, spawn: { x, y, z, rot } (glTF metres), lights, env, stats }
   */
  async backdrop(armPath, { spawn = 'default', radius = 2000, seed = 1, grass = true, say = () => {} } = {}) {
    say('reading the room…');
    let tsi = null;
    for (let d = dirname(armPath); d.includes('/'); d = dirname(d)) {
      if (this.fs.locate(dirname(d) + '/master.tsi')) { tsi = dirname(d) + '/master.tsi'; break; }
    }
    if (!tsi) throw new Error(`no master.tsi above ${armPath}`);
    const arm = await this.readArm(armPath);
    const [W, H] = arm.size;
    const sp = arm.spawns[spawn] || Object.values(arm.spawns)[0] || [W * SUB / 2, H * SUB / 2, 0];
    const [cx, cy] = sp;
    const near = (x, y, pad = 0) => Math.hypot(x - cx, y - cy) <= radius + pad;
    const rectNear = (x0, y0, x1, y1) => Math.hypot(Math.max(x0 - cx, 0, cx - x1), Math.max(y0 - cy, 0, cy - y1)) <= radius;

    say('matching tiles…');
    const placed = (await this.planRoom(arm, tsi, seed)).filter(([t, rot, , [x, y]]) => {
      const [w, h] = rot % 2 ? [t.size[1], t.size[0]] : t.size;
      return rectNear(x * SUB, y * SUB, (x + w) * SUB, (y + h) * SUB);
    });
    const tsiText = await this.mustRead(tsi);
    const mtdName = /MaterialsList\s+"([^"]+)"/.exec(tsiText);
    const mtd = mtdName ? await this.readMtd(`${dirname(tsi)}/${mtdName[1]}`) : {};
    const groupOf = async (gp) => { const n = gp ? await this.gtName(gp) : null; return n && mtd[n]?.length ? n : ''; };
    const matOf = (g) => (mtd[g]?.length ? mtd[g] : mtd[''] || [])[0]?.[0] ?? null;

    const glb = new Glb();
    const g = glb.g;
    const kids = [], heights = [], scatter = [];
    const meshCache = new Map();
    let n = 0;
    for (const [t, rot, mirror, cell] of placed) {
      if (!t.tgt) continue;
      say(`building ground… ${++n}/${placed.length}`);
      // ground-type group per sub-tile: nearest corner that has a ground type
      const [w, h] = t.size;
      const cs = [[[0, 0], t.grounds[0]], [[w, 0], t.grounds[1]], [[w, h], t.grounds[2]], [[0, h], t.grounds[3]]].filter(c => c[1]);
      const corners = cs.length ? cs : [[[0, 0], null]];
      const groups = [];
      for (let i = 0; i < w * h; i++) {
        const px = i % w + 0.5, py = Math.floor(i / w) + 0.5;
        let best = corners[0], bd = Infinity;
        for (const c of corners) { const dd = (c[0][0] - px) ** 2 + (c[0][1] - py) ** 2; if (dd < bd) { bd = dd; best = c; } }
        groups.push(await groupOf(best[1]));
      }
      const key = norm(t.tgt) + '|' + groups.join(',');
      if (!meshCache.has(key)) {
        let entry = null;
        try {
          let wet = false;
          for (const gp of t.grounds) if (gp && /ocean|water|lake|sea\b/i.test((await this.gtName(gp)) || gp)) wet = true;
          const parts = await this.tileMeshes(t.tgt, (si) => matOf(groups[si] ?? ''), wet);
          const prims = [], ground = [];
          for (const p of parts) {
            prims.push(await this.prim(glb, p));
            if (p.sub !== null) ground.push([p, (mtd[groups[p.sub] ?? ''] || []).slice(0, 1).flatMap(x => x[1])]);
          }
          if (prims.length) { g.meshes.push({ name: base(t.tgt), primitives: prims }); entry = { mesh: g.meshes.length - 1, ground }; }
        } catch (e) { console.warn('tile failed', t.tgt, e); }
        meshCache.set(key, entry);
      }
      const entry = meshCache.get(key);
      if (!entry) continue;
      const M = Terrain.placeMatrix(t.size, rot, mirror, cell);
      g.nodes.push({ name: `${base(t.path)}@${cell}`, mesh: entry.mesh, matrix: M });
      kids.push(g.nodes.length - 1);
      for (const [p, dl] of entry.ground) {
        const wp = new Float32Array(p.pos.length);
        for (let i = 0; i < p.pos.length; i += 3) {
          const x = p.pos[i], y = p.pos[i + 1], z = p.pos[i + 2];
          wp[i] = M[0] * x + M[4] * y + M[8] * z + M[12]; wp[i + 1] = M[1] * x + M[5] * y + M[9] * z + M[13]; wp[i + 2] = M[2] * x + M[6] * y + M[10] * z + M[14];
        }
        heights.push([wp, p.idx]);
        if (dl.length) scatter.push([dl, wp, p.idx]);
      }
    }
    const H_ = new Heights(heights);

    // doodads + their lights
    const lights = [];
    const aoCache = new Map(), lightCache = new Map();
    const dds = arm.doodads.filter(d => near(d.pos[0], d.pos[1], 600));
    n = 0;
    for (const dd of dds) {
      say(`placing objects… ${++n}/${dds.length}`);
      const [x, y] = dd.pos;
      const z = H_.z(x, y) ?? 0;
      const lk = dd.ao.toLowerCase();
      if (!lightCache.has(lk)) lightCache.set(lk, await this.aoLights(dd.ao));
      const [qx, qy, qz, qw] = dd.quat;
      for (const L of lightCache.get(lk)) {
        if (!L.colour || (L.state ?? '') !== '' || /\/(NPC|Critters)\//i.test(dd.ao + dd.type)) continue;
        const p = L.position || [0, 0, 0];
        const rx = (1 - 2 * (qy * qy + qz * qz)) * p[0] + 2 * (qx * qy - qz * qw) * p[1] + 2 * (qx * qz + qy * qw) * p[2];
        const ry = 2 * (qx * qy + qz * qw) * p[0] + (1 - 2 * (qx * qx + qz * qz)) * p[1] + 2 * (qy * qz - qx * qw) * p[2];
        const rz = 2 * (qx * qz - qy * qw) * p[0] + 2 * (qy * qz + qx * qw) * p[1] + (1 - 2 * (qx * qx + qy * qy)) * p[2];
        const o = [rx * dd.scale + x, ry * dd.scale + y, rz * dd.scale + z];
        lights.push({ type: L.type, colour: L.colour, radius: (L.radius || 300) * dd.scale, pos: [o[0] / 100, -o[2] / 100, -o[1] / 100] });
      }
      if (SKIP_DOODADS.test(dd.ao) || SKIP_DOODADS.test(dd.type) || /OceanPlane/i.test(dd.ao)) continue;
      if (!aoCache.has(lk)) {
        const parts = await this.aoMeshes(dd.ao);
        if (parts.length) {
          const prims = [];
          for (const p of parts) prims.push(await this.prim(glb, p));
          g.meshes.push({ name: base(dd.ao), primitives: prims });
          aoCache.set(lk, g.meshes.length - 1);
        } else aoCache.set(lk, null);
      }
      if (aoCache.get(lk) == null) continue;
      g.nodes.push({ name: base(dd.ao), mesh: aoCache.get(lk), translation: [x, y, z], rotation: dd.quat, scale: [dd.scale, dd.scale, dd.scale] });
      kids.push(g.nodes.length - 1);
    }
    // grass and flowers, but not in a clearing around the character, where they would block the camera
    if (grass) { say('scattering grass…'); await this.scatter(glb, scatter, kids, (x, y) => near(x, y) && Math.hypot(x - cx, y - cy) > 500); }
    say('laying decals…');
    await this.decals(glb, arm.decals.filter(d => near(d.x, d.y, d.size)), H_, kids);
    g.nodes.push({ name: base(armPath), children: kids, ...WORLD_ROOT });
    g.scenes = [{ nodes: [g.nodes.length - 1] }];

    // spawn: ground under it (else nearest ground around it), in glTF space
    let gz = H_.z(cx, cy);
    for (const rad of gz == null ? [25, 50, 100, 200, 400] : []) {
      const zs = [];
      for (let i = 0; i < 12; i++) { const z = H_.z(cx + rad * Math.cos(i * Math.PI / 6), cy + rad * Math.sin(i * Math.PI / 6)); if (z != null) zs.push(z); }
      if (zs.length) { zs.sort((a, b) => a - b); gz = zs[zs.length >> 1]; break; }
    }
    let env = null;
    try { const ep = await this.areaEnvPath(armPath); if (ep) env = await this.readEnv(ep); } catch (e) { console.warn('env failed', e); }
    if (g.extensionsUsed?.length === 0) delete g.extensionsUsed;
    return { glb: glb.write(), spawn: { x: cx / 100, y: gz == null ? 0 : -gz / 100, z: -cy / 100, rot: sp[2] }, lights, env };
  }

  async prim(glb, { mat, pos, nrm, uv, idx }) {
    const nn = new Float32Array(nrm.length);
    for (let i = 0; i < nrm.length; i += 3) {
      const l = Math.max(Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]), 1e-6);
      nn[i] = nrm[i] / l; nn[i + 1] = nrm[i + 1] / l; nn[i + 2] = nrm[i + 2] / l;
    }
    const p = { attributes: { POSITION: glb.acc(pos, 'VEC3', 5126, 34962, 3, true), NORMAL: glb.acc(nn, 'VEC3', 5126, 34962, 3),
      TEXCOORD_0: glb.acc(uv, 'VEC2', 5126, 34962, 2) }, indices: glb.acc(idx, 'SCALAR', 5125, 34963, 1) };
    if (mat === WATER) {
      if (glb.water == null) {
        glb.g.materials.push({ name: 'seabed', doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.02, 0.05, 0.06, 1], metallicFactor: 0, roughnessFactor: 0.3 } });
        glb.water = glb.g.materials.length - 1;
      }
      p.material = glb.water;
    } else if (mat) p.material = await this.model.material(glb, mat);
    return p;
  }

  /** Ground scatter (grass, flowers, pebbles): .dlp weight = instances per square metre; instanced nodes. */
  async scatter(glb, scatter, kids, near, cap = 30000) {
    const r = rng(7);
    const layers = new Map();
    for (const [dl] of scatter) for (const d of dl) if (!layers.has(d)) { try { layers.set(d, await this.readDlp(d)); } catch { layers.set(d, null); } }
    const inst = new Map();
    let total = 0;
    for (const [dl, wp, idx] of scatter) {
      for (const d of dl) {
        const L = layers.get(d);
        const ents = (L?.entries || []).filter(e => !e[2]);  // entries with fixed texture points (aligned bricks) skipped
        if (!ents.length) continue;
        const wsum = ents.reduce((a, e) => a + e[1], 0);
        for (let t = 0; t < idx.length; t += 3) {
          const A = idx[t] * 3, B = idx[t + 1] * 3, C = idx[t + 2] * 3;
          if (!near(wp[A], wp[A + 1])) continue;
          const ux = wp[B] - wp[A], uy = wp[B + 1] - wp[A + 1], uz = wp[B + 2] - wp[A + 2], vx = wp[C] - wp[A], vy = wp[C + 1] - wp[A + 1], vz = wp[C + 2] - wp[A + 2];
          const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 1e4;
          for (let k = r.poisson(area * wsum); k > 0; k--) {
            let r1 = r(), r2 = r();
            if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; }
            const pnt = [0, 1, 2].map(i => wp[A + i] + r1 * (wp[B + i] - wp[A + i]) + r2 * (wp[C + i] - wp[A + i]));
            if (!near(pnt[0], pnt[1])) continue;
            let pick = r() * wsum, f = ents[0][0];
            for (const e of ents) { if ((pick -= e[1]) <= 0) { f = e[0]; break; } }
            const yaw = (r() * 2 - 1) * Math.min(L.maxRot, 180) * Math.PI / 180;
            const sc = L.scale[0] + r() * (L.scale[1] - L.scale[0]);
            if (!inst.has(f)) inst.set(f, []);
            inst.get(f).push([pnt, yaw, sc]);
            total++;
          }
        }
        if (total > cap) break;
      }
      if (total > cap) break;
    }
    const g = glb.g;
    for (const [f, items] of inst) {
      const parts = await this.fmtMeshes(f);
      if (!parts.length) continue;
      const prims = [];
      for (const p of parts) prims.push(await this.prim(glb, p));
      g.meshes.push({ name: base(f), primitives: prims });
      const T = new Float32Array(items.length * 3), R = new Float32Array(items.length * 4), S = new Float32Array(items.length * 3);
      items.forEach(([p, yaw, sc], i) => { T.set(p, i * 3); R.set([0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)], i * 4); S.set([sc, sc, sc], i * 3); });
      g.nodes.push({ name: 'scatter:' + base(f), mesh: g.meshes.length - 1, extensions: { EXT_mesh_gpu_instancing: { attributes: {
        TRANSLATION: glb.acc(T, 'VEC3', 5126, undefined, 3), ROTATION: glb.acc(R, 'VEC4', 5126, undefined, 4), SCALE: glb.acc(S, 'VEC3', 5126, undefined, 3) } } } });
      kids.push(g.nodes.length - 1);
      g.extensionsUsed = ['EXT_mesh_gpu_instancing'];
    }
    return total;
  }

  async readAtlas(p) {
    const lines = (await this.mustRead(p)).split('\n').map(x => x.trim()).filter(Boolean);
    const mat = /"([^"]+)"/.exec(lines.find(x => x.includes('"')))[1];
    const nums = lines.filter(x => /^\d+ \d+$/.test(x));
    const [w, h] = nums.length ? nums[0].split(' ').map(Number) : [512, 512];
    const rects = {};
    for (const x of lines) {
      const m = /^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)(?:\s+(\d+))?$/.exec(x);
      if (m && !x.startsWith('"')) rects[m[1]] = [Number(m[2]), Number(m[3]), Number(m[4]), m[5] ? Number(m[5]) : Number(m[4])];
    }
    return { mat, size: [w, h], rects };
  }

  /** Ground decals: ground triangles under each decal's square, clipped and mapped into its atlas rectangle. */
  async decals(glb, decals, H_, kids) {
    if (!decals.length) return;
    const atlases = new Map();
    for (const d of decals) if (!atlases.has(d.atlas)) { try { atlases.set(d.atlas, await this.readAtlas(d.atlas)); } catch { atlases.set(d.atlas, null); } }
    const byMat = new Map();
    for (const d of decals) {
      const A = atlases.get(d.atlas);
      if (!A) continue;
      const [rx, ry, rw, rh] = A.rects[d.tag] || Object.values(A.rects)[0] || [0, 0, ...A.size];
      const half = d.size / 2, c = Math.cos(d.rot), s = Math.sin(d.rot);
      const verts = [], idx = [];
      for (const tri of H_.near(d.x, d.y, half * 1.5)) {
        let poly = tri.map(([x, y, z]) => { const ex = x - d.x, ey = y - d.y; return [x, y, z, ex * c + ey * s, -ex * s + ey * c]; });
        for (const [axis, sign] of [[3, 1], [3, -1], [4, 1], [4, -1]]) {
          const out = [];
          for (let i = 0; i < poly.length; i++) {
            const a = poly[i], b = poly[(i + 1) % poly.length];
            const ia = sign * a[axis] <= half, ib = sign * b[axis] <= half;
            if (ia) out.push(a);
            if (ia !== ib) { const t = (half - sign * a[axis]) / (sign * (b[axis] - a[axis])); out.push(a.map((v, k) => v + t * (b[k] - v))); }
          }
          poly = out;
          if (poly.length < 3) break;
        }
        if (poly.length < 3) continue;
        const b0 = verts.length;
        for (const q of poly) verts.push([q[0], q[1], q[2] - 2, (rx + (q[3] / d.size + 0.5) * rw) / A.size[0], (ry + (q[4] / d.size + 0.5) * rh) / A.size[1]]);
        for (let k = 1; k < poly.length - 1; k++) idx.push(b0, b0 + k, b0 + k + 1);
      }
      if (!idx.length) continue;
      if (!byMat.has(A.mat)) byMat.set(A.mat, [[], []]);
      const e = byMat.get(A.mat), off = e[0].length;
      e[0].push(...verts); e[1].push(...idx.map(i => i + off));
    }
    const g = glb.g;
    for (const [mat, [verts, idx]] of byMat) {
      const pos = new Float32Array(verts.flatMap(v => v.slice(0, 3))), uv = new Float32Array(verts.flatMap(v => v.slice(3)));
      const nrm = new Float32Array(verts.length * 3);
      for (let i = 0; i < verts.length; i++) nrm[i * 3 + 2] = -1;
      const p = await this.prim(glb, { mat, pos, nrm, uv, idx: new Uint32Array(idx) });
      if (p.material != null) {
        const m = { ...g.materials[p.material], alphaMode: 'BLEND' };  // decals blend; keep the shared material opaque
        delete m.alphaCutoff;
        g.materials.push(m); p.material = g.materials.length - 1;
      }
      g.meshes.push({ name: 'decals', primitives: [p] });
      g.nodes.push({ name: 'decals:' + base(mat), mesh: g.meshes.length - 1 });
      kids.push(g.nodes.length - 1);
    }
  }
}

/** Ground height lookup from placed ground triangles (room space, game units; -z is up). */
class Heights {
  constructor(parts) {
    this.tris = [];
    for (const [wp, idx] of parts) for (let t = 0; t < idx.length; t += 3) {
      const tri = [idx[t], idx[t + 1], idx[t + 2]].map(i => [wp[i * 3], wp[i * 3 + 1], wp[i * 3 + 2]]);
      this.tris.push({ tri, x0: Math.min(...tri.map(v => v[0])), x1: Math.max(...tri.map(v => v[0])), y0: Math.min(...tri.map(v => v[1])), y1: Math.max(...tri.map(v => v[1])) });
    }
  }
  near(x, y, r) { return this.tris.filter(t => t.x0 <= x + r && t.x1 >= x - r && t.y0 <= y + r && t.y1 >= y - r).map(t => t.tri); }
  z(x, y) {
    let best = null;
    for (const t of this.tris) {
      if (t.x0 > x || t.x1 < x || t.y0 > y || t.y1 < y) continue;
      const [a, b, c] = t.tri;
      const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      if (Math.abs(d) < 1e-9) continue;
      const l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d;
      const l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
      const l3 = 1 - l1 - l2;
      if (Math.min(l1, l2, l3) >= -1e-4) { const z = l1 * a[2] + l2 * b[2] + l3 * c[2]; best = best == null ? z : Math.min(best, z); }
    }
    return best;
  }
}
