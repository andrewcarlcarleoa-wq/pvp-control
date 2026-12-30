# PvP Control

One folder to run and command the five updated bots.

| Name    | Bot                        | Folder |
|---------|----------------------------|--------|
| `ours`  | Newest PvP model           | `bots/ours`  -> `mineflayer-pvp-skills/bot` |
| `mia`   | MiaEldarth-working         | `bots/mia`   -> `MiaEldarth-working` |
| `eddie` | Eddielpck-working          | `bots/eddie` -> `Eddielpck-working` |
| `dash`  | TheDashKiller2k            | `bots/dash`  -> `TheDashKiller2k` |
| `jsk`   | JSKMPotter3100             | `bots/jsk`   -> `JSKMPotter3100` |

`bots.json` is the manifest. Edit it if a bot folder moves.

## Quick start

```bash
cd /media/yui/E67C15877C1553A1/lpk/pvp-control

./pvpctl password '<your-server-password>'   # stored in ./.env, chmod 600
./pvpctl start all                       # starts all five, 8s apart
./pvpctl status
```

Start only one, or with a fresh username (recommended between rounds so old
inventory/HP is not restored):

```bash
./pvpctl start ours --fresh
./pvpctl start mia --fresh
```

Stop / restart:

```bash
./pvpctl stop all
./pvpctl restart ours --fresh
```

## Control them

### 1. Bot console (same commands the bot accepts on stdin)

```bash
./pvpctl cmd ours status
./pvpctl cmd ours mode smp
./pvpctl cmd mia attack nearest
./pvpctl cmd ours say hello
./pvpctl cmdall follow
./pvpctl cmdall stop attack
```

`say <message>` and `chat <message>` both send public chat. `cmd <command>`
runs a Minecraft command.

Open a live console (Ctrl-b then d to detach):

```bash
./pvpctl attach ours
```

Tail a log:

```bash
./pvpctl logs mia -f
```

### 2. In-game owner commands

All five bots already recognize the owner configured in `bots.json`
(`lilylex` by default). Change it everywhere and reload the running bots:

```bash
./pvpctl owner lilylex
```

Then, in Minecraft chat or a whisper, the owner can use:

```text
status
follow | standby | guard
attack <player|nearest|random> | kill <player|nearest|random>
stop attack | stop kill
mode mixed|crit_only|crit_combo|strafe_combo|ws_combo|smp|nethpot|uhc|cpvp
start | stop
reload config
say <message> | chat <message> | cmd <command>
kitpvp | selectkit
armor | gap | eat | buff
web | cst | wb | pwater | lava | plava | block
cpvp on|off|crystal|anchor|auto|status
ai on|off|status|think
ownership transfer <username> | owner remove <username>
```

Console-only commands (use `./pvpctl cmd`):

```text
backup <attacker-username>
test on|off
work clear <x1> <y1> <z1> <x2> <y2> <z2>
work wood <total-log-count>
```

`quit` stops a bot cleanly; `./pvpctl stop` does that for you.

### Teammates and friendly fire

Before every `start`/`restart`, `pvpctl` reads the five configured usernames and
writes the complete list to `combat.team.teammates` in all five bots. Running
bots are reloaded automatically. `--fresh` renames all five and re-syncs, so a
new name never becomes an attack target.

Verified live: forcing `attack MSca7821` on a teammate answers
`Cannot attack MSca7821` and leaves `forcedTarget: null`.

### Join stagger

`start all` waits 8 seconds between logins. Change it with:

```bash
./pvpctl start all --fresh --delay 15
```

Dash and JSK were being kicked by `multiplayer.disconnect.invalid_player_movement`,
not by join speed. All five now send the serverbound `tick_end` packet and use
the float-accurate 1.21.11 player width, so they survive jumps and block edges.

### Automatic reconnect

New starts run each bot through `supervisor.js`. A kick, timeout, `ECONNRESET`,
or crash no longer leaves the bot offline: the supervisor starts a fresh Node
process with the same config and username. Backoff starts at 5 seconds, doubles
to a 120-second cap with ±20% jitter, and resets after 5 minutes of stable uptime.
This avoids a tight reconnect loop when the server throttles connections.

`./pvpctl status` shows `retry Ns` while a bot is waiting to reconnect. Detailed
state is in `logs/<name>.supervisor.json`; normal output remains in
`logs/<name>.log`. Console commands sent while the bot is offline are ignored
rather than replayed unexpectedly after reconnect.

`quit`, `./pvpctl stop`, and tmux termination stop permanently without a restart,
including during backoff. For a deliberate one-shot run:

```bash
PVP_RECONNECT=0 ./pvpctl start ours
```

Tune the defaults in the top-level `reconnect` block of `bots.json`.
`maxRestarts: 0` means no retry limit. Bots started before this feature remain
one-shot until their next `start`/`restart`.

### Shared TypeScript combat core and 100 playstyles

`core/` contains the shared TypeScript playstyle, humanization, opponent-model,
and adaptive-tactics implementation used by all five bots. Builds happen before
`start`; no packages are downloaded.

Each bot has an explicit `combat.playstyle.styleKey`. The registry contains 100
unique behavior profiles, and startup rejects duplicate active assignments:

```bash
node validate-playstyles.js
```

The combat advisor observes each opponent's strafing, jumping, range changes,
combo cadence, healing, shielding, bows, pearls, and Wind Charges. It recommends
pressure/counter/orbit/intercept/disengage/kite/punish modes with human-scale
reaction delays and dwell time. Existing execution and safety code remains in
charge of actual movement and attacks. See `core/README.md` and `core/MIGRATION.md`
for the remaining incremental runtime migration.

### 3. Config files

- Manifest: `pvp-control/bots.json`
- Per bot: `bots/<name>/config/bot.json`
- Owner: `commands.owners`, `commands.primaryOwner`, `combat.owner.name`
- Mode: `combat.mode`
- Server: `connection.host`, `connection.port`, `connection.version`

Edit a config, then reload without restarting:

```bash
./pvpctl cmd mia reload config
```

Connection changes (host/port/username) need a restart.

### 4. Benchmark duels

The duel/FFA harnesses live in `bots/ours/benchmark`. They spawn their own
processes and use their own configs, so do not run them while the same bots
are already connected under `pvpctl`.

```bash
cd bots/ours
export OUR_BOT_NAME="K1$(openssl rand -hex 3)"
export FIRST_TO=10
MC_SERVER_PASSWORD='...' node benchmark/ffa.js smp 900 test-ffa
```

## Notes

- Sessions are named `pvp-ours`, `pvp-mia`, `pvp-eddie`, `pvp-dash`, `pvp-jsk`.
- Logs: `pvp-control/logs/<name>.log`.
- Reconnect state: `pvp-control/logs/<name>.supervisor.json`.
- `ours` runs `npm run build:ts` automatically before every start.
- Never reuse a username across rounds; use `--fresh`.
- `./pvpctl doctor` checks folders, `node_modules`, configs, and password.
