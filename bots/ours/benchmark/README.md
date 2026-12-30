# MiaEldarth Duel Benchmark

This harness runs `PvPBenchmarkBot` against the unmodified source in `MiaEldarth-working`, using separate mirrored configuration files.

## Generate configs

```bash
node benchmark/make-configs.js
```

## Run a round

```bash
MC_SERVER_PASSWORD='your-password' node benchmark/duel.js smp 90 round-1
MC_SERVER_PASSWORD='your-password' node benchmark/duel.js uhc 90 round-1
MC_SERVER_PASSWORD='your-password' node benchmark/duel.js nethpot 90 round-1
```

Each run writes both bot logs and a JSON result to `benchmark/results/`.

## Rules

- Both bots explicitly target each other; hostile mobs and idle wandering are disabled.
- Kit rounds disable combat at process launch, claim the kit on both bots, then re-enable combat before the duel command. This prevents pre-kit spawn kills.
- Crossbow, Bliss Gems, automatic shopping, and multi-bot backup are disabled for repeatability.
- UHC kit rounds run `/kit claim UHC` on both bots and allow the supplied bow, arrows, webs, blocks, lava, water, gaps, and totems. Bow combat itself is not implemented by either controller.
- NethPot kit rounds run `/kit claim nethpot` on both bots, retain golden apples and totems, and use healing, Swiftness, and strength potion classifiers. Webs, lava, and tactical blocks are disabled.
- Earlier `fresh-round-1` files were no-kit rule simulations. Files labeled `kit-round-*` use the real server kits.
- Rounds where either bot is connection-throttled, kicked before joining, or cannot acquire the opponent are invalid and excluded from tier estimates.

The rating scale is `HT1 > HT2 > HT3 > HT4 > HT5 > LT1 > LT2 > LT3 > LT4 > LT5`. MiaEldarth is treated as the user-supplied HT4 reference point. Ratings are provisional comparative estimates, not official server placements.
