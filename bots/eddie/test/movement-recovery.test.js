const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { Vec3 } = require('vec3')

const CombatController = require('../src/modules/combat')
const UtilityController = require('../src/modules/utility')

function obstacleCombat() {
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(0, 64, 0), onGround: true }
  bot.controls = {}
  bot.setControlState = (name, value) => { bot.controls[name] = value }
  const combat = Object.create(CombatController.prototype)
  Object.assign(combat, {
    bot,
    config: { pathfindDistance: 7, obstaclePearl: { pathfindMs: 450, stuckMs: 1100, cooldownMs: 12000 } },
    healing: { isEating: false },
    utility: { busy: false },
    inventory: { busy: false, handUseLockOwner: null },
    emergencyBusy: false,
    pathing: false,
    forcedTargetMode: 'attack',
    obstacleSince: 0,
    obstacleLastPosition: null,
    obstacleLastDistance: null,
    obstacleLastProgressAt: 0,
    obstacleTargetId: null,
    lastObstacleJumpAt: 0,
    lastObstaclePearlAt: 0,
    pathCalls: [],
    pearlCalls: []
  })
  combat.pathToTarget = function (force = false) {
    this.pathCalls.push(force)
    this.pathing = true
  }
  combat.tryChasePearl = async (...args) => {
    combat.pearlCalls.push(args)
    return true
  }
  return combat
}

test('distant obstacles use pathfinder instead of disabling it', async () => {
  const combat = obstacleCombat()
  const target = { id: 1, position: new Vec3(12, 64, 0) }

  assert.equal(await combat.recoverFromObstacle(target, 12, true), true)
  assert.deepEqual(combat.pathCalls, [true])
  assert.equal(combat.pearlCalls.length, 0)
})

test('a close one-block obstacle gets an immediate jump before pathfinding or pearls', async () => {
  const combat = obstacleCombat()
  const target = { id: 1, position: new Vec3(4, 64, 0) }

  assert.equal(await combat.recoverFromObstacle(target, 4, true), false)
  assert.equal(combat.bot.controls.jump, true)
  assert.equal(combat.pathCalls.length, 0)
  assert.equal(combat.pearlCalls.length, 0)
})

test('a stalled close obstacle escalates to one persistent recovery goal', async () => {
  const combat = obstacleCombat()
  const target = { id: 1, position: new Vec3(4, 64, 0) }
  combat.obstacleTargetId = 1
  combat.obstacleLastPosition = combat.bot.entity.position.clone()
  combat.obstacleLastDistance = 4
  combat.obstacleLastProgressAt = Date.now() - 500
  combat.lastObstacleJumpAt = Date.now()

  assert.equal(await combat.recoverFromObstacle(target, 4, true), true)
  assert.deepEqual(combat.pathCalls, [true])
  assert.ok(combat.obstacleSince > 0)
  assert.equal(combat.pearlCalls.length, 0)

  assert.equal(await combat.recoverFromObstacle(target, 4, true), true)
  assert.deepEqual(combat.pathCalls, [true, false])
})

test('close obstacle recovery uses pathfinding without spending a chase pearl', async () => {
  const combat = obstacleCombat()
  const target = { id: 1, position: new Vec3(4, 64, 0) }
  combat.obstacleTargetId = 1
  combat.obstacleLastPosition = combat.bot.entity.position.clone()
  combat.obstacleLastDistance = 4
  combat.obstacleLastProgressAt = Date.now() - 1200
  combat.obstacleSince = Date.now() - 700
  combat.pathing = true
  combat.lastObstacleJumpAt = Date.now()

  assert.equal(await combat.recoverFromObstacle(target, 4, true), true)
  assert.equal(combat.pearlCalls.length, 0)
})

test('horizontal progress resets obstacle stall recovery', async () => {
  const combat = obstacleCombat()
  const target = { id: 1, position: new Vec3(4, 64, 0) }
  combat.bot.entity.position = new Vec3(0.2, 64, 0)
  combat.obstacleTargetId = 1
  combat.obstacleLastPosition = new Vec3(0, 64, 0)
  combat.obstacleLastDistance = 4.2
  combat.obstacleLastProgressAt = Date.now() - 1200
  combat.obstacleSince = Date.now() - 700
  combat.pathing = true
  combat.lastObstacleJumpAt = Date.now()

  assert.equal(await combat.recoverFromObstacle(target, 4, true), false)
  assert.equal(combat.obstacleSince, 0)
  assert.equal(combat.pearlCalls.length, 0)
  assert.ok(Date.now() - combat.obstacleLastProgressAt < 100)
})

function placementSetup() {
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(0, 64, 0) }
  bot.placements = 0
  bot._genericPlace = async () => { bot.placements += 1 }
  bot.blockAt = position => {
    if (position.x === 2 && position.y === 63 && position.z === 0) {
      return { name: 'stone', type: 1, boundingBox: 'block', position: position.clone() }
    }
    return { name: 'air', type: 0, boundingBox: 'empty', position: position.clone() }
  }
  const item = { name: 'cobweb' }
  const inventory = {
    findItemByNames: () => item,
    equipHand: async () => true
  }
  const utility = new UtilityController(bot, { placementReach: 4.5 }, inventory)
  return { bot, utility, inventory }
}

test('placement is rejected if equipping moves the bot into its destination', async () => {
  const { bot, utility, inventory } = placementSetup()
  inventory.equipHand = async () => {
    bot.entity.position = new Vec3(2, 64, 0)
    return true
  }

  assert.equal(await utility.placeItemAt(['cobweb'], new Vec3(2, 64, 0)), false)
  assert.equal(bot.placements, 0)
  assert.equal(utility.busy, false)
})

test('known placement rejection returns false in the compatibility fallback', async () => {
  const { bot, utility } = placementSetup()
  delete bot._genericPlace
  bot.placeBlock = async () => { throw new Error('rejected') }
  const reference = { position: new Vec3(1, 64, 0) }

  assert.equal(await utility.requestBlockPlacement(reference, new Vec3(1, 0, 0)), false)
})

test('self-web escape keeps pearl first, then water, then cobweb breaking', async () => {
  const combat = Object.create(CombatController.prototype)
  const actions = []
  Object.assign(combat, {
    bot: new EventEmitter(),
    config: { cobwebEscapePearl: { stuckMs: 0, attemptCooldownMs: 0 } },
    target: null,
    cobwebSince: 0,
    lastCobwebPearlAttemptAt: 0,
    lastChasePearlAt: 0,
    cobwebEscapeBusy: false,
    emergencyBusy: false,
    healing: { isEating: false },
    inventory: { busy: false, handUseLockOwner: null },
    utility: {
      busy: false,
      isInCobweb: () => true,
      tryWaterBucket: async () => { actions.push('water') },
      tryClearCobweb: async () => { actions.push('dig') }
    },
    stopPathfinder: () => {},
    clearMovement: () => {},
    tryEscapePearl: async () => { actions.push('pearl'); return false }
  })

  assert.equal(await combat.tryCobwebEscapePearl(), true)
  assert.deepEqual(actions, ['pearl', 'water', 'dig'])
  assert.equal(combat.cobwebEscapeBusy, false)
})
