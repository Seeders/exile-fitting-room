# Exile Fitting Room (web build of the PoE2 Dummy viewer)

Static site: try PoE2 gear on a class in 3D, or import a Path of Building build. The site hosts **no game
files**: the visitor picks their own Path of Exile 2 install folder, and a worker in their browser reads
`Bundles2` and converts meshes, skeletons, textures and animations to glTF on their machine.

- `src/gamefs.js` bundle index + range reads (File System Access handle, webkitdirectory file list, or dev HTTP)
- `src/tables.js` .datc64 tables with the community dat-schema (`public/schema.json`, trimmed copy)
- `src/ao.js`, `src/model.js`, `src/dds.js`, `src/png.js`, `src/kit.js` ports of tools/poe_ao.py, poe_model.py, export_kit.py
- `src/pob.js` PoB codes / links / XML; `src/app.js` the page (shares `viewer/loadout.js`)

    node site/build.mjs        # -> site/dist (static)
    node site/dev.mjs          # http://127.0.0.1:3037 ; ?dev=1 reads the local install over HTTP (local testing only)
    node site/test/t_kit2.mjs  # compare the JS port with the Python exports in extracted/web

Needs Chrome/Edge (folder picker) or Firefox/Safari (folder upload dialog, files stay local) on desktop.
Steam/Epic installs only: the standalone client keeps bundles inside Content.ggpk (not read yet).
ooz-wasm (Oodle decompression) is GPL-3.0, so the bundled site is GPL-3.0.
