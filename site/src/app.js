// Web build of the PoE2 Dummy viewer. Models come from the visitor's own Path of Exile 2 install, read and
// converted in a worker on their machine: this site never hosts or uploads game files.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { LUTPass } from 'three/addons/postprocessing/LUTPass.js';
import { Loadout } from '../../viewer/loadout.js';
import { toXml, parseBuildXml } from './pob.js';

const q = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const SLOTS = ['mainhand', 'offhand', 'helmet', 'body', 'gloves', 'boots', 'back', 'headattach'];
const SLOT_NAMES = { mainhand: 'Main hand', offhand: 'Off hand', helmet: 'Helmet', body: 'Body armour', gloves: 'Gloves', boots: 'Boots', back: 'Wings / cape', headattach: 'Head attachment' };
// weapon class -> character animation set (Art/Models/CharactersFour/Animations/<set>)
const ANIM_FOR = {
  'Two Hand Sword': 'base2hsword', 'Two Hand Axe': 'base2hsword', 'Two Hand Mace': 'basemaul', Bow: 'basebow',
  Crossbow: 'basecrossbow', Spear: 'basespear', Warstaff: 'basestaff', Staff: 'basestaff', Wand: 'basewand',
  Sceptre: 'basesword', 'One Hand Sword': 'basesword', 'One Hand Axe': 'basesword', 'One Hand Mace': 'basesword',
  Flail: 'basesword', Dagger: 'basedagger', Claw: 'basedagger', TrapTool: 'basetrap',
};
const ANIM_SETS = [...new Set(['baseunarmed', ...Object.values(ANIM_FOR)])];
const TWO_HANDED = new Set(['Two Hand Sword', 'Two Hand Axe', 'Two Hand Mace', 'Bow', 'Crossbow', 'Warstaff', 'Staff']);
// off-hand item class -> stance word in clip names (idle_<weapon>_<stance>_01)
const STANCE = { TowerShield: 'shield', CrestShield: 'shield', Targe: 'shield', Buckler: 'buckler', Focus: 'focus',
  Dagger: 'dagger', Claw: 'dagger', 'One Hand Sword': 'sword', 'One Hand Axe': 'sword', 'One Hand Mace': 'sword',
  Flail: 'sword', Sceptre: 'sceptre' };

const statusEl = $('status');
const status = (t, err) => { statusEl.textContent = t; statusEl.className = err ? 'err' : ''; };
const saveUrl = () => history.replaceState(null, '', '?' + q.toString());
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ---- worker RPC ----
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let seq = 0;
const pending = new Map();
let onProgress = () => {};
worker.onmessage = ({ data }) => {
  if (data.progress) return onProgress(data.progress);
  const p = pending.get(data.id);
  pending.delete(data.id);
  if (data.error) p.reject(new Error(data.error)); else p.resolve(data.result);
};
const call = (op, args) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); worker.postMessage({ id, op, args }); });

// ---- landing ----
const landing = $('landing');
const landMsg = (t, err) => { $('landMsg').textContent = t; $('landMsg').className = err ? 'err' : ''; };
let CLASSES, catalog, byId, FEMALE;
// loading screen: shown from the moment a folder is chosen until the first character stands there
let loadTimer = null;
function loading(title, tip = '') {
  landMsg('');
  landing.classList.add('busy');
  $('loader').hidden = false;
  $('loadTitle').textContent = title;
  $('loadTip').textContent = tip;
  loadStep('');
  const t0 = Date.now();
  clearInterval(loadTimer);
  loadTimer = setInterval(() => { $('loadTime').textContent = `${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
}
function loadStep(text) {
  const m = /(\d+)%/.exec(text);
  $('loadStep').textContent = text.replace(/…?\s*\d+%$/, '…');
  $('loadBarBox').classList.toggle('indef', !m);
  $('loadBar').style.width = m ? m[1] + '%' : '';
}
function loadFailed(msg) {
  clearInterval(loadTimer);
  landing.classList.remove('busy');
  $('loader').hidden = true;
  landMsg(msg, true);
}
async function openGame(args) {
  loading('Opening your game files', 'Everything is read and built on your computer; the first character takes a few seconds.');
  onProgress = loadStep;
  try {
    ({ classes: CLASSES, catalog } = await call('open', args));
  } catch (e) {
    loadFailed(/_\.index\.bin|NotFound|no Bundles2/i.test(e.message)
      ? 'That is not the Bundles2 folder. Pick Bundles2 inside your Path of Exile 2 install.'
      : `Could not read the game files: ${e.message}`);
    return;
  }
  byId = Object.fromEntries(catalog.map(i => [i.id, i]));
  FEMALE = new Set(CLASSES.filter(c => c.gender === 'F').map(c => c.key));
  $('loadTitle').textContent = 'Building your character';
  loadStep('reading the class models…');
  document.body.classList.add('ready');
  onProgress = (t) => { status(t); loadStep(t); };
  try { await start(); } catch (e) { console.error(e); }
  onProgress = (t) => status(t);
  clearInterval(loadTimer);
  landing.remove();
}
$('pickDir').onclick = () => $('pickFiles').click();
// Chrome asks "Upload N files?", then lists every file before 'change' fires: that alone can take half a minute.
$('pickFiles').onclick = () => {
  setTimeout(() => loading('Waiting for your browser',
    'Your browser is listing the folder\'s files (about 60,000 in a full install). That can take up to a minute. '
    + 'If it asked "Upload files?", say yes: the files stay on your computer.'), 300);
};
$('pickFiles').addEventListener('cancel', () => loadFailed('No folder opened.'));
$('pickFiles').onchange = (e) => {
  const list = e.target.files;
  if (!list.length) return loadFailed('That folder looks empty.');
  const pairs = [];
  for (const f of list) {
    const rel = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
    const i = rel.toLowerCase().indexOf('bundles2/');
    if (i >= 0) pairs.push([rel.slice(i + 9), f]);
  }
  e.target.value = '';
  if (!pairs.some(([r]) => r.toLowerCase() === '_.index.bin'))
    return loadFailed(`No Bundles2 folder among those ${list.length.toLocaleString()} files. Pick Bundles2 inside your Path of Exile 2 install.`);
  openGame({ files: pairs });
};
if (q.get('dev')) openGame({ http: new URL('/bundles2/', location.href).href });

// ---- scene ----
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
$('stage').appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1b1d21);
const hemi = new THREE.HemisphereLight(0xcfd8ff, 0x3a3028, 1.6); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(2, 4, 3); scene.add(sun);
const ground = new THREE.Mesh(new THREE.CircleGeometry(3, 48), new THREE.MeshStandardMaterial({ color: 0x33363c }));
ground.rotation.x = -Math.PI / 2; scene.add(ground);
const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.05, 300);
camera.position.set(0, 1.2, 4.2);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.0, 0);
controls.update();
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight);
  composer?.setSize(innerWidth, innerHeight);
});
const clock = new THREE.Clock();
let mixer = null, action = null, clips = [], composer = null;
renderer.setAnimationLoop(() => {
  mixer?.update(clock.getDelta());
  if (composer) composer.render(); else renderer.render(scene, camera);
});

// ---- backdrops: a patch of a real area around one of its spawn points, built from the visitor's install ----
const BACKDROPS = [
  { id: 'clearfell', name: 'Clearfell Encampment', arm: 'Metadata/Terrain/Gallows/Act1/1_town_ExileEncampment/Rooms/town_1.arm' },
  { id: 'gardens', name: 'Garden hideout', arm: 'Metadata/Terrain/Hideouts/Gardens/Rooms/gardens_hideout.arm' },
  { id: 'kalguur', name: 'Kalguuran docks', arm: 'Metadata/Terrain/Gallows/Act4/4_Town/Rooms/kalguur_dock_town.arm' },
  { id: 'urban', name: 'Stone courtyard', arm: 'Metadata/Terrain/Hideouts/BlankUrban/Rooms/hideout.arm' },
];
const DEFAULT_LOOK = { bg: new THREE.Color(0x1b1d21) };
let room = null, roomLights = [], bdToken = 0;
const bdSel = $('backdrop');
bdSel.add(new Option('None (studio)', ''));
for (const b of BACKDROPS) bdSel.add(new Option(b.name, b.id));
bdSel.onchange = () => setBackdrop(bdSel.value);
function resetLook() {
  if (room) { scene.remove(room); room.traverse(o => { o.geometry?.dispose(); }); room = null; }
  for (const l of roomLights) l.removeFromParent();
  roomLights = [];
  scene.fog = null; scene.background = DEFAULT_LOOK.bg.clone();
  hemi.color.set(0xcfd8ff); hemi.groundColor.set(0x3a3028); hemi.intensity = 1.6;
  sun.color.set(0xffffff); sun.intensity = 2.2; sun.position.set(2, 4, 3); sun.castShadow = false;
  renderer.toneMapping = THREE.NoToneMapping; renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = false;
  composer?.dispose(); composer = null;
  ground.visible = true;
}
async function setBackdrop(id) {
  const token = ++bdToken;
  if (id === 'clearfell') q.delete('bg'); else q.set('bg', id || 'none');  // Clearfell is the default; 'none' is the studio
  saveUrl();
  bdSel.value = id;
  const b = BACKDROPS.find(x => x.id === id);
  if (!b) { resetLook(); return; }
  status(`building ${b.name}… (first time takes a little while)`);
  let r, gltf;
  try {
    r = await call('backdrop', { arm: b.arm, spawn: 'default', radius: 2200 });
    gltf = await gltfLoader.parseAsync(r.glb.buffer.slice(r.glb.byteOffset, r.glb.byteOffset + r.glb.byteLength), '');
  } catch (e) { if (token === bdToken) status(`${b.name} failed: ${e.message}`, true); return; }
  if (token !== bdToken) return;  // a newer pick won
  resetLook();
  room = gltf.scene;
  room.position.set(-r.spawn.x, -r.spawn.y, -r.spawn.z);  // spawn point -> origin, where the character stands
  scene.add(room);
  // stand on what is there (a waypoint stone, steps), not on the ground tile under it: highest surface within
  // 1.5 m above the ground at a few points under the feet; grass and decals ignored
  room.updateMatrixWorld(true);
  const solid = [];
  room.traverse(o => { if (o.isMesh && !o.isInstancedMesh && !/^(decals|scatter):/.test(o.name) && !/^(decals|scatter):/.test(o.parent?.name || '')) solid.push(o); });
  const ray = new THREE.Raycaster();
  let top = 0;
  for (const [dx, dz] of [[0, 0], [0.15, 0], [-0.15, 0], [0, 0.15], [0, -0.15]]) {
    ray.set(new THREE.Vector3(dx, 1.5, dz), new THREE.Vector3(0, -1, 0));
    ray.far = 2.5;
    const hit = ray.intersectObjects(solid, false)[0];
    if (hit) top = Math.max(top, hit.point.y);
  }
  room.position.y -= top;
  ground.visible = false;
  if (r.env) applyEnv(r.env, r.lights);
  status('ready');
}
// area environment (.env): sun, ambient, fog, torch/lamp lights, player light, colour grade (as in PoE2 Cinematics)
function applyEnv(env, lights) {
  const c3 = (a, k = 1) => new THREE.Color(a[0] * k, a[1] * k, a[2] * k);
  const dl = env.directional_light || {};
  // phi = azimuth, theta = polar angle from game -z (up); game (x, y, z) -> glTF (x, -z, -y)
  const ph = dl.phi ?? 2.2, th = Math.min(dl.theta ?? 1, 1.3);  // keep it above ~15 degrees so the ground is lit
  const dg = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), -Math.cos(th)];
  sun.position.set(dg[0], -dg[2], -dg[1]).multiplyScalar(30);
  if (dl.colour) sun.color = c3(dl.colour);
  sun.intensity = (dl.multiplier ?? 1) * 1.2;
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12, near: 1, far: 80 });
  sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.03;
  sun.shadow.camera.updateProjectionMatrix();
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  room.traverse(o => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  lo?.root.traverse(o => { if (o.isMesh) o.castShadow = true; });
  const em = env.environment_mapping || {}, ar = env.area || {}, fog = env.screenspace_fog || {};
  hemi.color = c3(fog.ssf_color || [0.4, 0.45, 0.5]).lerp(new THREE.Color(0xffffff), 0.35);
  hemi.groundColor = c3(ar.dust_color || [0.3, 0.25, 0.2]);
  hemi.intensity = (em.env_brightness ?? 0.5) * 2.2;
  const fc = c3(fog.ssf_color || [0.1, 0.1, 0.12]);
  scene.fog = new THREE.FogExp2(fc, 0.02);
  scene.background = fc.clone();
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = (env.camera?.exposure ?? 1) * 1.3;
  for (const L of lights || []) {
    const pl = new THREE.PointLight(c3(L.colour), 6, L.radius / 100 * 2.5, 1.6);
    pl.position.fromArray(L.pos); room.add(pl); roomLights.push(pl);
  }
  const pl = env.player_light;  // PoE's light that follows the player
  if (pl?.colour) { const l = new THREE.PointLight(c3(pl.colour), (pl.intensity ?? 1) * 4, 9, 1.4); l.position.set(0, 2.5, 0); scene.add(l); roomLights.push(l); }
  if (env.lut) {
    const n = env.lut.size;
    const tex = new THREE.Data3DTexture(env.lut.rgba, n, n, n);
    Object.assign(tex, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      generateMipmaps: false, unpackAlignment: 1, needsUpdate: true });
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(new OutputPass());  // tone map + sRGB first; the LUT grades display colours
    composer.addPass(new LUTPass({ lut: tex, intensity: 1 }));
  }
}

// ---- game data through the worker ----
const fetchGlb = async (name) => { const b = await call('glb', { name }); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const iconUrls = new Map();
function iconUrl(dds) {
  if (!dds) return Promise.resolve('');
  if (!iconUrls.has(dds)) iconUrls.set(dds, call('icon', { dds }).then(b => b ? URL.createObjectURL(new Blob([b], { type: 'image/png' })) : '').catch(() => ''));
  return iconUrls.get(dds);
}
const setIcon = (img, it) => { img.style.visibility = it ? 'visible' : 'hidden'; if (it) iconUrl(it.icon).then(u => { img.src = u; }); };

// ---- state ----
let charKey = null, lo = null, build = null;
const busy = {};
const gltfLoader = new GLTFLoader();

async function setCharacter(key) {
  if (key === charKey && lo) return;
  charKey = key;
  q.set('char', key); saveUrl();
  $('char').value = key;
  status(`building ${CLASSES.find(c => c.key === key)?.name || key}…`);
  const next = new Loadout('', { fetchGlb, fetchJson: () => call('char', { key }) });
  await next.loadCharacter(key);
  if (charKey !== key) return;  // superseded
  if (lo) scene.remove(lo.root);
  lo = next;
  scene.add(lo.root);
  mixer = new THREE.AnimationMixer(lo.charScene);
  action = null;
  // gear is per body (armour has attribute variants): re-equip everything on the new one
  await Promise.all(SLOTS.filter(s => q.get(s)).map(s => setSlot(s, q.get(s), { auto: false })));
  const main = byId[q.get('mainhand')];
  await loadAnims((main && ANIM_FOR[main.cls]) || q.get('anims') || 'baseunarmed', q.get('clip'));
}

// ---- animation ----
const animSel = $('anims'), clipSel = $('clip');
for (const s of ANIM_SETS) animSel.add(new Option(s.replace(/^base/, ''), s));
function play(name) {
  const clip = clips.find(c => c.name === name);
  if (!clip || !mixer) return;
  action?.stop();
  action = mixer.clipAction(clip).reset().play();
  clipSel.value = name;
  q.set('clip', name); saveUrl();
}
async function loadAnims(set, wantClip) {
  animSel.value = set;
  q.set('anims', set); saveUrl();
  status(`loading ${set.replace(/^base/, '')} animations…`);
  let gltf;
  try {
    const r = await call('anims', { set });
    gltf = await gltfLoader.parseAsync(await fetchGlb(r.glb), '');
  } catch (e) { return status(`animations failed: ${e.message}`, true); }
  if (animSel.value !== set) return;  // superseded by a newer pick
  clips = gltf.animations;
  clipSel.innerHTML = '';
  for (const c of clips) clipSel.add(new Option(c.name, c.name));
  const pick = clips.find(c => c.name === wantClip)?.name || defaultClip();
  if (pick) play(pick); else { action?.stop(); action = null; }
  status('ready');
}
// plain idle for the current off-hand stance and body type; skip floating/additive/relaxed/special variants
function defaultClip() {
  const stance = STANCE[byId[q.get('offhand')]?.cls] || 'unarmed';
  const fem = FEMALE.has(charKey);
  let best = null, bestScore = -1;
  for (const { name } of clips) {
    if (!/^idle_/.test(name) || /floating|additive|relaxed|carry|centaur|throwing|bulky|facebreaker|hollow/.test(name)) continue;
    const score = (new RegExp(`^idle_[a-z0-9]+_${stance}_`).test(name) ? 4 : 0) + (/_female$/.test(name) === fem ? 2 : 0) + (/_01(_female)?$/.test(name) ? 1 : 0);
    if (score > bestScore) { best = name; bestScore = score; }
  }
  return best || clips.find(c => /^idle/.test(c.name))?.name || clips[0]?.name;
}
animSel.onchange = () => loadAnims(animSel.value, clipSel.value);
clipSel.onchange = () => play(clipSel.value);

// ---- slots ----
const slotEls = {};
for (const slot of SLOTS) {
  const el = document.createElement('div');
  el.className = 'slot';
  el.innerHTML = `<img class="ic" alt=""><div class="txt"><div class="k">${SLOT_NAMES[slot]}</div><div class="n">—</div><div class="b"></div></div>`
    + `<button class="cyc" data-d="-1" title="Previous item">‹</button><button class="cyc" data-d="1" title="Next item">›</button><button class="x" title="Unequip">✕</button>`;
  el.onclick = () => openPicker(slot);
  el.querySelector('.x').onclick = (e) => { e.stopPropagation(); setSlot(slot, null); };
  for (const b of el.querySelectorAll('.cyc')) b.onclick = (e) => { e.stopPropagation(); cycle(slot, Number(b.dataset.d)); };
  $('slots').appendChild(el);
  slotEls[slot] = el;
}
function showSlot(slot) {
  const it = byId[q.get(slot)];
  const el = slotEls[slot];
  el.classList.toggle('filled', !!it);
  // the PoB item's own name and rarity while the slot still holds the build's item
  const pob = build?.slots[slot]?.id === q.get(slot) ? build.slots[slot] : null;
  const n = el.querySelector('.n');
  n.textContent = pob ? pob.name : it ? it.name : '—';
  n.className = 'n ' + (pob?.rarity || (it?.unique ? 'UNIQUE' : it?.cosmetic ? 'COSMETIC' : ''));
  el.querySelector('.b').textContent = pob && pob.name !== pob.base ? pob.base : it ? it.cls : '';
  setIcon(el.querySelector('.ic'), it);
}
async function setSlot(slot, id, { auto = true } = {}) {
  const it = id ? byId[id] : null;
  if (id && !it) { status(`unknown item ${id}`, true); return; }
  if (it) q.set(slot, id); else q.delete(slot);
  saveUrl(); showSlot(slot); highlightPicker(); updateBuildNote();
  const token = busy[slot] = {};
  if (!lo) return;
  if (!it) await lo.equip(slot, null);
  else {
    status(`building ${it.name}…`);
    let m;
    try { m = structuredClone(await call('item', { id, key: charKey })); } catch (e) { return status(`${it.name} failed: ${e.message}`, true); }
    if (busy[slot] !== token) return;  // a newer pick for this slot won
    if (slot === 'offhand' && m.part.at === 'R_Weapon') m.part.at = 'L_Weapon';  // dual wield: off-hand weapon in the left hand
    await lo.equip(slot, m);
    const shows = (n) => n.glb || (n.children || []).some(shows);
    if (shows(m.part)) status('ready');
    else status(`${it.name}: this model uses an older file format the viewer can't read yet`, true);
  }
  if (slot === 'offhand' && auto && /^idle/.test(clipSel.value)) play(defaultClip());
  if (slot === 'mainhand' && auto) {
    // two-handers free the off hand (bows keep their quiver); weapon type picks the animation set
    const off = byId[q.get('offhand')];
    if (it && TWO_HANDED.has(it.cls) && off && !(it.cls === 'Bow' && off.cls === 'Quiver')) setSlot('offhand', null);
    const set = it ? ANIM_FOR[it.cls] || 'baseunarmed' : 'baseunarmed';
    if (set !== animSel.value) loadAnims(set);
  }
}

// ---- picker ----
const picker = $('picker'), list = $('list'), search = $('search');
let pickSlot = null;
const iconObserver = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) {
    iconObserver.unobserve(e.target);
    const it = byId[e.target.dataset.id];
    iconUrl(it.icon).then(u => { e.target.querySelector('img').src = u; });
  }
}, { root: list, rootMargin: '200px' });
// PoB-style browser: uniques and base types for the slot, by type, searchable; arrows try items in turn
let pickKind = 'all';
const SHOW_CLS = { TowerShield: 'Shield' };
const pickCls = $('pickCls'), pickSort = $('pickSort');
for (const b of $('pickTabs').children) b.onclick = () => { pickKind = b.dataset.k; renderList(); };
pickCls.onchange = renderList;
pickSort.onchange = renderList;
const fitsSlot = (it, slot) => it.slot === slot || (slot === 'offhand' && it.slot === 'mainhand' && !TWO_HANDED.has(it.cls));
function slotItems(slot, { filtered = true } = {}) {
  const terms = filtered ? search.value.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const items = catalog.filter(i => fitsSlot(i, slot)
    && (!filtered || pickKind === 'all' || pickKind === (i.unique ? 'unique' : i.cosmetic ? 'cosmetic' : 'base'))
    && (!filtered || !pickCls.value || i.cls === pickCls.value)
    && terms.every(t => `${i.name} ${i.cls}`.toLowerCase().includes(t)));
  const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const by = filtered ? pickSort.value : 'type';
  return items.sort(by === 'name' ? (a, b) => cmp(a.name, b.name)
    : by === 'level' ? (a, b) => a.level - b.level || cmp(a.name, b.name)
    : (a, b) => cmp(a.slot === slot ? 0 : 1, b.slot === slot ? 0 : 1) || cmp(a.cls, b.cls) || cmp(!!a.cosmetic, !!b.cosmetic) || cmp(!!a.unique, !!b.unique) || a.level - b.level || cmp(a.name, b.name));
}
// ‹ › on a slot: the next item in the picker's current list (or the whole slot's list when the picker is shut)
function cycle(slot, d) {
  const items = slotItems(slot, { filtered: pickSlot === slot });
  if (!items.length) return;
  const i = items.findIndex(x => x.id === q.get(slot));
  const next = items[(i + d + items.length) % items.length];
  setSlot(slot, next.id);
  list.querySelector(`[data-id="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' });
}
function openPicker(slot) {
  const same = pickSlot === slot;
  pickSlot = slot;
  for (const [s, el] of Object.entries(slotEls)) el.classList.toggle('open', s === slot);
  $('pickTitle').textContent = SLOT_NAMES[slot];
  picker.classList.add('on');
  if (!same) {
    search.value = '';
    const classes = [...new Set(catalog.filter(i => fitsSlot(i, slot)).map(i => i.cls))].sort();
    pickCls.replaceChildren(new Option('All types', ''), ...classes.map(c => new Option(c, c)));
  }
  renderList();
  list.querySelector('.cur')?.scrollIntoView({ block: 'center' });
  search.focus();
}
function closePicker() {
  pickSlot = null; picker.classList.remove('on');
  for (const el of Object.values(slotEls)) el.classList.remove('open');
}
$('pickClose').onclick = closePicker;
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePicker();
  if (!pickSlot) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); cycle(pickSlot, e.key === 'ArrowDown' ? 1 : -1); }
  if (e.key === 'Enter' && document.activeElement === search) closePicker();
});
search.oninput = renderList;
function renderList() {
  if (!pickSlot) return;
  for (const b of $('pickTabs').children) b.classList.toggle('on', b.dataset.k === pickKind);
  const items = slotItems(pickSlot);
  const frag = document.createDocumentFragment();
  let grp = null;
  if (!items.length) { const g = document.createElement('div'); g.className = 'grp'; g.textContent = 'Nothing matches'; frag.appendChild(g); }
  for (const it of items) {
    if (pickSort.value === 'type' && it.cls !== grp) {
      grp = it.cls;
      const g = document.createElement('div'); g.className = 'grp'; g.textContent = grp; frag.appendChild(g);
    }
    const row = document.createElement('div');
    row.className = 'it'; row.dataset.id = it.id;
    row.innerHTML = `<img alt=""><div><div class="nm${it.unique ? ' u' : it.cosmetic ? ' c' : ''}">${esc(it.name)}</div><div class="meta">${it.unique ? `Unique ${esc(it.cls)}` : it.cosmetic ? `Cosmetic ${esc(SHOW_CLS[it.cls] || it.cls)}` : `${esc(it.cls)} · level ${it.level}`}</div></div>`;
    row.onclick = () => setSlot(pickSlot, it.id);
    frag.appendChild(row);
  }
  iconObserver.disconnect();
  list.replaceChildren(frag);
  for (const row of list.querySelectorAll('.it')) iconObserver.observe(row);
  highlightPicker();
}
function highlightPicker() {
  if (!pickSlot) return;
  const cur = q.get(pickSlot);
  for (const row of list.children) row.classList.toggle('cur', row.dataset.id === cur);
}

// ---- Path of Building import ----
const fmt = (v, d = 0) => v == null || isNaN(v) ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
async function importBuild(text) {
  const msg = $('importMsg');
  msg.className = ''; msg.textContent = 'reading build…';
  let b;
  try { b = parseBuildXml(await toXml(text), catalog, CLASSES); } catch (e) { msg.className = 'err'; msg.textContent = e.message; return; }
  if (!b.char) { msg.className = 'err'; msg.textContent = `No model for class ${b.className}.`; return; }
  msg.textContent = '';
  build = b;
  $('importBox').value = '';
  for (const s of SLOTS) { if (b.slots[s]) q.set(s, b.slots[s].id); else q.delete(s); }
  saveUrl();
  renderBuild();
  if (b.char !== charKey) await setCharacter(b.char);
  else {
    await Promise.all(SLOTS.map(s => setSlot(s, b.slots[s]?.id || null, { auto: false })));
    const main = byId[q.get('mainhand')];
    await loadAnims((main && ANIM_FOR[main.cls]) || 'baseunarmed');
  }
  for (const s of SLOTS) showSlot(s);
}
function renderBuild() {
  const info = $('buildInfo');
  if (!build) { info.innerHTML = ''; return; }
  const s = build.stats;
  const rows = [
    ['Total DPS', fmt(s.FullDPS || s.CombinedDPS || s.TotalDPS)], ['Average hit', fmt(s.AverageHit)],
    [s.Speed ? 'Uses / sec' : null, fmt(s.Speed, 2)], ['Crit chance', s.CritChance != null ? fmt(s.CritChance, 1) + '%' : '—'],
    ['Life', fmt(s.Life)], ['Energy shield', fmt(s.EnergyShield)], ['Mana', fmt(s.Mana)], ['Effective HP', fmt(s.TotalEHP)],
  ].filter(r => r[0] && r[1] !== '—');
  info.innerHTML = `<div class="hd">${esc(build.ascendancy || build.className)} · level ${build.level ?? '?'}${build.skill ? ' · ' + esc(build.skill) : ''}</div>
    <table>${rows.map(([k, v]) => `<tr><td>${k}</td><td class="v">${v}</td></tr>`).join('')}</table>
    <div class="note" id="buildNote"></div>
    ${build.unmatched.length ? `<div class="warn">No model for: ${esc(build.unmatched.join(', '))}</div>` : ''}`;
  updateBuildNote();
}
function updateBuildNote() {
  const el = $('buildNote');
  if (!el || !build) return;
  const changed = SLOTS.some(s => (build.slots[s]?.id || null) !== (q.get(s) || null)) || build.char !== charKey;
  el.textContent = changed ? 'Gear changed: the numbers are for the imported build.' : 'Numbers from Path of Building.';
}
$('importBtn').onclick = () => { const t = $('importBox').value; if (t.trim()) importBuild(t); };
$('importBox').addEventListener('paste', (e) => {
  const t = e.clipboardData.getData('text');
  if (t.trim()) { e.preventDefault(); importBuild(t); }
});
$('importFile').onchange = async (e) => { const f = e.target.files[0]; if (f) importBuild(await f.text()); e.target.value = ''; };
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', async (e) => {
  e.preventDefault();
  if (!CLASSES) return;
  const f = e.dataTransfer.files[0];
  const t = f ? await f.text() : e.dataTransfer.getData('text');
  if (t?.trim()) importBuild(t);
});

// ---- start ----
async function start() {
  const charSel = $('char');
  for (const c of [...CLASSES].sort((a, b) => a.name.localeCompare(b.name))) charSel.add(new Option(c.name, c.key));
  charSel.onchange = () => setCharacter(charSel.value);
  for (const slot of SLOTS) showSlot(slot);
  const want = CLASSES.some(c => c.key === q.get('char')) ? q.get('char') : (CLASSES.find(c => c.key === 'warrior') || CLASSES[0]).key;
  await setCharacter(want);
  // backdrop builds after the character is up (the loading screen ends with the character)
  const bg = q.get('bg') ?? 'clearfell';
  const done = () => { window.__ready = true; };
  if (BACKDROPS.some(b => b.id === bg)) setBackdrop(bg).then(done, done); else { bdSel.value = ''; done(); }
}
window.__app = { setSlot, setCharacter, importBuild, get lo() { return lo; } };
