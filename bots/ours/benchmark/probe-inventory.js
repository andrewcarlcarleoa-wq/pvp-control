// One-shot diagnostic: does this server acknowledge inventory window clicks?
// Usage: OUR_BOT_NAME=KUxxxx node benchmark/probe-inventory.js
const path = require('node:path')
const mineflayer = require('mineflayer')

const mode = process.argv[2] || 'uhc'
const config = require(path.join(__dirname, 'configs', `${mode}-ours.json`))
const kitClaim = process.argv[3] || (mode === 'smp' ? 'smp' : 'UHC')
const bot = mineflayer.createBot({
  host: config.connection.host,
  port: config.connection.port,
  username: config.connection.username,
  password: process.env.MC_SERVER_PASSWORD,
  version: config.connection.version,
  auth: 'offline'
})

const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args)

if (process.env.TICK_END === '1') {
  // Mirror src/index.js so we can A/B the extra tick_end packets.
  const originalClientWrite = bot._client.write.bind(bot._client)
  bot._client.write = (name, packet) => {
    const result = originalClientWrite(name, packet)
    if (name === 'position' || name === 'position_look' || name === 'look' || name === 'flying') {
      try { originalClientWrite('tick_end', {}) } catch (_) {}
    }
    return result
  }
  log('tick_end wrapper installed')
}

bot.once('spawn', () => {
  log('spawned')
  setTimeout(() => bot.chat(`/kit claim ${kitClaim}`), 600)
  setTimeout(runProbe, 4000)
})

bot._client.on('packet', (data, meta) => {
  if (/window|transaction|container|slot|held/i.test(meta.name)) {
    log('IN ', meta.name, JSON.stringify(data).slice(0, 220))
  }
})

async function runProbe() {
  const items = bot.inventory.items().map(item => `${item.slot}:${item.name}x${item.count}`)
  log('items', items.join(' '))
  for (const item of bot.inventory.items()) {
    if (item.name.includes('potion')) {
      const contents = (item.components || []).find(c => /potion_contents/i.test(c.type || c.name || ''))
      log('potion', item.slot, item.name, JSON.stringify(item.displayName), JSON.stringify(item.components).slice(0, 400))
    }
  }
  for (const id of [23, 28, 40]) {
    log('enchantment', id, JSON.stringify(bot.registry?.enchantments?.[id]))
  }
  for (const [name, slot] of Object.entries({ head: 5, torso: 6, legs: 7, feet: 8 })) {
    const item = bot.inventory.slots[slot]
    log('armor', name, item?.name, 'durability', item?.maxDurability, item?.durabilityUsed,
      'enchants', JSON.stringify(item.enchants), 'components', JSON.stringify(item.components).slice(0, 700))
  }
  if (process.env.POTIONS_ONLY === '1' || process.env.ARMOR_ONLY === '1') return finish()
  const source = bot.inventory.items().find(item => item.slot < 36)
  if (!source) {
    log('no main-inventory item to move')
    return finish()
  }
  const dest = 36 + ((source.slot + 3) % 9)
  log(`moving ${source.name} from ${source.slot} to ${dest}`)
  const originalWrite = bot._client.write.bind(bot._client)
  bot._client.write = (name, packet) => {
    if (/window|click|container/i.test(name)) log('OUT', name, JSON.stringify(packet).slice(0, 220))
    return originalWrite(name, packet)
  }
  const started = Date.now()
  try {
    await Promise.race([
      bot.moveSlotItem(source.slot, dest),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000))
    ])
    log('moveSlotItem RESOLVED in', Date.now() - started, 'ms')
  } catch (error) {
    log('moveSlotItem FAILED:', error.message)
  }
  log('after', bot.inventory.items().map(item => `${item.slot}:${item.name}`).join(' '))
  finish()
}

function finish() {
  setTimeout(() => {
    bot.quit()
    process.exit(0)
  }, 500)
}

bot.on('error', error => log('error', error.message))
bot.on('end', () => log('end'))
setTimeout(() => { log('global timeout'); process.exit(1) }, 30000)
