// Runtime-only compatibility shim for older opponent bots. Their files are
// not modified: patch mineflayer before their entrypoint loads.
const path = require('node:path')
const { createRequire } = require('node:module')

const [root, config] = process.argv.slice(2)
if (!root || !config) throw new Error('usage: opponent-shim.js <bot-root> <config-path>')
const opponentRequire = createRequire(path.join(root, 'package.json'))
const mineflayer = opponentRequire('mineflayer')
const originalCreateBot = mineflayer.createBot
mineflayer.createBot = function createBotWithPhysicsFix(options) {
  const bot = originalCreateBot(options)
  const originalWrite = bot._client.write.bind(bot._client)
  bot._client.write = (name, packet) => {
    const result = originalWrite(name, packet)
    if (name === 'position' || name === 'position_look' || name === 'look' || name === 'flying') {
      try { originalWrite('tick_end', {}) } catch (_) {}
    }
    return result
  }
  bot.once('spawn', () => {
    // mineflayer#3911: match the server's float player width on 1.21.11.
    if (bot.physics) bot.physics.playerHalfWidth = Math.fround(0.6) / 2
    if (bot.pathfinder) bot.pathfinder.thinkTimeout = 120
    console.log('[shim] physics fix applied for', bot.username)
  })
  return bot
}

process.argv = [process.execPath, path.join(root, 'src/index.js'), '--config', config]
require(path.join(root, 'src/index.js'))
