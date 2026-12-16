// Assemble a PoE2 character + equipped item parts at runtime (three.js).
//
// Part manifest nodes (from tools/export_kit.py):
//   { glb, rig: 'parent' | 'own', at, alias, hiding: {hide_parent_segments: [...], ...}, children: [...] }
// 'parent' parts are skinned to the rig of whatever they hang off (the character for top-level parts):
// their meshes get rebound to that skeleton by bone name. 'own' parts carry their own skeleton and are
// parented to a socket or bone.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const loader = new GLTFLoader();
const glbCache = new Map();
// fetchGlb(url) -> ArrayBuffer lets a page supply GLB bytes itself (the web build makes them in a worker)
function loadGlb(url, fetchGlb) {
  if (!glbCache.has(url)) glbCache.set(url, fetchGlb ? fetchGlb(url).then(b => loader.parseAsync(b, '')) : loader.loadAsync(url));
  return glbCache.get(url);
}
// fresh copy of a cached GLB scene (SkeletonUtils-style clone is unnecessary: we rebuild skeletons ourselves)
async function instance(url, fetchGlb) {
  const gltf = await loadGlb(url, fetchGlb);
  const { clone } = await import('three/addons/utils/SkeletonUtils.js');
  return { scene: clone(gltf.scene), animations: gltf.animations };
}

export class Loadout {
  constructor(base = '/web/', { fetchGlb = null, fetchJson = null } = {}) {
    this.base = base;
    this.fetchGlb = fetchGlb;
    this.fetchJson = fetchJson || (async (rel) => (await fetch(this.base + rel)).json());
    this.root = new THREE.Group();
    this.slots = {};          // slot -> { manifest, objects: [] }
    this.defaults = [];       // [{ node, objects }]
    this.parts = new Map();   // part node -> { meshes: [SkinnedMesh], objects: [Object3D] } (objects incl. children)
  }

  async loadCharacter(key) {
    this.char = await this.fetchJson(`chars/${key}.json`);
    const { scene } = await instance(this.base + this.char.glb, this.fetchGlb);
    this.charScene = scene;
    // the GLB's root node carries the PoE -> glTF conversion (incl. the left-handed mirror); rebound
    // meshes must live under it so three.js sees the same negative determinant when picking front faces
    this.charRoot = scene.children[0];
    this.root.add(scene);
    this.bones = {};
    this.shapes = {};
    scene.traverse(o => {
      if (o.isBone) this.bones[o.name] = o;
      if (o.isSkinnedMesh) { this.shapes[o.name] = o; this.skeleton = o.skeleton; }
    });
    for (const d of this.char.defaults) this.defaults.push({ node: d, objects: await this.attach(d, this.bones) });
    this.applyHiding();
    return this;
  }

  /** Attach a part tree; rigBones = bones of the rig the part hangs off. Returns created objects. */
  async attach(node, rigBones) {
    const objects = [];
    const meshes = [];
    let ownBones = null;
    if (node.glb) {
      const { scene } = await instance(this.base + node.glb, this.fetchGlb);
      if (node.rig === 'parent') {
        scene.traverse(o => { if (o.isSkinnedMesh) meshes.push(o); });
        for (const m of meshes) {
          const bones = m.skeleton.bones.map(b => rigBones[b.name] || b);
          m.bind(new THREE.Skeleton(bones, m.skeleton.boneInverses), new THREE.Matrix4());
          m.frustumCulled = false;
          m.userData.part = node;
          this.charRoot.add(m);
          objects.push(m);
        }
      } else {
        // own rig: its root goes to attach_bone_override, else the socket/bone named by `at`, else the
        // parent rig's root; every other bone sharing a name with a parent-rig bone snaps onto that bone
        // (necklaces, belts, skirts reuse neck/spine/hip), and phys_* bones ride along beneath them.
        const target = node.attach_bone && rigBones[node.attach_bone]
          ? { bone: rigBones[node.attach_bone] } : this.resolveAttach(node.at, rigBones);
        scene.traverse(o => { if (o.isSkinnedMesh) { o.frustumCulled = false; o.userData.part = node; meshes.push(o); } });
        target.bone.add(scene);
        if (target.offset) scene.applyMatrix4(target.offset);
        ownBones = {};
        const bones = [];
        scene.traverse(o => { if (o.isBone) { ownBones[o.name] = o; bones.push(o); } });
        const rootBone = bones.find(b => !b.parent?.isBone);
        for (const b of bones) {
          const match = rigBones[b.name];
          if (!match || b === rootBone) continue;
          match.add(b);
          b.position.set(0, 0, 0); b.quaternion.identity(); b.scale.set(1, 1, 1);
          b.name += '__snap';  // the animation mixer binds tracks by name: leave the character's bones the only match
        }
        objects.push(scene);
      }
    }
    for (const c of node.children || []) objects.push(...await this.attach(c, ownBones || rigBones));
    this.parts.set(node, { meshes, objects });
    return objects;
  }

  resolveAttach(at, rigBones) {
    const sock = this.char.sockets[at];
    if (sock && rigBones === this.bones) {
      const bone = rigBones[sock.parent] || this.bones.root_jntBnd;
      const m = new THREE.Matrix4();
      if (sock.rotation || sock.translation || sock.scale) {
        const r = sock.rotation || [0, 0, 0], t = sock.translation || [0, 0, 0], s = sock.scale || [1, 1, 1];
        m.compose(new THREE.Vector3(...t), new THREE.Quaternion().setFromEuler(new THREE.Euler(...r, 'XYZ')),
          new THREE.Vector3(...s));
      }
      return { bone, offset: m };
    }
    if (at === '<root>') return { bone: rigBones.root_jntBnd || Object.values(rigBones)[0] };
    const bone = rigBones[at] || this.bones[at];
    if (!bone) console.warn('attach point not found', at);
    return { bone: bone || this.bones.root_jntBnd };
  }

  /** Equip an item manifest (from /web/items/*.json) into a slot; null clears the slot. */
  async equip(slot, manifest) {
    const old = this.slots[slot];
    if (old) for (const o of old.objects) o.removeFromParent();
    delete this.slots[slot];
    if (manifest) {
      const objects = await this.attach(manifest.part, this.bones);
      this.slots[slot] = { manifest, objects };
    }
    this.applyHiding();
  }

  // PoE ObjectHiding, as far as it is understood:
  //  - hide_parent_segments: character shapes (alias names from the character .ao, or raw shape names)
  //  - hide_parent_attachments / hide_sibling_attachments: attachments carrying that alias
  //    (character defaults, and other items' attached objects)
  //  - an item hides its own `hide_segments` until another item lists them in show_sibling_segments;
  //    hide_sibling_segments hides shapes of the other items (resolved through each item's own aliases)
  applyHiding() {
    const nodesOf = (n, out = []) => { out.push(n); for (const c of n.children || []) nodesOf(c, out); return out; };
    const items = Object.values(this.slots).map(s => nodesOf(s.manifest.part));
    const union = (nodes, key) => nodes.flatMap(n => (n.hiding || {})[key] || []);
    const expand = (names, aliases) => names.flatMap(n => aliases?.[n] || [n]);

    const charHide = new Set(expand(items.flatMap(ns => union(ns, 'hide_parent_segments')), this.char.aliases));
    const parentAttach = new Set(items.flatMap(ns => union(ns, 'hide_parent_attachments')));
    for (const [name, mesh] of Object.entries(this.shapes)) mesh.visible = !charHide.has(name);
    for (const d of this.defaults) for (const o of d.objects) o.visible = !parentAttach.has(d.node.alias);

    items.forEach((nodes, i) => {
      const others = items.filter((_, j) => j !== i).flat();
      const sibHideNames = union(others, 'hide_sibling_segments');
      const sibShowNames = union(others, 'show_sibling_segments');
      const sibAttach = new Set(union(others, 'hide_sibling_attachments'));
      for (const n of nodes) {
        const info = this.parts.get(n);
        if (!info) continue;
        const own = new Set(expand(n.hide_segments || [], n.aliases));
        const hide = new Set(expand(sibHideNames.filter(a => n.aliases?.[a]), n.aliases));
        const show = new Set(expand(sibShowNames.filter(a => n.aliases?.[a]), n.aliases));
        for (const m of info.meshes) m.visible = (!own.has(m.name) && !hide.has(m.name)) || show.has(m.name);
        if (n.alias && (parentAttach.has(n.alias) || sibAttach.has(n.alias))) for (const o of info.objects) o.visible = false;
      }
    });
  }
}
