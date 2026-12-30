# FFA / friendly-fire test arena

This folder starts a **separate** set of bot instances with friendly fire enabled.
The production configs (`<bot>/config/bot.json`) are not modified, so teammate
protection stays on for normal `pvpctl` starts.

Each start writes fresh configs to `ffa-test/configs/<bot>.json` with:

- `combat.team.enabled = false`
- `combat.team.teammates = []`
- `combat.friends = []`
- `combat.targetWhitelist = []`
- `combat.mode = mace` (override with `--mode mixed`)
- `kitpvp.claimCommand = /kit claim mace`
- a fresh username per bot

## Usage

```bash
cd /media/yui/E67C15877C1553A1/lpk/pvp-control/ffa-test

# stop the normal team-protected instances first
../pvpctl stop all

# start five FFA instances in Mace Kit mode
node ffa-test.js start --mode mace --delay 8

# watch logs
tail -f logs/ours.log

# stop the test instances
node ffa-test.js stop

# restart the normal team-protected instances
../pvpctl start all --delay 8
```

`restart` also works and takes the same flags. `status` lists the `ffa-*`
tmux sessions. No restore step is needed: the main configs were never changed.
