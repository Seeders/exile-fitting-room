// Runtime assets for the viewer, built from the visitor's own install (port of tools/export_kit.py).
// Same manifests as the local server's /web/*.json; GLBs live in this.glbs (name -> bytes) instead of files.
import { AoResolver } from './ao.js';
import { ModelKit, Glb } from './model.js';
import { readTable } from './tables.js';
import { decodeDds } from './dds.js';
import { encodePng } from './png.js';
import { Terrain } from './terrain.js';
import { fit, retarget, poe1Rig } from './retarget.js';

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
    // older (PoE1-era) cosmetics are weighted to the PoE1 skeleton: move them onto the PoE2 rig
    this.model.adapt = async (sm, mesh, rig) => {
      if (rig !== CHAR_RIG) return mesh;
      const b2 = await this.model.bones(CHAR_RIG), f2 = fit(mesh, b2);
      if (f2 < 15) return mesh;
      let b1;
      try { b1 = await this.model.bones(poe1Rig(sm)); } catch { return mesh; }
      return fit(mesh, b1) < f2 * 0.5 ? retarget(mesh, b1, b2) : mesh;
    };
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
      try { items.push(...await this.cosmetics(items, V, classOf, dress)); } catch (e) { console.warn('cosmetics unavailable', e); }
      const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
      items.sort((a, b) => cmp(a.slot, b.slot) || cmp(a.cls, b.cls) || a.level - b.level || cmp(a.name, b.name));
      return items;
    });
  }

  /**
   * Cosmetic skins (supporter packs, shop items): armour sets are art folders with the same per-attribute .ao
   * variants as normal armour; weapon/shield/quiver skins are .ao files under 'microtransactions' folders. The
   * game keeps their shop names and icons in MtxTypes + ItemVisualIdentity, matched here by name (no table
   * links them), else the folder name is shown.
   */
  async cosmetics(items, V, classOf, dress) {
    const ARMOUR = { helmets: 'helmet', bodyarmours: 'body', gloves: 'gloves', boots: 'boots' };
    const CLS = { helmet: 'Helmet', body: 'Body Armour', gloves: 'Gloves', boots: 'Boots' };
    const paths = await this.fs.listFiles(['metadata/items/armours/', 'metadata/items/weapons/', 'metadata/items/quivers/',
      'metadata/effects/microtransactions/bodyarmours/wings/', 'metadata/effects/microtransactions/head/']);
    const used = new Set();  // art folders already shown as base items or uniques
    for (const it of items) for (const p of [...Object.values(it.variants || {}), it.held || '']) if (p) used.add(p.toLowerCase().replace(/\/[^/]*$/, ''));
    // shop names + icons
    const [M] = await Promise.all([readTable(this.fs, this.schema, 'MtxTypes', ['Id', 'Name', 'Type'])]);
    const iconOf = new Map(V.filter(v => /^Microtransaction/i.test(v.Id || '')).map(v => [v.Id.toLowerCase().replace(/_$/, ''), v.DDSFile]));
    const SLOTWORDS = /(bodyarmour|armour|armor|helmet|helm|hat|hood|mask|gloves|glove|boots|boot|body|set|weapons?|held|twohand|onehand|[12]h|sword|axe|mace|maul|hammer|bow|crossbow|staff|qstaff|quarterstaff|warstaff|wand|dagger|claw|spear|sceptre|scepter|flail|shield|focus|quiver|\d+)$/;
    const key = (s) => { s = s.toLowerCase().replace(/^microtransaction/, '').replace(/[^a-z0-9]/g, ''); let t; do { t = s; s = s.replace(SLOTWORDS, ''); } while (s !== t && s.length > 3); return s; };
    const shop = {};  // slot type -> [key, name, icon]
    for (const m of M) {
      const t = (m.Type || '').replace(/ and Attachment$/, '');
      const slot = { 'Helmet Skin': 'helmet', 'Body Armour Skin': 'body', 'Gloves Skin': 'gloves', 'Boots Skin': 'boots',
        'Body Armour Attachment': 'back', 'Helmet Attachment': 'headattach',
        'Shield Skin': 'offhand', 'Buckler Skin': 'offhand', 'Quiver Skin': 'offhand' }[t] || (/^(Weapon|Sword|Axe|Mace|Bow|Crossbow|Staff|Wand|Dagger|Sceptre|Flail|Maul) Skin$/.test(t) ? 'mainhand' : null);
      if (!slot || !m.Name) continue;
      const id = m.Id.split('/').pop();
      (shop[slot] ??= []).push([key(id), m.Name, iconOf.get(id.toLowerCase()) || null]);
    }
    // best shop entry for an art name: exact key, else the longest shared prefix (6+ letters); ties go to the
    // entry whose name says the weapon kind ("Winter Dragon Bow" over "Winter Dragon Sword" for a bow)
    const nameFor = (slot, stem, kind = '') => {
      const k = key(stem);
      if (k.length < 4) return null;
      const word = kind.toLowerCase().split(' ').pop();
      let best = null, bs = 0;
      for (const c of shop[slot] || []) {
        let l = c[0] === k ? 1000 : c[0].length >= 6 && k.length >= 6 && (k.startsWith(c[0]) || c[0].startsWith(k)) ? Math.min(c[0].length, k.length) : 0;
        if (!l) continue;
        if (word && c[1].toLowerCase().includes(word)) l += 0.5;
        if (l > bs) { bs = l; best = c; }
      }
      return best;
    };
    const pretty = (s) => s.replace(/held$|\.ao$/g, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const out = [], seen = new Set();
    // armour sets: metadata/items/armours/<slot folder>/<set>/<stem><Attr>[B].ao
    const sets = new Map();
    for (const p of paths) {
      const seg = p.split('/');
      const slot = ARMOUR[seg[3]];
      // <set>/<piece>.ao, or <set>/<colour>/<piece>.ao for recoloured sets
      if (!slot || seg.length < 6 || seg.length > 7 || seg[4] === 'armoursfour' || seg[4] === 'helmetattachments' && seg.length !== 6 || seg.includes('attachments') || seg.includes('controllers')) continue;
      const m = /^(.+?)(strdex|strint|dexint|str|dex|int)(b)?\.ao$/.exec(seg.at(-1));
      if (!m) continue;
      const dir = seg.slice(0, -1).join('/');
      if (used.has(dir)) continue;
      const attr = { strdex: 'StrDex', strint: 'StrInt', dexint: 'DexInt', str: 'Str', dex: 'Dex', int: 'Int' }[m[2]] + (m[3] ? 'B' : '');
      if (!sets.has(dir)) sets.set(dir, { slot, folder: seg.slice(4, -1).join(' '), variants: {} });
      sets.get(dir).variants[attr] ??= p;
    }
    for (const [dir, st] of sets) {
      const c = nameFor(st.slot, st.folder.replace(/ /g, ''));
      out.push({ id: 'C:' + dir.split('/').slice(3).join('/'), name: c?.[1] || pretty(st.folder), cls: CLS[st.slot], slot: st.slot,
        level: 0, icon: c?.[2] || null, cosmetic: true, variants: st.variants });
    }
    // held skins: weapons, shields, foci, quivers
    const KIND = [[/crossbow/, 'Crossbow'], [/bow/, 'Bow'], [/qstaff|quarterstaff|warstaff/, 'Warstaff'], [/staff/, 'Staff'],
      [/2hsword|twohandsword/, 'Two Hand Sword'], [/2haxe|twohandaxe/, 'Two Hand Axe'], [/2hmace|maul|hammer|twohandmace/, 'Two Hand Mace'],
      [/sword/, 'One Hand Sword'], [/axe/, 'One Hand Axe'], [/sceptre|scepter/, 'Sceptre'], [/flail/, 'Flail'], [/mace/, 'One Hand Mace'],
      [/wand/, 'Wand'], [/dagger/, 'Dagger'], [/claw/, 'Claw'], [/spear/, 'Spear'], [/focus/, 'Focus'], [/quiver/, 'Quiver'], [/shield|buckler/, 'Shield']];
    const held = paths.filter(p => p.includes('/microtransactions/') && p.endsWith('.ao') && !p.includes('/attachments/')
      && !/(drop|scabbard|sheath|controller|effect|arrow|projectile|base|_trl|_fx|aura_|beam)(held)?\.ao$/.test(p.split('/').pop()) && !p.includes('/fx/'));
    const stems = new Set(held.map(p => p.replace(/held\.ao$/, '.ao')));
    for (const p of held) {
      if (!p.endsWith('held.ao') && stems.has(p) && held.includes(p.replace(/\.ao$/, 'held.ao'))) continue;  // the held copy wins
      const file = p.split('/').pop().replace(/\.ao$/, '');
      const rest = p.split('/microtransactions/')[1];
      let cls = null, slot = null;
      if (!/^metadata\/items\/weapons\/microtransactions\//.test(p)) { const c = classOf(p); if (c) { cls = c[0]; slot = c[1][1]; } }
      if (!cls) { const k = KIND.find(([re]) => re.test(rest)); if (k) cls = k[1]; }
      if (!cls) continue;
      if (!slot) slot = ['Focus', 'Quiver', 'Shield'].includes(cls) ? 'offhand' : 'mainhand';
      if (cls === 'Shield') cls = 'TowerShield';
      const dedupe = p.replace(/held\.ao$/, '');
      if (seen.has(dedupe) || used.has(p.replace(/\/[^/]*$/, '')) && !p.includes('/microtransactions/')) continue;
      seen.add(dedupe);
      const c = nameFor(slot, file, cls.replace('TowerShield', 'Shield').replace('Warstaff', 'Staff'));
      const it = { id: 'C:' + p.slice('metadata/items/'.length), name: c?.[1] || pretty(file), cls, slot, level: 0,
        icon: c?.[2] || null, cosmetic: true, held: p };
      it.socket = { Bow: 'L_Weapon', Quiver: 'Back' }[cls] || (slot === 'offhand' ? 'L_Weapon' : 'R_Weapon');
      out.push(it);
    }
    // back attachments (wings, capes: own skeleton, hung on the back) and head attachments (horns, masks, halos)
    const ATTR = /(strdex|strint|dexint|str|dex|int)(b)?(held)?\.ao$/;
    const FX = /(_fx|fx_|audioevent|trail|_trl|explosion|controller|glow|particle|spawn|effect|_end|_start|_loop|death|attachmentbase)/;
    const groups = new Map();  // item key -> { slot, at, name, aos: {attr|'': ao} }
    for (const p of paths) {
      const seg = p.split('/');
      const file = seg.at(-1);
      if (!file.endsWith('.ao') || seg.includes('attachments') || seg.includes('attachment') || seg.includes('fx') || FX.test(file)) continue;
      let slot, at, setDir;
      if (p.startsWith('metadata/items/armours/capes/') && seg.length >= 6 && seg.length <= 7) { slot = 'back'; at = 'Back'; setDir = seg.slice(4, -1); }
      else if (p.startsWith('metadata/effects/microtransactions/bodyarmours/wings/') && seg.length >= 7 && seg.length <= 8) { slot = 'back'; at = 'Back'; setDir = seg.slice(5, -1); }
      else if (p.startsWith('metadata/items/armours/helmetattachments/') && seg.length === 6) { slot = 'headattach'; at = '<root>'; setDir = [seg[4]]; }
      else if (p.startsWith('metadata/effects/microtransactions/head/') && seg.length <= 6) { slot = 'headattach'; at = 'Head_Attachment'; setDir = seg.slice(4, -1); }
      else continue;
      const am = ATTR.exec(file);
      const stem = am ? file.slice(0, am.index) : file.replace(/(held)?\.ao$/, '');
      const key = slot + '|' + seg.slice(0, -1).join('/') + '|' + stem;
      if (!groups.has(key)) groups.set(key, { slot, at, stem, setDir, dir: seg.slice(0, -1).join('/'), aos: {} });
      const attr = am ? { strdex: 'StrDex', strint: 'StrInt', dexint: 'DexInt', str: 'Str', dex: 'Dex', int: 'Int' }[am[1]] + (am[2] ? 'B' : '') : '';
      groups.get(key).aos[attr] ??= p;
    }
    // keep pieces that have something to show (a skinned or fixed mesh), checked in parallel
    const checks = await Promise.all([...groups.values()].map(async (gr) => {
      const r = await this.ao.resolve(Object.values(gr.aos)[0]).catch(() => null);
      return r && (r.skins.length || r.fixed.length) ? gr : null;
    }));
    const perDir = {};
    for (const gr of checks) if (gr) perDir[gr.dir] = (perDir[gr.dir] || 0) + 1;
    for (const gr of checks) {
      if (!gr) continue;
      const label = perDir[gr.dir] > 1 ? gr.stem : gr.setDir.join(' ') || gr.stem;
      const c = nameFor(gr.slot, label.replace(/ /g, ''));
      const it = { id: 'C:' + (Object.values(gr.aos)[0]).slice('metadata/'.length).replace(/(strdex|strint|dexint|str|dex|int)(b)?(held)?\.ao$/, ''),
        name: c?.[1] || pretty(label), cls: gr.slot === 'back' ? (/wings/.test(gr.dir) ? 'Wings' : 'Cape') : 'Head Attachment',
        slot: gr.slot, level: 0, icon: c?.[2] || null, cosmetic: true, socket: gr.at };
      const attrs = Object.keys(gr.aos).filter(Boolean);
      if (attrs.length) it.variants = gr.aos; else it.held = gr.aos[''];
      out.push(it);
    }
    // the same shop name on several pieces (colour variants): number them
    const count = {};
    const k = (it) => it.cls + '|' + it.name;
    for (const it of out) count[k(it)] = (count[k(it)] || 0) + 1;
    const n = {};
    for (const it of out) if (count[k(it)] > 1) it.name += ` (${n[k(it)] = (n[k(it)] || 0) + 1})`;
    return out;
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
    else if (r.fixed.length) {  // static (unskinned) mesh, e.g. some weapon skins: hangs off its socket like an own-rig part
      const rel = `parts/${slug(aoPath)}.glb`;
      try {
        await this.glb(rel, async () => {
          const glb = new Glb();
          const prims = [];
          for (const f of r.fixed) for (const p of await this.terrain.fmtMeshes(f)) prims.push(await this.terrain.prim(glb, p));
          if (!prims.length) throw new Error('no fixed mesh');
          glb.g.meshes.push({ name: slug(aoPath), primitives: prims });
          glb.g.nodes.push({ name: slug(aoPath), mesh: 0 });
          glb.g.scenes[0].nodes = [0];
          return glb.write();
        });
        node.glb = rel; node.rig = 'own';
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
        root = await this.part(ao, it.socket || '<root>', CHAR_RIG);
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
