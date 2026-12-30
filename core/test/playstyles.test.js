'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')

const {
  DEFAULT_FLEET_STYLE_KEYS,
  PLAYSTYLE_COUNT,
  PLAYSTYLES,
  assertUniqueFleetStyles,
  getPlaystyle,
  humanizeConfigForStyle,
  nearestPlaystyle,
  playstyleSignature,
  resolvePlaystyle,
  validatePlaystyleRegistry
} = require('../dist/playstyles')
const { PlaystyleController } = require('../dist/playstyle-controller')

test('registry contains exactly 100 unique IDs, names, keys, and behavior signatures', () => {
  validatePlaystyleRegistry()
  assert.equal(PLAYSTYLE_COUNT, 100)
  assert.equal(new Set(PLAYSTYLES.map(style => style.id)).size, 100)
  assert.equal(new Set(PLAYSTYLES.map(style => style.key)).size, 100)
  assert.equal(new Set(PLAYSTYLES.map(style => style.name)).size, 100)
  assert.equal(new Set(PLAYSTYLES.map(playstyleSignature)).size, 100)
})

test('the active five assignments are explicit and unique', () => {
  assertUniqueFleetStyles(DEFAULT_FLEET_STYLE_KEYS)
  assert.throws(() => assertUniqueFleetStyles({ a: 'duelist-anchor', b: 'duelist-anchor' }), /share playstyle/)
  for (const key of Object.values(DEFAULT_FLEET_STYLE_KEYS)) assert.ok(getPlaystyle(key))
})

test('style resolution never depends on a username', () => {
  const config = { styleKey: 'interceptor-relentless' }
  const first = new PlaystyleController({ username: 'first' }, config)
  const second = new PlaystyleController({ username: 'second' }, config)
  assert.equal(first.style.key, second.style.key)
  assert.equal(first.baseAggression, second.baseAggression)
  assert.equal(first.preferredStrafeSide, second.preferredStrafeSide)
  assert.equal(first.status().styleKey, 'interceptor-relentless')
})

test('legacy numeric settings resolve to the nearest style without hashing', () => {
  const nearest = nearestPlaystyle({ baseAggression: 1.18, spacingBias: -0.1, comboPreference: 1 })
  assert.equal(nearest.comboPreference, 1)
  assert.ok(nearest.aggression >= 1.1)
  assert.equal(resolvePlaystyle({}), resolvePlaystyle({}))
})

test('humanize receives the selected style profile', () => {
  const style = getPlaystyle('berserker-precise')
  const config = humanizeConfigForStyle({ enabled: true }, style)
  assert.equal(config.playstyleKey, style.key)
  assert.equal(config.reactionScale, style.reactionScale)
  assert.equal(config.aimJitter, style.aimJitter)
  assert.equal(config.yawTurnDegreesPerSecond, style.yawTurnDegreesPerSecond)
  assert.equal(config.maxAimStep, style.maxAimStep)
})

test('all style values stay inside their executable safety bounds', () => {
  for (const style of PLAYSTYLES) {
    assert.ok(style.aggression >= 0.72 && style.aggression <= 1.32, style.key)
    assert.ok(style.spacingBias >= -0.25 && style.spacingBias <= 0.35, style.key)
    assert.ok(style.reactionScale >= 0.78 && style.reactionScale <= 1.22, style.key)
    assert.ok(style.predictionLeadSeconds >= 0.06 && style.predictionLeadSeconds <= 0.24, style.key)
    assert.ok(style.strafeHoldProbability >= 0.03 && style.strafeHoldProbability <= 0.38, style.key)
  }
})
