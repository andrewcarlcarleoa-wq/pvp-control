const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { Vec3 } = require('vec3')

const CombatCycle = require('../src/modules/styles/combat-cycle')
const RangedController = require('../src/modules/styles/ranged')
const UhcController = require('../src/modules/styles/uhc')
const HealingController = require('../src/modules/healing')
const HumanizeController = require('../src/modules/humanize')
const CombatController = require('../src/modules/combat')
const UtilityController = require('../src/modules/utility')

test('follow command targets the configured owner, not the command sender', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/index.js'), 'utf8')
  const followBranch = source.match(/} else if \(command === 'follow'\) \{([\s\S]*?)\n  \} else if \(command === 'standby'\)/)
  assert.ok(followBranch, 'follow command branch is missing')
  assert.match(followBranch[1], /combat\.setBehavior\('follow'\)/)
  assert.doesNotMatch(followBranch[1], /context\.username/)
})

test('ownership changes clear the chat follow override and redirect follow to the new owner', () => {
  const bot = new EventEmitter()
  const lilylex = { type: 'player', username: 'lilylex', position: new Vec3(10, 0, 0) }
  const zexiaa = { type: 'player', username: 'Zexiaa', position: new Vec3(12, 0, 0) }
  let goalsSet = 0
  bot.username = 'K1c8375c'
  bot.entity = { position: new Vec3(0, 0, 0) }
  bot.players = {
    lilylex: { entity: lilylex },
    Zexiaa: { entity: zexiaa }
  }
  bot.entities = { lilylex, Zexiaa: zexiaa }
  bot.pathfinder = { setGoal() { goalsSet += 1 } }

  const combat = Object.create(CombatController.prototype)
  combat.bot = bot
  combat.config = {
    owner: {
      name: 'lilylex',
      follow: true,
      followDistance: 3,
      followRange: 2,
      followRefreshMs: 1000
    }
  }
  combat.followTargetName = null
  combat.lastOwnerFollowAt = -10000
  combat.behavior = 'guard'
  combat.enabled = false
  combat.target = {}

  assert.equal(combat.setBehavior('follow', 'lilylex'), true)
  assert.equal(combat.followTargetEntity(), lilylex)
  assert.equal(combat.followOwnerIfNeeded(), true)
  assert.equal(goalsSet, 1)

  combat.config.owner.name = 'Zexiaa'
  combat.clearFollowTarget()
  assert.equal(combat.followTargetName, null)
  assert.equal(combat.followTargetEntity(), zexiaa)
  assert.equal(combat.followOwnerIfNeeded(), true)
  assert.equal(goalsSet, 2)

  assert.equal(combat.setBehavior('guard'), true)
  assert.equal(combat.setBehavior('follow'), true)
  assert.equal(combat.followTargetEntity(), zexiaa)
  assert.equal(combat.followOwnerIfNeeded(), true)
  assert.equal(goalsSet, 3)
})

test('combat cycle follows strafe, opening crit, S-tap, then sustained crit', () => {
  const cycle = new CombatCycle({ strafeMs: 10000, openingCritMs: 5000, spacingMs: 5000, critMs: 20000 })
  const start = Date.now()
  cycle.selectedMode('target')
  cycle.startedAt = start
  assert.equal(cycle.selectedMode('target'), 'strafe_combo')
  cycle.startedAt = start - 10000
  assert.equal(cycle.selectedMode('target'), 'crit_combo')
  cycle.startedAt = start - 15000
  assert.equal(cycle.selectedMode('target'), 'ws_combo')
  cycle.startedAt = start - 20000
  assert.equal(cycle.selectedMode('target'), 'crit_combo')
  cycle.startedAt = start - 40000
  assert.equal(cycle.selectedMode('target'), 'strafe_combo')
})

test('NethPot uses an immediate healing splash at critical health', async () => {
  const healing = Object.create(HealingController.prototype)
  healing.bot = { health: 5 }
  healing.config = { criticalPotionHealth: 5, gappleRecoveryHealth: 7 }
  const actions = []
  healing.healingPotionItem = () => ({ name: 'splash_potion' })
  healing.gapItem = () => ({ name: 'golden_apple' })
  healing.useHealingPotion = async (target, potion, options) => { actions.push(options); return true }
  healing.eatGapple = async () => { actions.push('gapple'); return true }

  assert.equal(await healing.useBestHeal(null), true)
  assert.equal(actions[0].emergency, true)
  assert.equal(actions[0].force, true)
})

test('NethPot uses a golden apple at six to seven health', async () => {
  const healing = Object.create(HealingController.prototype)
  healing.bot = { health: 6 }
  healing.config = { criticalPotionHealth: 5, gappleRecoveryHealth: 7 }
  const actions = []
  healing.healingPotionItem = () => ({ name: 'splash_potion' })
  healing.gapItem = () => ({ name: 'golden_apple' })
  healing.useHealingPotion = async () => { actions.push('potion'); return true }
  healing.eatGapple = async () => { actions.push('gapple'); return true }

  assert.equal(await healing.useBestHeal(null), true)
  assert.deepEqual(actions, ['gapple'])
})

test('buffs are not reapplied before the 90-second effect duration', () => {
  const healing = Object.create(HealingController.prototype)
  healing.bot = { entity: { effects: {} } }
  healing.config = { buffPotions: { durationMs: 90000 } }
  const fresh = Date.now() - 1000
  healing.buffAppliedAt = new Map([['strength', fresh], ['speed', fresh], ['fire_resistance', fresh]])
  healing.inventory = { potionItem: name => name.includes('strength') ? { name: 'splash_potion' } : null }
  assert.equal(healing.buffPotionItem(), null)
  healing.buffAppliedAt.set('strength', Date.now() - 90001)
  assert.equal(healing.buffPotionItem().effect, 'strength')
})

test('totem recovery keeps a gapple offhand and runs heal, strength, speed, gapple', async () => {
  const healing = Object.create(HealingController.prototype)
  const actions = []
  healing.bot = {
    equip: async (item, slot) => { actions.push(`offhand:${slot}`) },
    emit: () => {}
  }
  healing.config = { totemRecovery: { enabled: true } }
  healing.totemRecoveryBusy = false
  healing.inventory = {
    recoveringFromTotem: false,
    bot: { health: 12 },
    equipTotem: async () => { actions.push('offhand:restore') }
  }
  healing.gapItem = () => ({ name: 'golden_apple' })
  healing.healingPotionItem = () => ({ name: 'splash_potion' })
  healing.useHealingPotion = async () => { actions.push('healing') }
  healing.useBuffForRecovery = async effect => { actions.push(effect) }
  healing.eatGapple = async () => { actions.push('gapple') }

  assert.equal(await healing.handleTotemPop(), true)
  assert.deepEqual(actions, ['offhand:off-hand', 'healing', 'strength', 'speed', 'gapple', 'offhand:restore'])
  assert.equal(healing.totemRecoveryBusy, false)
  assert.equal(healing.inventory.recoveringFromTotem, false)
})

test('an active buff is refreshed just before its server duration lapses', () => {
  const healing = Object.create(HealingController.prototype)
  healing.bot = { entity: { effects: { 5: { id: 5, name: 'strength', duration: 10 } } } }
  healing.config = { buffPotions: { durationMs: 90000, refreshLeadTicks: 40 } }
  healing.buffAppliedAt = new Map()
  healing.inventory = { potionItem: () => ({ name: 'splash_potion' }) }

  const buff = healing.buffPotionItem()
  assert.equal(buff.effect, 'strength')
  assert.ok(healing.buffAppliedAt.get('strength') < Date.now())
})

test('golden apples are found in the offhand when the kit ships them there', () => {
  const healing = Object.create(HealingController.prototype)
  healing.config = {}
  healing.inventory = { findItemByNames: () => null }
  healing.bot = { inventory: { slots: { 45: { name: 'golden_apple', count: 64 } } } }
  assert.equal(healing.gapItem().count, 64)
})

test('UHC retreat is not cancelled early by gapple absorption', () => {
  const healing = Object.create(HealingController.prototype)
  healing.config = { retreatHealth: 6, reengageHealth: 12, clearRetreatOnAbsorption: false }
  healing.bot = { health: 6 }
  healing.hasEffect = () => true
  assert.equal(healing.updateRetreatState(), true)
  healing.bot.health = 10
  assert.equal(healing.updateRetreatState(), true)
  healing.bot.health = 12
  assert.equal(healing.updateRetreatState(), false)
})

test('critical potion is exposed only inside the configured health band', () => {
  const healing = Object.create(HealingController.prototype)
  healing.config = { criticalPotionHealth: 5 }
  healing.healingPotionItem = () => ({ name: 'splash_potion' })
  healing.bot = { health: 5 }
  assert.ok(healing.criticalPotionReady())
  healing.bot.health = 6
  assert.equal(healing.criticalPotionReady(), null)
})

test('trap and block helpers ignore targets with no position yet', async () => {
  const uhc = new UhcController(new EventEmitter(), {}, {}, {}, {
    isTargetWebbed: () => { throw new Error('must not inspect a null position') }
  })
  assert.equal(await uhc.tryTrapCombo({ position: null }, 2), false)

  const utility = Object.create(UtilityController.prototype)
  utility.config = { cobweb: { enabled: true }, lava: { enabled: true }, blocks: { enabled: true } }
  utility.busy = false
  utility.bot = { entity: { position: new Vec3(0, 0, 0) } }
  assert.equal(await utility.tryCobweb({ position: null }), false)
  assert.equal(await utility.tryLava({ position: null }), false)
  assert.equal(await utility.tryBlock({ position: null }), false)
})

test('UHC utility weights gate offensive actions but never self-extinguish', async () => {
  const calls = { water: 0, web: 0, lava: 0, extinguish: 0 }
  const bot = new EventEmitter()
  bot.entity = { isOnFire: true, fire: 100 }
  const utility = {
    lastWaterAt: 0,
    isInLava: () => false,
    isInFireBlock: () => false,
    isStandingInWater: () => false,
    isTargetWebbed: () => false,
    liquidBlocksNear: () => [{ position: {} }],
    tryPickupLiquid: async () => { calls.water++; return true },
    tryCobweb: async () => { calls.web++; return true },
    tryLava: async () => { calls.lava++; return true },
    tryWaterBucket: async () => { calls.extinguish++; return true }
  }
  const uhc = new UhcController(bot, {
    selfExtinguishCooldownMs: 0,
    priorities: { water: 0.02, webCombo: 0.05, lavaCombo: 0.02 }
  }, {}, {}, utility)
  const originalRandom = Math.random
  try {
    Math.random = () => 0.99
    assert.equal(await uhc.tryCounterWater({ position: {} }), false)
    assert.equal(await uhc.tryTrapCombo({ position: {} }, 2), false)
    assert.equal(await uhc.trySelfExtinguish(), true)
    assert.deepEqual(calls, { water: 0, web: 0, lava: 0, extinguish: 1 })

    Math.random = () => 0.001
    assert.equal(await uhc.tryCounterWater({ position: {} }), true)
    assert.equal(await uhc.tryTrapCombo({ position: {} }, 2), true)
    assert.deepEqual(calls, { water: 1, web: 1, lava: 0, extinguish: 1 })
  } finally {
    Math.random = originalRandom
  }
})

test('run-and-mend movement sprints straight without a ledge step', () => {
  const combat = Object.create(CombatController.prototype)
  const controls = {}
  const looks = []
  combat.bot = {
    setControlState: (name, value) => { controls[name] = value },
    look: (yaw, pitch) => {
      looks.push({ yaw, pitch })
      return Promise.resolve()
    },
    entity: { yaw: 1.2 }
  }
  combat.utility = { unsafeForwardStep: () => false }
  combat.inventory = { config: { autoMend: { throwPitchDegrees: 35 } } }
  combat.mendRetreatState = { escapeYaw: 1.2 }
  combat.driveMendEvasion(1)
  assert.equal(controls.forward, true)
  assert.equal(controls.sprint, true)
  assert.equal(controls.left, false)
  assert.equal(controls.right, false)
  // The throw camera must stay locked on the escape yaw, pitched down-forward.
  // mineflayer looks down with NEGATIVE pitch.
  assert.equal(looks.length, 1)
  assert.ok(Math.abs(looks[0].yaw - 1.2) < 1e-9)
  assert.ok(Math.abs(looks[0].pitch + 35 * Math.PI / 180) < 1e-9)
  combat.driveMendEvasion(3)
  assert.equal(controls.right, false)
  combat.utility.unsafeForwardStep = () => true
  combat.driveMendEvasion(4)
  assert.equal(controls.forward, false)
})

test('crit jump attacks on the first descending sample without an 80 ms hold', async () => {
  const combat = Object.create(CombatController.prototype)
  const entity = { onGround: true, velocity: { y: 0 } }
  combat.bot = {
    entity,
    setControlState: (name, value) => {
      if (name === 'jump' && value) {
        setTimeout(() => { entity.onGround = false; entity.velocity.y = -0.1 }, 70)
      }
    }
  }
  const started = Date.now()
  assert.equal(await combat.jumpUntilCriticalFall(800), true)
  assert.ok(Date.now() - started < 300)
})

test('repeated rejected placements suppress trap probing for 30 s', () => {
  const utility = Object.create(UtilityController.prototype)
  utility.config = { placementBackoffMs: 4000, placementSuppressionMs: 30000 }
  utility.placementFailures = 0
  utility.notePlacementResult(false)
  const first = utility.placementBlockedUntil - Date.now()
  assert.ok(first > 3000 && first <= 4000)
  utility.notePlacementResult(false)
  assert.ok(utility.placementBlockedUntil - Date.now() > 29000)
  utility.notePlacementResult(true)
  assert.equal(utility.placementFailures, 0)
  assert.equal(utility.placementBlockedUntil, 0)
})

test('driveMovement commits forward in pressure mode without reference errors', () => {
  const combat = Object.create(CombatController.prototype)
  const controls = {}
  combat.bot = {
    setControlState: (name, value) => { controls[name] = value },
    emit: () => {},
    entity: { position: new Vec3(0, 61, 0), yaw: 0, onGround: true },
    health: 20
  }
  combat.config = {
    attackRange: 3,
    attackCooldownMs: 610,
    attackCooldownVarianceMs: 0,
    combo: {},
    momentumBreak: { enabled: true, afterHurtMs: 450 },
    strafe: { enabled: true }
  }
  combat.utility = { solidBlockAhead: () => false, unsafeForwardStep: () => false }
  combat.lastSwingAt = 0
  combat.lastAttackAt = 0
  combat.lastBotHurtAt = Date.now()
  combat.lastStrafeSwitch = 0
  combat.strafeSide = 'left'
  combat.movementPattern = () => 'linear'
  combat.isHoldingMace = () => false
  combat.shouldEvadeMace = () => false
  combat.target = null
  combat.driveMovement(2.8, 'crit_combo')
  assert.equal(controls.forward, true)
  assert.equal(controls.back, false)
})

test('tactical placements yield to a ready swing inside sword range', () => {
  const combat = Object.create(CombatController.prototype)
  combat.config = { attackRange: 3, attackCooldownMs: 610, attackCooldownVarianceMs: 0 }
  combat.bot = { heldItem: { name: 'diamond_sword' } }
  combat.lastAttackAt = 0
  assert.equal(combat.tacticalUtilityAllowed(2.5), false)
  combat.lastAttackAt = Date.now()
  assert.equal(combat.tacticalUtilityAllowed(2.5), true)
  assert.equal(combat.tacticalUtilityAllowed(4), true)
  combat.lastAttackAt = 0
  assert.equal(combat.tacticalUtilityAllowed(2.5, true), true)
})

test('background crossbow reload never starts at sword range', async () => {
  const ranged = Object.create(RangedController.prototype)
  let loads = 0
  ranged.bot = {}
  ranged.busy = false
  ranged.lastBackgroundLoadAt = 0
  ranged.config = { enabled: true, backgroundReload: true, backgroundReloadChance: 1, minDistance: 0 }
  ranged.item = () => ({ name: 'crossbow' })
  ranged.isLoaded = () => false
  ranged.arrows = () => [{}]
  ranged.ensureCrossbowLoaded = async () => { loads++; return true }
  assert.equal(await ranged.maybeBackgroundReload({ isValid: true }, 0.8), false)
  assert.equal(loads, 0)
  assert.equal(await ranged.maybeBackgroundReload({ isValid: true }, 8), true)
  assert.equal(loads, 1)
})

test('an unloaded crossbow falls back to the bow instead of charging mid-fight', async () => {
  const ranged = Object.create(RangedController.prototype)
  const actions = []
  ranged.config = { enabled: true, minDistance: 5, maxDistance: 40, cooldownMs: 0 }
  ranged.busy = false
  ranged.lastShotAt = 0
  ranged.item = name => ({ name })
  ranged.arrows = () => [{}]
  ranged.isLoaded = () => false
  ranged.ensureCrossbowLoaded = async () => { actions.push('reload'); return true }
  ranged.fireBow = async () => { actions.push('bow'); return true }
  ranged.fireCrossbow = async () => { actions.push('crossbow'); return true }
  assert.equal(await ranged.tryCombat({ isValid: true }, 8), true)
  assert.deepEqual(actions, ['bow'])
})

test('background crossbow reload respects its chance and minimum gap', async () => {
  const ranged = Object.create(RangedController.prototype)
  let loads = 0
  ranged.bot = {}
  ranged.busy = false
  ranged.lastBackgroundLoadAt = 0
  ranged.lastShotAt = 0
  ranged.config = {
    enabled: true,
    backgroundReload: true,
    backgroundReloadChance: 1,
    backgroundReloadMinGapMs: 3000,
    minDistance: 5
  }
  ranged.item = () => ({ name: 'crossbow' })
  ranged.isLoaded = () => false
  ranged.arrows = () => [{}]
  ranged.ensureCrossbowLoaded = async () => { loads++; return true }
  const target = { isValid: true }

  assert.equal(await ranged.maybeBackgroundReload(target, 10), true)
  assert.equal(loads, 1)
  assert.equal(await ranged.maybeBackgroundReload(target, 10), false)
  assert.equal(loads, 1)
})

test('UHC self-extinguish uses water only while burning and throttles retries', async () => {
  const calls = []
  const uhc = new UhcController(new EventEmitter(), {}, {}, {}, {
    tryWaterBucket: async reason => { calls.push(reason); return true },
    isInLava: () => false
  })
  uhc.bot.entity = { isOnFire: true }
  assert.equal(await uhc.trySelfExtinguish(), true)
  assert.equal(await uhc.trySelfExtinguish(), false)
  uhc.bot.entity.isOnFire = false
  assert.equal(await uhc.trySelfExtinguish(), false)
  assert.deepEqual(calls, ['UHC self-extinguish'])
})

test('standing in lava counts as burning for UHC self-extinguish', () => {
  const uhc = new UhcController(new EventEmitter(), {}, {}, {}, {
    isInLava: () => true
  })
  uhc.bot.entity = { isOnFire: false, fire: 0 }
  assert.equal(uhc.isBurning(), true)
})

test('water-covered bot is not burning despite lingering fire ticks', () => {
  const uhc = new UhcController(new EventEmitter(), {}, {}, {}, {
    isInLava: () => false,
    isInFireBlock: () => false,
    isStandingInWater: () => true
  })
  uhc.bot.entity = { isOnFire: true, fire: 120 }
  assert.equal(uhc.isBurning(), false)
})

test('counter-water leaves our own fresh extinguish water alone', async () => {
  let pickups = 0
  const uhc = new UhcController(new EventEmitter(), {}, {}, {}, {
    lastWaterAt: Date.now(),
    liquidBlocksNear: () => [{ position: {} }],
    tryPickupLiquid: async () => { pickups++; return true }
  })
  assert.equal(await uhc.tryCounterWater({ position: {} }), false)
  assert.equal(pickups, 0)
})

test('water counter-play can plug a source with a block when no bucket is free', async () => {
  const utility = Object.create(UtilityController.prototype)
  utility.bot = { entity: { position: new Vec3(0, 64, 0) }, emit: () => {} }
  utility.config = { waterBucket: {} }
  utility.liquidBlocksNear = () => [{
    name: 'water',
    _properties: { level: 0 },
    position: new Vec3(8, 64, 0)
  }]
  utility.tryPickupLiquid = async () => false
  utility.placeItemAt = async (names, pos, options) => {
    assert.deepEqual(names, ['cobblestone'])
    assert.equal(options.allowLiquid, true)
    return true
  }
  utility.waitForLiquidRemoval = async () => true
  assert.equal(await utility.tryPlugLiquid('water', new Vec3(8, 64, 0)), true)
})

test('a water plug is not reported until the source is actually gone', async () => {
  const utility = Object.create(UtilityController.prototype)
  utility.bot = { entity: { position: new Vec3(0, 64, 0) }, emit: () => {} }
  utility.config = { waterBucket: {} }
  utility.lastPlugAt = 0
  utility.liquidBlocksNear = () => [{
    name: 'water',
    _properties: { level: 0 },
    position: new Vec3(8, 64, 0)
  }]
  utility.placeItemAt = async () => true
  utility.waitForLiquidRemoval = async () => false
  assert.equal(await utility.tryPlugLiquid('water', new Vec3(8, 64, 0)), false)
})

test('projectile interception leads velocity and adds upward arc compensation', () => {
  const ranged = Object.create(RangedController.prototype)
  ranged.bot = { entity: { position: new Vec3(0, 64, 0) } }
  ranged.combat = { predictedVelocity: () => new Vec3(2, 0, 0) }
  const target = { position: new Vec3(10, 64, 0), velocity: new Vec3(2, 0, 0) }
  const point = ranged.interceptPoint(target, 10, 0.05)
  assert.ok(point.x > 10)
  assert.ok(point.y > 66)
})

test('charged projectile parser accepts wrapped and direct component shapes', () => {
  const ranged = Object.create(RangedController.prototype)
  assert.equal(ranged.projectiles({ components: [{ type: 'charged_projectiles', data: [{}] }] }).length, 1)
  assert.equal(ranged.projectiles({ components: [{ type: 'charged_projectiles', data: { projectiles: [{}] } }] }).length, 1)
  assert.equal(ranged.projectiles({ components: [] }).length, 0)
})

test('UHC counter-water removes the source near the opponent', async () => {
  const uhc = new UhcController(new EventEmitter(), {}, {}, {}, {
    liquidBlocksNear: () => [{}],
    tryPickupLiquid: async (type, origin) => {
      assert.equal(type, 'water')
      assert.equal(origin.x, 8)
      return true
    }
  })
  assert.equal(await uhc.tryCounterWater({ position: new Vec3(8, 64, 0) }), true)
})

test('UHC trap setup webs first and uses lava on an already-webbed target', async () => {
  const actions = []
  const uhc = new UhcController(new EventEmitter(), {}, {}, {}, {
    isTargetWebbed: () => false,
    tryCobweb: async () => { actions.push('web'); return true },
    tryLava: async () => { actions.push('lava'); return true }
  })
  assert.equal(await uhc.tryTrapCombo({ position: new Vec3(0, 0, 0) }, 3), true)
  uhc.utility.isTargetWebbed = () => true
  assert.equal(await uhc.tryTrapCombo({ position: new Vec3(0, 0, 0) }, 3), true)
  assert.deepEqual(actions, ['web', 'lava'])
})

test('axe cooldown is slower than the sword cooldown', () => {
  const combat = Object.create(CombatController.prototype)
  combat.bot = { heldItem: { name: 'netherite_sword' } }
  combat.config = { attackCooldownMs: 610, axeAttackCooldownMs: 900, attackCooldownVarianceMs: 0 }
  const sword = combat.attackCooldownMs()
  combat.bot.heldItem = { name: 'netherite_axe' }
  assert.ok(combat.attackCooldownMs() > sword)
})

test('aim converges smoothly with a bounded step', () => {
  const humanize = new HumanizeController({}, {
    enabled: true,
    aimResponsiveness: 14,
    aimJitter: 0,
    verticalJitter: 0,
    maxAimStep: 0.8
  })
  humanize.randomBetween = () => 0
  const target = { id: 1 }
  humanize.aimPosition(new Vec3(0, 0, 0), { target, action: 'track' })
  humanize.lastAimAt -= 50
  const next = humanize.aimPosition(new Vec3(20, 0, 0), { target, action: 'track' })
  assert.ok(next.x > 0)
  assert.ok(next.x <= 0.8)
})
