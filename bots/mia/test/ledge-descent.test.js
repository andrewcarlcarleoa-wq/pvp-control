const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { Vec3 } = require('vec3')

const CombatController = require('../src/modules/combat')
const UtilityController = require('../src/modules/utility')

function blockKey(position) {
  return `${Math.floor(position.x)},${Math.floor(position.y)},${Math.floor(position.z)}`
}

function makeWorld({ lava = false, water = [], wall = null } = {}) {
  const solid = new Set()
  // High platform the bot stands on.
  for (let x = -3; x <= 1; x++) {
    for (let z = -3; z <= 3; z++) solid.add(blockKey(new Vec3(x, 63, z)))
  }
  // Floor twenty-four blocks below the lip.
  for (let x = 2; x <= 14; x++) {
    for (let z = -3; z <= 3; z++) solid.add(blockKey(new Vec3(x, 39, z)))
  }
  if (wall) solid.add(blockKey(wall))
  const liquids = new Set(water.map(blockKey))
  const lavaBlocks = new Set()
  if (lava) {
    for (let x = 2; x <= 14; x++) {
      for (let z = -3; z <= 3; z++) lavaBlocks.add(blockKey(new Vec3(x, 41, z)))
    }
  }
  const blocks = new Map()
  return position => {
    const key = blockKey(position)
    if (!blocks.has(key)) {
      const name = liquids.has(key) ? 'water' : lavaBlocks.has(key) ? 'lava' : solid.has(key) ? 'stone' : 'air'
      blocks.set(key, {
        name,
        type: name === 'air' ? 0 : 1,
        boundingBox: name === 'stone' ? 'block' : 'empty',
        position: position.floored()
      })
    }
    return blocks.get(key)
  }
}

function makeUtility(world) {
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(0.5, 64, 0.5), onGround: true, yaw: 0 }
  bot.blockAt = world
  const inventory = {
    findItemByNames: () => ({ name: 'water_bucket', slot: 38 }),
    equipHand: async () => true
  }
  const utility = new UtilityController(bot, {
    waterBucket: { enabled: true, names: ['water_bucket'], emptyBucketNames: ['bucket'] },
    placementReach: 4.5
  }, inventory)
  return { bot, utility, inventory }
}

test('ledge plan finds the lip, edge, landing and drop toward a target below', () => {
  const { utility } = makeUtility(makeWorld())
  const plan = utility.planLedgeDescent(new Vec3(8, 40, 0.5))
  assert.ok(plan)
  assert.equal(plan.edge.x, 2)
  assert.equal(plan.edge.y, 64)
  assert.equal(plan.lip.x, 1)
  assert.equal(plan.pour.x, 1)
  assert.equal(plan.landing.x, 2)
  assert.equal(plan.landing.y, 40)
  assert.equal(plan.drop, 24)
  assert.equal(plan.water, false)
})

test('ledge plan refuses a wall in the straight-line approach', () => {
  const { utility } = makeUtility(makeWorld({ wall: new Vec3(1, 64, 0) }))
  assert.equal(utility.planLedgeDescent(new Vec3(8, 40, 0.5)), null)
})

test('ledge plan refuses a lava landing', () => {
  const { utility } = makeUtility(makeWorld({ lava: true }))
  assert.equal(utility.planLedgeDescent(new Vec3(8, 40, 0.5)), null)
})

test('ledge plan accepts an existing water landing', () => {
  const { utility } = makeUtility(makeWorld({ water: [new Vec3(2, 40, 0)] }))
  const plan = utility.planLedgeDescent(new Vec3(8, 40, 0.5))
  assert.ok(plan)
  assert.equal(plan.water, true)
})

function makeCombat({ pearl = true, plan = null, pearlResult = true } = {}) {
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(0.5, 64, 0.5), onGround: true, yaw: 0 }
  bot.controls = {}
  bot.setControlState = (name, value) => { bot.controls[name] = value }
  bot.lookAt = async () => {}
  bot.blockAt = () => ({ name: 'air', boundingBox: 'empty' })

  const combat = Object.create(CombatController.prototype)
  combat.bot = bot
  combat.config = { ledgeDescent: {} }
  combat.attackBusy = false
  combat.emergencyBusy = false
  combat.mendRetreatState = null
  combat.knockbackUntil = 0
  combat.lastDescentAt = 0
  combat.lastDescentWarningAt = 0
  combat.descentState = null
  combat.pathing = false
  combat.lastSkip = null
  combat.inventory = {
    busy: false,
    findItemByNames: () => pearl ? { name: 'ender_pearl', slot: 40 } : null,
    equipBestWeapon: async () => true
  }
  combat.utility = {
    busy: false,
    isInLava: () => false,
    isInFireBlock: () => false,
    isStandingInWater: () => false,
    planLedgeDescent: () => plan,
    safeStandAt: () => true
  }
  const pearlCalls = []
  combat.tryChasePearl = async (target, distance, options) => {
    pearlCalls.push({ target, distance, options })
    return pearlResult
  }
  combat.stopPathfinder = function () { this.pathing = false }
  return { combat, bot, pearlCalls }
}

const targetBelow = { id: 7, username: 'below', position: new Vec3(8, 40, 0.5) }
const highPlan = {
  lip: new Vec3(1, 64, 0),
  pour: new Vec3(1, 64, 0),
  edge: new Vec3(2, 64, 0),
  landing: new Vec3(2, 40, 0),
  drop: 24,
  water: false,
  direction: { x: 1, z: 0 }
}

test('below-target chase approaches the lip then throws a steep pearl', async () => {
  const { combat, bot, pearlCalls } = makeCombat({ plan: highPlan })
  assert.equal(await combat.tryLedgeDescent(targetBelow, 25), true)
  assert.ok(combat.descentState)
  assert.equal(combat.descentState.shortDrop, false)
  assert.equal(pearlCalls.length, 0)
  assert.equal(bot.controls.forward, true)

  // At the lip the approach stops and a steep pearl is thrown instead.
  bot.entity.position = new Vec3(1.5, 64, 0.5)
  assert.equal(await combat.advanceLedgeDescent(targetBelow), true)
  assert.equal(pearlCalls.length, 1)
  assert.equal(pearlCalls[0].options.steep, true)
  assert.equal(pearlCalls[0].options.reason, 'ledge-descent')
  assert.ok(pearlCalls[0].options.landingGoal)
  assert.equal(combat.descentState, null)
  assert.equal(bot.controls.forward, false)
})

test('a high drop without an ender pearl is refused', async () => {
  const { combat } = makeCombat({ pearl: false, plan: highPlan })
  assert.equal(await combat.tryLedgeDescent(targetBelow, 25), false)
  assert.equal(combat.descentState, null)
})

test('a short drop walks off without spending a pearl', async () => {
  const shortPlan = { ...highPlan, landing: new Vec3(2, 61, 0), drop: 3 }
  const { combat, bot, pearlCalls } = makeCombat({ pearl: false, plan: shortPlan })
  combat.config.ledgeDescent.minDrop = 2
  assert.equal(await combat.tryLedgeDescent(targetBelow, 25), true)
  assert.equal(combat.descentState.shortDrop, true)
  assert.equal(pearlCalls.length, 0)
  assert.equal(bot.controls.forward, true)

  bot.entity.position = new Vec3(2.5, 60, 0.5)
  assert.equal(await combat.advanceLedgeDescent(targetBelow), false)
  assert.equal(combat.descentState, null)
  assert.equal(bot.controls.forward, false)
})

test('an unthrowable ledge pearl aborts instead of jumping', async () => {
  const { combat, bot, pearlCalls } = makeCombat({ plan: highPlan, pearlResult: false })
  await combat.tryLedgeDescent(targetBelow, 25)
  bot.entity.position = new Vec3(1.5, 64, 0.5)
  combat.descentState.startedAt = Date.now() - 3000
  assert.equal(await combat.advanceLedgeDescent(targetBelow), false)
  assert.equal(pearlCalls.length, 1)
  assert.equal(combat.descentState, null)
})

test('no plan leaves the normal ledge guard in control', async () => {
  const { combat } = makeCombat({ plan: null })
  assert.equal(await combat.tryLedgeDescent(targetBelow, 25), false)
  assert.equal(combat.descentState, null)
})
