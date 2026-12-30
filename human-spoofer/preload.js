'use strict'

// Zero-touch auto-attach. Launch a Mineflayer bot with:
//
//   node --require /path/to/pvp-control/human-spoofer/preload.js \
//     src/index.js --config config/bot.json
//
// Set HUMAN_SPOOFER_CONFIG to point at a specific config file, or
// HUMAN_SPOOFER=0 to attach the spoofer in a disabled state (no packet hook,
// no idle behavior, status file still written for `pvpctl spoofer`).
//
// The preload patches mineflayer.createBot on the same module instance the bot
// entrypoint resolves, applies brand/settings defaults before creation, and
// attaches a HumanSpoofer to every created bot.

const fs = require('fs')
const path = require('path')

const { HumanSpoofer } = require('./src')

function readConfig () {
  const candidates = [
    process.env.HUMAN_SPOOFER_CONFIG,
    path.join(__dirname, 'config', 'human-spoofer.json')
  ].filter(Boolean)
  for (const file of candidates) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (_) {}
  }
  return {}
}

function resolveMineflayer () {
  const roots = [process.cwd(), process.argv[1] ? path.dirname(path.resolve(process.argv[1])) : null]
    .filter(Boolean)
  for (const root of roots) {
    try {
      return require(require.resolve('mineflayer', { paths: [root] }))
    } catch (_) {}
  }
  try { return require('mineflayer') } catch (_) {}
  return null
}

function wanted (config) {
  if (process.env.HUMAN_SPOOFER === '0') return false
  if (process.env.HUMAN_SPOOFER === '1') return true
  return config.enabled !== false
}

function patchCreateBot (mineflayer, config) {
  if (!mineflayer || typeof mineflayer.createBot !== 'function') return false
  if (mineflayer.__humanSpooferPatched) return true
  const originalCreateBot = mineflayer.createBot

  mineflayer.createBot = function createBot (...args) {
    const options = args[0]
    if (options && typeof options === 'object') {
      const brand = config.brand || {}
      // options.brand is sent on the minecraft:brand plugin channel at login.
      if (brand.name) options.brand = String(brand.name)
      // Mineflayer accepts a preset name ("far"/"normal"/"short"/"tiny") or a
      // positive number; anything else makes its settings assert throw.
      if (typeof brand.viewDistance === 'string') {
        options.viewDistance = brand.viewDistance
      } else if (Number(brand.viewDistance) >= 2) {
        options.viewDistance = Math.floor(Number(brand.viewDistance))
      }
      if (brand.mainHand === 'left' || brand.mainHand === 'right') {
        options.mainHand = brand.mainHand
      }
      // Mineflayer expects skinParts as an object of show* booleans. A raw
      // bitmask (127) would turn into all-zero parts in the first settings
      // packet, so only forward an object; BrandSpoofer re-sends the bitmask.
      if (brand.skinParts && typeof brand.skinParts === 'object') {
        options.skinParts = brand.skinParts
      }
    }

    const bot = originalCreateBot.apply(this, args)
    const effective = { ...config, enabled: wanted(config) }
    const spoofer = new HumanSpoofer(bot, effective)
    bot.humanSpoofer = spoofer
    spoofer.start()

    const label = bot.username || (options && options.username) || 'bot'
    if (effective.enabled) {
      console.log(`[human-spoofer] ${label}: active (sensitivity=${spoofer.rotation.sensitivity.toFixed(2)}, step=${spoofer.rotation.step.toFixed(4)} deg/count)`)
    } else {
      console.log(`[human-spoofer] ${label}: attached but disabled (HUMAN_SPOOFER=0 or config.enabled=false)`)
    }
    return bot
  }

  mineflayer.__humanSpooferPatched = true
  return true
}

const config = readConfig()
const mineflayer = resolveMineflayer()

if (mineflayer) {
  patchCreateBot(mineflayer, config)
} else {
  console.warn('[human-spoofer] preload could not resolve mineflayer from cwd; load it as a plugin instead')
}

module.exports = { config }