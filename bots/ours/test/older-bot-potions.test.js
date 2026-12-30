const assert = require('node:assert/strict')
const test = require('node:test')

const roots = [
  '/media/yui/E67C15877C1553A1/lpk/MiaEldarth-working',
  '/media/yui/E67C15877C1553A1/lpk/Eddielpck-working',
  '/media/yui/E67C15877C1553A1/lpk/TheDashKiller2k',
  '/media/yui/E67C15877C1553A1/lpk/JSKMPotter3100'
]
const potionIds = { 12: 'fire_resistance', 15: 'swiftness', 25: 'healing', 36: 'strength' }

for (const root of roots) {
  const name = root.split('/').pop()
  const InventoryManager = require(`${root}/src/modules/inventory`)
  const HealingController = require(`${root}/src/modules/healing`)

  test(`${name}: kit potion IDs are recognized for combat use`, () => {
    const inventory = Object.create(InventoryManager.prototype)
    inventory.config = { potionIds }
    inventory.potionRegistryById = new Map()
    inventory.bot = { registry: { effects: {} } }
    const makePotion = potionId => ({
      name: 'splash_potion',
      components: [{ type: 'potion_contents', data: { potionId, customEffects: [] } }]
    })
    assert.equal(inventory.isPotionWithKeywords(makePotion(12), ['fire_resistance']), true)
    assert.equal(inventory.isPotionWithKeywords(makePotion(15), ['swiftness']), true)
    assert.equal(inventory.isPotionWithKeywords(makePotion(36), ['strength']), true)
    assert.equal(inventory.isPotionWithKeywords(makePotion(36), ['fire_resistance']), false)
  })

  test(`${name}: an active buff refreshes just before its server duration lapses`, () => {
    const healing = Object.create(HealingController.prototype)
    healing.bot = { entity: { effects: { 5: { id: 5, name: 'strength', duration: 10 } } } }
    healing.config = { buffPotions: { durationMs: 90000, refreshLeadTicks: 40 } }
    healing.buffAppliedAt = new Map()
    healing.inventory = { potionItem: () => ({ name: 'splash_potion' }) }
    const buff = healing.buffPotionItem()
    assert.equal(buff.effect, 'strength')
    assert.ok(healing.buffAppliedAt.get('strength') < Date.now())
  })
}
