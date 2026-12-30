const assert = require('node:assert/strict')
const test = require('node:test')
const { EventEmitter } = require('node:events')
const { Vec3 } = require('vec3')

const InventoryManager = require('../src/modules/inventory')
const CombatController = require('../src/modules/combat')

function inventoryFixture() {
  const bottle = { name: 'experience_bottle', slot: 36, count: 64 }
  const sword = { name: 'netherite_sword', slot: 37, count: 1 }
  const axe = { name: 'netherite_axe', slot: 38, count: 1 }
  const mace = { name: 'mace', slot: 39, count: 1 }
  const items = [bottle, sword, axe, mace]
  const bot = new EventEmitter()
  bot.heldItem = sword
  bot.quickBarSlot = 1
  bot.currentWindow = null
  bot.entity = { position: new Vec3(0, 64, 0), velocity: new Vec3(0, 0, 0), yaw: 0 }
  bot.activateItem = () => {
    if (bot.heldItem?.name !== 'experience_bottle') throw new Error('activated a weapon during mending')
    bot.activations = (bot.activations || 0) + 1
  }
  bot.deactivateItem = () => {}
  bot.look = async () => {}
  bot.setQuickBarSlot = slot => { bot.heldItem = items.find(item => item.slot === slot + 36) || null }
  bot.emit = () => {}

  const inventory = Object.create(InventoryManager.prototype)
  const equips = []
  Object.assign(inventory, {
    bot,
    config: {
      weapons: ['netherite_sword', 'netherite_axe', 'mace'],
      autoMend: { maxBottlesPerVisit: 1, reserveBottles: 0, throwIntervalMs: 0, throwPitchDegrees: 35 }
    },
    humanize: null,
    isMending: false,
    busy: false,
    handUseLockOwner: null,
    lastMendingWarningAt: 0,
    lastMendHoldWarningAt: 0,
    equips,
    items: () => items,
    experienceBottle: () => bottle,
    bestWeapon: () => sword,
    bestAxe: () => axe,
    armorStatus: () => ({
      entries: [{ mending: true, remaining: 0.5, remainingDurability: 100, item: { maxDurability: 500 } }],
      damagedMending: [{ mending: true }]
    }),
    reserveHandUse: owner => { inventory.handUseLockOwner = owner; return true },
    releaseHandUse: () => { inventory.handUseLockOwner = null },
    waitForHandIdle: async () => {},
    queueWindow: work => work(),
    equipHand: async item => {
      if (inventory.isMending && inventory.isCombatWeapon(item)) return false
      equips.push(item.name)
      bot.heldItem = item
      return true
    }
  })
  return { inventory, bot, bottle, sword, axe, mace, equips }
}

test('active mending holds one XP stack across batches and blocks weapon restoration', async () => {
  const { inventory, bot, equips } = inventoryFixture()
  const options = {
    force: true,
    keepMendingActive: true,
    minimumRemainingRatio: 1,
    repairGoalDurability: 9999
  }
  assert.equal(await inventory.autoMendArmor(options), true)
  assert.equal(await inventory.autoMendArmor(options), true)
  assert.equal(bot.activations, 2)
  assert.deepEqual(equips, ['experience_bottle'], 'the held XP stack must not be re-equipped every batch')
  assert.equal(inventory.isMending, true)
  assert.equal(bot.heldItem.name, 'experience_bottle')
  assert.equal(inventory.busy, false)
  assert.equal(inventory.handUseLockOwner, null)

  assert.equal(await inventory.equipBestWeapon(), false)
  assert.equal(bot.heldItem.name, 'experience_bottle')
  assert.equal(equips.length, 1)

  // The outer completion path clears the state, then performs the only swap.
  inventory.isMending = false
  assert.equal(await inventory.equipBestWeapon('armor-mend'), true)
  assert.equal(bot.heldItem.name, 'netherite_sword')
  assert.deepEqual(equips, ['experience_bottle', 'netherite_sword'])
})

test('mending waits for delayed heldItem updates before activating XP', async () => {
  const { inventory, bot, bottle } = inventoryFixture()
  inventory.equipHand = async item => {
    await new Promise(resolve => setTimeout(resolve, 40))
    bot.heldItem = item
    return true
  }
  const activatedAt = Date.now()
  assert.equal(await inventory.autoMendArmor({
    force: true,
    keepMendingActive: true,
    minimumRemainingRatio: 1,
    repairGoalDurability: 9999
  }), true)
  assert.ok(Date.now() - activatedAt >= 35)
  assert.equal(bot.heldItem, bottle)
  assert.equal(bot.activations, 1)
  assert.equal(inventory.isMending, true)
})

test('direct weapon equip paths cannot bypass the mending hand lock', async () => {
  const { inventory, bot, bottle, sword, axe, mace } = inventoryFixture()
  // Use the real equipHand/equipBestAxe methods for this guard check.
  inventory.queueWindow = work => work()
  inventory.humanize = null
  inventory.isMending = true
  bot.setQuickBarSlot = () => { throw new Error('weapon hotbar swap was not blocked') }
  assert.equal(await InventoryManager.prototype.equipHand.call(inventory, sword), false)
  assert.equal(await InventoryManager.prototype.equipHand.call(inventory, axe), false)
  assert.equal(await InventoryManager.prototype.equipHand.call(inventory, mace), false)
  assert.equal(await InventoryManager.prototype.equipBestAxe.call(inventory), false)

  bot.setQuickBarSlot = () => { bot.heldItem = bottle }
  assert.equal(await InventoryManager.prototype.equipHand.call(inventory, bottle, 'armor-mend'), true)
  assert.equal(bot.heldItem.name, 'experience_bottle')
})

test('finishMendRetreat clears isMending before its single weapon restoration', async () => {
  const combat = Object.create(CombatController.prototype)
  combat.bot = new EventEmitter()
  combat.bot.deactivateItem = () => {}
  combat.bot.setControlState = () => {}
  combat.config = { mendRetreat: { interruptCooldownMs: 8000 } }
  combat.mendRetreatState = { stopped: false, escapeYaw: 0 }
  combat.pathing = false
  combat.behavior = 'guard'
  const calls = []
  combat.inventory = {
    isMending: true,
    releaseHandUse: owner => calls.push(['release', owner]),
    equipBestWeapon: async owner => {
      assert.equal(combat.inventory.isMending, false)
      calls.push(['weapon', owner])
      return true
    }
  }
  await combat.finishMendRetreat('complete')
  assert.equal(combat.mendRetreatState, null)
  assert.equal(combat.inventory.isMending, false)
  assert.deepEqual(calls, [['release', 'armor-mend'], ['weapon', 'armor-mend']])

  combat.inventory.isMending = true
  combat.target = { isValid: true, position: new Vec3(2, 64, 0) }
  combat.mace = { isComboActive: () => false }
  combat.bot.attack = () => { throw new Error('attack ran during mending') }
  await combat.tryAttack(2, 'crit_combo')
})
