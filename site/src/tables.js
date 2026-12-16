// Game data tables (.datc64) read with the community dat-schema (poe-tool-dev/dat-schema, MIT).
import { readDatFile } from '../../node_modules/pathofexile-dat/dist/dat/dat-file.js';
import { readColumn } from '../../node_modules/pathofexile-dat/dist/dat/reader.js';
import { getHeaderLength } from '../../node_modules/pathofexile-dat/dist/dat/header.js';

function headersFor(name, dat, schema) {
  const found = schema.tables.filter(t => t.name === name);
  const sch = found.find(t => t.validFor & 2) ?? found[0];  // 2 = PoE2
  if (!sch) throw new Error(`no schema for table ${name}`);
  const headers = [];
  let offset = 0;
  for (const c of sch.columns) {
    const integer = c.type === 'u16' ? { unsigned: true, size: 2 } : c.type === 'u32' ? { unsigned: true, size: 4 }
      : c.type === 'i16' ? { unsigned: false, size: 2 } : c.type === 'i32' ? { unsigned: false, size: 4 }
      : c.type === 'enumrow' ? { unsigned: false, size: 4 } : undefined;
    headers.push({
      name: c.name || '', offset,
      type: {
        array: c.array, interval: c.interval, integer,
        decimal: c.type === 'f32' ? { size: 4 } : undefined,
        string: c.type === 'string' ? {} : undefined,
        boolean: c.type === 'bool' ? {} : undefined,
        key: (c.type === 'row' || c.type === 'foreignrow') ? { foreign: c.type === 'foreignrow' } : undefined,
      },
    });
    offset += getHeaderLength(headers.at(-1), dat);
  }
  return headers;
}

/** Rows of a table as objects with the named columns (+ _index). */
export async function readTable(fs, schema, name, columns) {
  const bytes = await fs.readFile(`Data/Balance/${name}.datc64`) ?? await fs.readFile(`Data/${name}.datc64`);
  if (!bytes) throw new Error(`table ${name} not found`);
  const dat = readDatFile('.datc64', bytes);
  const headers = headersFor(name, dat, schema).filter(h => columns.includes(h.name));
  const cols = headers.map(h => [h.name, readColumn(h, dat)]);
  const rows = [];
  for (let i = 0; i < dat.rowCount; i++) {
    const r = { _index: i };
    for (const [n, data] of cols) r[n] = data[i];
    rows.push(r);
  }
  return rows;
}
