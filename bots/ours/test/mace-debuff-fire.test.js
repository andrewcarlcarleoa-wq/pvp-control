const assert = require('node:assert/strict')
const test = require('node:test')
const CombatController = require('../src/modules/combat')
const HealingController = require('../src/modules/healing')
const MaceController = require('../src/modules/styles/mace')

function healingWith({ effects = {}, potions = [], appliedAt = 0, config = {} }) {
  const healing = Object.create(HealingController.prototype)
  healing.bot = { health: 20, entity: { effects }, emit: () => {} }
  healing.config = { buffPotions: { durationMs: 90000, applyGraceMs: 5000, ...config } }
  healing.buffAppliedAt = new Map([
    ['strength', appliedAt],
    ['speed', appliedAt],
    ['fire_resistance', appliedAt]
  ])
  healing.inventory = {
    potionItem: keywords => potions.find(potion => keywords.some(keyword => potion.keywords.includes(keyword)))?.item || null
  }
  return healing
}

test('fire resistance is not reapplied while its 8-minute effect is active', () => {
  const healing = healingWith({
    effects: { 12: { id: 12, name: 'fire_resistance', duration: 9000 } },
    potions: [{ keywords: ['fire_resistance'], item: { name: 'potion' } }]
  })
  assert.equal(healing.buffPotionItem(), null)
  assert.equal(healing.fireResMissing, false)
})

test('fire resistance is reapplied only after the server effect expires', () => {
  const healing = healingWith({
    appliedAt: Date.now() - 481000,
    potions: [{ keywords: ['fire_resistance'], item: { name: 'potion' } }]
  })
  const buff = healing.buffPotionItem()
  assert.equal(buff?.effect, 'fire_resistance')
})

test('fire resistance waits for the apply grace instead of double-drinking', () => {
  const healing = healingWith({
    appliedAt: Date.now() - 1000,
    potions: [{ keywords: ['fire_resistance'], item: { name: 'potion' } }]
  })
  assert.equal(healing.buffPotionItem(), null)
})

test('missing fire resistance marks defensive play without consuming other buffs', () => {
  const healing = healingWith({ appliedAt: Date.now() - 481000 })
  assert.equal(healing.buffPotionItem(), null)
  assert.equal(healing.fireResMissing, true)
  healing.config.normalHealth = 14
  healing.config.retreatHealth = 8
  healing.config.reengageHealth = 18
  healing.bot.health = 12
  assert.equal(healing.updateRetreatState(), true)
})

function combatWith(options = {}) {
  const combat = Object.create(CombatController.prototype)
  combat.bot = {
    entity: { position: { x: 0, y: 64, z: 0, offset() { return { x: this.x, y: this.y + arguments[1], z: this.z } } }, effects: {}, onGround: true },
    health: 20,
    setControlState: () => {},
    pathfinder: { setGoal: () => {} }
  }
  combat.config = { attackRange: 3, knockback: { lockMs: 250 }, ...options.config }
  combat.knockbackUntil = 0
  combat.pathing = false
  combat.stopPathfinder = () => {}
  combat.clearMovement = () => { combat.cleared = true }
  return combat
}

test('knockback lock clears movement during hit-stun', () => {
  const combat = combatWith()
  combat.knockbackUntil = Date.now() + 200
  combat.driveMovement(2, 'crit_combo')
  assert.equal(combat.cleared, true)
})

test('knockback lock does not suppress the attack itself', async () => {
  const { Vec3 } = require('vec3')
  const combat = combatWith()
  combat.knockbackUntil = Date.now() + 200
  combat.lastAttackAt = 0
  combat.stats = {}
  combat.mode = 'mace'
  combat.mace = { hasMace: () => false, shouldUseMaceNow: () => false }
  combat.healing = { isEating: false }
  combat.inventory = { equipBestWeapon: async () => {} }
  combat.humanize = { lookAt: async () => {}, waitClick: async () => {} }
  combat.bot.entity = { position: new Vec3(0, 64, 0), onGround: true, velocity: { y: 0 } }
  combat.bot.attack = () => { combat.attacked = true }
  combat.target = { isValid: true, position: new Vec3(2, 64, 0) }
  combat.predictedEye = () => new Vec3(2, 65, 0)
  combat.recordSwing = () => {}
  combat.recordBlissGemHit = () => {}
  combat.sprintResetAfterHit = async () => {}
  combat.tryStunSlam = async () => false
  combat.shouldAxeDisable = () => false
  combat.pressureActive = () => false
  combat.config = { attackRange: 3, attackCooldownMs: 610, crit: { enabled: true, maxDistance: 1.2 }, knockback: { lockMs: 250 } }
  await combat.tryAttack(2, 'crit_combo')
  assert.equal(combat.attacked, true)
})

test('shield raised detection uses the offhand item-in-use bit', () => {
  const combat = combatWith()
  const shielded = { equipment: { offhand: { name: 'shield' } }, metadata: { 8: 2 } }
  const lowered = { equipment: { offhand: { name: 'shield' } }, metadata: { 8: 0 } }
  assert.equal(combat.isShieldRaised(shielded), true)
  assert.equal(combat.isShieldRaised(lowered), false)
})

test('debuff arrows are not fired at a target that already has Slow Falling', async () => {
  const combat = combatWith({ config: { debuffArrows: { enabled: true } } })
  const target = { type: 'player', position: { x: 8, y: 64, z: 0 }, effects: { 28: { id: 28, duration: 400 } } }
  combat.bot.registry = { effects: { 28: { name: 'slow_falling' } } }
  combat.healing = { isEating: false }
  combat.utility = { busy: false }
  combat.inventory = { busy: false, cleanBusy: false, handUseLockOwner: null }
  combat.lastDebuffArrowAt = 0
  assert.equal(await combat.tryDebuffArrow(target, 8), false)
})

test('mace mode and smp mode are accepted by the combat controller', () => {
  const combat = combatWith()
  combat.bot.emit = () => {}
  combat.mode = 'mixed'
  assert.equal(combat.setMode('mace'), true)
  assert.equal(combat.setMode('smp'), true)
})

test('dead players are rejected as targets from metadata health', () => {
  const combat = combatWith()
  assert.equal(combat.entityHealth({ metadata: { 9: 0 } }), 0)
  assert.equal(combat.entityHealth({ metadata: { 9: 17.5 } }), 17.5)
  assert.equal(combat.isTargetAlive({ metadata: { 9: 0 } }), false)
  assert.equal(combat.isTargetAlive({ metadata: { 9: 12 } }), true)
  assert.equal(combat.isTargetAlive({ metadata: {} }), true)
  assert.equal(combat.isTargetAlive({ isValid: false, metadata: { 9: 12 } }), false)
})

test('clearTargetLock drops tracking and reacquire state', () => {
  const combat = combatWith()
  combat.bot.emit = () => {}
  combat.target = { id: 4 }
  combat.trackedTargetName = 'Ghost'
  combat.targetLastSeenAt = 123
  combat.targetLockUntil = 456
  combat.targetTrackingGap = true
  combat.clearTargetLock('died')
  assert.equal(combat.target, null)
  assert.equal(combat.trackedTargetName, null)
  assert.equal(combat.targetLastSeenAt, 0)
  assert.equal(combat.targetLockUntil, 0)
  assert.equal(combat.targetTrackingGap, false)
})

test('mace is only used during an active airborne combo', () => {
  const mace = Object.create(MaceController.prototype)
  mace.clearComboState()
  mace.bot = { entity: { onGround: false } }
  assert.equal(mace.shouldUseMaceNow(), false)
  mace.beginAerialWindow()
  assert.equal(mace.shouldUseMaceNow(), true)
  mace.bot.entity.onGround = true
  assert.equal(mace.shouldUseMaceNow(), false)
  mace.clearComboState()
  mace.bot.entity.onGround = false
  assert.equal(mace.shouldUseMaceNow(), false)
})

test('standby mends only when armor is damaged', async () => {
  const combat = combatWith()
  combat.bot.emit = () => {}
  combat.behavior = 'standby'
  let damaged = true
  combat.wornMendingDurability = () => damaged ? [{ remaining: 0.5 }] : [{ remaining: 1 }]
  const calls = []
  combat.inventory = {
    hasExperienceBottles: () => true,
    autoMendArmor: async options => { calls.push(options); damaged = false; return true },
    releaseHandUse: () => {},
    equipBestWeapon: async () => {}
  }
  await combat.checkStandbyArmor()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].minimumRemainingRatio, 1)
  assert.equal(calls[0].force, true)
  assert.equal(calls[0].stationary, true)

  calls.length = 0
  await combat.checkStandbyArmor()
  assert.equal(calls.length, 0)
})

test('mend aim lock looks down-forward while chased and straight down on standby', () => {
  const combat = combatWith()
  combat.inventory = { config: { autoMend: { throwPitchDegrees: 35 } } }
  const looks = []
  combat.bot.look = (yaw, pitch) => {
    looks.push({ yaw, pitch })
    return Promise.resolve()
  }
  combat.bot.entity.yaw = 0.5
  combat.mendRetreatState = { escapeYaw: 1.1 }
  assert.equal(combat.applyMendAimLock(), true)
  assert.ok(Math.abs(looks[0].yaw - 1.1) < 1e-9)
  assert.ok(Math.abs(looks[0].pitch + 35 * Math.PI / 180) < 1e-9)

  combat.mendRetreatState = null
  combat.standbyMendBusy = true
  combat.applyMendAimLock()
  assert.ok(Math.abs(looks[1].pitch + Math.PI / 2) < 1e-9)

  combat.standbyMendBusy = false
  assert.equal(combat.applyMendAimLock(), false)
})

test('finishMendRetreat clears state, restores the sword and resumes combat', async () => {
  const combat = combatWith()
  combat.bot.emit = () => {}
  combat.bot.deactivateItem = () => {}
  combat.mendRetreatState = { stopped: true, escapeYaw: 1 }
  combat.mendRetreatRetryAt = 999
  const calls = []
  combat.inventory = {
    releaseHandUse: owner => calls.push(['release', owner]),
    equipBestWeapon: async owner => calls.push(['weapon', owner])
  }
  combat.behavior = 'standby'
  await combat.finishMendRetreat('complete')
  assert.equal(combat.mendRetreatState, null)
  assert.equal(combat.mendRetreatRetryAt, 0)
  assert.equal(combat.behavior, 'guard')
  assert.deepEqual(calls, [['release', 'armor-mend'], ['weapon', 'armor-mend']])
})

test('mend evasion sprints forward without strafing', () => {
  const combat = combatWith()
  const states = {}
  combat.bot.setControlState = (name, value) => { states[name] = value }
  combat.bot.look = () => Promise.resolve()
  combat.utility = { unsafeForwardStep: () => false }
  combat.mendRetreatState = { escapeYaw: 1.2 }
  combat.inventory = { config: { autoMend: { throwPitchDegrees: 35 } } }
  combat.driveMendEvasion(1)
  assert.equal(states.sprint, true)
  assert.equal(states.forward, true)
  assert.equal(states.left, false)
  assert.equal(states.right, false)
})

test('wind-charge launch rejects targets outside the 1-2 block window', async () => {
  const mace = Object.create(MaceController.prototype)
  mace.clearComboState()
  mace.config = { selfLaunch: { minDistance: 1, maxDistance: 2, cooldownMs: 5000 } }
  mace.lastLaunchAt = 0
  mace.hasMaceLoadout = () => true
  mace.canLaunch = () => true
  mace.inventory = { findItemByNames: () => ({ name: 'wind_charge' }) }
  assert.equal(await mace.trySelfLaunch({ position: {} }, 0.9), false)
  assert.equal(await mace.trySelfLaunch({ position: {} }, 2.1), false)
})

test('mace launch refuses to fire into a ceiling', () => {
  const mace = Object.create(MaceController.prototype)
  mace.bot = {
    entity: { onGround: true, position: { offset: () => ({}) } },
    blockAt: () => ({ boundingBox: 'block' })
  }
  mace.utility = { isInLava: () => false, isStandingInWater: () => false, isInCobweb: () => false }
  assert.equal(mace.canLaunch(), false)
})
