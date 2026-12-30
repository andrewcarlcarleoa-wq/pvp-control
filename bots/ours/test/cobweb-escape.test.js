const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { Vec3 } = require('vec3')

const CombatController = require('../src/modules/combat')
const UtilityController = require('../src/modules/utility')

function makeWorld() {
  const solid = new Set()
  for (let x = -12; x <= 12; x++) {
    for (let z = -12; z <= 12; z++) solid.add(`${x},60,${z}`)
  }
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(0, 61, 0), yaw: 0 }
  bot.blockAt = position => {
    const key = `${position.x},${position.y},${position.z}`
    return solid.has(key)
      ? { name: 'stone', boundingBox: 'block' }
      : { name: 'air', boundingBox: 'empty' }
  }
  const utility = new UtilityController(bot, {}, {})
  return { bot, utility, solid }
}

test('obstacle pearl chooses a clear side route instead of a wall', () => {
  const { utility, solid } = makeWorld()
  solid.add('1,61,0')
  solid.add('1,62,0')
  const target = { position: new Vec3(9, 61, 0) }
  const route = utility.findPearlRoute(target, { prefer: 'chase', allowUp: false })
  assert.ok(route)
  assert.equal(route.emergency, false)
  assert.ok(route.landing)
  assert.ok(Math.abs(route.direction.x) < 1)
})

test('a cobweb with no horizontal landing falls back to a straight-up pearl', () => {
  const { utility, solid } = makeWorld()
  solid.clear()
  solid.add('0,60,0')
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
    solid.add(`${x},61,${z}`)
    solid.add(`${x},62,${z}`)
  }
  const route = utility.findPearlRoute(null, {})
  assert.equal(route.emergency, true)
  assert.equal(route.landing, null)
  assert.equal(route.aimPoint.y, 67)
})

function cobwebCombat(overrides = {}) {
  const actions = []
  const combat = Object.create(CombatController.prototype)
  Object.assign(combat, {
    bot: new EventEmitter(),
    config: { cobwebEscapePearl: { stuckMs: 0, attemptCooldownMs: 0, blockedEscapeMs: 1000 } },
    target: null,
    cobwebSince: 0,
    cobwebBlockedSince: 0,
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
    tryEscapePearl: async () => { actions.push('pearl'); return true }
  }, overrides)
  return { combat, actions }
}

test('cobweb escape fires immediately and resets after leaving the web', async () => {
  const { combat, actions } = cobwebCombat()
  assert.equal(await combat.tryCobwebEscapePearl(), true)
  assert.deepEqual(actions, ['pearl'])
  assert.equal(combat.cobwebSince, 0)
  assert.ok(combat.lastCobwebEscapeAt > 0)

  combat.utility.isInCobweb = () => false
  combat.cobwebSince = Date.now()
  assert.equal(await combat.tryCobwebEscapePearl(), false)
  assert.equal(combat.cobwebSince, 0)
})

test('a stale hand lock is released so cobweb escape can proceed', async () => {
  let aborted = 0
  const { combat, actions } = cobwebCombat({
    healing: {
      isEating: true,
      abortEating: () => { aborted++; combat.healing.isEating = false }
    },
    inventory: {
      busy: false,
      handUseLockOwner: 'healing',
      releaseHandUse: () => { combat.inventory.handUseLockOwner = null }
    }
  })
  assert.equal(await combat.tryCobwebEscapePearl(), true)
  assert.deepEqual(actions, [])
  combat.cobwebBlockedSince = Date.now() - 1100
  assert.equal(await combat.tryCobwebEscapePearl(), true)
  assert.equal(aborted, 1)
  assert.deepEqual(actions, ['pearl'])
})

test('forward cobweb avoidance does not suppress current-web escape', () => {
  const combat = Object.create(CombatController.prototype)
  combat.config = { cobwebAvoidance: { enabled: true } }
  combat.utility = { isInCobweb: () => true }
  assert.equal(combat.avoidCobwebAhead(), false)
})

test('grounded long-range obstacle chase uses the safe route aim point', async () => {
  const combat = Object.create(CombatController.prototype)
  const aimPoints = []
  const pearl = { name: 'ender_pearl', slot: 36 }
  Object.assign(combat, {
    bot: new EventEmitter(),
    config: { chasePearl: { cooldownMs: 0, leadSeconds: 0.35 } },
    emergencyBusy: false,
    healing: { isEating: false },
    entityHistory: new Map(),
    lastChasePearlAt: 0,
    inventory: {
      findItemByNames: () => pearl,
      reserveHandUse: () => true,
      releaseHandUse: () => {},
      waitForHandIdle: async () => {},
      equipHand: async () => true,
      equipBestWeapon: async () => true
    },
    utility: {
      solidBlockAhead: () => true,
      findPearlRoute: () => ({ aimPoint: new Vec3(4, 64, 2) })
    },
    humanize: { lookAt: async point => { aimPoints.push(point) } },
    stopPathfinder: () => {}
  })
  combat.bot.health = 20
  combat.bot.entity = { position: new Vec3(0, 64, 0), onGround: true }
  combat.bot.heldItem = { name: 'netherite_sword' }
  combat.bot.activateItem = () => {}
  combat.bot.deactivateItem = () => {}
  const target = { position: new Vec3(14, 61, 0), velocity: new Vec3(0, 0, 0), username: 'Target' }
  assert.equal(await combat.tryChasePearl(target, 14, { reason: 'obstacle' }), true)
  const expected = combat.chasePearlTrajectory(target, 14, { landingGoal: new Vec3(4, 64, 2) }).aimPoint
  assert.deepEqual(aimPoints, [expected])
})
