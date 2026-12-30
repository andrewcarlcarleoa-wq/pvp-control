const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { Vec3 } = require('vec3')

const AdaptiveRuntime = require('../src/modules/adaptive-runtime')
const CombatController = require('../src/modules/combat')
const PlaystyleController = require('../src/modules/playstyle')

function makeBot() {
  const bot = new EventEmitter()
  bot.username = 'AdaptiveTest'
  bot.entity = { position: new Vec3(0, 61, 0), onGround: true }
  bot.entities = {}
  return bot
}

test('runtime observes a healing opponent and produces a punish decision', () => {
  const bot = makeBot()
  const playstyle = new PlaystyleController(bot, { styleKey: 'berserker-precise' })
  const runtime = new AdaptiveRuntime(bot, playstyle)
  const target = {
    id: 7,
    isValid: true,
    type: 'player',
    position: new Vec3(2, 61, 0),
    velocity: new Vec3(0, 0, 0),
    onGround: true,
    heldItem: { name: 'golden_apple' },
    usingHeldItem: true,
    metadata: {}
  }

  const decision = runtime.update({ target, health: 18, targetHealth: 16, distance: 2 })
  assert.equal(decision.mode, 'punish')
  assert.equal(decision.reason, 'opponent healing')
  assert.equal(runtime.status().styleKey, 'berserker-precise')
  assert.equal(runtime.status().decision.mode, 'punish')
})

test('runtime retains opponent movement evidence per target', () => {
  const bot = makeBot()
  const playstyle = new PlaystyleController(bot, { styleKey: 'interceptor-relentless' })
  const runtime = new AdaptiveRuntime(bot, playstyle)
  const started = Date.now() - 1400
  for (let index = 0; index < 14; index += 1) {
    runtime.tracker.observe(9, {
      at: started + index * 100,
      position: { x: index % 2 ? 1.7 : 2.3, y: 61, z: index % 4 < 2 ? 0.2 : -0.2 },
      observerPosition: { x: 0, y: 61, z: 0 },
      onGround: true,
      health: 18
    })
  }
  const target = {
    id: 9,
    isValid: true,
    type: 'player',
    position: new Vec3(2, 61, 0),
    velocity: new Vec3(0, 0, 0),
    onGround: true,
    heldItem: { name: 'netherite_sword' },
    metadata: {}
  }
  runtime.update({ target, health: 18, targetHealth: 18, distance: 2 })
  assert.equal(runtime.opponent.pattern, 'strafe')
  assert.ok(runtime.opponent.confidence > 0.5)
  assert.ok(['intercept', 'pressure'].includes(runtime.decision.mode))
})

test('combat maps adaptive combo advice without replacing the base controller', () => {
  const combat = Object.create(CombatController.prototype)
  combat.bot = { health: 18 }
  combat.playstyle = new PlaystyleController(combat.bot, { styleKey: 'counter-patient' })
  combat.tacticalDecision = {
    confidence: 0.9,
    mode: 'counter',
    comboPreference: 2
  }
  assert.equal(combat.applyTacticalMode('strafe_combo', { distance: 2 }), 'crit_combo')
  combat.tacticalDecision.mode = 'kite'
  assert.equal(combat.applyTacticalMode('crit_combo', { distance: 2 }), 'strafe_combo')
  combat.playstyle = new PlaystyleController(combat.bot, { styleKey: 'counter-patient' })
  combat.tacticalDecision.confidence = 0.1
  assert.equal(combat.applyTacticalMode('ws_combo', { distance: 2 }), 'ws_combo')
})
