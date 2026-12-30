'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')

const { OpponentModel } = require('../dist/opponent-model')
const { AdaptiveTacticsEngine } = require('../dist/adaptive-tactics')
const { getPlaystyle } = require('../dist/playstyles')

function summary(overrides = {}) {
  return {
    key: 'opponent',
    samples: 12,
    durationMs: 2400,
    confidence: 0.85,
    pattern: 'unknown',
    comboPattern: 'unknown',
    range: 2.5,
    closingSpeed: 0,
    velocity: { x: 0, y: 0, z: 0 },
    lateralSign: 0,
    airborne: false,
    health: 18,
    heldItem: 'netherite_sword',
    attacksRecent: 0,
    critShare: 0,
    lastAttackAt: 0,
    lastCritAt: 0,
    lastShieldAt: 0,
    lastHealAt: 0,
    lastMendAt: 0,
    lastPearlAt: 0,
    lastWindChargeAt: 0,
    lastBowAt: 0,
    ...overrides
  }
}

function input(at, style, opponent, self = {}) {
  return {
    at,
    style,
    opponent,
    self: {
      health: 18,
      armorRatio: 0.9,
      distance: 2.5,
      alliesNearby: 0,
      enemiesNearby: 1,
      onGround: true,
      ...self
    }
  }
}

test('opponent model detects lateral strafing and tracks confidence', () => {
  const model = new OpponentModel('strafe')
  for (let index = 0; index < 16; index += 1) {
    model.observe({
      at: index * 100,
      position: { x: index % 2 ? 1.7 : 2.3, y: 61, z: index % 4 < 2 ? 0.2 : -0.2 },
      observerPosition: { x: 0, y: 61, z: 0 },
      onGround: true,
      health: 18
    })
  }
  const result = model.summary(1600)
  assert.equal(result.pattern, 'strafe')
  assert.notEqual(result.lateralSign, 0)
  assert.ok(result.confidence > 0.5)
})

test('opponent model detects jump-strafe and recent combos', () => {
  const model = new OpponentModel('jump-strafe')
  for (let index = 0; index < 16; index += 1) {
    model.observe({
      at: index * 100,
      position: { x: index % 2 ? 1.7 : 2.3, y: 61 + (index % 3) * 0.3, z: index % 4 < 2 ? 0.2 : -0.2 },
      observerPosition: { x: 0, y: 61, z: 0 },
      onGround: index % 3 === 0,
      health: 18
    })
    if (index % 3 === 0) model.recordAction(index % 2 ? 'crit' : 'attack', index * 100)
  }
  const result = model.summary(1600)
  assert.equal(result.pattern, 'jump-strafe')
  assert.ok(result.attacksRecent >= 3)
  assert.equal(result.comboPattern, 'combo')
  assert.ok(result.critShare > 0)
})

test('healing and mending trigger a punish window', () => {
  const engine = new AdaptiveTacticsEngine()
  const style = getPlaystyle('berserker-precise')
  const decision = engine.evaluate(input(5000, style, summary({ lastHealAt: 4500 })))
  assert.equal(decision.mode, 'punish')
  assert.equal(decision.reason, 'opponent healing')
  assert.ok(decision.aggression >= style.aggression)
  assert.ok(decision.spacingOffset < style.spacingBias)
})

test('a raised shield selects an axe counter', () => {
  const engine = new AdaptiveTacticsEngine()
  const decision = engine.evaluate(input(5000, getPlaystyle('counter-patient'), summary({ lastShieldAt: 4700 })))
  assert.equal(decision.mode, 'counter')
  assert.equal(decision.preferAxe, true)
  assert.equal(decision.reason, 'shield raised')
})

test('low resources disengage instead of blindly trading', () => {
  const engine = new AdaptiveTacticsEngine()
  const decision = engine.evaluate(input(5000, getPlaystyle('berserker-relentless'), summary(), {
    health: 4,
    enemiesNearby: 3
  }))
  assert.equal(decision.mode, 'kite')
  assert.ok(decision.aggression < 1)
  assert.ok(decision.spacingOffset > 0)
})

test('non-emergency modes dwell instead of oscillating every evaluation', () => {
  const engine = new AdaptiveTacticsEngine()
  const style = getPlaystyle('berserker-precise')
  const first = engine.evaluate(input(1000, style, summary()))
  assert.equal(first.mode, 'pressure')
  const held = engine.evaluate(input(1100, style, summary({ pattern: 'strafe', lateralSign: 1 })))
  assert.equal(held.mode, 'pressure')
  assert.equal(held.reason, 'hold pressure')
  const changed = engine.evaluate(input(2500, style, summary({ pattern: 'strafe', lateralSign: 1 })))
  assert.equal(changed.mode, 'intercept')
  assert.equal(changed.strafeSide, 'left')
})

test('jump-strafe produces counter prediction and a lead increase', () => {
  const style = getPlaystyle('counter-patient')
  const engine = new AdaptiveTacticsEngine()
  const decision = engine.evaluate(input(5000, style, summary({ pattern: 'jump-strafe' })))
  assert.equal(decision.mode, 'counter')
  assert.equal(decision.comboPreference, 2)
  assert.ok(decision.predictionLeadSeconds > style.predictionLeadSeconds)
})

test('aerial Wind Charge setups force evasive orbiting', () => {
  const engine = new AdaptiveTacticsEngine()
  const decision = engine.evaluate(input(5000, getPlaystyle('mace-diver-swift'), summary({
    airborne: true,
    heldItem: 'wind_charge'
  })))
  assert.equal(decision.mode, 'orbit')
  assert.equal(decision.comboPreference, 0)
  assert.equal(decision.reason, 'aerial Mace setup')
})
