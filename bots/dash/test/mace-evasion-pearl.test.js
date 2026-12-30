const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { Vec3 } = require('vec3')

const CombatController = require('../src/modules/combat')
const UtilityController = require('../src/modules/utility')

function fixture() {
  const bot = new EventEmitter()
  bot.entity = {
    position: new Vec3(0, 64, 0),
    velocity: new Vec3(0, 0, 0),
    onGround: true,
    yaw: 0
  }
  bot.health = 20
  bot.heldItem = { name: 'netherite_sword' }
  bot.activations = 0
  bot.activateItem = () => { bot.activations++ }
  bot.deactivateItem = () => {}
  bot.setControlState = () => {}

  const calls = { equips: 0, routeOptions: null, aims: 0 }
  const combat = Object.create(CombatController.prototype)
  Object.assign(combat, {
    bot,
    config: {
      maceEvasion: { enabled: true, pearlCooldownMs: 0, attemptCooldownMs: 0 },
      escapePearl: { enabled: true, healthThreshold: 8, cooldownMs: 0, throwDelayMs: 0 }
    },
    mace: { isComboActive: () => false },
    mendRetreatState: null,
    standbyMendBusy: false,
    emergencyBusy: false,
    healing: { isEating: false, isRetreating: false },
    utility: {
      busy: false,
      findPearlRoute: (target, options) => {
        calls.routeOptions = options
        return {
          direction: { x: -1, z: 0 },
          distance: 8,
          landing: new Vec3(-8, 64, 0),
          aimPoint: new Vec3(-8, 66, 0),
          emergency: false
        }
      }
    },
    humanize: {
      lookAt: async () => { calls.aims++ }
    },
    inventory: {
      isMending: false,
      findItemByNames: () => ({ name: 'ender_pearl', slot: 39 }),
      reserveHandUse: () => true,
      releaseHandUse: () => {},
      waitForHandIdle: async () => {},
      equipHand: async item => { bot.heldItem = item; return true },
      equipBestWeapon: async () => {
        calls.equips++
        bot.heldItem = { name: 'netherite_sword' }
        return true
      }
    },
    lastEscapePearlAt: 0,
    lastMacePearlAttemptAt: 0,
    lastAttackerName: 'Diver',
    lastBotHurtAt: Date.now(),
    chasePearlTransit: null,
    postPearlGroundedUntil: 0,
    pathing: false,
    stopPathfinder: () => {}
  })
  const target = {
    id: 7,
    username: 'Diver',
    heldItem: { name: 'mace' },
    equipment: [],
    position: new Vec3(2, 68, 0),
    velocity: new Vec3(0, -0.5, 0),
    onGround: false
  }
  return { combat, bot, target, calls }
}

test('Wind Charge/Wind Burst boost starts evasion without spending a pearl', () => {
  const { combat, target } = fixture()
  target.velocity = new Vec3(0, 0.3, 0)
  const threat = combat.maceDiveThreat(target, 4.5)
  assert.equal(threat.phase, 'boost')
  assert.equal(threat.pearlRecommended, false)
})

test('an ordinary Mace jump is not treated as a Wind Burst boost', () => {
  const { combat, target } = fixture()
  combat.lastAttackerName = null
  combat.lastBotHurtAt = 0
  target.velocity = new Vec3(0, 0.2, 0)
  assert.equal(combat.maceDiveThreat(target, 4.5), null)
})

test('Elytra glide with a Mace is a pearl-worthy dive even below the normal velocity threshold', () => {
  const { combat, target } = fixture()
  target.equipment = [{ name: 'mace' }, { name: 'elytra' }]
  target.metadata = { 0: { value: 0x80 } }
  target.velocity = new Vec3(0.2, -0.2, 0)
  const threat = combat.maceDiveThreat(target, 4.5)
  assert.equal(threat.phase, 'elytra')
  assert.equal(threat.pearlRecommended, true)
})

test('position history detects a real remote-player dive when onGround and velocity are stale', () => {
  const { combat, target } = fixture()
  target.onGround = true
  target.velocity = new Vec3(0, 0, 0)
  combat.entityHistory = new Map()
  combat.entityHistory.set(combat.entityKey(target), [
    { at: Date.now() - 300, position: new Vec3(2, 72, 0) },
    { at: Date.now() - 150, position: new Vec3(2, 70.5, 0) },
    { at: Date.now(), position: new Vec3(2, 69, 0) }
  ])
  target.position = new Vec3(2, 69, 0)
  const threat = combat.maceDiveThreat(target, 5.1)
  assert.equal(threat.phase, 'dive')
  assert.equal(threat.pearlRecommended, true)
  assert.equal(combat.maceMotion(target).measured, true)
})

test('defensive dive pearl uses an open away route and recovers the sword on landing', async () => {
  const { combat, bot, target, calls } = fixture()
  const threat = combat.maceDiveThreat(target, 4.5)
  assert.equal(threat.pearlRecommended, true)
  assert.equal(await combat.tryMaceEvasionPearl(target, 4.5, threat), true)
  assert.equal(bot.activations, 1)
  assert.equal(calls.routeOptions.includeForward, false)
  assert.equal(calls.routeOptions.awayOnly, true)
  assert.equal(calls.routeOptions.preferOpen, true)
  assert.equal(calls.routeOptions.allowUp, false)
  assert.equal(calls.equips, 0)
  assert.equal(combat.chasePearlTransit.defensive, true)

  bot.entity.position = new Vec3(-8, 64, 0)
  assert.equal(await combat.updateChasePearlTransit(), true)
  assert.equal(combat.chasePearlTransit, null)
  assert.equal(calls.equips, 1)
  assert.equal(bot.heldItem.name, 'netherite_sword')
  assert.ok(combat.postPearlGroundedUntil > Date.now())
})

test('low-health defensive landing yields to healing instead of forcing the sword', async () => {
  const { combat, bot, target, calls } = fixture()
  const threat = combat.maceDiveThreat(target, 4.5)
  assert.equal(await combat.tryMaceEvasionPearl(target, 4.5, threat), true)
  bot.health = 6
  bot.entity.position = new Vec3(-8, 64, 0)
  assert.equal(await combat.updateChasePearlTransit(), true)
  assert.equal(calls.equips, 0)
})

test('an ordinary airborne combat jump still allows a defensive pearl', async () => {
  const { combat, bot, target } = fixture()
  bot.entity.onGround = false
  const threat = combat.maceDiveThreat(target, 4.5)
  assert.equal(await combat.tryMaceEvasionPearl(target, 4.5, threat), true)
  assert.equal(bot.activations, 1)
  assert.equal(combat.chasePearlTransit.defensive, true)
})

test('mending, existing pearl transit, own Wind Burst and missing pearls block defensive throws', async () => {
  const { combat, bot, target } = fixture()
  const threat = combat.maceDiveThreat(target, 4.5)
  combat.inventory.isMending = true
  assert.equal(await combat.tryMaceEvasionPearl(target, 4.5, threat), false)

  combat.inventory.isMending = false
  combat.chasePearlTransit = { defensive: true }
  assert.equal(await combat.tryMaceEvasionPearl(target, 4.5, threat), false)

  combat.chasePearlTransit = null
  combat.mace.isComboActive = () => true
  assert.equal(await combat.tryMaceEvasionPearl(target, 4.5, threat), false)

  combat.mace.isComboActive = () => false
  combat.inventory.findItemByNames = () => null
  assert.equal(await combat.tryMaceEvasionPearl(target, 4.5, threat), false)
  assert.equal(bot.activations, 0)
})

test('a dive ending during the aim wait cancels the defensive throw', async () => {
  const { combat, bot, target } = fixture()
  const threat = combat.maceDiveThreat(target, 4.5)
  combat.humanize.lookAt = async () => {
    target.onGround = true
    target.velocity = new Vec3(0, 0, 0)
  }
  assert.equal(await combat.tryMaceEvasionPearl(target, 4.5, threat), false)
  assert.equal(bot.activations, 0)
  assert.equal(combat.chasePearlTransit, null)
})

test('airborne defensive routes scan down to real ground for the landing', () => {
  const utility = Object.create(UtilityController.prototype)
  utility.bot = { entity: { position: new Vec3(0, 65.2, 0), yaw: 0 } }
  utility.safeStandAt = position => position.y === 64
  utility.clearPearlTrajectory = () => true
  const route = utility.findPearlRoute({ position: new Vec3(4, 65.2, 0) }, {
    prefer: 'away',
    awayOnly: true,
    includeForward: false,
    allowUp: false,
    maxLandingDrop: 3,
    aimHeight: 2
  })
  assert.ok(route)
  assert.equal(route.landing.y, 64)
  assert.equal(route.aimPoint.y, 66)
})

test('open defensive routes stay away or perpendicular to the attacker', () => {
  const utility = Object.create(UtilityController.prototype)
  utility.bot = { entity: { position: new Vec3(0, 64, 0), yaw: 0 } }
  utility.safeStandAt = () => true
  utility.clearPearlTrajectory = () => true
  utility.pearlRouteOpenness = landing => landing.x < 0 ? 24 : 2
  const route = utility.findPearlRoute({ position: new Vec3(4, 64, 0) }, {
    prefer: 'away',
    preferOpen: true,
    awayOnly: true,
    includeForward: false,
    allowUp: false
  })
  assert.ok(route)
  assert.ok(route.direction.x <= 0)
  assert.equal(route.openness, 24)
})
