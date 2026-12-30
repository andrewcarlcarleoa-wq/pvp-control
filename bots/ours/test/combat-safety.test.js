const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { Vec3 } = require('vec3')

const CombatController = require('../src/modules/combat')
const HealingController = require('../src/modules/healing')
const HumanizeController = require('../src/modules/humanize')
const InventoryManager = require('../src/modules/inventory')

test('hand-use ownership is exclusive, reentrant, and owner-scoped on release', () => {
  const inventory = Object.create(InventoryManager.prototype)
  inventory.handUseLockOwner = null

  assert.equal(inventory.reserveHandUse('healing'), true)
  assert.equal(inventory.reserveHandUse('healing'), true)
  assert.equal(inventory.reserveHandUse('attack'), false)
  inventory.releaseHandUse('attack')
  assert.equal(inventory.handUseLockOwner, 'healing')
  inventory.releaseHandUse('healing')
  assert.equal(inventory.reserveHandUse('attack'), true)
})

test('configured PvP equipment is protected from inventory cleanup', () => {
  const inventory = Object.create(InventoryManager.prototype)
  inventory.config = {
    keepItems: ['shield', 'bow', 'arrow', 'tipped_arrow', 'firework_rocket', 'elytra', 'fishing_rod']
  }

  for (const name of inventory.config.keepItems) {
    assert.equal(inventory.keepItem({ name }), true, `${name} must be kept`)
  }
})

test('ordinary food is not consumed at full hunger', async () => {
  const healing = Object.create(HealingController.prototype)
  healing.bot = { food: 20 }
  healing.isEating = false
  healing.foodItem = () => ({ name: 'bread' })
  healing.inventory = {
    reserveHandUse: () => { throw new Error('full-hunger food must not reserve the hand') }
  }

  assert.equal(await healing.eatFood(null), false)
})

test('aim smoothing state is isolated by target and action', () => {
  const humanize = new HumanizeController({}, {
    enabled: true,
    aimSmoothing: 0.5,
    aimJitter: 0,
    verticalJitter: 0
  })
  humanize.randomBetween = () => 0
  const target = { id: 7 }
  const first = humanize.aimPosition(new Vec3(1, 2, 3), { target, action: 'track' })
  humanize.aimPosition(new Vec3(3, 2, 3), { target, action: 'track' })
  const heal = humanize.aimPosition(new Vec3(5, 2, 3), { target, action: 'heal-track' })

  assert.deepEqual([first.x, first.y, first.z], [1, 2, 3])
  assert.deepEqual([heal.x, heal.y, heal.z], [5, 2, 3])
  assert.equal(humanize.lastTargetKey, '7:heal-track')
})

test('potion registry IDs classify healing, speed, and strength kit items', () => {
  const inventory = Object.create(InventoryManager.prototype)
  inventory.bot = { registry: { effects: {} } }
  inventory.potionRegistryById = new Map([[15, 'minecraft:swiftness'], [25, 'minecraft:healing'], [36, 'minecraft:strength']])
  const potion = id => ({ name: 'splash_potion', components: [{ type: 'potion_contents', data: { potionId: id, customEffects: [] } }] })

  assert.equal(inventory.isHealingPotion(potion(25)), true)
  assert.equal(inventory.isPotionWithKeywords(potion(15), ['swiftness', 'speed']), true)
  assert.equal(inventory.isPotionWithKeywords(potion(36), ['strength']), true)
  assert.equal(inventory.isHealingPotion(potion(15)), false)
})

test('NethPot preference uses a healing splash before a golden apple', async () => {
  const healing = Object.create(HealingController.prototype)
  healing.bot = { health: 12 }
  healing.config = { preferPotions: true }
  healing.healingPotionItem = () => ({ name: 'splash_potion' })
  healing.gapItem = () => ({ name: 'golden_apple' })
  const actions = []
  healing.useHealingPotion = async () => { actions.push('potion'); return true }
  healing.eatGapple = async () => { actions.push('gapple'); return true }

  assert.equal(await healing.useBestHeal(null), true)
  assert.deepEqual(actions, ['potion'])
})

test('healing interval applies to splash potions as well as golden apples', () => {
  const healing = Object.create(HealingController.prototype)
  healing.bot = { health: 12, entity: { effects: {} } }
  healing.config = { enabled: true, preferPotions: true, minGapIntervalMs: 3200, panicHealth: 6 }
  healing.isEating = false
  healing.lastGapAt = 0
  healing.lastFallbackHealAt = Date.now() - 1000
  healing.hasHealingSource = () => true

  assert.equal(healing.shouldHeal(null), false)
  healing.lastFallbackHealAt = Date.now() - 3300
  assert.equal(healing.shouldHeal(null), true)
})

function maceTarget(overrides = {}) {
  return {
    username: 'Enemy',
    heldItem: { name: 'mace' },
    equipment: [],
    position: new Vec3(0, 66, 0),
    onGround: true,
    velocity: new Vec3(0, 0, 0),
    ...overrides
  }
}

test('mace evasion detects fast dives and Wind Burst boosts, not slow falls', () => {
  const combat = Object.create(CombatController.prototype)
  combat.bot = { entity: { position: new Vec3(0, 64, 0) } }
  combat.config = { maceEvasionDistance: 10 }
  combat.lastAttackerName = 'Enemy'
  combat.lastBotHurtAt = Date.now()

  assert.equal(combat.shouldEvadeMace(maceTarget(), 4), false)
  assert.equal(combat.shouldEvadeMace(maceTarget({
    onGround: false,
    velocity: new Vec3(0, -0.2, 0)
  }), 4), false)
  assert.equal(combat.shouldEvadeMace(maceTarget({
    onGround: false,
    velocity: new Vec3(0, -0.4, 0)
  }), 4), true)
  assert.equal(combat.shouldEvadeMace(maceTarget({
    onGround: false,
    velocity: new Vec3(0, 0.2, 0)
  }), 4), true)
  assert.equal(combat.shouldEvadeMace(maceTarget({
    onGround: false,
    velocity: new Vec3(0, -0.4, 0)
  }), 12), false)
})

test('automatic crossbow reload is throttled before inventory scans', async () => {
  const combat = Object.create(CombatController.prototype)
  combat.config = { slowFallingCrossbow: { enabled: true, autoReload: true, autoReloadMs: 2000 } }
  combat.lastAutoCrossbowCheckAt = Date.now()
  let scans = 0
  combat.bestCrossbow = () => { scans += 1; return null }

  assert.equal(await combat.reloadCrossbow({ automatic: true }), false)
  assert.equal(scans, 0)
})

test('manual crossbow reload is not blocked by the automatic throttle', async () => {
  const combat = Object.create(CombatController.prototype)
  combat.bot = new EventEmitter()
  combat.config = { slowFallingCrossbow: { enabled: true, autoReload: true, autoReloadMs: 2000 } }
  combat.lastAutoCrossbowCheckAt = Date.now()
  combat.lastCrossbowWarningAt = 0
  combat.bestCrossbow = () => null

  assert.equal(await combat.reloadCrossbow({ manual: true }), 'missing-crossbow')
})
