# Minecraft AI PvP Bot

Mineflayer PvP bot with a Python launcher. Use this on servers where you have permission to run bots.

## Setup

```powershell
cd C:\Users\peanut\minecraft-ai-bot
npm install
```

## Run With Python

```powershell
python .\python\launcher.py --host play.minemalia.com --port 25565 --username ElmonrackDarth --version 1.21.1
```

For Microsoft auth:

```powershell
python .\python\launcher.py --host your.server.ip --port 25565 --username your@email.com --auth microsoft --version 1.21.1
```

## Controller Commands

```text
ownership transfer <username>
owner remove <username>
follow
standby
guard
attack <player>
attack nearest
attack random
attack random teleport
stop attack
kill <player>
kill nearest
kill random
bot attack <player1> .<player2> <player3>
group1 attack <player1> .<player2> <player3>
group2 attack <player1> .<player2> <player3>
group1 regroup
group2 regroup
stop kill
rtp
kitpvp
selectkit
start
stop
mode mixed
mode crit_combo
mode strafe_combo
mode ws_combo
mode cpvp
cpvp on
cpvp crystal
cpvp anchor
cpvp off
status
reload
auth register <password>
auth login <password>
armor
refill
gap
web
cst
wb
pwater
lava
plava
block
quit
```

The same control commands can be typed in Minecraft chat by the configured owner, currently `lilylex`. Only that primary owner can grant or remove delegated access. `ownership transfer <username>` also changes who the bots follow. `owner remove <username>` revokes that user's access and returns following to the primary owner if needed.

## Features

- Auto target selection, excluding names in `combat.friends`; players are prioritized above hostile mobs.
- Crit combo, strafe combo, W+S combo, or `mixed` mode.
- Optional CPvP mode with W-tap sprint resets, end-crystal placement/detonation, and respawn-anchor placement/charging/detonation. Anchor placement can use a reachable adjacent solid face, including side or mid-air positions, and prioritizes reusing its last detonation spot. Enable with `cpvp on`, or choose `cpvp crystal` / `cpvp anchor`; `cpvp off` returns to the normal mixed mode. It needs the relevant items in inventory and only uses anchors in the overworld.
- Hit-select and momentum-break counter timing after the bot gets hit.
- Shield PvP behavior:
  - equips shield in off-hand when available
  - raises shield briefly when pressured
  - swaps to axe against shield users, then back to sword
- Golden apple healing during fights:
  - panic gap at `6` HP or lower
  - emergency gap at `10` HP or lower
  - normal gap at `14` HP or lower
  - can fire from the health event while being jumped
  - normal gaps keep fight pressure instead of full runaway
  - low HP retreat runs, heals, then re-engages when recovered
  - fallback healing uses splash/drink healing potions, then food when gaps are missing
- Auto equip best armor.
- Auto equip best sword/axe from the configured priority list.
- Auto refill hotbar with weapon, gaps, axe, lava, water, pots, blocks, and webs.
- Auto cobweb near the target.
- Head-web and front-web placement for web drain pressure.
- `cst`: self-cobweb trap at critical HP.
- `wb`: water-bucket escape from cobwebs/fire/lava.
- `pwater` / `plava`: force pickup of nearby water/lava using an empty bucket.
- Lava bucket weapon placement near targets, with safer self-distance checks.
- Avoids nearby cobweb/lava hazards and skips web placements too close to itself.
- Hostile mob targeting for mobs like slimes, zombies, creepers, skeletons, witches, and wardens.
- Passive mobs are ignored.
- Auto tactical block placement when pressured or low HP.
- Owner commands from Minecraft chat or the controller:
  - `follow`: follow owner
  - `standby`: stop moving/fighting, then auto-follow owner when `lilylex` appears
  - `guard`: normal guard/combat behavior
  - `attack <player>` / `stop attack`
  - `attack nearest` or `attack random`: lock onto one chosen player and do not target others
  - `kill <player>` / `stop kill`
  - `kill nearest` or `kill random`: same lock behavior with longer chase range
- Minemalia KitPvP helper:
  - sends `/kitpvp`
  - right-clicks `Kit Selector`
  - selects the `Pvp` kit by matching `pvp` / `iron_chestplate`
  - right-clicks or attacks the `Random Teleport` NPC/item

## Config

Edit:

```text
C:\Users\peanut\minecraft-ai-bot\config\bot.json
```

Important fields:

- `connection.host`, `connection.port`, `connection.username`, `connection.auth`, `connection.version`
- `serverAuth.password`: optional register/login password. Prefer `MC_SERVER_PASSWORD` instead of saving it in the file.
- `combat.mode`: `mixed`, `crit_combo`, `strafe_combo`, `ws_combo`, or `cpvp`
- `combat.behavior`: `guard`, `follow`, or `standby`
- `combat.owner.name`: owner allowed to control the bot from Minecraft chat
- `commands.owners`: additional Minecraft usernames allowed to control the bot
- `kitpvp.joinCommand`: default `/kitpvp`
- `kitpvp.kitSelector.names`: item-name/display-name matches for the kit selector
- `kitpvp.kit.names`: item-name/display-name matches for the PvP kit
- `kitpvp.randomTeleport.names`: entity/display-name matches for Random Teleport
- `kitpvp.randomTeleport.autoAfterKit`: right-click Random Teleport after selecting kit
- `combat.friends`: names the bot must not attack
- `combat.prioritizePlayers`: default `true`
- `healing.retreatHealth`: default `8`
- `healing.reengageHealth`: default `18`
- `healing.fightWhileGapping`: default `true`
- `healing.emergencyHealth`: default `10`
- `healing.normalHealth`: default `14`
- `utility.selfTrap.health`: default `2`
- `utility.waterBucket.enabled`
- `utility.lava.enabled`
- `utility.cobweb.enabled`
- `utility.blocks.enabled`

## Direct Node Run

```powershell
npm start
```
