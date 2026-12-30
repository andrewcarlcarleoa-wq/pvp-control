const assert = require('node:assert/strict')
const test = require('node:test')
const { Vec3 } = require('vec3')

const MultiTargetController = require('../src/modules/multi-target')
const CombatController = require('../src/modules/combat')

function players(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    type: 'player',
    username: `Attacker${index + 1}`,
    position: new Vec3(index + 2, 61, 0),
    isValid: true
  }))
}

test('multi-target switches to a recent attacker instead of freezing on focus', () => {
  const bot = { entity: { position: new Vec3(0, 61, 0) } }
  const controller = new MultiTargetController(bot, { holdMs: 0, maxTargets: 10, switchMargin: 75, switchReactionMinMs: 0, switchReactionMaxMs: 0 })
  const entities = players(10)
  const current = entities[9]
  controller.recordAttack(entities[0])
  const selected = controller.selectTarget({
    entities,
    current,
    targetAllowed: () => true,
    targetScore: entity => entity.position.x
  })
  assert.equal(selected.id, entities[0].id)
  assert.equal(controller.status().attackers, 1)
})

test('multi-target does not switch for a negligible score improvement', () => {
  const bot = { entity: { position: new Vec3(0, 61, 0) } }
  const controller = new MultiTargetController(bot, { holdMs: 0, switchMargin: 75 })
  const entities = players(2)
  const current = entities[0]
  current.position = new Vec3(2, 61, 0)
  entities[1].position = new Vec3(2.1, 61, 0)
  const selected = controller.selectTarget({
    entities,
    current,
    targetAllowed: () => true,
    targetScore: entity => entity.position.x
  })
  assert.equal(selected.id, current.id)
})

test('multi-target commits for 2.5 seconds after switching attackers', () => {
  const bot = { entity: { position: new Vec3(0, 61, 0) } }
  const controller = new MultiTargetController(bot, { holdMs: 2500, switchMargin: 200, switchReactionMinMs: 0, switchReactionMaxMs: 0 })
  const entities = players(2)
  controller.recordAttack(entities[1])
  let selected = controller.selectTarget({
    entities,
    current: entities[0],
    targetAllowed: () => true,
    targetScore: entity => entity.position.x
  })
  assert.equal(selected.id, entities[1].id)
  controller.recordAttack(entities[0])
  selected = controller.selectTarget({
    entities,
    current: selected,
    targetAllowed: () => true,
    targetScore: entity => entity.position.x
  })
  assert.equal(selected.id, entities[1].id)
})

test('multi-target waits for a human reaction window before switching focus', () => {
  const bot = { entity: { position: new Vec3(0, 61, 0) } }
  const controller = new MultiTargetController(bot, {
    holdMs: 0,
    switchMargin: 75,
    switchReactionMinMs: 200,
    switchReactionMaxMs: 350
  })
  const entities = players(2)
  const current = entities[1]
  controller.recordAttack(entities[0])
  const args = { entities, current, targetAllowed: () => true, targetScore: entity => entity.position.x }
  assert.equal(controller.selectTarget(args).id, current.id)
  assert.ok(controller.pendingChoice)
  controller.pendingChoice.readyAt = Date.now() - 1
  assert.equal(controller.selectTarget(args).id, entities[0].id)
  assert.equal(controller.pendingChoice, null)
})

test('multi-target caps the live threat set at ten attackers', () => {
  const bot = { entity: { position: new Vec3(0, 61, 0) } }
  const controller = new MultiTargetController(bot, { maxTargets: 10 })
  const entities = players(12)
  controller.selectTarget({ entities, current: null, targetAllowed: () => true, targetScore: entity => entity.position.x })
  assert.equal(controller.status().threats, 10)
})

test('crit jump priority is an extra 9% roll outside the normal crit modes', () => {
  const combat = Object.create(CombatController.prototype)
  combat.config = { attackRange: 3, crit: { enabled: true, priorityChance: 0.09, maxDistance: 2.4 } }
  const originalRandom = Math.random
  try {
    Math.random = () => 0.08
    assert.equal(combat.critJumpPriority(2, 'strafe_combo'), true)
    assert.equal(combat.critJumpPriority(2, 'ws_combo'), false)
    assert.equal(combat.critJumpPriority(2, 'crit_combo'), false)
    Math.random = () => 0.5
    assert.equal(combat.critJumpPriority(2, 'strafe_combo'), false)
    assert.equal(combat.critJumpPriority(3, 'strafe_combo'), false)
  } finally {
    Math.random = originalRandom
  }
})
