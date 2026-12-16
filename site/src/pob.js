// Path of Building (PoE2) builds: share codes, links and XML -> class, gear and headline stats.
// Port of parseBuildXml in viewer/server.mjs; runs in the browser.
const POB_SLOT = { 'Weapon 1': 'mainhand', 'Weapon 2': 'offhand', Helmet: 'helmet', 'Body Armour': 'body', Gloves: 'gloves', Boots: 'boots' };
const attrs = (tag) => Object.fromEntries([...tag.matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
const unxml = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// Same sites PoB's import tab knows (Modules/BuildSiteTools.lua): link -> raw code URL
const SITES = [
  [/pobb\.in\/(?:pob\/)?([\w-]+)/, (id) => `https://pobb.in/pob/${id}`],
  [/poe2?\.ninja\/(?:poe2\/)?pob\/(?:raw\/)?([\w-]+)/, (id) => `https://poe.ninja/poe2/pob/raw/${id}`],
  [/pob\.codes\/b\/([\w-]+)/, (id) => `https://api.pob.codes/${id}/raw`],
  [/maxroll\.gg\/poe2\/pob\/([\w-]+)/, (id) => `https://maxroll.gg/poe2/api/pob/${id}`],
  [/poe2db\.tw\/pob\/([\w-]+)/, (id) => `https://poe2db.tw/pob/${id}/raw`],
  [/pastebin\.com\/(?:raw\/)?(\w+)/, (id) => `https://pastebin.com/raw/${id}`],
];

async function inflate(bytes) {
  for (const fmt of ['deflate', 'deflate-raw']) {
    try {
      const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(fmt));
      return new TextDecoder().decode(await new Response(s).arrayBuffer());
    } catch { /* try the next format */ }
  }
  throw new Error('not a Path of Building code');
}

/** PoB export code (url-safe base64 of zlib'd XML) -> XML. */
export async function decodeCode(code) {
  const b64 = code.trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const bin = atob(b64 + '='.repeat((4 - b64.length % 4) % 4));
  return inflate(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

/** Text a visitor pasted or dropped: XML, a code, or a link to a build site -> XML. */
export async function toXml(input) {
  const s = input.trim();
  if (s.startsWith('<')) return s;
  for (const [re, raw] of SITES) {
    const m = re.exec(s);
    if (!m) continue;
    let r;
    try { r = await fetch(raw(m[1])); } catch {
      throw new Error('That site does not allow other pages to read its builds. Open the link, copy the build code, and paste the code here.');
    }
    if (!r.ok) throw new Error(`build site answered ${r.status}`);
    const text = (await r.text()).trim();
    return text.startsWith('<') ? text : decodeCode(text);
  }
  if (/^https?:/i.test(s)) throw new Error('Unknown build site. Paste the Path of Building code instead.');
  return decodeCode(s);
}

/** Best catalogue match for a PoB item's text (rare/unique: base line; magic: longest contained base name). */
function itemBase(text, names) {
  const lines = unxml(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const rarity = (/^Rarity: (\w+)/.exec(lines[0]) || [])[1] || 'NORMAL';
  const name = lines[1] || '';
  let base = (rarity === 'RARE' || rarity === 'UNIQUE') ? lines[2] : name;
  base = (base || '').replace(/^Superior /, '');
  let it = names.get(base);
  if (!it) {
    let best = '';
    for (const n of names.keys()) if (n.length > best.length && base.includes(n)) best = n;
    it = best ? names.get(best) : null;
  }
  return { rarity, name, base, item: it };
}

/** XML -> { className, ascendancy, level, char, skill, stats, slots: {slot: {id, rarity, name, base, cls}}, unmatched } */
export function parseBuildXml(xml, catalog, classes) {
  if (!/<PathOfBuilding2?\b/.test(xml) && !/<Build /.test(xml)) throw new Error('not a Path of Building build');
  const names = new Map(), uniques = new Map();
  for (const it of catalog) {
    const m = it.unique ? uniques : names;
    if (!m.has(it.name)) m.set(it.name, it);
  }
  const b = attrs(/<Build [^>]*>/.exec(xml)?.[0] || '');
  const stats = {};
  for (const m of xml.matchAll(/<PlayerStat [^>]*>/g)) { const a = attrs(m[0]); stats[a.stat] = Number(a.value); }
  const items = {};
  for (const m of xml.matchAll(/<Item [^>]*?\bid="(\d+)"[^>]*>([\s\S]*?)<\/Item>/g)) items[m[1]] = m[2].replace(/<[^>]+>/g, '');
  const itemsTag = attrs(/<Items [^>]*>/.exec(xml)?.[0] || '');
  const setRe = new RegExp(`<ItemSet [^>]*id="${itemsTag.activeItemSet || 1}"[^>]*>([\\s\\S]*?)</ItemSet>`);
  const setXml = setRe.exec(xml)?.[1] || xml;
  const slots = {}, unmatched = [];
  for (const m of setXml.matchAll(/<Slot [^>]*>/g)) {
    const a = attrs(m[0]);
    const slot = POB_SLOT[a.name];
    if (!slot || !items[a.itemId]) continue;
    const r = itemBase(items[a.itemId], names);
    const u = r.rarity === 'UNIQUE' ? uniques.get(r.name) : null;  // a unique wears its own art, not its base's
    if (u && (u.slot === slot || slot === 'offhand')) slots[slot] = { id: u.id, rarity: r.rarity, name: r.name, base: r.base, cls: u.cls };
    else if (r.item) slots[slot] = { id: r.item.id, rarity: r.rarity, name: r.name, base: r.item.name, cls: r.item.cls };
    else unmatched.push(`${a.name}: ${r.name} (${r.base})`);
  }
  // main skill: Build.mainSocketGroup-th Skill of the active skill set; its mainActiveSkill-th non-support gem
  const skillsTag = attrs(/<Skills [^>]*>/.exec(xml)?.[0] || '');
  const ssRe = new RegExp(`<SkillSet [^>]*id="${skillsTag.activeSkillSet || 1}"[^>]*>([\\s\\S]*?)</SkillSet>`);
  const setBody = ssRe.exec(xml)?.[1] || xml;
  const groups = [...setBody.matchAll(/<Skill [^>]*>([\s\S]*?)<\/Skill>/g)].map(g => g[1]);
  const gi = (Number(b.mainSocketGroup) || 1) - 1;
  const actives = [...(groups[gi] || '').matchAll(/<Gem [^>]*>/g)].map(g => attrs(g[0]))
    .filter(g => g.enabled !== 'false' && !/Support/.test(g.skillId || g.gemId || ''));
  const gTag = /<Skill [^>]*>/.exec(setBody.split('</Skill>')[gi] || '');
  const main = actives[(Number(attrs(gTag?.[0] || '').mainActiveSkill) || 1) - 1] || actives[0];
  const char = classes.find(c => c.name.toLowerCase() === String(b.className || '').toLowerCase())?.key || null;
  return { className: b.className, ascendancy: b.ascendClassName, level: Number(b.level) || null, char,
    skill: main ? unxml(main.nameSpec || '') : null, stats, slots, unmatched };
}
