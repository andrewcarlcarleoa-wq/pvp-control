#!/usr/bin/env node
'use strict'

const fs = require('fs')
const path = require('path')
const {
  assertUniqueFleetStyles,
  resolvePlaystyle,
  validatePlaystyleRegistry
} = require('./core/dist/playstyles')

function validateFleet(manifestPath = path.join(__dirname, 'bots.json')) {
  validatePlaystyleRegistry()
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const assignments = {}
  const details = []
  for (const [name, bot] of Object.entries(manifest.bots || {})) {
    const configPath = path.join(bot.dir, 'config/bot.json')
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    const style = resolvePlaystyle(config.combat?.playstyle || {})
    assignments[name] = style.key
    details.push({ name, styleId: style.id, styleKey: style.key, styleName: style.name })
  }
  assertUniqueFleetStyles(assignments)
  return details
}

if (require.main === module) {
  try {
    const details = validateFleet(process.argv[2])
    console.log(`playstyles: ${details.map(entry => `${entry.name}=${entry.styleKey}`).join(', ')}`)
    console.log(`100 registry styles validated; ${details.length} active assignments are unique`)
  } catch (error) {
    console.error(`playstyle validation failed: ${error.message}`)
    process.exit(1)
  }
}

module.exports = { validateFleet }
