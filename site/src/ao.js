// Parse and resolve PoE2 animated-object (.ao) text files (port of tools/poe_ao.py).
// An .ao is brace-structured text: `version 3`, `extends "Metadata/Parent"`, `Section { key = "value" Sub { ... } }`.
// Event scripts (`on_x = { ... }`) are skipped.
// '...' holds multi-line JSON (RenderPasses): one token, or its braces would end the enclosing section
const TOKEN = /"(?:[^"\\]|\\.)*"|'[^']*'|[{}=]|[^\s{}="']+/g;

export function parse(text) {
  const toks = text.match(TOKEN) || [];
  let ext = null;
  const entries = [], stack = [];
  const n = toks.length;
  let i = 0;
  while (i < n) {
    const t = toks[i];
    if (t === 'version') { i += 2; continue; }
    if (t === 'extends') { ext = toks[i + 1].replace(/^"|"$/g, ''); i += 2; continue; }
    if (t === '}') { stack.pop(); i++; continue; }
    if (i + 1 < n && toks[i + 1] === '{') { stack.push(t); i += 2; continue; }
    if (i + 1 < n && toks[i + 1] === '=') {
      if (i + 2 < n && toks[i + 2] === '{') {  // script block: skip to matching brace
        let depth = 0, j = i + 2;
        for (; j < n; j++) {
          if (toks[j] === '{') depth++;
          else if (toks[j] === '}' && --depth === 0) break;
        }
        i = j + 1;
        continue;
      }
      let val = i + 2 < n ? toks[i + 2] : '';
      if (val.startsWith('"')) val = val.slice(1, -1);
      else if (val === '}') { entries.push([stack.join('/'), t, '']); i += 2; continue; }
      entries.push([stack.join('/'), t, val]);
      i += 3;
      continue;
    }
    i++;  // stray token
  }
  return { ext, entries };
}

const splitList = (s) => s.split(',').map(x => x.trim()).filter(Boolean);

export class AoResolver {
  constructor(fs) { this.fs = fs; this.cache = new Map(); }

  load(path) {
    const key = path.toLowerCase();
    if (!this.cache.has(key)) this.cache.set(key, this.fs.readText(path).then(t => t == null ? null : parse(t)));
    return this.cache.get(key);
  }

  /** Flatten an .ao and its extends chain (same shape as poe_ao.resolve). */
  async resolve(path, depth = 0) {
    const out = { path, skins: [], skeleton: null, attachments: [], aliases: {}, sockets: {}, hiding: {},
      hide_segments: [], attach_bone: null, fixed: [], missing: false };
    const parsed = await this.load(path);
    if (!parsed) { out.missing = true; return out; }
    const { ext, entries } = parsed;
    if (ext && ext.toLowerCase() !== 'nothing' && depth < 16) {
      const base = await this.resolve(/\.ao$/i.test(ext) ? ext : ext + '.ao', depth + 1);
      out.skins = [...base.skins];
      out.skeleton = base.skeleton;
      out.attachments = [...base.attachments];
      out.aliases = { ...base.aliases };
      out.sockets = Object.fromEntries(Object.entries(base.sockets).map(([k, v]) => [k, { ...v }]));
      out.hiding = Object.fromEntries(Object.entries(base.hiding).map(([k, v]) => [k, [...v]]));
      out.hide_segments = [...base.hide_segments];
      out.attach_bone = base.attach_bone;
      out.fixed = [...base.fixed];
    }
    let sock = null;
    for (const [sec, k, v] of entries) {
      if (sec === 'BaseAnimationEvents' && k === 'attach_bone_override') out.attach_bone = v;
      else if (sec === 'AttachedAnimatedObject') {
        if (k === 'clear_inherited_attached_objects' && v === 'true') out.attachments = [];
        else if (k === 'attached_object') {
          const m = /^(\S+)\s+(\S+)(?:\s+alias\s+(\S+))?/.exec(v);
          if (m) out.attachments.push({ at: m[1], ao: m[2], alias: m[3] ?? null });
        }
      } else if (sec === 'client/SkinMesh') {
        if (k === 'skin') out.skins.push(v);
        else if (k === 'remove_skin') out.skins = out.skins.filter(s => s.toLowerCase() !== v.toLowerCase());
        else if (k === 'alias') {
          const sp = v.indexOf(' ');
          const name = sp < 0 ? v : v.slice(0, sp);
          out.aliases[name] = splitList(sp < 0 ? '' : v.slice(sp + 1));
        } else if (k === 'hide_segments') out.hide_segments.push(...splitList(v));
      } else if (sec === 'client/FixedMesh') {
        if (k === 'fixed_mesh') out.fixed.push(v);
      } else if (sec === 'client/ClientAnimationController') {
        if (k === 'skeleton') out.skeleton = v;
        else if (k === 'socket') sock = (out.sockets[v] ??= {});
        else if (sock && ['parent', 'translation', 'rotation', 'scale', 'ignore_parent_axis', 'ignore_parent_rotation'].includes(k)) {
          sock[k] = ['translation', 'rotation', 'scale'].includes(k) ? v.split(/\s+/).filter(Boolean).map(Number) : v;
        }
      } else if (sec === 'client/ObjectHiding') {
        if (k.startsWith('add_')) (out.hiding[k.slice(4)] ??= []).push(...splitList(v));
        else out.hiding[k] = splitList(v);
      }
    }
    return out;
  }
}
