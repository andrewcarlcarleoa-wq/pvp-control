const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { Vec3 } = require('vec3')

const CombatController = require('../src/modules/combat')

function combatFixture(overrides = {}) {
  const bot = new EventEmitter()
  bot.entity = {
    position: new Vec3(0, 64, 0),
    velocity: new Vec3(0, 0, 0),
    onGround: true
  }
  bot.controls = {}
  bot.attacks = []
  bot.setControlState = (name, value) => { bot.controls[name] = value }
  bot.attack = entity => { bot.attacks.push(entity) }

  const target = {
    id: 1,
    username: 'Enemy',
    type: 'player',
    isValid: true,
    position: new Vec3(2, 64, 0),
    velocity: new Vec3(0, 0, 0)
  }
  const combat = Object.create(CombatController.prototype)
  Object.assign(combat, {
    bot,
    target,
    config: {
      attackRange: 3,
      attackCooldownMs: 610,
      crit: { enabled: true, maxDistance: 1.2 },
      maceSlam: { enabled: false },
      combo: { enabled: false }
    },
    inventory: {
      busy: false,
      handUseLockOwner: null,
      equipBestWeapon: async () => true
    },
    healing: { isEating: false },
    humanize: {
      lookAt: async () => {},
      waitClick: async () => {}
    },
    attackBusy: false,
    emergencyBusy: false,
    manualReloadRequested: false,
    lastAttackAt: 0,
    pendingBlissGem: false,
    ...overrides
  })
  combat.tryStunSlam = async () => false
  combat.shouldAxeDisable = () => false
  combat.hotbarItemByName = () => null
  combat.recordBlissGemHit = () => {}
  combat.sprintResetAfterHit = async () => {}
  return combat
}

test('crit-only attacks are refused while grounded', async () => {
  const combat = combatFixture()
  await combat.tryAttack(2, 'crit_only')
  assert.equal(combat.bot.attacks.length, 0)
  assert.equal(combat.attackBusy, false)
})

test('attacks beyond configured reach are refused', async () => {
  const combat = combatFixture()
  combat.target.position = new Vec3(5, 64, 0)
  await combat.tryAttack(5, 'strafe_combo')
  assert.equal(combat.bot.attacks.length, 0)
})

test('a valid in-range target is attacked once and cooldown is recorded', async () => {
  const combat = combatFixture()
  await combat.tryAttack(2, 'strafe_combo')
  assert.deepEqual(combat.bot.attacks, [combat.target])
  assert.ok(combat.lastAttackAt > 0)
  assert.equal(combat.attackBusy, false)
})

test('a target changed during click delay is not attacked', async () => {
  const combat = combatFixture()
  const original = combat.target
  combat.humanize.waitClick = async () => {
    combat.target = { ...original, id: 2, username: 'OtherEnemy' }
  }
  await combat.tryAttack(2, 'strafe_combo')
  assert.equal(combat.bot.attacks.length, 0)
  assert.equal(combat.attackBusy, false)
})

test('a target leaving reach during click delay is not attacked', async () => {
  const combat = combatFixture()
  combat.humanize.waitClick = async () => {
    combat.target.position = new Vec3(8, 64, 0)
  }
  await combat.tryAttack(2, 'strafe_combo')
  assert.equal(combat.bot.attacks.length, 0)
  assert.equal(combat.attackBusy, false)
})

test('attack busy state is cleared after an equipment failure', async () => {
  const combat = combatFixture()
  combat.inventory.equipBestWeapon = async () => { throw new Error('equip failed') }
  await assert.rejects(combat.tryAttack(2, 'strafe_combo'), /equip failed/)
  assert.equal(combat.attackBusy, false)
  assert.equal(combat.bot.attacks.length, 0)
})

test('mixed mode prioritizes hit-select before close weapon spacing', () => {
  const combat = combatFixture({
    mode: 'mixed',
    lastBotHurtAt: Date.now(),
    lastAttackAt: 0,
    config: {
      hitSelect: { enabled: true, afterHurtMs: 650, closeCritDistance: 1.65 },
      ws: { enabled: true },
      strafe: { enabled: true },
      crit: { enabled: true }
    }
  })
  combat.bot.health = 20
  assert.equal(combat.selectedMode(1.5), 'hit_select')
  combat.lastBotHurtAt = 0
  assert.equal(combat.selectedMode(2), 'ws_combo')
  combat.bot.health = 10
  assert.equal(combat.selectedMode(4), 'strafe_combo')
  combat.bot.health = 20
  assert.equal(combat.selectedMode(4), 'crit_combo')
})
