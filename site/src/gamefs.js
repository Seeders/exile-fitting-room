// Read-only access to a local PoE2 install's Bundles2 folder, through a "source" that reads byte ranges:
//   source.read(relPath, start?, end?) -> Promise<Uint8Array>   (relPath inside Bundles2, e.g. '_.index.bin')
// Browser: a FileSystemDirectoryHandle source (see dirSource). Node test harness: an fs source.
// Only the byte ranges that are needed are read: bundle headers, then the compressed chunks of a slice.
import * as Ooz from 'ooz-wasm';
import { murmur64a } from '../../node_modules/pathofexile-dat/dist/utils/murmur2.js';

const td = new TextDecoder();

/** FileSystemDirectoryHandle (the install folder or its Bundles2) -> source. */
export async function dirSource(dir) {
  let bundles = dir;
  try { bundles = await dir.getDirectoryHandle('Bundles2'); } catch { /* picked Bundles2 itself */ }
  await bundles.getFileHandle('_.index.bin');  // throws if this is not a PoE install
  const files = new Map();
  async function file(rel) {
    if (!files.has(rel)) {
      files.set(rel, (async () => {
        const parts = rel.split('/');
        let d = bundles;
        for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p);
        return (await d.getFileHandle(parts.at(-1))).getFile();
      })());
    }
    return files.get(rel);
  }
  return {
    async read(rel, start = 0, end) {
      const f = await file(rel);
      return new Uint8Array(await f.slice(start, end ?? f.size).arrayBuffer());
    },
    async stamp() { const f = await file('_.index.bin'); return `${f.size}-${f.lastModified}`; },
  };
}

/** Files from <input type=file webkitdirectory>, as [path inside Bundles2, File] pairs. The page builds the
 *  pairs: webkitRelativePath does not survive postMessage, so a worker only sees bare file names. */
export function filesSource(pairs) {
  const files = new Map();
  for (const [rel, f] of pairs) files.set(rel.toLowerCase(), f);
  if (!files.has('_.index.bin')) throw new Error('no Bundles2/_.index.bin in the chosen folder');
  return {
    async read(rel, start = 0, end) {
      const f = files.get(rel.toLowerCase());
      if (!f) throw new Error(`missing ${rel}`);
      return new Uint8Array(await f.slice(start, end ?? f.size).arrayBuffer());
    },
    async stamp() { const f = files.get('_.index.bin'); return `${f.size}-${f.lastModified}`; },
  };
}

/** Development only: Bundles2 served over HTTP with Range support (site/dev.mjs). */
export function httpSource(base) {
  return {
    async read(rel, start = 0, end) {
      const headers = end !== undefined || start ? { Range: `bytes=${start}-${end !== undefined ? end - 1 : ''}` } : {};
      const r = await fetch(base + rel, { headers });
      if (!r.ok) throw new Error(`${rel}: ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    },
    async stamp() { return 'dev'; },
  };
}

// Bundle layout: i32 decompressed size @0, i32 chunk count @36, i32 granularity @40, i32 chunk sizes @60...
async function bundleHeader(source, name) {
  const h = await source.read(name, 0, 60);
  const dv = new DataView(h.buffer, h.byteOffset, h.byteLength);
  const size = dv.getInt32(0, true), count = dv.getInt32(36, true), gran = dv.getInt32(40, true);
  const t = await source.read(name, 60, 60 + count * 4);
  const tv = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const starts = new Float64Array(count + 1);
  starts[0] = 60 + count * 4;
  for (let i = 0; i < count; i++) starts[i + 1] = starts[i] + tv.getInt32(i * 4, true);
  return { size, count, gran, starts };
}

/** Decompress [offset, offset+size) of a bundle, reading only the chunks that overlap it. */
async function readSlice(source, name, hdr, offset, size) {
  const out = new Uint8Array(size);
  if (!size) return out;
  const first = Math.floor(offset / hdr.gran), last = Math.floor((offset + size - 1) / hdr.gran);
  const comp = await source.read(name, hdr.starts[first], hdr.starts[last + 1]);
  let o = 0;
  for (let i = first; i <= last; i++) {
    const raw = i === hdr.count - 1 ? (hdr.size - i * hdr.gran) : hdr.gran;
    const chunk = comp.subarray(hdr.starts[i] - hdr.starts[first], hdr.starts[i + 1] - hdr.starts[first]);
    const dec = Ooz.decompressUnsafe(chunk, raw);
    const begin = Math.max(offset - i * hdr.gran, 0), end = Math.min(offset + size - i * hdr.gran, raw);
    out.set(dec.subarray(begin, end), o);
    o += end - begin;
  }
  return out;
}

/** Decompress a bundle's leading bytes until `enough(bytes)` says the prefix is complete. */
async function readPrefix(source, name, hdr, enough) {
  let buf = new Uint8Array(Math.min(hdr.size, 4 * hdr.gran)), len = 0;
  // read compressed chunks in batches of 8 to keep the number of file reads low
  for (let i = 0; i < hdr.count; i += 8) {
    const last = Math.min(i + 8, hdr.count);
    const comp = await source.read(name, hdr.starts[i], hdr.starts[last]);
    for (let j = i; j < last; j++) {
      const raw = j === hdr.count - 1 ? (hdr.size - j * hdr.gran) : hdr.gran;
      if (len + raw > buf.length) {
        const next = new Uint8Array(Math.min(hdr.size, Math.max(buf.length * 2, len + raw)));
        next.set(buf.subarray(0, len)); buf = next;
      }
      buf.set(Ooz.decompressUnsafe(comp.subarray(hdr.starts[j] - hdr.starts[i], hdr.starts[j + 1] - hdr.starts[i]), raw), len);
      len += raw;
    }
    if (enough(buf.subarray(0, len))) break;
  }
  return buf.subarray(0, len);
}

// Index payload: i32 bundle count, bundles (i32 nameLen, name, i32 size)..., i32 file count, files (u64 hash,
// i32 bundle, i32 offset, i32 size)...  (the main index then has dirs + path reps, which we never need)
function parseBundlesAndFiles(idx) {
  const dv = new DataView(idx.buffer, idx.byteOffset, idx.byteLength);
  if (idx.length < 4) return null;
  const n = dv.getUint32(0, true);
  let o = 4;
  const names = [];
  for (let i = 0; i < n; i++) {
    if (o + 4 > idx.length) return null;
    const len = dv.getUint32(o, true);
    if (o + 8 + len > idx.length) return null;
    names.push(td.decode(idx.subarray(o + 4, o + 4 + len)) + '.bundle.bin');
    o += 8 + len;
  }
  if (o + 4 > idx.length) return null;
  const fc = dv.getUint32(o, true); o += 4;
  if (o + fc * 20 > idx.length) return null;
  return { names, files: idx.slice(o, o + fc * 20), end: o + fc * 20 };
}

function buildLookup({ names, files }) {
  // open-addressing hash table over the (u64) path hashes: millions of entries, so no Map/string keys
  const dv = new DataView(files.buffer, files.byteOffset, files.byteLength);
  const n = files.byteLength / 20;
  let cap = 1; while (cap < n * 2) cap <<= 1;
  const mask = cap - 1, lo32 = new Uint32Array(cap), hi32 = new Uint32Array(cap), slot = new Int32Array(cap).fill(-1);
  for (let i = 0; i < n; i++) {
    const lo = dv.getUint32(i * 20, true), hi = dv.getUint32(i * 20 + 4, true);
    let k = (lo ^ Math.imul(hi, 0x9e3779b1)) & mask;
    while (slot[k] !== -1) k = (k + 1) & mask;
    lo32[k] = lo; hi32[k] = hi; slot[k] = i;
  }
  return (p) => {
    const h = murmur64a(p.toLowerCase());
    const lo = (h[0] | h[1] << 8 | h[2] << 16 | h[3] << 24) >>> 0, hi = (h[4] | h[5] << 8 | h[6] << 16 | h[7] << 24) >>> 0;
    for (let k = (lo ^ Math.imul(hi, 0x9e3779b1)) & mask; slot[k] !== -1; k = (k + 1) & mask) {
      if (lo32[k] === lo && hi32[k] === hi) {
        const o = slot[k] * 20;
        return { bundle: names[dv.getUint32(o + 8, true)], offset: dv.getUint32(o + 12, true), size: dv.getUint32(o + 16, true) };
      }
    }
    return null;
  };
}

export class GameFS {
  constructor(source) { this.source = source; this.headers = new Map(); }

  async init(onProgress = () => {}) {
    const load = async (name) => {
      const hdr = await bundleHeader(this.source, name);
      let parsed = null;
      await readPrefix(this.source, name, hdr, (b) => { onProgress(name, b.length, hdr.size); return !!(parsed = parseBundlesAndFiles(b)); });
      if (!parsed) throw new Error(`could not read ${name}`);
      if (name === '_.index.bin') this.tail = { hdr, end: parsed.end };  // where the folder records start
      return buildLookup(parsed);
    };
    this.main = await load('_.index.bin');
    try { this.high = await load('_.index.high.bin'); } catch { this.high = null; }  // HighQ streaming copies
    return this;
  }

  header(name) {
    if (!this.headers.has(name)) {
      if (this.headers.size > 256) this.headers.delete(this.headers.keys().next().value);
      this.headers.set(name, bundleHeader(this.source, name));
    }
    return this.headers.get(name);
  }

  locate(p, { high = true } = {}) {
    p = p.replace(/\\/g, '/');
    return (high && this.high?.(p)) || this.main(p);
  }

  /**
   * Every file path under the given folders (lowercase, e.g. 'metadata/items/armours/'), from the main index's
   * folder records and packed path list (bundle scheme: dirs u64 hash, i32 offset, i32 size, i32 recursive size;
   * then an embedded bundle of path reps). Only the index tail is decompressed, once.
   */
  async listFiles(prefixes) {
    if (!this.paths) this.paths = (async () => {
      const { hdr, end } = this.tail;
      const tail = await readSlice(this.source, '_.index.bin', hdr, end, hdr.size - end);
      const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
      const n = dv.getUint32(0, true), dirs = tail.subarray(4, 4 + n * 20);
      const mem = tail.subarray(4 + n * 20);
      const src = { read: async (_n, a = 0, b) => mem.subarray(a, b ?? mem.length) };
      const ph = await bundleHeader(src, 'reps');
      const reps = await readSlice(src, 'reps', ph, 0, ph.size);
      return { dirs, reps };
    })();
    const { dirs, reps } = await this.paths;
    const dd = new DataView(dirs.buffer, dirs.byteOffset, dirs.byteLength);
    const rd = new DataView(reps.buffer, reps.byteOffset, reps.byteLength);
    const want = prefixes.map(p => p.toLowerCase());
    const out = [];
    for (let i = 0; i < dirs.length / 20; i++) {
      const off = dd.getUint32(i * 20 + 8, true), size = dd.getUint32(i * 20 + 12, true);
      // a record starts with BASE_MODE ON (0), sometimes OFF (0) at once; the first string carries the folder
      let k = off;
      while (k < off + size && rd.getInt32(k, true) === 0) k += 4;
      if (k >= off + size) continue;
      k += 4;
      const z = reps.indexOf(0, k);
      const first = td.decode(reps.subarray(k, Math.min(z, k + 200))).toLowerCase();
      if (!want.some(w => first.startsWith(w) || w.startsWith(first))) continue;
      for (const p of unpackPaths(reps.subarray(off, off + size))) {
        const l = p.toLowerCase();
        if (want.some(w => l.startsWith(w))) out.push(l);
      }
    }
    return out;
  }

  /** File bytes (full-res where a streaming copy exists), or null. */
  async readFile(p, opts) {
    const loc = this.locate(p, opts);
    if (!loc) return null;
    return readSlice(this.source, loc.bundle, await this.header(loc.bundle), loc.offset, loc.size);
  }

  async readText(p) {
    const b = await this.readFile(p);
    return b ? decodeText(b) : null;
  }
}

/** Packed path list: i32 index (0 toggles base mode), then a string appended to bases[index-1]. */
function unpackPaths(data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 0, baseMode = false, bases = [];
  const out = [];
  while (o + 4 <= data.length) {
    const i = dv.getInt32(o, true) - 1; o += 4;
    if (i === -1) { baseMode = !baseMode; if (baseMode) bases = []; continue; }
    const z = data.indexOf(0, o);
    let p = td.decode(data.subarray(o, z)); o = z + 1;
    if (i < bases.length) p = bases[i] + p;
    (baseMode ? bases : out).push(p);
  }
  return out;
}

export function decodeText(raw) {
  if (raw[0] === 0xff && raw[1] === 0xfe) return new TextDecoder('utf-16le').decode(raw.subarray(2));
  if (raw.length > 1 && raw[1] === 0) return new TextDecoder('utf-16le').decode(raw);
  if (raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) return td.decode(raw.subarray(3));
  return td.decode(raw);
}
