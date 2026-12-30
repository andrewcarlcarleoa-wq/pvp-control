const fs = require('node:fs')
const path = require('node:path')

const botRoot = path.resolve(__dirname, '..')
const miaRoot = process.env.MIA_ROOT || '/media/yui/E67C15877C1553A1/lpk/MiaEldarth-working'
const outDir = path.join(__dirname, 'configs')
fs.mkdirSync(outDir, { recursive: true })

function prepare(base, username, opponent) {
  base.connection.username = username
  base.connection.host = 'benchmark.playwithbao.com'
  base.connection.port = 46402
  base.connection.version = '1.21.11'
  base.serverJourney = { ...(base.serverJourney || {}), enabled: false }
  base.commands = { ...(base.commands || {}), owners: [], primaryOwner: '', ackInChat: false }
  base.backup = { ...(base.backup || {}), enabled: false }
  base.shopRefill = { ...(base.shopRefill || {}), enabled: false }
  base.combat = base.combat || {}
  base.combat.owner = { ...(base.combat.owner || {}), name: '' }
  base.combat.friends = (base.combat.friends || []).filter(name => name.toLowerCase() !== opponent.toLowerCase())
  base.combat.targetWhitelist = [opponent]
  base.combat.targetHostileMobs = false
  base.combat.maxTargetDistance = 64
  base.combat.idleWander = { ...(base.combat.idleWander || {}), enabled: false }
  base.combat.behavior = 'guard'
  base.combat.enabled = true
  base.combat.slowFallingCrossbow = { ...(base.combat.slowFallingCrossbow || {}), enabled: false }
  base.combat.blissGems = { ...(base.combat.blissGems || {}), enabled: false }
  base.debug = { ...(base.debug || {}), dashboard: true, dashboardMs: 2000 }
  return base
}

const ourName = process.env.OUR_BOT_NAME || 'PvPBenchmarkBot'
const miaName = process.env.MIA_BOT_NAME || 'MiaHT4'
const ours = prepare(JSON.parse(fs.readFileSync(path.join(botRoot, 'config/bot.json'), 'utf8')), ourName, miaName)
const mia = prepare(JSON.parse(fs.readFileSync(path.join(miaRoot, 'config/bot.json'), 'utf8')), miaName, ourName)

for (const mode of ['smp', 'uhc', 'nethpot']) {
  const ourMode = structuredClone(ours)
  const miaMode = structuredClone(mia)
  if (mode === 'smp') {
    ourMode.combat.mode = 'smp'
    ourMode.combat.respawnKit = 'smp'
    ourMode.combat.pathfindDistance = 7
    ourMode.combat.attackRange = 3.15
    ourMode.combat.ranged = {
      ...(ourMode.combat.ranged || {}),
      enabled: true,
      minDistance: 4,
      maxDistance: 32,
      drawMs: 850,
      cooldownMs: 900
    }
    ourMode.combat.smp = {
      defensiveShield: true,
      debugThreats: process.env.SMP_DEBUG_THREATS === '1',
      trapDistance: 3.4,
      bowMinDistance: 4,
      bowMaxDistance: 32
    }
    // 40% durability repair point, and keep the retreat inside the arena.
    ourMode.combat.mendRetreat = {
      ...(ourMode.combat.mendRetreat || {}),
      enabled: true,
      startRemainingRatio: 0.4,
      resumeRemainingRatio: 0.85,
      escapeDistance: 12,
      safeDistance: 10,
      waypointDistance: 12,
      retreatMessage: ''
    }
    ourMode.healing.preferPotions = false
    ourMode.healing.normalHealth = 9
    ourMode.healing.emergencyHealth = 7
    ourMode.healing.retreatHealth = 6
    ourMode.healing.reengageHealth = 10
    ourMode.healing.panicHealth = 5
    ourMode.healing.clearRetreatOnAbsorption = false
    ourMode.healing.eatMidFight = false
    // Absorption refresh before a push (only at range, at high health).
    ourMode.healing.preFightGapple = { enabled: true, health: 19, minDistance: 5, cooldownMs: 12000 }
    ourMode.healing.buffPotions = {
      enabled: true,
      minTargetDistance: 0,
      checkMs: 500,
      durationMs: 90000,
      durationByEffectMs: { fire_resistance: 480000 },
      refreshLeadTicks: 40
    }
    ourMode.healing.totemRecovery = { enabled: false } // SmpController owns it
    ourMode.inventory.goldenAppleOffhand = false
    ourMode.inventory.shieldOffhand = true
    // Equip the totem BEFORE the lethal blow, not at the last half heart.
    ourMode.inventory.totemHealth = 4
    if (process.env.SMP_TOTEM_TEST === '1') {
      // Mechanics test only (not a rated round): let the bot reach lethal
      // damage so the totem-pop recovery chain actually runs.
      ourMode.healing.normalHealth = 0
      ourMode.healing.emergencyHealth = 0
      ourMode.healing.retreatHealth = 0
      ourMode.healing.reengageHealth = 0
      ourMode.healing.preFightGapple = { enabled: false }
    }
    if (process.env.SMP_MEND_TEST === '1') {
      // Mechanics test only: force the repair retreat at full durability and
      // use a high resume goal so an XP throw is guaranteed to be observable.
      ourMode.combat.mendRetreat.startRemainingRatio = 1.01
      ourMode.combat.mendRetreat.resumeRemainingRatio = 1.01
      ourMode.combat.mendRetreat.resumeRemainingDurability = 999
      ourMode.combat.mendRetreat.escapeDistance = 2
      ourMode.combat.mendRetreat.safeDistance = 1
      ourMode.combat.mendRetreat.waypointDistance = 2
    }
    ourMode.inventory.hotbar = [
      { slot: 0, type: 'weapon' },
      { slot: 1, type: 'goldenApple' },
      { slot: 2, type: 'axe' },
      { slot: 3, type: 'enderPearl' },
      { slot: 4, type: 'strengthPotion' },
      { slot: 5, type: 'speedPotion' },
      { slot: 6, type: 'fireResPotion' },
      { slot: 7, type: 'bow' },
      { slot: 8, type: 'cobweb' }
    ]
  }
  if (mode === 'nethpot') {
    ourMode.combat.mode = 'nethpot'
    ourMode.combat.respawnKit = 'nethpot'
    ourMode.combat.pathfindDistance = 7
    // Centre-to-centre 3.0 left the bot hovering just outside vanilla reach;
    // allow the small lag/bounding-box margin real players get.
    ourMode.combat.attackRange = 3.15
    ourMode.combat.crit = { ...(ourMode.combat.crit || {}), maxDistance: 2.4 }
    // Golden apples are the NethPot sustain resource; splash potions are
    // reserved for the critical 3-5 HP band so the 20-potion supply lasts.
    ourMode.healing.preferPotions = false
    ourMode.healing.normalHealth = 9
    ourMode.healing.emergencyHealth = 7
    ourMode.healing.gapAbsorptionGuardMs = 6000
    // Keep pressure on a low opponent instead of topping up at range.
    ourMode.healing.preFightGapple = { enabled: false }
    ourMode.healing.totemRecovery = { enabled: true }
    ourMode.healing.buffPotions = {
      ...(ourMode.healing.buffPotions || {}),
      durationMs: 90000,
      minTargetDistance: 0,
      checkMs: 500
    }
    ourMode.inventory.goldenAppleOffhand = true
    ourMode.inventory.totemHealth = 3
    for (const config of [ourMode, miaMode]) {
      if (process.env.FORCE_POTION_TEST === '1') config.healing.normalHealth = 20
      config.utility.cobweb = { ...(config.utility.cobweb || {}), enabled: false }
      config.utility.lava = { ...(config.utility.lava || {}), enabled: false }
      config.utility.blocks = { ...(config.utility.blocks || {}), enabled: false }
    }
  }
  if (mode === 'uhc') {
    ourMode.combat.mode = 'uhc'
    ourMode.combat.respawnKit = 'UHC'
    ourMode.combat.pathfindDistance = 7
    // Centre-to-centre 3.0 left the bot hovering just outside vanilla reach;
    // allow the small lag/bounding-box margin real players get.
    ourMode.combat.attackRange = 3.15
    ourMode.combat.crit = { ...(ourMode.combat.crit || {}), maxDistance: 2.4 }
    ourMode.combat.ranged = { ...(ourMode.combat.ranged || {}), enabled: true }
    ourMode.healing.preferPotions = false
    // The UHC kit carries only 13 golden apples, so hold them for the
    // requested 5-6 HP back-off instead of topping up at mid health.
    ourMode.healing.eatMidFight = false
    ourMode.healing.normalHealth = 12
    ourMode.healing.emergencyHealth = 7
    ourMode.healing.retreatHealth = 6
    ourMode.healing.reengageHealth = 12
    ourMode.healing.clearRetreatOnAbsorption = false
    ourMode.healing.panicHealth = 5
    // The UHC kit needs nine combat item types at once. The stock hotbar rules
    // reserved slots for potions/pearls this kit does not have and left cobweb,
    // blocks and bow in the main inventory, so every tactical action required a
    // hotbar move (and those moves kept hanging). Lay the kit out once, upfront.
    ourMode.inventory.hotbar = [
      { slot: 0, type: 'weapon' },
      { slot: 1, type: 'goldenApple' },
      { slot: 2, type: 'axe' },
      { slot: 3, type: 'lavaBucket' },
      { slot: 4, type: 'waterBucket' },
      { slot: 5, type: 'cobweb' },
      { slot: 6, type: 'blocks' },
      { slot: 7, type: 'crossbow' },
      { slot: 8, type: 'bow' }
    ]
  }
  // Optional mirror: our own controller on both sides, used to exercise
  // shield-versus-axe mechanics that the reference bot never shows.
  const miaOut = process.env.MIA_USE_OURS === '1' ? structuredClone(ourMode) : miaMode
  if (miaOut !== miaMode) {
    miaOut.connection.username = miaName
    miaOut.combat.targetWhitelist = [ourName]
  }
  fs.writeFileSync(path.join(outDir, `${mode}-ours.json`), `${JSON.stringify(ourMode, null, 2)}\n`)
  fs.writeFileSync(path.join(outDir, `${mode}-mia.json`), `${JSON.stringify(miaOut, null, 2)}\n`)
}

console.log('Wrote mirrored SMP, UHC, and NethPot duel configurations.')
