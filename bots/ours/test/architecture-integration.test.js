const assert = require('node:assert/strict')
const test = require('node:test')

const CombatController = require('../src/modules/combat')
const CpvpController = require('../src/modules/cpvp')
const HealingController = require('../src/modules/healing')
const InventoryManager = require('../src/modules/inventory')
const UtilityController = require('../src/modules/utility')
const HumanizeController = require('../src/modules/humanize')
const MinigameController = require('../src/modules/minigame')
const BackupCoordinator = require('../src/modules/backup-coordinator')
const ShopController = require('../src/modules/shop')
const WorkController = require('../src/modules/work')
const { ServerJourney } = require('../src/modules/server-journey')
const DashboardController = require('../src/modules/dashboard')

test('legacy core and advanced combat modules remain integrated', () => {
  for (const [name, method] of Object.entries({
    tryAttack: 'base combat',
    driveMovement: 'base combat',
    selectTarget: 'base combat',
    shouldEvadeMace: 'mace evasion',
    tryStunSlam: 'stun slam',
    tryUseBlissGem: 'Bliss gems',
    tryAirborneWindCharge: 'wind charge',
    reloadCrossbow: 'slow falling crossbow',
    trySlowFallingArrow: 'slow falling crossbow',
    tryEscapePearl: 'pearl logic',
    tryChasePearl: 'pearl logic',
    tryCobwebEscapePearl: 'cobweb escape',
    startArmorMendRetreatIfNeeded: 'armor mend',
    advanceArmorMendRetreat: 'armor mend'
  })) {
    assert.equal(typeof CombatController.prototype[name], 'function', `${method} missing`)
  }
  assert.equal(typeof CpvpController, 'function')
  assert.equal(typeof HealingController, 'function')
  assert.equal(typeof InventoryManager, 'function')
  assert.equal(typeof UtilityController, 'function')
  assert.equal(typeof HumanizeController, 'function')
  assert.equal(typeof MinigameController, 'function')
  assert.equal(typeof BackupCoordinator, 'function')
  assert.equal(typeof ShopController, 'function')
  assert.equal(typeof WorkController, 'function')
  assert.equal(typeof ServerJourney, 'function')
  assert.equal(typeof DashboardController, 'function')
})

test('chased mending does not replace the legacy safe-repair option', () => {
  const combat = Object.create(CombatController.prototype)
  assert.equal(typeof combat.driveMendEvasion, 'function')
  assert.equal(typeof combat.canSafelyMendArmor, 'function')
})
