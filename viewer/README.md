# Vortex 3D viewer

`prismarine-viewer` 1.33.0 is installed in this folder and linked from the bot's
`node_modules`. The viewer server runs inside the bot process when
`config/bot.json` has:

```json
"viewer": {
  "enabled": true,
  "port": 3000,
  "viewDistance": 6,
  "firstPerson": false,
  "viewerVersion": "1.21.4"
}
```

Open `http://localhost:3000` for the orbit view, or
`http://localhost:3000/?fp=1` for a first-person (yaw-only) view.

## Why 1.21.4 assets

The browser bundle only ships models/textures through 1.21.4, while the server
is 26.2 (protocol 776). `viewer/lib/remap.js` translates 26.2 block state ids to
the closest 1.21.4 state on the way to the browser:

- `stateMap.json` — one target state id per 26.2 state id (32,366 entries).
- `stateDefaults.json` — default state for each 1.21.4 state, used to simplify
  sections with more than 256 distinct states.
- Direct-palette sections are converted to indirect palettes because the bundled
  client's `fromJson` drops direct-palette data.
- Blocks added in 26.2 (copper chains/chests, sulfur, cinnabar, shelves, etc.)
  fall back to the closest 1.21.4 block. Purely visual; gameplay is unaffected.

## Local patches to the npm package

`prismarine-viewer` is patched in place under `node_modules`:

- `lib/mineflayer.js` — accept `viewerVersion`, remap `loadChunk` /
  `blockUpdate` payloads, send an initial position on connect, handle HTTP
  listen errors.
- `viewer/lib/entities.js` — make the native `canvas` dependency optional
  (it is only used for the floating username label).
- `viewer/lib/worker.js`, `public/worker.js` — index chunk sections relative to
  the column's `minY` instead of `y/16`, so underground sections mesh.
- `public/index.js`, `lib/index.js` — allow first-person below y=0 and when
  `?fp=1`, place the initial orbit camera near the bot, keep the orbit camera
  following the bot as it moves, mark dirty sections from y=-64 to 320.
- `public/index.html` — render at `max(2, devicePixelRatio)` (HD), load
  `players.js`, and keep the third-person orbit camera following the bot.
- `public/index.js`, `lib/index.js` — HD local camera and debug globals
  (`window.__viewer`, `window.__viewerControls`, `window.__viewerRenderer`,
  `window.__playerRigs`). Keep both bundles in sync when editing the client
  entry point.
- `public/players.js` — custom HD player rig that replaces the native entity
  mesh for players.
- `viewer/lib/worldView.js` — streams player skin/equipment/pose payloads and
  animation events to the browser.
- `lib/mineflayer.js` — serves the cached `/player-skin/:hash` proxy route and
  forwards local arm-swing events.
- `public/blocksStates/1.21.4.json` — the shipped 1.21.4 model pack
  predates pale oak. Pale oak planks, stairs, slabs, fences, logs, leaves,
  doors and related variants are copied from their oak equivalents with the
  atlas UVs translated to the pale-oak texture tiles. The untouched original
  is at `/tmp/opencode/blocksStates-1.21.4.original.json`.

## HD player rendering (`public/players.js`)

Players are rendered with Minecraft box-UV geometry and real 64x64 skin
textures, including the slim (Alex) arm width and the hat/jacket/sleeve/pants
overlay layers:

- **Skins & armor** — skins are fetched through the server-side
  `/player-skin/:hash` proxy (cached, avoids browser CORS). Players without
  server-provided skin data fall back to the bundled wide/slim default skins.
  Armor layers render for leather, chainmail, iron, gold, diamond, netherite,
  turtle helmet, and copper (tinted iron fallback). Held items use the bundled
  1.21.4 item icons; `shield` maps to the 1.16.4 shield base texture.
- **Handedness** — mainhand items attach to the character's right arm and
  offhand items to the left, matching vanilla first/third-person handedness.
- **Animations** — walk cycle, arm swing (mainhand and offhand), sneaking
  crouch/lean, head pitch/yaw, elytra gliding pose with flapping wings,
  hurt flash/flinch, and death tip-over. Swings, hurt, and death events arrive
  via the `entity` stream (`anim: 'swing' | 'hurt' | 'dead'`).
- **Name tags** — crisp canvas sprites rendered above each player, lowered
  with crouch/death.
- **Camera** — the third-person orbit camera opens behind the bot's facing
  direction at chest height, follows the bot as it moves, and pulls in
  automatically when terrain blocks the line between the orbit target and the
  camera (springing back once clear). Mouse drag orbits and the wheel zooms as
  usual.

### Debug globals

The page exposes `window.__playerRigs` (a `Map` of entity id to `PlayerRig`),
`window.__viewer`, `window.__viewerControls`, and `window.__viewerRenderer`
for inspection in DevTools.

### Applying changes

- Client-only edits (`public/players.js`, `public/index.html`,
  `public/index.js`): reload the browser page (hard refresh if cached).
- Server-side edits (`viewer/lib/worldView.js`, `lib/mineflayer.js`, chunk
  remapping): restart the affected bot with `./pvpctl restart ours` (and
  `./pvpctl restart mia` for the second viewer on port 3001).

Reinstalling `prismarine-viewer` with npm will overwrite these files. Regenerate
the state maps from the bot's patched 26.2 `minecraft-data` if the server
version changes:

```bash
node tools/gen-state-map.js
```

The viewer is intentionally not enabled for the other four bots.
