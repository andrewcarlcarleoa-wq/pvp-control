# human-spoofer — Minecraft client human spoofer for Mineflayer bots

A dependency-free add-on for the bots managed by `pvp-control`. It makes a
Mineflayer client look like a human playing on a vanilla client at the packet
and behavior level. It does not replace combat logic and it does not change
gameplay outcomes — it only removes the machine fingerprints that servers and
anti-cheat heuristics notice first.

## What it spoofs

| Layer | What a bot leaks | What this does |
|-------|------------------|----------------|
| Rotation | Look packets carry smooth arbitrary floats; the GCD of consecutive yaw deltas is ~0, which is impossible for a real mouse | Quantizes every outgoing `look` / `position_look` yaw and pitch to whole mouse counts of a chosen vanilla sensitivity (default 0.5 → 0.15°/count), with an error accumulator so mean aim is preserved |
| Hand tremor | Perfectly steady crosshair | Optional whole-pixel tremor (`tremorPixels`) that never breaks the GCD grid |
| Idle | Bot stands frozen, no packets, no camera movement | Glances, micro-fidgets, sneak taps and occasional jumps, only while no target and no movement controls are active |
| Client settings | Missing or obvious default settings packet | Sends a normal `settings` packet (locale `en_US`, view distance 8, all skin parts, right hand, chat enabled) after login |
| Client brand | Defaults to `vanilla` in Mineflayer; other launchers/bots often report `mineflayer`/`fabric` | Preload forces `options.brand` (default `vanilla`) before the client is created |
| Attack timing | Perfectly fixed click cadence | Optional `attack` packet jitter (0–6 ms, default **off**) |

## Install / use

### Option A — zero-touch preload (recommended for pvp-control)

Start any bot with the preload:

```bash
cd /media/yui/E67C15877C1553A1/lpk/pvp-control

HUMAN_SPOOFER=1 \
NODE_OPTIONS="--require $PWD/human-spoofer/preload.js" \
HUMAN_SPOOFER_CONFIG=$PWD/human-spoofer/config/human-spoofer.json \
./pvpctl start ours
```

`pvpctl` already forwards `HUMAN_SPOOFER=1` automatically (see below), so the
short form is:

```bash
HUMAN_SPOOFER=1 ./pvpctl start ours
```

Every bot created by `mineflayer.createBot` in that process gets a spoofer, and
`bot.humanSpoofer` is exposed for status/commands.

Set `HUMAN_SPOOFER=0` to attach the spoofer in a disabled state (useful for A/B
testing without changing the launch line).

### Option B — plugin

```js
const { plugin } = require('/media/yui/E67C15877C1553A1/lpk/pvp-control/human-spoofer')

bot.loadPlugin(plugin) // picks up options.humanSpoofer or the whole options object
// or:
const HumanSpoofer = require('/media/yui/E67C15877C1553A1/lpk/pvp-control/human-spoofer')
const spoofer = new HumanSpoofer(bot, require('./config/human-spoofer.json'))
spoofer.start()
```

## Configuration

`config/human-spoofer.json`:

```json
{
  "enabled": true,
  "rotation": {
    "enabled": true,
    "quantizeGcd": true,
    "mouseSensitivity": 0.5,
    "tremorPixels": 0
  },
  "idle": {
    "enabled": true,
    "onlyWhenStill": true,
    "lookQuietMs": 1500,
    "minIntervalMs": 5000,
    "maxIntervalMs": 14000,
    "maxYawDeg": 12,
    "maxPitchDeg": 6,
    "maxFidgetYawDeg": 1.2,
    "glanceChance": 0.62,
    "fidgetChance": 0.2,
    "sneakChance": 0.1,
    "jumpChance": 0.04
  },
  "brand": {
    "enabled": true,
    "name": "vanilla",
    "locale": "en_US",
    "viewDistance": 8,
    "chatFlags": "enabled",
    "chatColors": true,
    "skinParts": 127,
    "mainHand": "right",
    "refreshMs": 0
  },
  "input": {
    "enabled": false,
    "attackJitterMs": 6
  },
  "statusFile": "runtime/human-spoofer.json",
  "statusIntervalMs": 15000
}
```

### Sensitivity choice

`mouseSensitivity` is the in-game slider value (0–1). It sets the mouse grid:

```
step = ((sensitivity * 0.6 + 0.2) ^ 3) * 8 * 0.15   degrees per mouse count
```

| sensitivity | step (deg/count) | feel |
|-------------|------------------|------|
| 0.10 | 0.021 | very fine aim, needs a large mouse pad in reality |
| 0.25 | 0.054 | fine |
| 0.50 | 0.150 | vanilla default, the safest common fingerprint |
| 0.75 | 0.330 | common PvP sensitivity |
| 1.00 | 0.614 | fast, coarse aim |

Lower sensitivity = finer grid and less quantization error, but a human at that
setting would move their mouse more. The spoofer synthesizes counts, so pick the
value that matches the account's believable play style. `0.5` is the default
because it is the vanilla default and its grid is fine enough for PvP aim.

Quantization error is at most `step / 2` (0.075° at 0.5), which is ~4 mm at 3 m
— far inside a player hitbox. Bow shots at 50 m can drift ~6.5 cm, so use a
lower sensitivity for archery-heavy accounts.

### Optional tremor

`tremorPixels: 1` adds ±1 mouse count of random walk to yaw on half of the
packets and to pitch on a third. It reads as a human hand, but it degrades aim
slightly. Keep `0` unless a specific server is checking for motionless
crosshairs.

### Attack jitter

`input.enabled: true` delays the serverbound `attack` packet by 0–`attackJitterMs`
(default 0–6 ms). This is opt-in because it delays the actual hit. Only enable
if your latency budget allows it.

## Status

The spoofer writes `runtime/human-spoofer.json` inside the bot directory every
15 s (configurable, disable with `"statusFile": false`). From the bot process:

```js
bot.humanSpoofer.status()
// { enabled, rotation: { stepDegrees, effectiveGcdDegrees, packets, ... }, idle: {...}, brand: {...} }
bot.humanSpoofer.setEnabled(false)
```

From `pvp-control`:

```bash
./pvpctl spoofer
```

prints each bot's spoofer state and last known GCD profile.

## What it cannot spoof

Be clear-eyed about the limits:

- **Behavioral ML detection.** A classifier trained on human movement can still
  tell a bot that walks into walls or fights for 40 minutes straight. The idle
  layer helps with AFK detection, not with a determined server-side model.
- **Network-level fingerprints.** TCP stack, connection timing and ping jitter
  are outside the Minecraft packet stream. They are not touched here.
- **Skin/account metadata.** The account must already look normal (name, skin,
  no repeated usernames after kicks).
- **Combat authenticity.** The existing `humanize.js` in each bot handles aim
  pacing and reaction time. This module only enforces the mouse-count grid on
  the wire; if combat itself is superhuman, the grid will not hide it.

## Interaction with the existing bots

- The `ours` bot already wraps `bot._client.write` to append `tick_end` after
  position-bearing packets. The spoofer wraps whatever function is installed
  at start time, so the `tick_end` fix keeps working — the spoofer calls the
  previous wrapper after rewriting the packet.
- The spoofer never touches `position` packets, so movement validation on
  1.21.3+ servers is unaffected.
- Idle actions only run when every movement control is released and no look
  packet has been sent for `lookQuietMs`; during combat the aim loop keeps the
  quiet timer hot, so the spoofer stays out of the way.
- The status file lives in the bot directory (`runtime/`), the same place the
  existing runtime files are written.

## Files

```
human-spoofer/
├── package.json
├── preload.js              # auto-attach via NODE_OPTIONS
├── config/human-spoofer.json
├── src/
│   ├── index.js            # HumanSpoofer + plugin/attach exports
│   ├── rotation.js         # GCD quantizer + tremor
│   ├── idle.js             # idle glances/fidgets/sneak/jump
│   ├── brand.js            # client settings packet
│   └── util.js             # math, sensitivity curve, RNG helpers
└── test/rotation.test.js   # pure rotation tests, no server needed
```

## Tools

Two small dependency-free utilities:

```bash
# Public server-list probe. Confirms reachability/version/MOTD/player count
# without logging in or joining. Useful before pointing a bot anywhere.
node tools/status.js mazerclub.net

# Offline proof of the rotation signature. Feeds synthetic aim through the
# quantizer and prints the mouse-count GCD of the raw vs spoofed stream.
node tools/dryrun.js 0.5 240
```

Expected dry-run result: raw aim is **0%** on the mouse grid, spoofed aim is
**100%** on it, and the GCD lands on one mouse count (`0.150000°` at
sensitivity 0.5).

## Verify

```bash
cd /media/yui/E67C15877C1553A1/lpk/pvp-control/human-spoofer
npm run check
npm test          # 11 tests: 7 rotation/unit + 4 write-hook integration
```

From the launcher:

```bash
cd /media/yui/E67C15877C1553A1/lpk/pvp-control
./pvpctl spoofer        # per-bot: on/off, sensitivity, step, packets, GCD, idle actions, errors
```

## Wiring in pvpctl

`pvpctl start` attaches the spoofer automatically:

```
start_one -> tmux env:
  HUMAN_SPOOFER=1
  NODE_OPTIONS=--require <pvp-control>/human-spoofer/preload.js
  HUMAN_SPOOFER_CONFIG=<pvp-control>/human-spoofer/config/human-spoofer.json
```

Disable for a single run with `HUMAN_SPOOFER=0 ./pvpctl start <bot>`. The
preload resolves `mineflayer` from the bot's own `node_modules`, so each bot's
pinned version (4.37.1 for dash/jsk, 4.39.0 for the rest) is the one patched.