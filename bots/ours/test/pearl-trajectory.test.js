const assert = require('node:assert/strict')
const test = require('node:test')
const { Vec3 } = require('vec3')

const CombatController = require('../src/modules/combat')

function fixture() {
  const combat = Object.create(CombatController.prototype)
  combat.bot = {
    entity: {
      position: new Vec3(0, 64, 0),
      eyeHeight: 1.62,
      onGround: true
    }
  }
  combat.config = {
    chasePearl: {
      enabled: true,
      minDistance: 6,
      midDistance: 12,
      longDistance: 24,
      maxDistance: 48,
      projectileSpeed: 1.5,
      projectileGravity: 0.03,
      projectileDrag: 0.99,
      shortArcDegrees: 4,
      midArcDegrees: 18,
      longArcDegrees: 38
    }
  }
  combat.entityHistory = new Map()
  combat.predictedVelocity = () => new Vec3(0, 0, 0)
  return combat
}

test('chase tiers cover 6, 12 and 24+ blocks with a hard sub-6 rejection', () => {
  const combat = fixture()
  const target = { position: new Vec3(6, 64, 0) }
  const options = {}
  assert.equal(combat.chasePearlReasonValid(target, 5.99, options, combat.config.chasePearl), false)
  assert.equal(combat.chasePearlReasonValid(target, 6, options, combat.config.chasePearl), true)
  assert.equal(combat.chasePearlReasonValid(target, 24, options, combat.config.chasePearl), true)
  assert.equal(combat.chasePearlReasonValid(target, 48, options, combat.config.chasePearl), true)
  assert.equal(combat.chasePearlReasonValid(target, 48.01, options, combat.config.chasePearl), false)
  assert.equal(combat.chasePearlTier(6).key, 'short')
  assert.equal(combat.chasePearlTier(11.99).key, 'short')
  assert.equal(combat.chasePearlTier(12).key, 'mid')
  assert.equal(combat.chasePearlTier(23.99).key, 'mid')
  assert.equal(combat.chasePearlTier(24).key, 'long')
})

test('short, mid and long trajectories produce increasingly aggressive arcs', () => {
  const combat = fixture()
  const short = combat.chasePearlTrajectory({ position: new Vec3(6, 64, 0), velocity: new Vec3(0, 0, 0) }, 6)
  const mid = combat.chasePearlTrajectory({ position: new Vec3(12, 64, 0), velocity: new Vec3(0, 0, 0) }, 12)
  const long = combat.chasePearlTrajectory({ position: new Vec3(24, 64, 0), velocity: new Vec3(0, 0, 0) }, 24)
  assert.ok(short && mid && long)
  assert.ok(short.pitchDegrees < mid.pitchDegrees)
  assert.ok(mid.pitchDegrees < long.pitchDegrees)
  assert.ok(short.flightTicks < mid.flightTicks)
  assert.ok(mid.flightTicks < long.flightTicks)
  assert.ok(short.rangeError <= short.tier.rangeTolerance)
  assert.ok(mid.rangeError <= mid.tier.rangeTolerance)
  assert.ok(long.rangeError <= long.tier.rangeTolerance)
})

test('short-gap prediction backs off the landing to reduce melee overshoot', () => {
  const combat = fixture()
  const target = { position: new Vec3(6, 64, 0), velocity: new Vec3(0, 0, 0) }
  const trajectory = combat.chasePearlTrajectory(target, 6)
  assert.ok(trajectory)
  const horizontalBackoff = Math.hypot(
    trajectory.landingGoal.x - target.position.x,
    trajectory.landingGoal.z - target.position.z
  )
  assert.ok(Math.abs(horizontalBackoff - 1.5) < 0.001)
  assert.equal(trajectory.tier.key, 'short')
})

test('pearl cutoffs use predicted landing distance rather than current melee distance', () => {
  const combat = fixture()
  const target = { position: new Vec3(2, 64, 0), velocity: new Vec3(0, 0, 0) }
  const aimPoint = new Vec3(12, 64, 0)
  assert.equal(combat.chasePearlReasonValid(target, 2, {}, combat.config.chasePearl), false)
  const options = { reason: 'escape-cutoff', opponentPearl: true, aimPoint }
  assert.equal(combat.chasePearlReasonValid(target, 2, options, combat.config.chasePearl), true)
  const trajectory = combat.chasePearlTrajectory(target, 2, options)
  assert.equal(trajectory.tier.key, 'mid')
  assert.equal(trajectory.landingGoal, aimPoint)
})
