# PvP Benchmark Report

Dates: 2026-12-07 through 2026-12-11
Server: `benchmark.playwithbao.com:46402` (MC 1.21.11)
Reference opponent: unmodified `MiaEldarth-working`, supplied by the user as **HT4**.

Reproduce a table with `node benchmark/summarize.js <mode> <count>`.

## Rating scale and interpretation

`HT1 > HT2 > HT3 > HT4 > HT5 > LT1 > LT2 > LT3 > LT4 > LT5`.

These are **provisional comparative estimates**, not official tier placements. Ratings require valid
real-kit rounds (`valid: true` in the round JSON), unique usernames, and sustained health/kill evidence.
No first-to-three series has been run yet, so nothing above the provisional tiers is claimed.

## Current ratings

| Mode | Provisional rating | Basis |
|---|---|---|
| **NethPot** | **HT3** | Valid r7/r10: 103 and 80 swings, 65/44 crits, Mia driven to 0.4/9.6 HP, no deaths, buffs + gapple sustain verified. |
| **UHC** | **HT4** | No kills against the HT4 reference. Latest valid rounds are death-free with rising melee output (r15: 41 swings, 8 crits, Mia down to 10.8 HP). |
| **SMP** | **HT4** | SMP kit module with a legitimate first-blood kill (`smp-fair-r11`, 1-0) and two death-free draws (`smp-fair-r12/r13`). All three buffs, shield offhand, axe shield-breaks, defensive blocks and live totem recovery verified. No first-to-three series win claimed yet. |

## Latest valid rounds

| Round | Kills | Our HP min | Mia HP min | Swings | Crits | Notes |
|---|---|---|---|---|---|---|
| smp-kit-r7 | 0–1 | 0.0 | 10.1 | 103 | 28 | death while eating at 0.5 HP → totem/eat priority fixed |
| smp-kit-r8 | 0–0 | 6.8 | 10.4 | 107 | 30 | no deaths, all buffs up |
| smp-kit-r9 | 0–0 | 5.8 | 8.6 | 101 | 35 | no deaths after earlier totem equip (≤4 HP) |
| nethpot-totem-r17 | 0–0 | 11.8 | 7.2 | 103 | 63 | shared-code regression check passed |
| smp-fair-r11 | **1-0** | 7.2 | 0.0 | 168 | 45 | first legitimate SMP kill; reference kit reclaimed once |
| smp-fair-r12 | 0–0 | 4.2 | 9.2 | 143 | 45 | fair multi-life round, no deaths |
| smp-fair-r13 | 0–0 | 6.9 | 9.0 | 107 | 31 | fair multi-life round, no deaths |
| smp-fair-r15 | **1-0** | 4.7 | 0.0 | 226 | 71 | second legitimate SMP first-blood win; natural armor-mending retreat and XP repairs verified |
| smp-crit-r16 | 0–0 | 4.4 | 8.8 | 108 | 34 | smoother crit timing, no deaths, tracker connected |
| uhc-tracker-r39 | 0–0 | 9.9 | 9.5 | 95 | 25 | weighted UHC utility, 3% faster fire response, tracker connected |
| smp-mirror-r6 | 1–0 | 5.0 | 0.0 | 65 | 16 | our controller on both sides (shield mechanics test, not reference evidence) |
| smp-totem-test | mechanics only | 0.0 | – | – | – | 2 live totem pops, full recovery chain each time |
| nethpot-cycle-r7 | 0–0 | 11.2 | 0.4 | 103 | 65 | 6 gapples, 2 buffs, 3 full cycles |
| nethpot-cycle-r11 | 0–0 | 12.6 | 9.1 | 81 | 42 | 4 gapples, 2 buffs, no deaths |
| nethpot-cycle-r12 | 0–0 | 12.7 | 5.0 | 78 | 50 | 5 gapples, 2 buffs, no deaths |
| uhc-close-r29 | 0–0 | 12.2 | 8.2 | 42 | 9 | sprint-jump gap closing |
| uhc-crit-r31 | 0–0 | 10.7 | 9.1 | 57 | 10 | best UHC melee rate so far, no deaths |

Earlier UHC rounds r3/r5 each lost 2–3 rounds to lava or melee and are retained only as regression evidence.

## Invalid rounds (excluded from all ratings)

- `nethpot-cycle-r8` (13–0) and `nethpot-cycle-r9` (1–0): both bots reused old usernames, so the server
  restored previous inventories/HP and `/kit claim` failed with `not enough space`. Kills against a
  respawning, un-kitted opponent are meaningless. Usernames are now randomized per round and the harness
  records `kitClaimError` plus a `valid` flag.
- Throttled/pre-kit/no-kit smoke tests remain excluded.

## Feature coverage

| Capability | Status | Evidence |
|---|---|---|
| 40 s cycle (strafe → crit → S-tap → crit) | Working | `Combat cycle phase` logs in every NethPot/UHC round |
| Cooldown-timed melee, crits, axe disable | Working | 80–103 swings/100 s NethPot, 41/100 s UHC, crit counts in status |
| Golden-apple healing | Working | Completion logs; timeout-tolerant consume verifies the stack count |
| NethPot splash at 3–5 HP, gapple at 6–7 HP | Working | r7: 0 wasted splashes vs r6's 19 |
| Strength/Swiftness refresh at effect lapse | Working | Applied at start and refreshed at ~91 s |
| Totem equip and post-pop recovery | **Verified live (SMP)** | Two pops in `smp-totem-test`, each followed by offhand restore + all three buffs |
| Bow/crossbow, preloading, 5 % background reload | Working | `Fired UHC crossbow`/`Fired UHC bow`; reload cancels when rushed; unloaded crossbow falls back to bow |
| SMP shield offhand, axe shield-break, defensive block | **Verified live** | `SMP: axe swing to break raised shield`, `SMP: shield block (bow shot/melee threat)` |
| SMP Strength/Swiftness uptime | **Verified live** | Effect-driven refresh; Fire Resistance is tracked separately below |
| Cobweb/lava traps | Implemented, **arena-limited** | `build.spawn_protection` rejects every bot's placements, including Mia's |
| Counter-water and self-extinguish | Working | `WB: water bucket used (lava-fire)`, source-only verified plugs |
| Ledge/lava self-preservation | Working | No `tried to swim in lava` since r6 (r3/r5 each died to it) |
| Cobweb escape and safe pearl routing | **Verified live** | Controlled web placed by console: `Threw an ender pearl to escape a cobweb` at 11:22:21, then combat resumed |
| Multi-target (1–10 attackers) | **Verified live** | 4v1 target thrash reduced to 5 switches/10 min; 1v1 had 0 switches, 107 swings, 32 crits |
| Run-and-mend while chased | **Verified live on all five bots** | `Damage taken while mending; continuing to run and throw XP bottles`; live Eddie window moved 75.5 → 66.0 → 54.3 → 43.4 while throwing 10 + 7 XP bottles |
| Mace aerial gating + Wind Burst chains | **Verified live** | 70 launches in one FFA run, all at **1.0–1.9 blocks**, minimum 6 s between launches; 39 Wind Burst bounces, 69 completed landings and zero pearls inside combo windows |
| Grounded pearl chasing | **Verified live** | 6 m short-gap, 12 m mid-range and 24 m long-range trajectory tiers; live throws at 6.9–11.4, 12.2–17.1 and 31.0–33.7 blocks; landing-based Sword restoration and zero Mace-combo interruptions |
| Human reaction, aim and input pacing | **Implemented + live smoke-tested** | 150–300 ms event reactions, 200–350 ms target switches, 50–140 ms input cadence, interpolated camera motion, adaptive spacing/strafe/S-tap timing; zero tick errors in the live run |
| Standby armor check | **Verified live (JSK)** | A controlled Mending helmet at 100/407 durability used triggered repair despite being above the 35% default; 10 + 2 XP bottles completed full repair, and full-durability armor skips repair |
| Mending hand ownership and empty-XP exit | **Verified live (JSK), regression-tested** | One XP stack stayed equipped across both batches; removing all 116 remaining bottles now keeps the bot in standby (it no longer force-switches to guard), with the Sword restored and zero further throws |
| High-ledge chase descent | **Verified live + unit-tested (11 tests per copy)** | Walks to the lip, throws a steep ender pearl to a verified safe landing below, and aborts on lava, an unsafe landing, or a missing pearl. Live: `LEDGE: pearling down 21 blocks`, pitch `-83°`, clean landing and follow-up kill |
| Idle self-heal | **Coded + unit-tested** | Idle bots now eat/gapple when health is low instead of waiting for a combat target |
| Mending camera pitch | **Verified live** | `Mend camera locked down-forward at -35 deg`; mineflayer needs **negative** pitch to look down, and `applyMendAimLock()` re-asserts it before and after every tick |
| Standby downward camera | **Verified live (Dash + Eddie)** | `Standby armor check: damaged Mending armor found; repairing with XP bottles; camera locked straight down at feet (-90 deg)` |
| Post-mend combat re-entry | **Verified live** | Combat retreats restore the Sword and resume combat; the final JSK no-XP standby check kept standby instead of resuming the fight and produced no hand-change/tick warnings |
| Fusion lobby → PvP Practice navigation | **Verified live** | Host-gated to `fusion-network.xyz`; detected `SERVER: LOBBY`, equipped hotbar-5 `GAMEMODE SELECTOR`, opened `SERVER SELECTOR`, clicked `PVP PRACTICE` in slot 11, and confirmed the transfer in 803 ms |
| Fusion kit selector (MACE + MANHUNT) | **Verified live** | Opened the hotbar `KIT SELECTOR`, matched `MACE` at slot 1 and `MANHUNT KIT` at slot 13, adopted the delayed `MANHUNT` variant screen, clicked the matching kit at slot 22, and confirmed the inventory/teleport result (MACE 4.6 s, MANHUNT 5.1 s) |
| Five-bot auto-reconnect | **Verified live** | Shared `pvp-control/supervisor.js` retried all five bots through `ECONNREFUSED`, then rejoined them automatically when the server recovered; `quit`/`stop` never respawn, and `status` reports `retry Ns` |
| Shared TypeScript adaptive core and 100 playstyles | **Verified tests + live status** | All five use one compiled playstyle/humanization/opponent-model/tactics core; registry has 100 unique behavior signatures, active assignments are unique, and live status reports each style with tactics enabled |
| Wind Charge Mace launch and aerial recovery | **Verified live** | `mace-windcharge-2026-12-12T15-18-*.json`: 3 launches, 1 Wind Burst follow-up, 2 stable-landing Sword recoveries, zero tick errors/disconnects; Slow Falling, crystal-pressure, and shielded-range guards added |
| Defensive anti-Mace pearl disengage | **Verified live** | Position-history dive/Wind Burst/Elytra detection, open away/perpendicular routes, trajectory-solved pearls, mending/Wind Burst mutexes, and landing sword/healing recovery. Live dive at 00:18:38: escape took only 5 HP pearl damage, no Totem pop, safe landing, Sword restored |
| Fire Resistance 8-minute timer | **Coded, pending live kit** | Effect-duration driven (`durationByEffectMs.fire_resistance = 480000`); mace kit carries no fire-res potion |
| Potion module on older bots | **Verified live on all four** | Strength, Swiftness and Fire Resistance used in the same 4v1, 0 tick errors |
| Owner commands | **Verified on all five codebases** | `commandOwners()` merges configured owners and `combat.owner.name`; command dispatch checks authorization |

## Main fixes in this pass

1. Melee starvation: a ready swing now beats trap/block placement, obstacle recovery no longer cancels
   in-range attacks, and two rejected placements suppress trap probing for 30 s.
2. Lava deaths: ledge-aware movement and retreat, lava-priority hazard handling, eating abort, and
   water-grace handling for lingering fire ticks.
3. Crossbow: background reload requires ≥6 blocks and aborts if the opponent closes inside 3.5.
4. Water loops: a water-covered bot is not "burning", and counter-water leaves fresh self-extinguish
   water alone for 3 s.
5. Benchmark hygiene: randomized usernames, kit-claim error capture, `valid` flag, and
   `benchmark/summarize.js` (health-line min/max instead of misleading 20 s status samples).
6. mineflayer#3911 hitbox fix (`playerHalfWidth = Math.fround(0.6)/2`), written in TypeScript
   (`ts/physics-hitbox.ts` → `dist/`, built by `npm run build:ts`).
7. Frozen combat ticks: pathfinder `thinkTimeout` 5000 → 120 ms, `canDig=false`, `maxDropDown=3`,
   `pathfindDistance` back to 7; watchdog logs tick hangs and low-HP state.
8. Fabricated timeout warnings removed (`Promise.race` without `clearTimeout`); inventory operations are
   serialized, hotbar-bound, and no longer re-arranged mid-fight; UHC hotbar layout matches the real kit.
9. UHC pressure: sprint-jump gap closing, 350 ms crit window instead of no crits, ledge-safe retreat
   driver, and kite-shooting while backing off to heal.
10. Run-and-mend priority: the retreat state now owns movement and throws, locks the camera to the
    escape yaw with a 35° down-forward pitch and sprints straight instead of strafing. Repair prevents
    new Mace launches and takes over after an active Wind Burst combo has landed.
11. High-ledge chases: pathfinder's 3-block `maxDropDown` used to leave the bot stuck on the lip while
    the target stood below. The combat tick now plans the drop, walks to the lip, and throws a steep
    ender pearl to a verified safe landing below instead of jumping or placing water. The pearl solver
    accepts steep downward arcs and rejects trajectories that would hit the platform lip. It aborts
    when the bottom is lava, the landing is unsafe, or no ender pearl is available; short drops may
    still walk off. Live-verified on benchmark with a 21-block descent and follow-up kill. Standby no
    longer exits to `guard` when XP runs out, and the null-target dereference is guarded.
11. Standby: `standby` inspects worn Mending armor immediately, throws XP bottles only when a piece is
    damaged, and stays idle while the repair loop owns the hand/inventory.
12. Parity repair: the four older bots were missing `shouldEvadeMace`, `queueWindow`, armor-mend
    retreat methods, utility safe-routing helpers, healing helpers, and the ranged/UHC/SMP/CPvP
    controller objects their shared tick already referenced. All are now present; live FFA runs have
    zero `Combat tick failed` lines across all five bots.

13. Mending aim: the XP throw pitch was **positive**, which mineflayer converts to looking **up**
    (`toNotchianPitch = -pitch`). Throws now use -35° down-forward while sprinting and -90° at the
    feet on standby, and `applyMendAimLock()` re-asserts the angle every tick so combat/pathfinder
    look handlers cannot reset it.
14. Post-mend freeze: `finishMendRetreat()` clears the mend state, stops the item use, releases the
    hand lock, clears movement, re-equips the best weapon (sword by default) and returns false so the
    same tick resumes targeting. Running out of XP bottles exits with an 8 s retry cooldown instead
    of idling in the mend state.
15. Mace/pearl lifecycle: inventory-based Mace + Wind Charge detection works with a Sword equipped;
    generic weapon selection can no longer choose a Mace. Floor launches are limited to 1–2 blocks with
    a 5 s cooldown. A persistent aerial state chains Wind Burst smashes until stable ground contact,
    while dedicated aerial attacks prevent ascending-frame Sword swaps. All pearl paths hard-block
    airborne/Mace states; grounded chase pearls use 6/12/24-block tiers with a 48-block ordinary-chase limit.
16. Human decision and input layer: shared 150–300 ms event reactions, 200–350 ms voluntary target
    switches, 50–140 ms hotbar/utility cadence, organic attack cooldown jitter, interpolated yaw/pitch,
    aim drift/tracking lag, adaptive individual aggression/spacing, variable strafes, and paced W/S-taps.
    Totem, healing, XP, mending-camera, block-placement and ranged actions use the same controller.
17. Benchmark hygiene: SMP generation now carries the correct 480000 ms Fire Resistance duration, and
    duel/4v1 summaries reject kit-claim errors, keepalive timeouts and invalid-movement rounds.
18. Mending completion: all five bots honor full-repair ratio overrides even above the default 35%
    threshold, hold XP across batches, and abort empty-XP repairs immediately. Standby defers to an
    active combat mend retreat instead of restoring a Sword under its running batch; the deferred
    standby check runs after the retreat's explicit exit. Missing Dash/JSK XP classifiers are restored.
19. Fusion kit selection: host-gated `fusionKit` opens the live `KIT SELECTOR`, resolves fleet/per-bot/
    per-mode targets, handles delayed confirmation screens, and releases its hand reservation only after
    the inventory or arena transfer is verified. Live `MACE` and `MANHUNT KIT` selections both completed.
20. Fleet availability: `pvpctl` now launches every bot through a shared reconnect supervisor rather than
    a one-shot Node process. Backoff starts at 5 s, doubles to 120 s with ±20% jitter, and resets after
    5 minutes of stable uptime. Explicit stops cancel pending retries; offline console commands are
    rejected rather than replayed. Live `ECONNREFUSED` handling showed all five bots waiting and retrying,
    then spawning and moving in-game automatically when the endpoint recovered.
21. Shared combat intelligence: `pvp-control/core` now supplies one TypeScript playstyle controller,
    humanization controller, opponent model, and dwell-controlled tactical advisor to all five bots.
    The registry has 100 unique behavior signatures with explicit non-username-derived assignments.
    The advisor counters strafes/jumps, healing, shields, bows, pearls, and Wind Charges while existing
    execution code retains every safety invariant. This is a staged migration, not a claimed wholesale
    rewrite of the remaining ~48k runtime JS lines; `core/MIGRATION.md` tracks the rest.

Regression suite: **223/223 tests pass** in `bot/`, **17/17 core tests**, **5/5 supervisor tests**, **38/38**
in Mia, **41/41** in Eddie, plus `npm run check` (including the TypeScript build); Dash and JSK pass
their complete syntax checks, the anti-Mace suite, and the shared cross-bot parity suite. Startup validation confirms 100
unique registry styles, five unique live assignments, and 15 unique styles in a prepared 10v5. The Elytra/firework experiment was removed; the Wind Charge Mace remains the only aerial combo path.

## Live server tracking

`ts/server-tracker.ts` authenticates to Better-WebConsole with `MC_WEBCONSOLE_URL`,
`MC_WEBCONSOLE_USER`, and `MC_WEBCONSOLE_PASSWORD`, polls `/api/stats`, logs player joins/leaves and TPS,
and appends `runtime/server-tracking.jsonl` with server and bot combat snapshots. No credentials are
stored in config or snapshots. Live rounds `uhc-tracker-r39` and `smp-crit-r16` confirmed TPS 20 and
player tracking.

## Outstanding work

- Complete the long SMP first-to-10 and NethPot 4v1 series, plus further first-to-three UHC rounds, before changing any rating; the duel harness reclaims the reference kit on every death so multi-life rounds are fair (`referenceKitReclaims`, `firstBlood`).
- Fire Resistance's 8-minute re-apply path still needs one live kit that actually carries the potion; the mace kit does not.
- Validate cobweb/lava traps in an arena without spawn protection. Cobweb *escape* is already verified with a controlled server-placed web; placement remains arena-limited.
- Keep improving UHC melee uptime: attack attempts per minute, not just swings, is the limiting metric.
- `npm ci` still reports six moderate dependency audit findings; no forced upgrade applied.
