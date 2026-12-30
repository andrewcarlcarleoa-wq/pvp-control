// Live Wind Charge Mace verification on the benchmark server.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')

const host = 'benchmark.playwithbao.com'
const port = 46402
const botRoot = path.resolve(__dirname, '..')
const miaRoot = '/media/yui/E67C15877C1553A1/lpk/MiaEldarth-working'
const ourName = `K1${crypto.randomBytes(3).toString('hex')}`
const miaName = `MS${crypto.randomBytes(3).toString('hex')}`
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = path.join(__dirname, 'configs', 'mace-windcharge')
const resultDir = path.join(__dirname, 'results')
fs.mkdirSync(outDir, { recursive: true })
fs.mkdirSync(resultDir, { recursive: true })
const base = `mace-windcharge-${stamp}`
const durationSeconds = Math.max(45, Number(process.env.DURATION_SECONDS) || 120)

function prepare(root, username, opponent, styleKey) {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'config/bot.json'), 'utf8'))
  config.connection = { ...config.connection, host, port, username, version: '1.21.11' }
  config.serverJourney = { ...(config.serverJourney || {}), enabled: false }
  config.fusionLobby = { ...(config.fusionLobby || {}), enabled: false }
  config.fusionKit = { ...(config.fusionKit || {}), enabled: false }
  config.kitpvp = { ...(config.kitpvp || {}), enabled: false, autoJoin: false, autoJoinAfterAuth: false }
  config.commands = { ...(config.commands || {}), owners: [], primaryOwner: '', ackInChat: false }
  config.backup = { ...(config.backup || {}), enabled: false }
  config.shopRefill = { ...(config.shopRefill || {}), enabled: false }
  config.debug = { ...(config.debug || {}), dashboard: false }
  config.combat = config.combat || {}
  config.combat.mode = 'mace'
  config.combat.enabled = true
  config.combat.behavior = 'guard'
  config.combat.owner = { ...(config.combat.owner || {}), name: '' }
  config.combat.friends = []
  config.combat.team = { ...(config.combat.team || {}), enabled: true, teammates: [] }
  config.combat.targetWhitelist = [opponent]
  config.combat.targetHostileMobs = false
  config.combat.maxTargetDistance = 64
  config.combat.idleWander = { ...(config.combat.idleWander || {}), enabled: false }
  config.combat.playstyle = { ...(config.combat.playstyle || {}), styleKey }
  config.combat.respawnKit = 'mace'
  config.combat.mace = config.combat.mace || {}
  config.combat.mace.selfLaunch = {
    ...(config.combat.mace.selfLaunch || {}),
    enabled: true,
    minDistance: 1,
    maxDistance: 2,
    cooldownMs: 5000
  }
  return config
}

const configs = {
  ours: path.join(outDir, `${base}-ours.json`),
  mia: path.join(outDir, `${base}-mia.json`)
}
fs.writeFileSync(configs.ours, JSON.stringify(prepare(botRoot, ourName, miaName, 'mace-diver-precise'), null, 2))
fs.writeFileSync(configs.mia, JSON.stringify(prepare(miaRoot, miaName, ourName, 'counter-patient'), null, 2))

const logs = { ours: '', mia: '' }
const children = []
const states = { ours: { spawned: false, kit: false }, mia: { spawned: false, kit: false } }
const telemetry = { launches: 0, bounces: 0, recoveries: 0, smashAttackPaths: 0, tickErrors: [], disconnects: [] }
let finished = false
let succeeded = false

function launch(name, cwd, config) {
  const child = spawn(process.execPath, ['src/index.js', '--config', config], {
    cwd,
    env: { ...process.env, MC_SERVER_JOURNEY_RESUME_AFTER_PREMIUM: '0' },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  children.push(child)
  const consume = chunk => {
    const text = chunk.toString()
    logs[name] += text
    process.stdout.write(text.split('\n').filter(Boolean).map(line => `[${name}] ${line}`).join('\n') + '\n')
    onOutput(name, text)
  }
  child.stdout.on('data', consume)
  child.stderr.on('data', consume)
  child.on('error', error => { logs[name] += `\nPROCESS ERROR: ${error.message}\n` })
  return child
}

function command(name, value) {
  const child = children[name === 'ours' ? 0 : 1]
  if (child && !child.killed && child.exitCode === null) child.stdin.write(`${value}\n`)
}

function beginKit(name) {
  command(name, 'stop')
  setTimeout(() => command(name, 'cmd kit claim mace'), 500)
  setTimeout(() => {
    command(name, 'start')
    states[name].kit = true
    if (states.ours.kit && states.mia.kit) {
      setTimeout(() => {
        command('ours', `attack ${miaName}`)
        command('mia', `attack ${ourName}`)
      }, 1500)
    }
  }, 3500)
}

function onOutput(name, text) {
  if (text.includes('Spawned as ') && !states[name].spawned) {
    states[name].spawned = true
    beginKit(name)
  }
  if (name !== 'ours') return
  if (/Combat tick failed|TypeError|ReferenceError/.test(text)) telemetry.tickErrors.push(text.trim())
  if (/Server closed|socketClosed/.test(text) && !finished) telemetry.disconnects.push(text.trim())
  for (const line of text.split('\n')) {
    if (line.includes('Wind-charge mace launch toward')) telemetry.launches += 1
    if (line.includes('Wind Burst bounce')) telemetry.bounces += 1
    if (line.includes('Landed; restored sword after mace smash')) telemetry.recoveries += 1
    if (line.includes('mode=mace_smash')) telemetry.smashAttackPaths += 1
  }
  succeeded = telemetry.launches >= 1 && telemetry.recoveries >= 1 &&
    (telemetry.bounces >= 1 || telemetry.smashAttackPaths >= 1) &&
    telemetry.tickErrors.length === 0 && telemetry.disconnects.length === 0
}

launch('ours', botRoot, configs.ours)
setTimeout(() => launch('mia', miaRoot, configs.mia), 10000)
const successTimer = setInterval(() => {
  if (succeeded) finish('launch-smash-and-recovery-observed')
}, 1000)
const stopTimer = setTimeout(() => finish('timeout'), durationSeconds * 1000)

function finish(reason) {
  if (finished) return
  finished = true
  clearInterval(successTimer)
  clearTimeout(stopTimer)
  command('ours', 'quit')
  command('mia', 'quit')
  const summary = {
    reason,
    ourName,
    miaName,
    launches: telemetry.launches,
    windBurstBounces: telemetry.bounces,
    smashAttackPaths: telemetry.smashAttackPaths,
    recoveries: telemetry.recoveries,
    tickErrors: telemetry.tickErrors,
    disconnects: telemetry.disconnects
  }
  summary.valid = telemetry.launches >= 1 && telemetry.recoveries >= 1 &&
    (telemetry.bounces >= 1 || telemetry.smashAttackPaths >= 1) &&
    telemetry.tickErrors.length === 0 && telemetry.disconnects.length === 0
  fs.writeFileSync(path.join(resultDir, `${base}-ours.log`), logs.ours)
  fs.writeFileSync(path.join(resultDir, `${base}-mia.log`), logs.mia)
  fs.writeFileSync(path.join(resultDir, `${base}.json`), `${JSON.stringify(summary, null, 2)}\n`)
  console.log(`RESULT ${JSON.stringify(summary)}`)
  if (!summary.valid) console.log('LIVE VERIFICATION INCOMPLETE')
  setTimeout(() => {
    for (const child of children) if (child.exitCode === null) child.kill('SIGTERM')
    process.exit(summary.valid ? 0 : 1)
  }, 2500).unref()
}

process.on('SIGINT', () => finish('SIGINT'))
process.on('SIGTERM', () => finish('SIGTERM'))
