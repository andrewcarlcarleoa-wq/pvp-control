const mineflayer = require('mineflayer')
const InventoryManager = require('../src/modules/inventory')

const command = process.argv[2] || '/kit starter'
const bot = mineflayer.createBot({
  host: process.env.MC_HOST || 'benchmark.playwithbao.com',
  port: Number(process.env.MC_PORT || 46402),
  username: process.env.MC_USERNAME || 'PvPKitProbe',
  auth: 'offline',
  version: process.env.MC_VERSION || '1.21.11',
  checkTimeoutInterval: 90000
})

const inventory = new InventoryManager(bot, {})
const originalClientWrite = bot._client.write.bind(bot._client)
bot._client.write = (name, packet) => {
  const result = originalClientWrite(name, packet)
  if (['position', 'position_look', 'look', 'flying'].includes(name)) {
    try { originalClientWrite('tick_end', {}) } catch (_) {}
  }
  return result
}

let registryPacketsLogged = 0
bot._client.on('registry_data', packet => {
  if (registryPacketsLogged++ >= 2) return
  console.log(`[registry-packet] ${JSON.stringify(packet).slice(0, 20000)}`)
})
bot.on('message', message => console.log(`[chat] ${message.toString()}`))
bot.on('error', error => console.error(`[error] ${error.message}`))
bot.on('kicked', reason => console.error(`[kicked] ${JSON.stringify(reason)}`))
bot.once('spawn', () => {
  console.log(`[spawn] sending ${command}`)
  setTimeout(() => bot.chat(command), 1000)
  if (process.env.PROBE_STARTER === '1') {
    setTimeout(() => bot.chat('/kit starter'), 4000)
  }
  setTimeout(() => {
    const items = bot.inventory.items()
    console.log(`[inventory] ${items.map(item => `${item.name}x${item.count}`).join(', ') || '(empty)'}`)
    console.log(`[slots] ${bot.inventory.slots.map((item, slot) => item ? `${slot}:${item.name}x${item.count}` : null).filter(Boolean).join(', ')}`)
    console.log(`[classifiers] ${JSON.stringify(items.filter(item => item.name.includes('potion')).slice(0, 8).map(item => ({
      slot: item.slot,
      healing: inventory.isHealingPotion(item),
      speed: inventory.isPotionWithKeywords(item, ['swiftness', 'speed']),
      strength: inventory.isPotionWithKeywords(item, ['strength'])
    })))}`)
    console.log(`[potion-map] ${JSON.stringify([...inventory.potionRegistryById.entries()].filter(([id]) => [15, 25, 36].includes(id)))}`)
    for (const item of items.filter(item => item.name.includes('potion'))) {
      console.log(`[potion] ${JSON.stringify({
        slot: item.slot,
        name: item.name,
        displayName: item.displayName,
        components: item.components,
        componentMap: item.componentMap ? [...item.componentMap.entries()] : null,
        nbt: item.nbt
      })}`)
    }
    bot.quit()
  }, 5000)
})
