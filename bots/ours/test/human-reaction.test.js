const assert = require('node:assert/strict')
const test = require('node:test')
const { Vec3 } = require('vec3')

const HumanizeController = require('../src/modules/humanize')
const PlaystyleController = require('../src/modules/playstyle')
const CombatController = require('../src/modules/combat')

test('event reactions use a delayed lifecycle and reset after consumption', () => {
  const humanize = new HumanizeController({ username: 'ReactionBot' }, {
    enabled: true,
    reactionMinMs: 150,
    reactionMaxMs: 300
  })
  assert.equal(humanize.reactionReady('shield', true), false)
  const pending = humanize.reactionPending.get('shield')
  assert.ok(pending.readyAt - pending.observedAt >= 130)
  assert.ok(pending.readyAt - pending.observedAt <= 340)
  pending.readyAt = Date.now() - 1
  assert.equal(humanize.reactionReady('shield', true), true)
  humanize.consumeReaction('shield')
  assert.equal(humanize.reactionReady('shield', true), false)
  assert.equal(humanize.reactionReady('shield', false), false)
  assert.equal(humanize.reactionPending.has('shield'), false)
  humanize.config.enabled = false
  assert.equal(humanize.reactionReady('inactive-event', false), false)
  assert.equal(humanize.reactionReady('active-event', true), true)
})

test('input and click delays are variable and remain inside human-scale bounds', () => {
  const humanize = new HumanizeController({ username: 'CadenceBot' }, {
    enabled: true,
    actionMinMs: 50,
    actionMaxMs: 140,
    clickMinMs: 45,
    clickMaxMs: 110,
    criticalActionMinMs: 50,
    criticalActionMaxMs: 100
  })
  const actions = Array.from({ length: 40 }, () => humanize.actionDelayMs())
  const clicks = Array.from({ length: 40 }, () => humanize.clickDelayMs())
  assert.ok(actions.every(delay => delay >= 40 && delay <= 160))
  assert.ok(clicks.every(delay => delay >= 35 && delay <= 125))
  assert.ok(new Set(actions).size > 4)
  assert.ok(new Set(clicks).size > 4)
  assert.ok(humanize.actionDelayMs('totem') <= 115)
})

test('camera look interpolates yaw and pitch instead of snapping', async () => {
  const calls = []
  const bot = {
    username: 'SmoothAim',
    entity: { position: new Vec3(0, 64, 0), eyeHeight: 1.62, yaw: 0, pitch: 0 },
    look: async (yaw, pitch) => {
      calls.push({ yaw, pitch })
      bot.entity.yaw = yaw
      bot.entity.pitch = pitch
    }
  }
  const humanize = new HumanizeController(bot, {
    enabled: true,
    yawTurnDegreesPerSecond: 180,
    pitchTurnDegreesPerSecond: 180,
    turnAccelerationDegreesPerSecond2: 500,
    turnResponsiveness: 12
  })
  await humanize.look(Math.PI / 2, -Math.PI / 4, true, { action: 'test' })
  assert.equal(calls.length, 1)
  assert.ok(Math.abs(bot.entity.yaw) > 0)
  assert.ok(Math.abs(bot.entity.yaw) < Math.PI / 2)
  assert.ok(bot.entity.pitch < 0)
  assert.ok(Math.abs(bot.entity.pitch) < Math.PI / 4)
  const firstYaw = bot.entity.yaw
  await humanize.look(Math.PI / 2, -Math.PI / 4, true, { action: 'test' })
  assert.ok(Math.abs(bot.entity.yaw) > Math.abs(firstYaw))
})

test('playstyle identity is stable and fight assessment changes aggression', () => {
  const first = new PlaystyleController({ username: 'StyleA' }, { styleKey: 'duelist-anchor' })
  const same = new PlaystyleController({ username: 'StyleA' }, { styleKey: 'duelist-anchor' })
  const other = new PlaystyleController({ username: 'StyleB' }, { styleKey: 'berserker-precise' })
  assert.equal(first.baseAggression, same.baseAggression)
  assert.equal(first.preferredStrafeSide, same.preferredStrafeSide)
  assert.ok(first.baseAggression !== other.baseAggression || first.preferredStrafeSide !== other.preferredStrafeSide ||
    first.spacingBias !== other.spacingBias)

  const initial = first.aggression
  for (let index = 0; index < 30; index++) first.update({ health: 5, targetHealth: 20, armorRatio: 0.2 })
  assert.ok(first.aggression < initial)
  assert.equal(first.selectMode('crit_combo', { distance: 2, health: 5 }), 'strafe_combo')
  const interval = first.nextStrafeInterval(400)
  assert.ok(interval >= 250 && interval <= 750)
})

test('configured playstyle is stable across usernames and isolated per instance', () => {
  const profile = {
    identity: 'ours',
    baseAggression: 1.06,
    spacingBias: -0.05,
    preferredStrafeSide: 'right',
    comboPreference: 1
  }
  const first = new PlaystyleController({ username: 'RandomName1' }, profile)
  const second = new PlaystyleController({ username: 'RandomName2' }, profile)
  assert.equal(first.identity, 'ours')
  assert.equal(second.identity, 'ours')
  assert.equal(first.baseAggression, 1.06)
  assert.equal(second.baseAggression, 1.06)
  assert.equal(first.spacingBias, -0.05)
  assert.equal(second.preferredStrafeSide, 'right')
  assert.equal(first.comboPreference, second.comboPreference)

  for (let index = 0; index < 20; index++) first.update({ health: 5, targetHealth: 20, armorRatio: 0.2 })
  assert.ok(first.aggression < second.aggression)
  assert.equal(second.baseAggression, 1.06)
  assert.equal(first.status().identity, 'ours')
  const timingA = new HumanizeController({ username: 'RandomName1' }, { reactionScale: 1.08 })
  const timingB = new HumanizeController({ username: 'RandomName2' }, { reactionScale: 1.08 })
  assert.equal(timingA.reactionScale, 1.08)
  assert.equal(timingB.reactionScale, 1.08)
})

test('main-hand potion or food use is not treated as an offhand shield raise', () => {
  const combat = Object.create(CombatController.prototype)
  const drinking = {
    equipment: { offhand: { name: 'shield' } },
    heldItem: { name: 'splash_potion' },
    usingHeldItem: true,
    metadata: {}
  }
  assert.equal(combat.isShieldRaised(drinking), false)
  drinking.heldItem = { name: 'shield' }
  assert.equal(combat.isShieldRaised(drinking), true)
  drinking.metadata = { 8: 0 }
  assert.equal(combat.isShieldRaised(drinking), false)
})
