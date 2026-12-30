# Shared PvP Fleet Core

One TypeScript implementation used by all five bots. JavaScript files named
`shared-core.js`, `playstyle.js`, and `humanize.js` in each bot are compatibility
wrappers; the behavior lives in `ts/` and is compiled to `dist/`.

## Build and test

```bash
cd pvp-control/core
npm run check
npm test
```

The build uses the already-installed TypeScript compiler from
`mineflayer-pvp-skills/bot`; it downloads nothing.

## Modules

- `playstyles.ts`: 100 validated style definitions, explicit fleet assignments,
  legacy-profile matching, and style-driven humanization configuration.
- `playstyle-controller.ts`: stable identity, slowly changing aggression,
  combo selection, spacing, and strafe cadence. No username hash is used.
- `humanize.ts`: smoothed aim, angular turn acceleration, correlated error,
  tracking lag, and human-scale reaction/input gates.
- `opponent-model.ts`: rolling movement, range, strafe/jump, combo, healing,
  shield, bow, pearl, and Wind Charge observations with confidence estimates.
- `adaptive-tactics.ts`: dwell-controlled tactical recommendations for pressure,
  counters, orbiting, interception, disengaging, kiting, and punish windows.

The decision engine advises only. Existing combat controllers still own target
legality, movement, attacks, healing, Mace/pearl rules, and inventory locks.

## Assign a style

```json
{
  "combat": {
    "playstyle": {
      "identity": "ours",
      "styleKey": "berserker-precise"
    },
    "adaptive": {
      "enabled": true,
      "windowMs": 8000
    }
  }
}
```

`styleId` (1–100) can be used instead of `styleKey`. If neither is supplied,
legacy numeric settings select the nearest style for backward compatibility.
Do not derive styles from usernames.

`validate-playstyles.js` checks the complete registry and rejects duplicate
assignments in the active manifest. `pvpctl start`, `pvpctl team`, and
`pvpctl doctor` run it automatically.

## Migration status

Completed in this shared-core stage:

- All five bots use the same compiled playstyle controller.
- All five bots use the same compiled humanization controller.
- All five combat controllers consume the same opponent model and tactics engine.
- Current fleet assignments are unique; benchmark harnesses assign unique styles
  to every spawned bot, including 15/15 slots in a 10v5.

Not yet a full runtime TypeScript migration:

- Large execution modules such as `combat.js`, `index.js`, `inventory.js`, and
  server/kit-specific modules still require incremental migration and behavior
  parity testing. The fleet has roughly 48,000 runtime JS lines; replacing them
  wholesale would be unsafe. See `MIGRATION.md`.
