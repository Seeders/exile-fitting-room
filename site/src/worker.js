// Everything that touches game files runs here, off the page's thread.
// Messages: { id, op, args } -> { id, result } | { id, error }. Progress: { progress: text }.
import { GameFS, dirSource, filesSource, httpSource } from './gamefs.js';
import { Kit } from './kit.js';

let kit = null;
const say = (text) => postMessage({ progress: text });

const ops = {
  async open({ dir, files, http }) {
    const source = dir ? await dirSource(dir) : files ? filesSource(files) : httpSource(http);
    say('reading the game index…');
    const fs = await new GameFS(source).init((name, have, size) => say(`reading the game index… ${Math.round(100 * have / size)}%`));
    const schema = await (await fetch(new URL('schema.json', self.location.href))).json();
    kit = new Kit(fs, schema);
    const classes = await kit.classes();
    say('reading item tables…');
    const catalog = await kit.catalog();
    return { classes, catalog };
  },
  char: ({ key }) => kit.char(key),
  item: ({ id, key }) => kit.item(id, key),
  anims: ({ set }) => kit.anims(set),
  glb: ({ name }) => kit.glbs.get(name) ?? Promise.reject(new Error(`no glb ${name}`)),
  icon: ({ dds }) => kit.icon(dds),
  backdrop: ({ arm, spawn, radius }) => kit.once(`bd:${arm}:${spawn}:${radius}`, () => kit.terrain.backdrop(arm, { spawn, radius, say })),
};

onmessage = async ({ data: { id, op, args } }) => {
  try {
    if (op !== 'open' && !kit) throw new Error('game folder not opened');
    postMessage({ id, result: await ops[op](args || {}) });
  } catch (e) {
    postMessage({ id, error: String(e?.message || e) });
  }
};
