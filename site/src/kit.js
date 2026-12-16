// Runtime assets for the viewer, built from the visitor's own install (port of tools/export_kit.py).
// Same manifests as the local server's /web/*.json; GLBs live in this.glbs (name -> bytes) instead of files.
import { AoResolver } from './ao.js';
import { ModelKit } from './model.js';
import { readTable } from './tables.js';
import { decodeDds } from './dds.js';
import { encodePng } from './png.js';
import { Terrain } from './terrain.js';

const CHAR_RIG = 'Art/Models/CharactersFour/OneRig.ast';
const SLOTS = { 'Body Armour': 'body', Helmet: 'helmet', Gloves: 'gloves', Boots: 'boots', Shield: 'offhand', TowerShield: 'offhand',
  Buckler: 'offhand', Targe: 'offhand', CrestShield: 'offhand', Focus: 'offhand', Quiver: 'offhand' };
const WEAPONS = new Set(['One Hand Mace', 'Two Hand Mace', 'Warstaff', 'Crossbow', 'Spear', 'Bow', 'Two Hand Sword', 'One Hand Sword',
  'Dagger', 'One Hand Axe', 'Two Hand Axe', 'Flail', 'Wand', 'Staff', 'Sceptre', 'Claw', 'TrapTool']);
const HELD_SOCKET = { Bow: 'L_Weapon', offhand: 'L_Weapon', Quiver: 'Back' };

export const slug = (p) => p.toLowerCase().replace(/\\/g, '/').replace(/^metadata\//, '').replace(/\.ao$/, '')
  .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

export class Kit {
  constructor(fs, schema) {
    this.fs = fs; this.schema = schema;
    this.ao = new AoResolver(fs);
    this.model = new ModelKit(fs);
    this.areaModel = new ModelKit(fs, { maxTexture: 512 });  // backdrops: many textures, smaller mips
    this.terrain = new Terrain(fs, this);
    this.glbs = new Map();     // 'parts/x.glb' -> Promise<Uint8Array>
    this.memo = new Map();
  }

  once(key, fn) { if (!this.memo.has(key)) this.memo.set(key, fn()); return this.memo.get(key); }
  exists(p) { return !!this.fs.locate(p); }

  classes() {
    return this.once('classes', async () => {
      const rows = await readTable(this.fs, this.schema, 'Characters', ['Id', 'Name', 'AOFile', 'Gender']);
      const out = [];
      for (const r of rows) {
        const m = /^Metadata\/Characters\/(\w+?)\/\w+?Four(B?)\.ao$/i.exec(r.AOFile || '');
        if (!m || !r.Name || out.some(c => c.key === r.Name.toLowerCase())) continue;
        out.push({ key: r.Name.toLowerCase(), name: r.Name, ao: r.AOFile, attr: m[1] + m[2].toUpperCase(), gender: r.Gender || 'M' });
      }
      return out;
    });
  }

  catalog() {
    return this.once('catalog', async () => {
      const [B, V, C] = await Promise.all([
        readTable(this.fs, this.schema, 'BaseItemTypes', ['Id', 'Name', 'ItemClass', 'ItemVisualIdentity', 'DropLevel']),
        readTable(this.fs, this.schema, 'ItemVisualIdentity', ['Id', 'DDSFile', 'AOFile', 'AOFile2']),
        readTable(this.fs, this.schema, 'ItemClasses', ['Id', 'Name'])]);
      const items = [];
      // art -> wearable entry (armour: per-attribute variants of the drop .ao; held: the held .ao and its socket)
      const dress = (it, v) => {
        if (['body', 'helmet', 'gloves', 'boots'].includes(it.slot)) {
          it.variants = this.armourVariants(v.AOFile);
          return Object.keys(it.variants).length ? it : null;
        }
        const held = v.AOFile2 || v.AOFile;
        if (!held) return null;
        it.held = held;
        it.socket = HELD_SOCKET[it.cls] || HELD_SOCKET[it.slot] || 'R_Weapon';
        return it;
      };
      const dirs = [];  // base art folders -> item class, to place uniques (the stash type "Sword" mixes one and two hand)
      for (const b of B) {
        if (b.ItemClass == null || !b.Name) continue;
        const cls = C[b.ItemClass]?.Id;
        const slot = SLOTS[cls] || (WEAPONS.has(cls) ? 'mainhand' : null);
        if (!slot) continue;
        const v = V[b.ItemVisualIdentity];
        if (!v) continue;
        const it = dress({ id: b.Id, name: b.Name, cls, slot, level: b.DropLevel || 0, icon: v.DDSFile }, v);
        if (!it) continue;
        items.push(it);
        if (v.AOFile) dirs.push([v.AOFile.toLowerCase().split('/').slice(0, -1), cls, slot]);
      }
      const classOf = (ao) => {
        const segs = ao.toLowerCase().split('/').slice(0, -1);
        let best = 3, votes = new Map();
        for (const [d, cls, slot] of dirs) {
          let k = 0;
          while (k < d.length && k < segs.length && d[k] === segs[k]) k++;
          if (k > best) { best = k; votes = new Map(); }
          if (k === best) votes.set(cls, [(votes.get(cls)?.[0] || 0) + 1, slot]);
        }
        return [...votes].sort((a, b) => b[1][0] - a[1][0])[0];
      };
      try {
        const [U, W] = await Promise.all([
          readTable(this.fs, this.schema, 'UniqueStashLayout', ['WordsKey', 'ItemVisualIdentityKey', 'IsAlternateArt']),
          readTable(this.fs, this.schema, 'Words', ['Text'])]);
        const seen = new Set();
        U.forEach((u, row) => {
          const name = W[u.WordsKey]?.Text, v = V[u.ItemVisualIdentityKey];
          if (!name || !v?.AOFile) return;
          const key = `${name}|${v.AOFile}`.toLowerCase();
          if (seen.has(key)) return;
          seen.add(key);
          const c = classOf(v.AOFile);
          if (!c) return;
          const it = dress({ id: `U${row}`, name: u.IsAlternateArt ? `${name} (alternate art)` : name, cls: c[0], slot: c[1][1],
            level: 0, icon: v.DDSFile, unique: true }, v);
          if (it) items.push(it);
        });
      } catch (e) { console.warn('uniques unavailable', e); }
      const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
      items.sort((a, b) => cmp(a.slot, b.slot) || cmp(a.cls, b.cls) || a.level - b.level || cmp(a.name, b.name));
      return items;
    });
  }

  armourVariants(dropAo) {
    if (!dropAo || !/drop\.ao$/i.test(dropAo)) return {};
    const stem = dropAo.replace(/(Body)?Drop\.ao$/i, '');
    const out = {};
    for (const attr of ['Str', 'StrDex', 'StrInt', 'Dex', 'DexInt', 'Int'])
      for (const suffix of [attr, 'Body' + attr])
        for (const b of ['', 'B']) {
          const p = `${stem}${suffix}${b}.ao`;
          if (!out[attr + b] && this.exists(p)) out[attr + b] = p;
        }
    return out;
  }

  glb(name, make) {
    if (!this.glbs.has(name)) this.glbs.set(name, make());
    return this.glbs.get(name);
  }

  /** One .ao (and its attached objects) as part GLBs -> manifest node. */
  async part(aoPath, at, parentRig, alias = null, depth = 0) {
    const r = await this.ao.resolve(aoPath);
    const node = { ao: aoPath, at, alias, hiding: r.hiding, aliases: r.aliases, hide_segments: r.hide_segments,
      attach_bone: r.attach_bone, children: [] };
    if (r.missing) { node.error = 'missing .ao'; return node; }
    const own = r.skeleton;
    if (r.skins.length) {
      const rel = `parts/${slug(aoPath)}.glb`;
      try {
        await this.glb(rel, async () => (await this.model.exportGlb(own || parentRig, r.skins,
          { convertRoot: false, splitShapes: true, name: slug(aoPath) })).glb);
        node.glb = rel; node.rig = own ? 'own' : 'parent';
        if (own) node.root_bone = (await this.model.bones(own))[0].name;
      } catch (e) {
        this.glbs.delete(rel);
        node.error = `${e.name}: ${e.message}`;
      }
    }
    if (depth < 4) for (const a of r.attachments) node.children.push(await this.part(a.ao, a.at, own || parentRig, a.alias, depth + 1));
    return node;
  }

  char(key) {
    return this.once(`char:${key}`, async () => {
      const c = (await this.classes()).find(x => x.key === key);
      if (!c) throw new Error(`unknown class ${key}`);
      const r = await this.ao.resolve(c.ao);
      const rig = r.skeleton || CHAR_RIG;
      const rel = `chars/${key}.glb`;
      let info;
      await this.glb(rel, async () => { info = await this.model.exportGlb(rig, r.skins, { convertRoot: true, splitShapes: true, name: key }); return info.glb; });
      const defaults = [];
      for (const a of r.attachments) defaults.push(await this.part(a.ao, a.at, rig, a.alias));
      return { key, attr: c.attr, glb: rel, rig, aliases: r.aliases, sockets: r.sockets, defaults, bones: info.bones,
        shapes: info.meshes.flatMap(m => m.shapes) };
    });
  }

  item(itemId, key) {
    return this.once(`item:${itemId}:${key}`, async () => {
      const it = (await this.catalog()).find(i => i.id === itemId);
      if (!it) throw new Error(`unknown item ${itemId}`);
      const attr = (await this.classes()).find(c => c.key === key)?.attr;
      let root;
      if (it.variants) {
        const v = it.variants;  // B bodies fall back to their attribute's base variant
        const ao = v[attr] || v[attr.replace(/B$/, '')] || Object.values(v)[0];
        root = await this.part(ao, '<root>', CHAR_RIG);
      } else root = await this.part(it.held, it.socket, CHAR_RIG);
      return { item: it, part: root };
    });
  }

  anims(set) {
    const ast = set !== 'base' ? `Art/Models/CharactersFour/Animations/${set}/OneRig.ast` : CHAR_RIG;
    const rel = `anims/${set.toLowerCase()}.glb`;
    return this.glb(rel, async () => (await this.model.exportGlb(CHAR_RIG, [], { convertRoot: true, animations: [ast], name: set })).glb)
      .then(() => ({ glb: rel }));
  }

  /** Inventory art -> small PNG bytes (or null). */
  icon(dds, size = 64) {
    return this.once(`icon:${dds}`, async () => {
      const b = await this.fs.readFile(dds);
      const img = b && decodeDds(b, size * 2);
      if (!img) return null;
      // fit into size x 2*size (item art is up to 2x4 cells), nearest downscale
      const s = Math.min(1, size / img.width, (size * 2) / img.height);
      const w = Math.max(1, Math.round(img.width * s)), h = Math.max(1, Math.round(img.height * s));
      const out = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const sx = Math.min(img.width - 1, (x / s) | 0), sy = Math.min(img.height - 1, (y / s) | 0);
        out.set(img.data.subarray((sy * img.width + sx) * 4, (sy * img.width + sx) * 4 + 4), (y * w + x) * 4);
      }
      return encodePng(out, w, h);
    });
  }
}
