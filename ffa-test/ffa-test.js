#!/usr/bin/env node
/**
 * Friendly-fire test arena.
 *
 * Starts a second set of bot instances with team protection disabled in a
 * separate config directory. The production configs (config/bot.json) are
 * never modified, so teammate protection stays on for normal pvpctl starts.
 *
 * Usage:
 *   node ffa-test.js start [--mode mace|mixed] [--delay 8]
 *   node ffa-test.js stop
 *   node ffa-test.js status
 *   node ffa-test.js restart [--mode mace|mixed] [--delay 8]
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = __dirname
const CONTROL = path.resolve(ROOT, '..')
const CONFIG_DIR = path.join(ROOT, 'configs')
const LOG_DIR = path.join(ROOT, 'logs')
const ENV_FILE = path.join(CONTROL, '.env')

const args = process.argv.slice(2)
const action = args[0] || 'status'
const mode = readFlag('--mode') || 'mace'
const delaySeconds = Number(readFlag('--delay') || 8)

function readFlag(name) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : null
}

function loadEnv() {
  const env = {}
  if (fs.existsSync(ENV_FILE)) {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)=(.*)$/)
      if (match) env[match[1]] = match[2].replace(/^['"]|['"]$/g, '')
    }
  }
  return env
}

function randomName() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let suffix = ''
  for (let i = 0; i < 7; i++) suffix += alphabet[Math.floor(Math.random() * alphabet.length)]
  return `T${suffix}`
}

function tmux(...args) {
  try {
    return execFileSync('tmux', args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()
  } catch (error) {
    return ''
  }
}

function running(name) {
  try {
    execFileSync('tmux', ['has-session', '-t', `ffa-${name}`], { stdio: 'ignore' })
    return true
  } catch (_) {
    return false
  }
}

const registry = JSON.parse(fs.readFileSync(path.join(CONTROL, 'bots.json'), 'utf8'))
const bots = Object.entries(registry.bots)

function prepare(name, dir) {
  const source = path.join(dir, 'config', 'bot.json')
  const config = JSON.parse(fs.readFileSync(source, 'utf8'))
  config.connection = config.connection || {}
  config.connection.host = registry.server.host
  config.connection.port = registry.server.port
  config.connection.version = registry.server.version
  config.connection.username = randomName()
  config.combat = config.combat || {}
  config.combat.mode = mode
  config.combat.friends = []
  config.combat.targetWhitelist = []
  config.combat.team = { ...(config.combat.team || {}), enabled: false, teammates: [] }
  config.kitpvp = config.kitpvp || {}
  config.kitpvp.claimCommand = '/kit claim mace'
  config.kitpvp.selectorAfterJoin = false
  config.kitpvp.autoJoin = true
  fs.mkdirSync(CONFIG_DIR, { recursive: true })
  const target = path.join(CONFIG_DIR, `${name}.json`)
  fs.writeFileSync(target, JSON.stringify(config, null, 2) + '\n')
  return { config: target, username: config.connection.username }
}

function start() {
  const env = loadEnv()
  fs.mkdirSync(LOG_DIR, { recursive: true })
  for (const [name, meta] of bots) {
    if (running(name)) {
      console.log(`${name}: already running`)
      continue
    }
    if (meta.build) {
      try {
        execFileSync('npm', ['run', 'build:ts'], { cwd: meta.dir, stdio: 'ignore' })
      } catch (error) {
        console.error(`${name}: TypeScript build failed`)
        process.exitCode = 1
        continue
      }
    }
    const prepared = prepare(name, meta.dir)
    const log = path.join(LOG_DIR, `${name}.log`)
    const command = `cd ${JSON.stringify(meta.dir)} && MC_SERVER_PASSWORD=${JSON.stringify(env.MC_SERVER_PASSWORD || '')} node src/index.js --config ${JSON.stringify(prepared.config)} >> ${JSON.stringify(log)} 2>&1`
    tmux('new-session', '-d', '-s', `ffa-${name}`, command)
    console.log(`${name}: started as ${prepared.username} (${mode}), log ${log}`)
    if (delaySeconds > 0) execFileSync('sleep', [String(delaySeconds)])
  }
}

function stop() {
  for (const [name] of bots) {
    tmux('kill-session', '-t', `ffa-${name}`)
    console.log(`${name}: stopped`)
  }
}

function status() {
  for (const [name] of bots) {
    console.log(`${name}: ${running(name) ? 'running' : 'stopped'}`)
  }
}

if (action === 'start') start()
else if (action === 'stop') stop()
else if (action === 'restart') { stop(); start() }
else if (action === 'status') status()
else {
  console.error(`Unknown action ${action}`)
  process.exit(1)
}
