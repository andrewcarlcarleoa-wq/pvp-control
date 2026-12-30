const assert = require('node:assert/strict')
const test = require('node:test')
const { EventEmitter } = require('node:events')
const { Vec3 } = require('vec3')

const CombatController = require('../src/modules/combat')
const InventoryController = require('../src/modules/inventory')
const MaceController = require('../src/modules/styles/mace')
const { sleep } = require('../src/modules/util')

function maceFixture() {
  const logs = []
  const equips = []
  const groundEquips = []
  const bot = {
    entity: { position: new Vec3(0, 64, 0), velocity: new Vec3(0, 0, 0), onGround: true },
    health: 20,
    heldItem: { name: 'netherite_sword' },
    emit: (event, message) => logs.push(message),
    blockAt: () => null,
    setControlState: () => {},
    activateItem: () => { bot.entity.onGround = false },
    deactivateItem: () => {}
  }
  const items = [
    { name: 'netherite_sword', slot: 36 },
    { name: 'mace', slot: 37 },
    { name: 'wind_charge', slot: 38 },
    { name: 'ender_pearl', slot: 39 }
  ]
  const inventory = {
    findItemByNames: names => items.find(item => names.includes(item.name)) || null,
    reserveHandUse: () => true,
    releaseHandUse: () => {},
    waitForHandIdle: async () => {},
    equipHand: async item => { equips.push(item.name); bot.heldItem = item; return true },
    equipBestWeapon: async () => { groundEquips.push('sword'); bot.heldItem = items[0]; return true }
  }
  const combat = {
    inventory,
    config: { attackRange: 3, maceSlam: { maxVerticalVelocity: -0.08 } },
    mendRetreatState: null,
    standbyMendBusy: false,
    emergencyBusy: false,
    chasePearlTransit: null,
    postPearlGroundedUntil: 0,
    stopPathfinder: () => {},
    clearMovement: () => {},
    humanize: { lookAt: async () => {} }
  }
  const healing = { isEating: false, isRetreating: false }
  const utility = { isInLava: () => false, isStandingInWater: () => false, isInCobweb: () => false }
  const config = {
    landingSettleMs: 20,
    selfLaunch: { enabled: true, minDistance: 1, maxDistance: 2, cooldownMs: 5000, useDelayMs: 0, airborneWaitMs: 100 }
  }
  const mace = new MaceController(bot, config, inventory, healing, utility, combat)
  const target = { id: 2, username: 'Enemy', isValid: true, position: new Vec3(1.5, 64, 0), velocity: new Vec3(0, 0, 0) }
  return { bot, items, inventory, combat, healing, utility, mace, target, logs, equips, groundEquips }
}

function pearlFixture() {
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(0, 64, 0), velocity: new Vec3(0, 0, 0), onGround: true }
  bot.heldItem = { name: 'netherite_sword' }
  bot.health = 20
  bot.activations = 0
  bot.activateItem = () => { bot.activations++ }
  bot.deactivateItem = () => {}
  const calls = { reserves: 0, activates: 0, groundEquips: 0 }
  const combat = Object.create(CombatController.prototype)
  Object.assign(combat, {
    bot,
    config: {
      attackRange: 3,
      chasePearl: { enabled: true, minDistance: 12, maxDistance: 30, cooldownMs: 0, throwDelayMs: 0 },
      escapePearl: { enabled: true, healthThreshold: 8, cooldownMs: 0 }
    },
    mace: { isComboActive: () => false },
    emergencyBusy: false,
    healing: { isEating: false, isRetreating: false },
    utility: { busy: false, solidBlockAhead: () => false, findPearlRoute: () => null },
    humanize: { lookAt: async () => {} },
    inventory: {
      busy: false,
      handUseLockOwner: null,
      findItemByNames: () => ({ name: 'ender_pearl', slot: 36 }),
      reserveHandUse: () => { calls.reserves++; return true },
      releaseHandUse: () => {},
      waitForHandIdle: async () => {},
      equipHand: async () => true,
      equipBestWeapon: async () => { calls.groundEquips++; return true }
    },
    entityHistory: new Map(),
    lastChasePearlAt: 0,
    lastEscapePearlAt: 0,
    lastArmorEmergencyAt: 0,
    mendRetreatState: null,
    standbyMendBusy: false,
    chasePearlTransit: null,
    postPearlGroundedUntil: 0,
    stopPathfinder: () => {}
  })
  const target = { id: 2, username: 'Enemy', isValid: true, position: new Vec3(14, 64, 0), velocity: new Vec3(0, 0, 0) }
  return { combat, bot, target, calls }
}

test('mace loadout detection does not depend on the held sword', () => {
  const { mace, items } = maceFixture()
  assert.equal(mace.hasMaceLoadout(), true)
  items.splice(items.findIndex(item => item.name === 'wind_charge'), 1)
  assert.equal(mace.hasMaceLoadout(), false)
})

test('successful floor launch equips mace airborne and enforces the 5-second cooldown', async () => {
  const { mace, target, bot, equips, groundEquips } = maceFixture()
  assert.equal(mace.launchBlocked(target, 1, mace.config.selfLaunch), false)
  assert.equal(mace.launchBlocked(target, 2, mace.config.selfLaunch), false)
  assert.equal(mace.launchBlocked(target, 0.99, mace.config.selfLaunch), true)
  assert.equal(mace.launchBlocked(target, 2.01, mace.config.selfLaunch), true)

  assert.equal(await mace.trySelfLaunch(target, 1.5), true)
  assert.equal(bot.entity.onGround, false)
  assert.equal(mace.isComboActive(), true)
  assert.ok(mace.lastLaunchAt > 0)
  assert.deepEqual(equips, ['wind_charge', 'mace', 'mace'])
  assert.equal(groundEquips.length, 0)

  mace.clearComboState()
  bot.entity.onGround = true
  assert.equal(await mace.trySelfLaunch(target, 1.5), false)
})

test('failed launch restores ground weapon without equipping the mace', async () => {
  const fixture = maceFixture()
  fixture.inventory.equipHand = async () => false
  assert.equal(await fixture.mace.trySelfLaunch(fixture.target, 1.5), false)
  assert.equal(fixture.mace.isComboActive(), false)
  assert.equal(fixture.equips.length, 0)
  assert.equal(fixture.groundEquips.length, 1)
})

test('Wind Burst bounce stays airborne until a stable landing restores the sword', async () => {
  const { mace, bot, groundEquips, logs } = maceFixture()
  mace.beginAerialWindow()
  bot.entity.onGround = false
  mace.noteMaceSmash()
  bot.entity.velocity.y = 0.3
  assert.equal(await mace.update(), true)
  assert.equal(mace.comboPhase, 'wind-burst')
  assert.equal(groundEquips.length, 0)
  assert.ok(logs.some(line => line.includes('Wind Burst bounce')))

  bot.entity.onGround = true
  await mace.update()
  assert.equal(mace.isComboActive(), true)
  assert.equal(groundEquips.length, 0)
  await sleep(30)
  await mace.update()
  assert.equal(mace.isComboActive(), false)
  assert.equal(groundEquips.length, 1)
})

test('generic best-weapon selection can never select a mace', () => {
  const inventory = Object.create(InventoryController.prototype)
  inventory.config = { weapons: ['mace', 'netherite_sword'] }
  inventory.findItemByNames = names => ({ name: names[0] })
  assert.equal(inventory.bestWeapon().name, 'netherite_sword')
  inventory.config.weapons = ['mace']
  assert.equal(inventory.bestWeapon(), null)
})

test('pearls are rejected while airborne, in a mace combo, holding mace, or at close range', async () => {
  const { combat, bot, target, calls } = pearlFixture()
  bot.entity.onGround = false
  assert.equal(await combat.tryChasePearl(target, 14), false)
  assert.equal(await combat.tryEscapePearl(target, { force: true }), false)
  bot.entity.onGround = true
  combat.mace.isComboActive = () => true
  assert.equal(await combat.tryChasePearl(target, 14), false)
  combat.mace.isComboActive = () => false
  bot.heldItem = { name: 'mace' }
  assert.equal(await combat.tryChasePearl(target, 14), false)
  bot.heldItem = { name: 'netherite_sword' }
  assert.equal(await combat.tryChasePearl(target, 4), false)
  assert.equal(calls.reserves, 0)
  assert.equal(bot.activations, 0)
})

test('pearl aim waits revalidate ground state before activation', async () => {
  const { combat, bot, target } = pearlFixture()
  combat.humanize.lookAt = async () => { bot.entity.onGround = false }
  assert.equal(await combat.tryChasePearl(target, 14), false)
  assert.equal(bot.activations, 0)
})

test('ordinary chase pearls wait for a human reaction before reserving an item', async () => {
  const { combat, target, calls } = pearlFixture()
  let ready = false
  combat.humanize.reactionReady = (key, active) => active && ready
  assert.equal(await combat.tryChasePearl(target, 14), false)
  assert.equal(calls.reserves, 0)
  ready = true
  assert.equal(await combat.tryChasePearl(target, 14), true)
  assert.equal(calls.reserves, 1)
})

test('chase pearl restores sword only after the teleport landing', async () => {
  const { combat, bot, target, calls } = pearlFixture()
  assert.equal(await combat.tryChasePearl(target, 14), true)
  assert.ok(combat.chasePearlTransit)
  assert.equal(calls.groundEquips, 0)
  assert.equal(await combat.updateChasePearlTransit(), false)
  assert.equal(calls.groundEquips, 0)

  bot.entity.position = new Vec3(14, 64, 0)
  assert.equal(await combat.updateChasePearlTransit(), true)
  assert.equal(combat.chasePearlTransit, null)
  assert.equal(calls.groundEquips, 1)
  assert.ok(combat.postPearlGroundedUntil > Date.now())
})

test('launch rejects Slow Falling, crystal pressure, and shielded range commits', () => {
  const fixture = maceFixture()
  fixture.combat.hasEntityEffect = () => true
  assert.equal(fixture.mace.canLaunch(), false)

  fixture.combat.hasEntityEffect = () => false
  fixture.combat.cpvp = { nearbyCrystals: () => [{}] }
  assert.equal(fixture.mace.canLaunch(), false)

  fixture.combat.cpvp = { nearbyCrystals: () => [] }
  fixture.combat.isShieldRaised = () => true
  assert.equal(fixture.mace.launchBlocked(fixture.target, 4, fixture.mace.config.selfLaunch), true)
  assert.equal(fixture.mace.launchBlocked(fixture.target, 1.5, fixture.mace.config.selfLaunch), false)
})

test('aerial steering closes distance without overshooting the smash window', async () => {
  const fixture = maceFixture()
  const controls = {}
  fixture.bot.setControlState = (name, value) => { controls[name] = value }
  fixture.combat.predictedEye = target => target.position

  await fixture.mace.steerAerial(fixture.target, 4)
  assert.equal(controls.forward, true)
  assert.equal(controls.back, false)
  assert.equal(controls.sprint, true)

  fixture.bot.entity.onGround = false
  fixture.bot.entity.velocity.y = 0
  await fixture.mace.steerAerial(fixture.target, 0.8)
  assert.equal(controls.forward, false)
  assert.equal(controls.back, true)
  assert.equal(controls.sprint, false)
})
