const assert = require('node:assert/strict')
const test = require('node:test')
const { EventEmitter } = require('node:events')

const CombatController = require('../src/modules/combat')
const InventoryManager = require('../src/modules/inventory')

test('empty XP inventory aborts retreat before evasive routing', async () => {
  const combat = Object.create(CombatController.prototype)
  combat.bot = new EventEmitter()
  combat.config = { mendRetreat: { resumeRemainingRatio: 0.85 } }
  combat.mendRetreatState = { stopped: false, lastHurtAt: 0 }
  let finishCalls = 0
  combat.inventory = {
    isMending: true,
    hasExperienceBottles: () => false,
    autoMendArmor: async () => { throw new Error('mending ran without XP') }
  }
  combat.safeMendEscapeDirection = () => { throw new Error('evasive routing ran without XP') }
  combat.finishMendRetreat = async () => {
    finishCalls++
    combat.mendRetreatState = null
    combat.inventory.isMending = false
  }
  assert.equal(await combat.advanceArmorMendRetreat(null), false)
  assert.equal(finishCalls, 1)
  assert.equal(combat.mendRetreatState, null)
  assert.equal(combat.inventory.isMending, false)
})

test('standby stays standby and restores the weapon when XP is unavailable', async () => {
  const combat = Object.create(CombatController.prototype)
  combat.bot = new EventEmitter()
  combat.bot.deactivateItem = () => {}
  combat.bot.setControlState = () => {}
  combat.behavior = 'standby'
  combat.wornMendingDurability = () => [{ remaining: 0.5 }]
  const calls = []
  combat.inventory = {
    isMending: false,
    hasExperienceBottles: () => false,
    autoMendArmor: async () => { throw new Error('mending ran without XP') },
    releaseHandUse: owner => calls.push(['release', owner]),
    equipBestWeapon: async owner => { calls.push(['weapon', owner]); return true }
  }
  await combat.checkStandbyArmor()
  assert.equal(combat.behavior, 'standby')
  assert.equal(combat.standbyMendBusy, false)
  assert.equal(combat.inventory.isMending, false)
  assert.deepEqual(calls, [['release', 'armor-mend'], ['weapon', 'armor-mend']])
})

test('full-repair ratio includes lightly damaged Mending pieces', async () => {
  const inventory = Object.create(InventoryManager.prototype)
  const bottle = { name: 'experience_bottle', count: 1, slot: 36 }
  const entry = { item: { maxDurability: 500, durabilityUsed: 100 }, dest: 'head', remaining: 0.8, remainingDurability: 400, mending: true }
  inventory.config = { autoMend: { enabled: true, maxBottlesPerVisit: 1, throwIntervalMs: 0 } }
  inventory.busy = false
  inventory.cleanBusy = false
  inventory.handUseLockOwner = null
  inventory.lastMendAt = 0
  inventory.isMending = false
  inventory.bot = {
    heldItem: bottle,
    entity: { position: { offset: () => ({}) }, velocity: { x: 0, z: 0 }, yaw: 0 },
    currentWindow: null,
    inventory: { emptySlotCount: () => 10 },
    activateItem: () => {},
    deactivateItem: () => {},
    look: async () => {},
    emit: () => {}
  }
  inventory.armorStatus = threshold => ({
    entries: [entry],
    damagedMending: entry.remaining <= threshold ? [entry] : [],
    critical: []
  })
  inventory.items = () => [bottle]
  inventory.experienceBottle = () => bottle
  inventory.currentArmor = () => entry.item
  inventory.reserveHandUse = () => true
  inventory.releaseHandUse = () => {}
  inventory.waitForHandIdle = async () => {}

  assert.equal(await inventory.autoMendArmor({
    safe: true,
    force: true,
    minimumRemainingRatio: 1,
    repairGoalDurability: 9999
  }), true)
})

test('standby mending defers to an active combat retreat and resumes afterward', async () => {
  const combat = Object.create(CombatController.prototype)
  combat.bot = new EventEmitter()
  combat.bot.deactivateItem = () => {}
  combat.behavior = 'standby'
  combat.config = { mendRetreat: {} }
  combat.mendRetreatState = { stopped: false }
  combat.standbyMendBusy = false
  combat.inventory = { isMending: true }

  await combat.checkStandbyArmor()
  assert.equal(combat.standbyMendBusy, false)
  assert.equal(combat.inventory.isMending, true)

  combat.clearMendRetreatPath = () => {}
  combat.clearMovement = () => {}
  combat.inventory.releaseHandUse = () => {}
  combat.inventory.equipBestWeapon = async () => true
  let resumedChecks = 0
  combat.checkStandbyArmor = async () => { resumedChecks++ }

  await combat.finishMendRetreat('complete')
  assert.equal(resumedChecks, 1)
  assert.equal(combat.mendRetreatState, null)
  assert.equal(combat.inventory.isMending, false)
})

test('empty autoMendArmor call clears mending and releases its hand lock', async () => {
  const inventory = Object.create(InventoryManager.prototype)
  inventory.config = { autoMend: { enabled: true } }
  inventory.busy = true
  inventory.cleanBusy = false
  inventory.handUseLockOwner = null
  inventory.lastMendAt = 0
  inventory.lastMendingWarningAt = 0
  inventory.isMending = true
  inventory.bot = { activateItem: () => {}, emit: () => {} }
  inventory.armorStatus = () => ({ damagedMending: [{ mending: true }], critical: [] })
  inventory.items = () => []
  inventory.experienceBottle = () => null
  inventory.releaseHandUse = owner => { inventory.handUseLockOwner = null }

  assert.equal(await inventory.autoMendArmor({ force: true }), false)
  assert.equal(inventory.isMending, false)
  assert.equal(inventory.busy, false)
  assert.equal(inventory.handUseLockOwner, null)
})
