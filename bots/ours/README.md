# Mineflayer PvP Benchmark Bot

A CommonJS Mineflayer PvP bot configured for `benchmark.playwithbao.com:46402` (Minecraft Java 1.21.11). Use it only on servers where bots are permitted.

## Setup

```bash
npm ci
npm run check
npm test
```

## Run

```bash
npm start
```

Connection values can be overridden without editing the config:

```bash
MC_HOST=benchmark.playwithbao.com \
MC_PORT=46402 \
MC_USERNAME=PvPBenchmarkBot \
MC_VERSION=1.21.11 \
npm start
```

If the server asks for registration/login, supply a password through the environment rather than saving it in `config/bot.json`:

```bash
MC_SERVER_PASSWORD='your-password' npm start
```

You can also type `auth register <password>` or `auth login <password>` in the terminal. Authentication commands are redacted from logs when the configured password is available.

## Main commands

- `status` — show combat and kit state
- `guard`, `standby`, `follow` — select behavior
- `attack <player|nearest|random>` / `stop attack`
- `kill <player|nearest|random>` / `stop kill`
- `mode mixed|crit_only|crit_combo|strafe_combo|ws_combo|cpvp`
- `start` / `stop` — enable or disable combat
- `kitpvp`, `selectkit`, `rtp`
- `armor`, `refill`, `eat`, `buff`
- `reload` — manually reload the crossbow
- `reload config` — reload configuration
- `quit`

The default configuration has no Minecraft chat owners. Terminal commands remain available. Add trusted usernames to `commands.owners` and `combat.owner.name` if chat control/following is wanted.

## Combat behavior

- Friend/team filtering, forced targets, target hysteresis, and owner protection
- History + server-velocity aim prediction
- Sword combos, critical-hit state checks, hit-select, W-tap, strafing, and weapon spacing
- Axe shield disable and optional defensive shield use
- Mace slam/stun-slam support and fall-aware mace evasion
- Slow Falling crossbow utility with throttled automatic reload
- Healing, escape/chase pearls, cobweb/lava/block utilities, and armor repair retreat
- Optional crystal/anchor PvP (disabled by default)
- Serialized main-hand actions and exclusive hand-use ownership

Bow, pot-PvP, UHC, and elytra-mace are not implemented as complete styles.

## Configuration

`config/bot.json` is the only runtime configuration. Important settings:

- `connection`: host, port, username, version, and 90-second keepalive timeout
- `serverAuth`: command templates; leave `password` empty and use `MC_SERVER_PASSWORD`
- `combat.friends`: players never attacked automatically
- `inventory.keepItems`: additional equipment protected from cleanup
- `inventory.potionIds`: fallback potion names for servers that do not send a potion registry
- `healing.preferPotions`: use healing splashes before golden apples (enabled in NethPot benchmark configs)
- `combat.slowFallingCrossbow.autoReloadMs`: automatic reload scan interval
- `shopRefill.enabled`: disabled by default to avoid automatic purchases
- `backup.enabled`: disabled by default to isolate this bot from other bot groups

## Verification

```bash
npm run check
node --test test/*.test.js
```

The tests use fake bots and do not require a server. They cover attack reach/cooldown/revalidation, crit gating, mode selection, hand locking, item retention, food handling, aim-state isolation, mace evasion, crossbow throttling, movement recovery, placement safety, and server-menu navigation.

See `LIVE-VERIFICATION.md` for the initial live smoke tests and `BENCHMARK-REPORT.md` for current NethPot/UHC tier estimates, real-kit duel evidence, and remaining advancement work.

## SMP kit PvP module

`ts/styles/smp.ts` (compiled to `dist/styles/smp.js` by `npm run build:ts`) implements the SMP kit:
enchanted netherite armor, netherite sword + axe, shield, bow with tipped arrows, 3 totems, golden
apples, ender pearls, cobwebs, XP bottles, and Strength/Swiftness/Fire Resistance splash potions.

- **Sword first** for combos; the axe is used only when the opponent's shield is genuinely raised
  (entity metadata hand-state with the offhand-active bit `0x02`), then the sword comes back.
- **Shield in the offhand** for neutral play, raised briefly against axe swings, crit jumps and bow
  shots. A totem replaces it at `inventory.totemHealth` (4 HP in the duel config) and the shield returns
  after recovery.
- **Cobwebs** at the opponent's feet up close, **bow** when they run or heal at range.
- **Ender pearls** defensively (`escapePearl`) and to close a retreating opponent (`chasePearl`).
- **Armor mending** below **40% durability** (`mendRetreat.startRemainingRatio`), with a short retreat
  and XP bottles before re-engaging.
- **Buffs** Strength, Swiftness and Fire Resistance refreshed before the server effect lapses
  (`potionIds` includes `12 = fire_resistance`; every kit potion is only named "Splash Potion").
- **Golden apples** at 6–7 HP, plus an absorption refresh before a push at range.
- **Totem recovery**: offhand restored, all three buffs re-splashed, apple eaten, and a pearl reset when
  the opponent is still on top of the bot.

Run a live duel against the reference bot:

```bash
OUR_BOT_NAME="KS$(openssl rand -hex 4)" MIA_BOT_NAME="MS$(openssl rand -hex 4)" \
  node benchmark/make-configs.js
MC_SERVER_PASSWORD='…' OUR_BOT_NAME=<same> MIA_BOT_NAME=<same> \
  node benchmark/duel.js smp 120 smp-kit-r1
node benchmark/summarize.js smp 3
```

Useful variants:

- `MIA_USE_OURS=1 MIA_ROOT=$PWD` — our controller on both sides (shield/axe mechanics).
- `SMP_TOTEM_TEST=1` — healing disabled so the totem-pop recovery chain actually runs (mechanics test,
  never a rated round).
- `SMP_DEBUG_THREATS=1` — log shield-threat detection for debugging.

Always use fresh usernames: the server restores inventory/HP for a reused name, which silently makes a
round invalid. Only rounds whose JSON says `"valid": true` count as evidence.


## Run-and-mend, crit timing, and UHC weights

- Armor mending throws up to 10 XP bottles per visit at 140 ms intervals and alternates evasive strafes
  while throwing, so the bot is not a stationary target. Ledge checks still stop forward movement.
- Crit jumps use a 45 ms hold and 10 ms descent polling, keeping forward movement with sprint off.
- UHC per-tick utility weights are configurable in `combat.uhc.priorities`: `cobweb` 0.05,
  `lava`/`water` 0.02, `webCombo`/`lavaCombo` 0.02. Direct placements and combo follow-ups are separate.
  Emergency self-extinguish is never chance-gated.
- Fire-response timings were reduced by 3% (self-extinguish 1164 ms, water cooldown 388 ms, pickup 2910 ms).

## Better-WebConsole tracking

Set the following environment variables to enable authenticated server/player/TPS tracking:

```bash
export MC_WEBCONSOLE_URL=http://benchmark.playwithbao.com:41346
export MC_WEBCONSOLE_USER=your-console-user
export MC_WEBCONSOLE_PASSWORD=your-console-password
```

The tracker polls `/api/stats` every 10 seconds, logs player joins/leaves and TPS, and writes
`runtime/server-tracking.jsonl` with server and bot combat snapshots. It retries authentication on 401.
Credentials are read from the environment only and are never saved in config or snapshots.


## Cobweb escape and safe pearl routing

- Current-web detection runs every combat tick with no initial delay. If a hand action blocks the escape
  for more than one second, eating is aborted and the stale hand lock is released.
- `utility.findPearlRoute()` scans eight directions at 9/6/4 blocks, checking launch clearance and a
  safe landing instead of requiring a nine-block air tunnel. If no horizontal route is safe, it throws
  straight up rather than leaving the bot trapped.
- Obstacle/chase pearls use the same safe-route scan. Armor-retreat escapes never choose a forward route.
- `avoidCobwebAhead()` yields to the current-web escape path.

For a controlled live test, `node benchmark/cobweb-live-command-test.js` places one cobweb at the bot via
the authenticated web console, verifies the escape log, and removes the block. It is a mechanics test,
not a rated duel. Regression coverage is in `test/cobweb-escape.test.js`.


## Multi-target combat (1–10 attackers)

`src/modules/multi-target.js` is shared by our bot and the four older bot folders. It tracks up to ten
attackers, remembers recent attackers and targets we have hurt, and switches focus only when another
threat is decisively better (`holdMs: 4000`, `switchMargin: 600`). It does not take over movement or
attacks; the existing combat controller remains the arbiter.

`combat.crit.priorityChance` adds an independent **9%** crit-jump attempt outside the normal crit modes,
without changing vanilla damage or making hits look artificial.

The same multi-target and crit-priority patch is applied to `MiaEldarth-working`, `Eddielpck-working`,
`TheDashKiller2k`, and `JSKMPotter3100`. Their existing architectures are preserved; the runtime
`opponent-shim.js` supplies the movement compatibility fixes needed by older entrypoints.


## Legacy integration and chased armor mending

The current model retains base combat, CPvP, healing, inventory, utility, humanize, minigame, backup,
shop, work, server journey, and dashboard, plus mace evasion, stun slam, BlissGems, wind charge,
slow-falling crossbow, armor mending, pearls, and cobweb escape. `test/architecture-integration.test.js`
locks these integrations in place.

`mendWhileChased` keeps armor mending active while enemies chase: proximity and damage no longer cancel
the repair, armor stays equipped, and `driveMendEvasion()` alternates movement on every XP throw.
`mendWhileChased: false` preserves the older safe-repair behavior. Critical-health cancellation remains.

The same chased-mending logic is backported to all four older bots, including Mending component parsing,
full-inventory repair, and the `experienceBottle()` compatibility alias required by Dash/JSK.


## Potion and owner-command sync

Older bots now identify kit potions by component `potionId` and custom effects, not just display names.
`inventory.potionIds` maps 12=fire_resistance, 15=swiftness, 25=healing and 36=strength. Their buff
selector uses server effect duration with a refresh lead, so Strength, Swiftness and Fire Resistance are
re-splashed before expiring even at melee range.

Owner commands are shared across all five codebases: `commandOwners()` combines `commands.owners` with
`combat.owner.name`, and `dispatchMinecraftCommand()` checks `isAuthorizedMinecraftCommander()` before
accepting commands. `test/owner-command-integration.test.js` covers all five implementations.
