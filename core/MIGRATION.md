# Fleet TypeScript migration tracker

The goal is one typed codebase without behavior regressions. Migration is by
shared module, not by copying the primary bot over the four legacy bots.

## Migrated to shared TypeScript core

- [x] `playstyle.js` → `ts/playstyle-controller.ts` (all five wrappers)
- [x] `humanize.js` → `ts/humanize.ts` (all five wrappers)
- [x] Playstyle registry → `ts/playstyles.ts`
- [x] Opponent movement model → `ts/opponent-model.ts`
- [x] Adaptive tactical advisor → `ts/adaptive-tactics.ts`
- [x] Shared Mineflayer adapter → `adaptive-runtime.js` in each bot
- [x] Style validation in `pvpctl`
- [x] Unique style assignment in duel, FFA, and team-battle harnesses

## Next migration candidates

1. `multi-target.js`: mostly identical in all five and a good typed interface
   candidate. Preserve threat memory, switch margin, and reaction delays.
2. Target scoring and target-history portions of `combat.js`. Dash has a real
   history/target-refresh difference and must not be flattened accidentally.
3. Inventory and healing contracts. These need typed item/armor/mending models
   and strict hand-ownership tests before entrypoint migration.
4. Kit execution styles (Mace, UHC, SMP, ranged). Preserve each bot's actual
   implementation; legacy placeholders are not feature-equivalent to main.
5. `combat.js` orchestrator and `index.js` bootstrap. Move only after the typed
   boundaries above are stable, then point `main`/Python launchers at `dist`.
6. Tests and benchmark scripts after runtime parity is established.

## Non-negotiable migration invariants

- Grounded pearls only; never during aerial/Mace states.
- Mace only for aerial smashes and stable-landing restoration.
- No allied targeting or friendly fire.
- Healing/mending ownership and immediate empty-XP exit remain intact.
- Fire Resistance remains effect-driven with the 8-minute duration.
- Human reaction/camera behavior remains per-style, not globally identical.
- Dependency drift (Mineflayer 4.39.0 versus 4.37.1) must be resolved or
  deliberately pinned before final behavior comparisons.

## Current validation

- Shared core: 17/17 tests.
- Primary bot: 203/203 tests.
- Mia: 18/18 tests.
- Eddie: 21/21 tests.
- Dash and JSK: complete syntax checks.
- Live fleet: all five join and report their unique style with tactics enabled.
