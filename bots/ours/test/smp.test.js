const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { Vec3 } = require('vec3')

const { SmpController } = require('../dist/styles/smp')
const CombatController = require('../src/modules/combat')
const InventoryManager = require('../src/modules/inventory')

function makeSmp(overrides = {}) {
  const calls = { shieldRaises: 0, cobwebs: 0, bows: 0, buffs: [], gapples: 0, pearls: 0 }
  const bot = new EventEmitter()
  bot.health = 20
  bot.activateItem = () => { calls.shieldRaises++ }
  bot.deactivateItem = () => {}
  bot.equip = async () => {}
  const inventory = {
    config: { totemHealth: 2 },
    handUseLockOwner: null,
    recoveringFromTotem: false,
    equipShield: async () => true
  }
  const healing = {
    isEating: false,
    useBuffForRecovery: async effect => { calls.buffs.push(effect); return true },
    eatGapple: async () => { calls.gapples++; return true },
    gapItem: () => ({ name: 'golden_apple' })
  }
  const utility = {
    busy: false,
    isTargetWebbed: () => false,
    tryCobweb: async () => { calls.cobwebs++; return true }
  }
  const ranged = {
    tryCombat: async () => { calls.bows++; return true }
  }
  const combat = {
    target: null,
    humanize: { lookAt: async () => {} },
    predictedEye: () => new Vec3(0, 0, 0),
    tryEscapePearl: async () => { calls.pearls++; return true }
  }
  const smp = new SmpController(bot, {}, inventory, healing, utility, ranged, combat)
  return { smp, calls, bot, combat, ...overrides }
}

test('SMP only axes a shield that is actually raised', () => {
  const { smp } = makeSmp()
  const carrying = { equipment: [{ name: 'shield' }] }
  assert.equal(smp.targetHasShield(carrying), true)
  assert.equal(smp.isShieldRaised(carrying), false)
  assert.equal(smp.shouldUseAxe(carrying), false)
  // Main-hand item use (eating, potions) is not a raised shield; bit 0x02 is.
  assert.equal(smp.isShieldRaised({ ...carrying, usingHeldItem: true }), false)
  // prismarine-entity stores metadata as a raw array, hand state at index 8.
  const raisedMetadata = []
  raisedMetadata[8] = 2
  assert.equal(smp.isShieldRaised({ ...carrying, metadata: raisedMetadata }), true)
  assert.equal(smp.shouldUseAxe({ ...carrying, metadata: raisedMetadata }), true)
})

test('SMP raises its own shield for an axe swing, not for a neutral target', async () => {
  const { smp, calls } = makeSmp()
  const neutral = { position: new Vec3(0, 0, 0), heldItem: { name: 'netherite_sword' }, onGround: true }
  assert.equal(await smp.tryDefensiveShield(neutral, 2.5), false)
  assert.equal(calls.shieldRaises, 0)

  const axe = { position: new Vec3(0, 0, 0), heldItem: { name: 'netherite_axe' }, onGround: true }
  assert.equal(await smp.tryDefensiveShield(axe, 2.5), true)
  assert.equal(calls.shieldRaises, 1)
  // Cooldown prevents permanent passive blocking.
  assert.equal(await smp.tryDefensiveShield(axe, 2.5), false)
  assert.equal(calls.shieldRaises, 1)
})

test('SMP never swaps a critical-health totem for a defensive shield', async () => {
  const { smp, calls, bot } = makeSmp()
  bot.health = 2
  const axe = { position: new Vec3(0, 0, 0), heldItem: { name: 'netherite_axe' }, onGround: true }
  assert.equal(await smp.tryDefensiveShield(axe, 2.5), false)
  assert.equal(calls.shieldRaises, 0)
})

test('SMP webs up close and bows at range', async () => {
  const { smp, calls } = makeSmp()
  const target = { position: new Vec3(0, 0, 0) }
  assert.equal(await smp.tryTrapAndRanged(target, 2.5), true)
  assert.equal(calls.cobwebs, 1)
  assert.equal(calls.bows, 0)
  assert.equal(await smp.tryTrapAndRanged(target, 12), true)
  assert.equal(calls.bows, 1)
})

test('SMP webbed targets go straight to crit combos', () => {
  const combat = Object.create(CombatController.prototype)
  combat.mode = 'smp'
  combat.target = {}
  combat.utility = { isTargetWebbed: () => true }
  assert.equal(combat.selectedMode(2), 'crit_combo')
})

test('SMP totem recovery restores shield, all three buffs, and an apple', async () => {
  const { smp, calls, bot } = makeSmp()
  assert.equal(await smp.handleTotemPop(), true)
  assert.deepEqual(calls.buffs, ['strength', 'speed', 'fire_resistance'])
  assert.equal(calls.gapples, 1)
  assert.equal(calls.pearls, 0)
  assert.equal(smp.totemRecoveryBusy, false)
  assert.equal(bot.listenerCount('error'), 0)
})

test('SMP totem recovery pearls away when still overwhelmed', async () => {
  const { smp, calls, combat, bot } = makeSmp()
  bot.health = 5
  combat.target = { position: new Vec3(0, 0, 0) }
  bot.entity = { position: new Vec3(0, 0, 0) }
  assert.equal(await smp.handleTotemPop(), true)
  assert.equal(calls.pearls, 1)
})

test('SMP starts an XP repair retreat below 40% durability, not above it', async () => {
  const combat = Object.create(CombatController.prototype)
  combat.config = { mendRetreat: { enabled: true, startRemainingRatio: 0.4 }, escapePearl: { healthThreshold: 8 } }
  combat.bot = { health: 20, entity: {}, emit: () => {} }
  combat.enabled = true
  combat.behavior = 'guard'
  combat.mendRetreatState = null
  combat.mendRetreatRetryAt = 0
  combat.lastBotHurtAt = 0
  combat.inventory = {
    experienceBottle: () => ({ name: 'experience_bottle' }),
    hasExperienceBottles: () => true
  }
  combat.stopPathfinder = () => {}
  combat.clearMovement = () => {}
  combat.wornMendingDurability = () => [{ remaining: 0.5, remainingDurability: 296 }]
  assert.equal(await combat.startArmorMendRetreatIfNeeded(null, false), false)
  combat.wornMendingDurability = () => [{ remaining: 0.39, remainingDurability: 231 }]
  assert.equal(await combat.startArmorMendRetreatIfNeeded(null, false), true)
  assert.equal(combat.mendRetreatState !== null, true)
})

test('equipShield succeeds when the shield is already in the offhand', async () => {
  const inventory = Object.create(InventoryManager.prototype)
  inventory.bot = { inventory: { slots: { 45: { name: 'shield' } } } }
  inventory.shield = () => null // offhand slot 45 is not in items()
  assert.equal(await inventory.equipShield(), true)
})

test('full SMP inventory mends armor in place instead of failing to stash it', async () => {
  const inventory = Object.create(InventoryManager.prototype)
  const bottle = { name: 'experience_bottle', count: 2, slot: 36 }
  const armor = { name: 'netherite_helmet', maxDurability: 400, durabilityUsed: 100 }
  const entry = { item: armor, dest: 'head', remaining: 0.5, remainingDurability: 200, mending: true }
  let activations = 0
  let unequips = 0
  inventory.config = { autoMend: { enabled: true, maxBottlesPerVisit: 2, throwIntervalMs: 0 } }
  inventory.busy = false
  inventory.cleanBusy = false
  inventory.handUseLockOwner = null
  inventory.lastMendAt = 0
  inventory.bot = {
    entity: { position: new Vec3(0, 0, 0) },
    inventory: { emptySlotCount: () => 0 },
    currentWindow: null,
    lookAt: async () => {},
    activateItem: () => { activations++ },
    deactivateItem: () => {},
    unequip: async () => { unequips++ },
    emit: () => {}
  }
  inventory.armorStatus = () => ({ entries: [entry], damagedMending: [entry], critical: [] })
  inventory.items = () => [bottle]
  inventory.experienceBottle = () => bottle
  inventory.currentArmor = () => armor
  inventory.reserveHandUse = () => true
  inventory.releaseHandUse = () => {}
  inventory.equipHand = async () => { inventory.bot.heldItem = bottle; return true }
  inventory.equipBestWeapon = async () => true
  inventory.waitForHandIdle = async () => {}

  assert.equal(await inventory.autoMendArmor({ safe: true, minimumRemainingRatio: 0.85, force: true }), true)
  assert.equal(activations, 2)
  assert.equal(unequips, 0)
})

test('SMP detects Mending in the live 1.21.11 enchantment component shape', () => {
  const inventory = Object.create(InventoryManager.prototype)
  inventory.bot = {
    registry: { enchantments: { 23: { name: 'mending' }, 28: { name: 'protection' }, 40: { name: 'unbreaking' } } }
  }
  const armor = {
    name: 'netherite_helmet',
    enchants: { enchantments: [{ id: 28, level: 4 }, { id: 23, level: 1 }, { id: 40, level: 3 }] },
    components: [{ type: 'enchantments', data: { enchantments: [{ id: 28, level: 4 }, { id: 23, level: 1 }] } }]
  }
  assert.equal(inventory.hasMending(armor), true)
  assert.equal(inventory.hasMending({ name: 'netherite_helmet', enchants: { enchantments: [{ id: 28, level: 4 }] } }), false)
})

test('run-and-mend continues while chased and does not abort on damage', async () => {
  const combat = Object.create(CombatController.prototype)
  const calls = []
  const target = { position: new Vec3(2, 61, 0), username: 'Chaser' }
  Object.assign(combat, {
    bot: new EventEmitter(),
    config: {
      mendRetreat: { mendWhileChased: true, resumeRemainingDurability: 200, escapeDistance: 1, safeDistance: 10 },
      escapePearl: { healthThreshold: 8 }
    },
    mendRetreatState: { lastHurtAt: 0, stopped: false },
    lastBotHurtAt: 0,
    attackBusy: false,
    pathing: false,
    inventory: {
      hasExperienceBottles: () => true,
      autoMendArmor: async options => { calls.push(options); return true }
    },
    utility: { unsafeForwardStep: () => false },
    clearMendRetreatPath: () => {},
    canSafelyMendArmor: () => false,
    driveMendEvasion: () => {},
    stopPathfinder: () => {},
    setControlState: () => {}
  })
  combat.bot.health = 20
  combat.bot.entity = { position: new Vec3(0, 61, 0) }
  combat.bot.entities = {}
  combat.bot.setControlState = () => {}
  combat.wornMendingDurability = () => [{ remaining: 0.3, remainingDurability: 100 }]

  assert.equal(await combat.advanceArmorMendRetreat(target), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].safe, false)
  assert.equal(typeof calls[0].onThrow, 'function')
  combat.lastBotHurtAt = 100
  assert.equal(calls[0].shouldAbort(), false)
})

test('legacy safe mending still yields to a close chaser when run-and-mend is disabled', async () => {
  const combat = Object.create(CombatController.prototype)
  let called = 0
  Object.assign(combat, {
    bot: new EventEmitter(),
    config: {
      mendRetreat: { mendWhileChased: false, resumeRemainingDurability: 200, escapeDistance: 1, safeDistance: 10 },
      escapePearl: { healthThreshold: 8 }
    },
    mendRetreatState: { lastHurtAt: 0, stopped: false },
    lastBotHurtAt: 0,
    attackBusy: false,
    inventory: {
      hasExperienceBottles: () => true,
      autoMendArmor: async () => { called++; return true }
    },
    clearMendRetreatPath: () => {},
    canSafelyMendArmor: () => false,
    wornMendingDurability: () => [{ remaining: 0.3, remainingDurability: 100 }]
  })
  combat.bot.health = 20
  combat.bot.entity = { position: new Vec3(0, 61, 0) }
  combat.bot.entities = {}
  const target = { position: new Vec3(2, 61, 0), username: 'Chaser' }
  assert.equal(await combat.advanceArmorMendRetreat(target), true)
  assert.equal(called, 0)
})

test('SMP offhand keeps the shield until 1-2 HP, then swaps to a totem', async () => {
  const inventory = Object.create(InventoryManager.prototype)
  const swaps = []
  inventory.config = { shieldOffhand: true, totemHealth: 2 }
  inventory.bot = {
    health: 20,
    inventory: { slots: { 45: { name: 'shield' } } },
    equip: async () => {},
    emit: () => {}
  }
  inventory.handUseLockOwner = null
  inventory.recoveringFromTotem = false
  inventory.queueWindow = async (work, label) => { swaps.push(label); return work() }
  assert.equal(await inventory.equipTotem(), true)
  assert.deepEqual(swaps, [])

  inventory.bot.health = 1
  inventory.totemEquipPromise = null
  inventory.totem = () => ({ name: 'totem_of_undying', slot: 12 })
  inventory.busy = false
  assert.equal(await inventory.equipTotem(), true)
  assert.deepEqual(swaps, ['Totem equip'])
})
