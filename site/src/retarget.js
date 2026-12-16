// PoE1-era skinned meshes (older cosmetics still shipped in the PoE2 files) are weighted to the PoE1
// character skeleton: other bone names, other bind pose (arms down). To wear them on the PoE2 rig, each
// vertex is moved from its PoE1 bone onto the matching PoE2 bone (joint position + bone direction, length
// stretched along the bone) and its weights are renamed to PoE2 bones. Twist is not matched: the minimal
// rotation between the two bone directions is used.

const SIDES = (l, r) => [[l, 'L'], [r, 'R']];
// PoE1 bone -> PoE2 bone (without the _jntBnd suffix where noted below)
const MAP = {
  root: 'hip_jntBnd', spine1: 'spine_1_jntBnd', spine2: 'spine_2_jntBnd', spine3: 'chest_jntBnd',
  neck: 'neck_jntBnd', head: 'head_jntBnd', hair1: 'head_jntBnd', hair2: 'head_jntBnd', hair3: 'head_jntBnd',
  skirt_joint: 'hip_jntBnd', skirt_joint2: 'hip_jntBnd', L_skirt: 'L_thigh_jntBnd', R_skirt: 'R_thigh_jntBnd',
  aux_waist_attachment: 'hip_jntBnd', aux_NR_waist_attachment: 'hip_jntBnd', Back: 'chest_jntBnd',
  aux_chest_attachment: 'chest_jntBnd', Head_Attachment: 'head_jntBnd',
};
for (const [s, S] of SIDES('l', 'r')) {
  Object.assign(MAP, {
    [`clavicle_${s}`]: `${S}_clavicle_jntBnd`, [`arm_${s}`]: `${S}_shoulder_jntBnd`, [`elbow_${s}`]: `${S}_elbow_jntBnd`,
    [`wrist_${s}`]: `${S}_wrist_jntBnd`, [`finger1_${s}`]: `${S}_finger_2_jntBnd_1`, [`finger2_${s}`]: `${S}_finger_2_jntBnd_2`,
    [`thumb_${s}`]: `${S}_thumb_1_jntBnd_1`, [`aux_${S}_clavicle_attachment`]: `${S}_clavicle_jntBnd`,
  });
}
for (const S of ['L', 'R']) {
  Object.assign(MAP, {
    [`${S}_Hip`]: `${S}_thigh_jntBnd`, [`${S}_Knee`]: `${S}_knee_jntBnd`, [`${S}_Ankle`]: `${S}_ankle_jntBnd`,
    [`${S}_Ball`]: `${S}_foot_jntBnd`, [`${S}_Toe`]: `${S}_toe_jntBnd`, [`aux_${S}_leg_attachment`]: `${S}_thigh_jntBnd`,
    [`${S}_Weapon`]: `${S}_wrist_jntBnd`, [S === 'L' ? 'LeftFoot' : 'RightFoot']: `${S}_foot_jntBnd`,
  });
}
// bone direction: PoE1 bone -> the PoE1 bone it points at
const DIR = { spine1: 'spine2', spine2: 'spine3', spine3: 'neck', neck: 'head' };
for (const [s] of SIDES('l', 'r')) Object.assign(DIR, { [`clavicle_${s}`]: `arm_${s}`, [`arm_${s}`]: `elbow_${s}`,
  [`elbow_${s}`]: `wrist_${s}`, [`wrist_${s}`]: `finger1_${s}`, [`finger1_${s}`]: `finger2_${s}` });
for (const S of ['L', 'R']) Object.assign(DIR, { [`${S}_Hip`]: `${S}_Knee`, [`${S}_Knee`]: `${S}_Ankle`,
  [`${S}_Ankle`]: `${S}_Ball`, [`${S}_Ball`]: `${S}_Toe` });

/** PoE1 rig for an art name: armour pieces carry the attribute (StrDex, Int...), the PoE1 classes map to them. */
export function poe1Rig(name) {
  const a = /(strdex|strint|dexint|str|dex|int)(b)?(_[0-9a-f]+)?\.(sm|smd|ao)$/i.exec(name)?.[1]?.toLowerCase();
  const cls = { str: 'warrior', dex: 'hunter', int: 'witch', strdex: 'swordsman', strint: 'templar', dexint: 'trickster' }[a] || 'warrior';
  return `Art/Models/Characters/${cls}/rig.ast`;
}

function mul(a, b) {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}
const worldPos = (bones) => {
  const w = [];
  bones.forEach((b, i) => { w[i] = b.parent < 0 ? b.m : mul(w[b.parent], b.m); });
  return w.map(m => [m[12], m[13], m[14]]);
};
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** 3x3 rotation (row-major) taking unit vector a onto unit vector b. */
function arc(a, b) {
  const v = cross(a, b), c = dot(a, b);
  if (c < -0.9999) {  // opposite: half turn about any perpendicular axis
    const p = norm(Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]));
    return [2 * p[0] * p[0] - 1, 2 * p[0] * p[1], 2 * p[0] * p[2], 2 * p[1] * p[0], 2 * p[1] * p[1] - 1, 2 * p[1] * p[2],
      2 * p[2] * p[0], 2 * p[2] * p[1], 2 * p[2] * p[2] - 1];
  }
  const k = 1 / (1 + c);
  return [v[0] * v[0] * k + c, v[0] * v[1] * k - v[2], v[0] * v[2] * k + v[1],
    v[1] * v[0] * k + v[2], v[1] * v[1] * k + c, v[1] * v[2] * k - v[0],
    v[2] * v[0] * k - v[1], v[2] * v[1] * k + v[0], v[2] * v[2] * k + c];
}
const rot = (R, v) => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];

/** Mean distance from each vertex to its main bone's joint: small when the mesh is weighted to this rig. */
export function fit(mesh, bones) {
  const P = worldPos(bones);
  let s = 0, n = 0;
  for (let v = 0; v < mesh.pos.length / 3; v += 7) {
    const p = P[mesh.joints[v * 4]];
    if (!p) return Infinity;
    s += Math.hypot(mesh.pos[v * 3] - p[0], mesh.pos[v * 3 + 1] - p[1], mesh.pos[v * 3 + 2] - p[2]); n++;
  }
  return n ? s / n : Infinity;
}

/** Move a PoE1-weighted mesh onto the PoE2 rig in place (pos, nrm, joints). */
export function retarget(mesh, b1, b2) {
  const P1 = worldPos(b1), P2 = worldPos(b2);
  const at2 = new Map(b2.map((b, i) => [b.name, i]));
  const at1 = new Map(b1.map((b, i) => [b.name, i]));
  // per PoE1 bone: target PoE2 bone, rotation, along-bone stretch
  const xf = b1.map((b, i) => {
    let name = b.name, j2 = at2.get(MAP[name]);
    for (let k = i; j2 == null && b1[k].parent >= 0; k = b1[k].parent) j2 = at2.get(MAP[b1[b1[k].parent].name]);
    return { j2: j2 ?? 0, R: null, d: null, s: 1 };
  });
  b1.forEach((b, i) => {
    const c1 = at1.get(DIR[b.name]);
    if (c1 == null) return;
    const c2 = xf[c1].j2, j2 = xf[i].j2;
    const d1 = sub(P1[c1], P1[i]), d2 = sub(P2[c2], P2[j2]);
    if (len(d1) < 1e-3 || len(d2) < 1e-3) return;
    xf[i].R = arc(norm(d1), norm(d2)); xf[i].d = norm(d1); xf[i].s = Math.min(2, Math.max(0.5, len(d2) / len(d1)));
  });
  // bones without a direction turn with their nearest directed ancestor
  b1.forEach((b, i) => {
    if (xf[i].R) return;
    let k = b.parent;
    while (k >= 0 && !xf[k].R) k = b1[k].parent;
    xf[i].R = k >= 0 ? xf[k].R : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  });
  const nv = mesh.pos.length / 3;
  for (let v = 0; v < nv; v++) {
    const p = [mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]];
    const out = [0, 0, 0];
    let wsum = 0;
    for (let k = 0; k < 4; k++) {
      const w = mesh.wts[v * 4 + k];
      if (!w) continue;
      const j = mesh.joints[v * 4 + k], t = xf[j] || xf[0];
      let r = sub(p, P1[j] || P1[0]);
      if (t.d && t.s !== 1) { const a = dot(r, t.d) * (t.s - 1); r = [r[0] + t.d[0] * a, r[1] + t.d[1] * a, r[2] + t.d[2] * a]; }
      const q = rot(t.R, r), base = P2[t.j2];
      out[0] += w * (base[0] + q[0]); out[1] += w * (base[1] + q[1]); out[2] += w * (base[2] + q[2]);
      wsum += w;
    }
    if (wsum > 0) for (let k = 0; k < 3; k++) mesh.pos[v * 3 + k] = out[k] / wsum;
    const main = xf[mesh.joints[v * 4]] || xf[0];
    const n = rot(main.R, [mesh.nrm[v * 3], mesh.nrm[v * 3 + 1], mesh.nrm[v * 3 + 2]]);
    mesh.nrm[v * 3] = n[0]; mesh.nrm[v * 3 + 1] = n[1]; mesh.nrm[v * 3 + 2] = n[2];
    for (let k = 0; k < 4; k++) mesh.joints[v * 4 + k] = (xf[mesh.joints[v * 4 + k]] || xf[0]).j2;
  }
  return mesh;
}
