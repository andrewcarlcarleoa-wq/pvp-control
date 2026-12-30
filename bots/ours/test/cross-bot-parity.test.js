const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')

const roots = {
  ours: '/media/yui/E67C15877C1553A1/lpk/mineflayer-pvp-skills/bot',
  mia: '/media/yui/E67C15877C1553A1/lpk/MiaEldarth-working',
  eddie: '/media/yui/E67C15877C1553A1/lpk/Eddielpck-working',
  dash: '/media/yui/E67C15877C1553A1/lpk/TheDashKiller2k',
  jsk: '/media/yui/E67C15877C1553A1/lpk/JSKMPotter3100'
}

for (const [name, root] of Object.entries(roots)) {
  test(`${name}: owner chat supports say and has the 1.21.11 movement fixes`, () => {
    const source = fs.readFileSync(`${root}/src/index.js`, 'utf8')
    assert.ok(source.includes("command === 'say'"), 'say alias missing')
    if (name === 'ours') {
      const packageJson = JSON.parse(fs.readFileSync(`${root}/package.json`, 'utf8'))
      const physics = fs.readFileSync(`${root}/node_modules/mineflayer/lib/plugins/physics.js`, 'utf8')
      assert.equal(packageJson.dependencies.mineflayer, '4.39.1', 'upstream movement runtime is outdated')
      assert.ok(!source.includes('const originalClientWrite'), 'duplicate per-packet tick_end shim must stay removed')
      assert.ok(physics.includes("if (sendsTickEnd) bot._client.write('tick_end', {})"), 'once-per-tick tick_end support missing')
      assert.ok(!physics.includes('bot.entity.onGround = false'), 'teleports must preserve the live standing state')
    } else {
      assert.ok(source.includes("originalClientWrite('tick_end'"), 'tick_end fix missing')
    }
    assert.ok(source.includes('playerHalfWidth = Math.fround(0.6) / 2'), 'float hitbox fix missing')
  })
}

for (const [name, root] of Object.entries(roots)) {
  test(`${name}: mace, debuff arrows, knockback and 8-minute fire resistance are present`, () => {
    const combat = fs.readFileSync(`${root}/src/modules/combat.js`, 'utf8')
    const utility = fs.readFileSync(`${root}/src/modules/utility.js`, 'utf8')
    const mace = fs.readFileSync(`${root}/src/modules/styles/mace.js`, 'utf8')
    const inventory = fs.readFileSync(`${root}/src/modules/inventory.js`, 'utf8')
    const config = JSON.parse(fs.readFileSync(`${root}/config/bot.json`, 'utf8'))

    assert.ok(combat.includes('tryDebuffArrow'), 'debuff arrow controller missing')
    assert.ok(combat.includes('withAmmoPriority'), 'debuff ammo selection missing')
    assert.ok(combat.includes('knockbackUntil'), 'knockback hit-stun missing')
    assert.ok(combat.includes('MaceController'), 'mace controller not wired')
    assert.ok(combat.includes('isTargetAlive'), 'dead-target validation missing')
    assert.ok(combat.includes('clearTargetLock'), 'ghost-target clearing missing')
    assert.ok(combat.includes('wornMendingDurability'), 'armor durability inspection missing')
    assert.ok(combat.includes('startArmorMendRetreatIfNeeded'), 'mend retreat state missing')
    assert.ok(combat.includes('advanceArmorMendRetreat'), 'mend retreat tick missing')
    assert.ok(combat.includes('checkStandbyArmor'), 'standby armor check missing')
    assert.ok(combat.includes('this.standbyMendBusy || this.mendRetreatState'), 'standby/combat mending overlap guard missing')
    assert.ok(combat.includes('shouldEvadeMace'), 'mace evasion missing')
    assert.ok(combat.includes('new RangedController'), 'ranged controller not wired')
    assert.ok(combat.includes('new UhcController'), 'uhc controller not wired')
    assert.ok(combat.includes('new SmpController'), 'smp controller not wired')
    assert.ok(combat.includes('new CpvpController'), 'cpvp controller not wired')
    assert.ok(combat.includes("'mace'"), 'mace mode missing')
    assert.ok(mace.includes('trySelfLaunch'), 'wind-charge launch missing')
    assert.ok(mace.includes('tryPearlLaunch'), 'pearl launch missing')
    assert.ok(mace.includes('tryShieldBreaker'), 'shield breaker missing')
    assert.ok(mace.includes('tryCutoffPearl'), 'pearl cutoff missing')
    assert.ok(inventory.includes("name.endsWith('_arrow')"), 'arrow cleanup protection missing')
    assert.ok(inventory.includes('swapSlots'), 'inventory ammo swap missing')
    assert.ok(inventory.includes('queueWindow'), 'serialized inventory window queue missing')
    assert.ok(inventory.includes('isMending'), 'mending hand-ownership state missing')
    assert.ok(inventory.includes('isCombatWeapon'), 'direct weapon-equip mending guard missing')
    assert.ok(inventory.includes('keepMendingActive'), 'mending batch hold/exit lifecycle missing')
    assert.ok(inventory.includes('entry.remaining < options.minimumRemainingRatio'), 'full-repair ratio override missing')
    assert.ok(combat.includes('mendingActive()'), 'combat mending guard missing')
    assert.ok(config.combat?.mace, 'mace config missing')
    assert.ok(config.combat?.debuffArrows, 'debuff arrow config missing')
    assert.ok(config.combat?.knockback?.lockMs > 0, 'knockback lock config missing')
    assert.equal(config.healing?.buffPotions?.durationByEffectMs?.fire_resistance, 480000, '8-minute fire resistance config missing')
    assert.equal(config.combat?.multiTarget?.maxTargets, 10, 'multi-target config missing')
    assert.equal(config.combat?.mace?.selfLaunch?.minDistance, 1, 'wind charge minimum must be 1 block')
    assert.equal(config.combat?.mace?.selfLaunch?.maxDistance, 2, 'wind charge maximum must be 2 blocks')
    assert.equal(config.combat?.mace?.selfLaunch?.cooldownMs, 5000, 'floor launches must have a 5-second cooldown')
    assert.equal(config.combat?.chasePearl?.minDistance, 6, 'short-gap chase tier must start at 6 blocks')
    assert.equal(config.combat?.chasePearl?.midDistance, 12, 'mid-range chase tier missing')
    assert.equal(config.combat?.chasePearl?.longDistance, 24, 'long-range chase tier missing')
    assert.equal(config.combat?.chasePearl?.maxDistance, 48, 'long-range chase limit missing')
    assert.ok(combat.includes('chasePearlTrajectory'), 'distance-scaled pearl trajectory solver missing')
    assert.ok(!config.inventory?.weapons?.includes('mace'), 'mace must not be a generic ground weapon')
    assert.ok(combat.includes('pearlAerialMaceBlocked'), 'shared aerial pearl guard missing')
    assert.ok(combat.includes('updateChasePearlTransit'), 'post-pearl landing transition missing')
    assert.ok(mace.includes('hasMaceLoadout'), 'inventory-based mace loadout detection missing')
    assert.ok(mace.includes('Wind Burst bounce'), 'Wind Burst combo handling missing')
    assert.equal(config.combat?.mace?.pearlLaunch?.enabled, false, 'aerial pearl catching must be disabled')
    assert.equal(config.inventory?.autoMend?.throwPitchDegrees, 35, 'forward mending pitch missing')
    const HumanizeController = require(`${root}/src/modules/humanize`)
    const PlaystyleController = require(`${root}/src/modules/playstyle`)
    const humanize = new HumanizeController({ username: 'parity' }, config.humanize || {})
    const playstyle = new PlaystyleController({ username: 'parity' }, config.combat.playstyle || {})
    const multiTarget = fs.readFileSync(`${root}/src/modules/multi-target.js`, 'utf8')
    assert.equal(typeof humanize.reactionReady, 'function', 'shared human reaction gate missing')
    assert.ok(Number.isFinite(humanize.lookVelocityYaw), 'interpolated camera control missing')
    assert.ok(Number.isFinite(playstyle.baseAggression), 'adaptive individual playstyle missing')
    assert.ok(multiTarget.includes('pendingChoice'), 'delayed target switching missing')
    assert.ok(combat.includes('new PlaystyleController'), 'playstyle controller not wired')
    assert.ok(combat.includes('reactionReady(key'), 'combat reaction gates not wired')
    assert.equal(config.humanize?.reactionMinMs, 150, 'human reaction minimum missing')
    assert.equal(config.humanize?.reactionMaxMs, 300, 'human reaction maximum missing')
    assert.equal(config.humanize?.actionMinMs, 50, 'input cadence minimum missing')
    assert.equal(config.humanize?.actionMaxMs, 140, 'input cadence maximum missing')
    assert.equal(config.combat?.multiTarget?.switchReactionMinMs, 200, 'target-switch reaction minimum missing')
    assert.equal(config.combat?.multiTarget?.switchReactionMaxMs, 350, 'target-switch reaction maximum missing')
    assert.ok(config.combat?.attackCooldownVarianceMs >= 40, 'organic attack cooldown variance missing')
    assert.ok(combat.includes('tryLedgeDescent'), 'high-ledge descent trigger missing')
    assert.ok(combat.includes('advanceLedgeDescent'), 'high-ledge descent tick missing')
    assert.ok(combat.includes('descentBusy'), 'ledge descent watchdog exemption missing')
    assert.ok(utility.includes('planLedgeDescent'), 'ledge landing planner missing')
    assert.ok(combat.includes('ledgePearlLanding'), 'ledge pearl landing selection missing')
    assert.ok(combat.includes("reason: 'ledge-descent'"), 'ledge pearl throw reason missing')
    assert.ok(combat.includes('steep: true'), 'steep ledge pearl arc missing')
    assert.ok(combat.includes('maceDiveThreat'), 'incoming Mace dive prediction missing')
    assert.ok(combat.includes('maceMotion'), 'position-history Mace motion estimation missing')
    assert.ok(combat.includes('defensivePearlBlocked'), 'defensive airborne/Mace mutex missing')
    assert.ok(combat.includes('tryMaceEvasionPearl'), 'defensive Mace escape pearl missing')
    assert.ok(combat.includes("reason: 'mace-dive'"), 'defensive Mace pearl reason missing')
    assert.ok(combat.includes('macePursuitBlocked'), 'Mace-dive pursuit suppression missing')
    assert.ok(utility.includes('pearlRouteOpenness'), 'open-ground defensive route scoring missing')
    assert.ok(utility.includes('awayOnly'), 'away/perpendicular defensive route filter missing')
    assert.equal(config.combat?.maceEvasion?.pearlCooldownMs, 6000, 'defensive Mace pearl cooldown missing')
  })
}

test('all five have distinct stable playstyle and reaction profiles', () => {
  const profiles = Object.entries(roots).map(([name, root]) => {
    const config = JSON.parse(fs.readFileSync(`${root}/config/bot.json`, 'utf8'))
    return { name, ...config.combat.playstyle, reactionScale: config.humanize.reactionScale }
  })
  assert.equal(new Set(profiles.map(profile => profile.identity)).size, 5, 'each bot needs a stable identity')
  assert.equal(new Set(profiles.map(profile => JSON.stringify({
    aggression: profile.baseAggression,
    spacing: profile.spacingBias,
    strafe: profile.preferredStrafeSide,
    combo: profile.comboPreference
  }))).size, 5, 'each bot needs a different combat baseline')
  assert.equal(new Set(profiles.map(profile => profile.reactionScale)).size, 5, 'each bot needs distinct reaction pacing')
})

test('all five configure each other as teammates', () => {
  const configs = Object.entries(roots).map(([name, root]) => {
    const config = JSON.parse(fs.readFileSync(`${root}/config/bot.json`, 'utf8'))
    return { name, config }
  })
  const names = configs.map(({ config }) => config.connection.username)
  for (const { name, config } of configs) {
    const teammates = config.combat?.team?.teammates || []
    assert.equal(config.combat?.team?.enabled, true, `${name}: team disabled`)
    for (const teammate of names) {
      assert.ok(
        teammates.some(value => String(value).toLowerCase() === teammate.toLowerCase()),
        `${name}: missing teammate ${teammate}`
      )
    }
  }
})
