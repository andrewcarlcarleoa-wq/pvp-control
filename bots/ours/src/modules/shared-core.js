const fs = require('fs')
const path = require('path')

// All five bots load the same compiled TypeScript core. The two layouts are:
// lpk/<legacy-bot>/src/modules and lpk/mineflayer-pvp-skills/bot/src/modules.
const candidates = [
  path.resolve(__dirname, '../../../pvp-control/core/dist'),
  path.resolve(__dirname, '../../../../pvp-control/core/dist')
]
const root = candidates.find(candidate => fs.existsSync(path.join(candidate, 'index.js')))
if (!root) {
  throw new Error('shared PvP core is not built; run npm --prefix pvp-control/core run build')
}

function core(moduleName) {
  return require(path.join(root, moduleName))
}

module.exports = { core, root }
