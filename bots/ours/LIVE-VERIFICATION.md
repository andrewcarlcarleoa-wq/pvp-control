# Live Verification — benchmark.playwithbao.com

Date: 2026-12-07  
Target: `benchmark.playwithbao.com:46402`  
Client protocol: Minecraft Java 1.21.11  
Bot account: `PvPBenchmarkBot`  
Opponent account used for one run: `PvPBenchmarkFoe`

## Offline verification

- `npm ci` — 97 packages installed successfully.
- `npm run check` — all source files parsed successfully.
- `node --test test/*.test.js` — **32/32 tests passed, 0 failed**.
- `minecraft-data('1.21.11')` — resolved 1.21.11; `attackUsesOwnPacket=false`, `useItemWithOwnPacket=true`.
- Final `npm ci --ignore-scripts --dry-run` — package and lock file are synchronized.
- `npm ci` reported six moderate dependency audit findings. No force upgrade was applied.

## Live run 1 — connection and startup

Observed:

```text
PvPBenchmarkBot joined the game
Spawned as PvPBenchmarkBot
Combat disabled in mixed mode
STOPPED: state=WAIT_PREMIUM_PROMPT; reason=timed out waiting in WAIT_PREMIUM_PROMPT
```

Result: **connection and spawn passed; combat did not start**. The server did not send the premium-account prompt expected by `serverJourney`. Configuration was changed to bypass that journey on this server.

## Live run 2 — direct combat startup

Observed combat enabled, phantom targeting, damage, death, and respawn. The starter area's mobs made this unsuitable as a controlled player-versus-player check. The run later ended with:

```text
Error: client timed out after 90000 milliseconds
```

This was a real keepalive timeout, not hidden or relabeled as success. Player-only targeting and no-idle-wandering were then configured.

## Live run 3 — real player PvP

`PvPBenchmarkFoe` acquired `lilylex`, chased them through melee range, exchanged damage, and scored a confirmed kill:

```text
Target acquired: lilylex (9.1 blocks)
...
lilylex was slain by PvPBenchmarkFoe
...
PvPBenchmarkFoe was slain by lilylex
Bot died; clearing movement controls
```

Result: **live PvP targeting, pursuit, melee combat, damage, a kill, death, and respawn were observed**. No `invalid_player_movement` or attack-packet error was logged.

## Final smoke run — safer player-only configuration

Observed:

```text
PvPBenchmarkBot joined the game
Spawned as PvPBenchmarkBot
Combat enabled in mixed mode
Target acquired: lilylex (19.2 blocks)
```

The bot closed distance, exchanged damage, escaped at low health, and continued tracking the player until the intentional test timeout. This run used the final gameplay configuration with hostile-mob targeting and idle wandering disabled.

## Scope and limits

- These were timed smoke/combat tests, not a long-duration stability benchmark or a measurement of win rate.
- Missing kit items produced expected warnings for Slow Falling arrows and Bliss Gems; these warnings did not prevent melee combat.
- Crystal/anchor PvP, bow, pot-PvP, UHC, and elytra-mace were not live-tested as complete styles.
- The test processes were intentionally stopped with `timeout`; exit codes 124/143 from those stops are not bot crashes.
- A temporary password was supplied through `MC_SERVER_PASSWORD`; it is not stored in the project.
