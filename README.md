# Exile Fitting Room

Try Path of Exile 2 armour and weapons on any class in 3D, or paste a Path of Building build and see it worn.

**Play:** https://gutsengine.app/fittingroom/ · https://seeders.itch.io/exile-fitting-room

This page hosts **no game files**. The visitor picks the `Bundles2` folder of their own Path of Exile 2 install;
a worker in their browser reads the bundles it needs and turns meshes, skeletons, textures and animations into
glTF on their own machine. Nothing is uploaded.

## Build

    npm install
    npm run build      # -> site/dist (static files)
    npm run dev        # http://127.0.0.1:3037 ; ?dev=1 reads a local install over HTTP (testing only)

## Layout

- `site/src/gamefs.js` bundle index and byte-range reads (Oodle via ooz-wasm)
- `site/src/tables.js` .datc64 tables with a trimmed copy of the community dat-schema (`site/public/schema.json`)
- `site/src/ao.js`, `model.js`, `dds.js`, `png.js`, `kit.js` game objects, models, textures, animations -> glTF
- `site/src/terrain.js` area backdrops (tiles, doodads, ground scatter, decals, lights, environment)
- `site/src/pob.js` Path of Building codes, links and XML
- `site/src/app.js`, `viewer/loadout.js` the page and the character rig/equipment viewer

## Licence

GPL-3.0 (the page bundles [ooz-wasm](https://github.com/zao/ooz), GPL-3.0). Uses
[pathofexile-dat](https://github.com/SnosMe/poe-dat-viewer) and the community
[dat-schema](https://github.com/poe-tool-dev/dat-schema) (MIT), and [three.js](https://threejs.org) (MIT).

Fan-made. Not affiliated with or endorsed by Grinding Gear Games. Path of Exile is a trademark of Grinding Gear Games.
