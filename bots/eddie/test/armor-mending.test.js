const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { Vec3 } = require('vec3')

const CombatController = require('../src/modules/combat')
const InventoryManager = require('../src/modules/inventory')

function mendingArmor(overrides = {}) {
  return {
    name: 'leather_helmet',
    slot: 5,
    count: 1,
    maxDurability: 100,
    durabilityUsed: 50,
    enchants: [{ name: 'mending' }],
    ...overrides
  }
}

function experienceBottle(count = 4) {
  return { name: 'experience_bottle', slot: 36, count }
}

test('armor retreat handles low Mending durability without throwing when bottles are absent', async () => {
  const bot = new EventEmitter()
  bot._client = new EventEmitter()
  bot.entity = {}
  bot.health = 20
  const inventory = Object.create(InventoryManager.prototype)
  inventory.items = () => []
  inventory.armorStatus = () => ({
    entries: [{ mending: true, remainingDurability: 50 }]
  })
  const config = {
    enabled: true,
    behavior: 'guard',
    escapePearl: { healthThreshold: 8 },
    mendRetreat: { enabled: true, startRemainingDurability: 100 }
  }
  const combat = new CombatController(bot, config, inventory, {}, {})

  assert.equal(await combat.startArmorMendRetreatIfNeeded(null, false), false)
  assert.equal(combat.mendRetreatState, null)
})

test('experienceBottle recognizes custom display names and prefers the largest stack', () => {
  const inventory = Object.create(InventoryManager.prototype)
  const small = experienceBottle(2)
  const large = { name: 'custom_item', displayName: 'Bottle o’ Enchanting', slot: 37, count: 8 }
  inventory.items = () => [small, large]

  assert.equal(inventory.experienceBottle(), large)
})

test('autoMendArmor honors minimum durability and aborts after the requested throw', async () => {
  const armor = mendingArmor()
  const bottle = experienceBottle(4)
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(0, 0, 0) }
  bot.currentWindow = null
  bot.inventory = {
    slots: { 5: armor },
    items: () => [armor, bottle],
    emptySlotCount: () => 10
  }
  bot.equip = async item => { bot.heldItem = item }
  bot.unequip = async () => {}
  bot.lookAt = async () => {}
  bot.activations = 0
  bot.activateItem = () => { bot.activations += 1 }
  bot.deactivateItem = () => {}

  const inventory = Object.create(InventoryManager.prototype)
  inventory.bot = bot
  inventory.config = {
    weapons: [],
    autoMend: {
      enabled: true,
      checkMs: 0,
      throwIntervalMs: 1,
      maxBottlesPerVisit: 6,
      reserveBottles: 0
    }
  }
  inventory.busy = false
  inventory.cleanBusy = false
  inventory.handUseLockOwner = null
  inventory.handEquipTail = Promise.resolve()
  inventory.lastMendAt = 0
  inventory.lastMendingWarningAt = 0

  let abortChecks = 0
  const repaired = await inventory.autoMendArmor({
    safe: true,
    force: true,
    minimumRemainingDurability: 200,
    repairGoalDurability: 220,
    shouldAbort: () => abortChecks++ > 0
  })

  assert.equal(repaired, true)
  assert.equal(bot.activations, 1)
  assert.ok(abortChecks >= 2)
})
