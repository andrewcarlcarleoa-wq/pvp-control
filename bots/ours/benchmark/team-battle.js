// Team deathmatch: configurable mixed-architecture teams on the live benchmark.
// Defaults to ten bots versus five, with team protection and kit reclaims.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { PLAYSTYLES } = require('../../../pvp-control/core/dist/playstyles')

const mode = process.argv[2] || 'smp'
const durationSeconds = Math.max(30, Number(process.argv[3]) || 600)
const teamASize = Math.max(1, Number(process.env.TEAM_A) || 10)
const teamBSize = Math.max(1, Number(process.env.TEAM_B) || 5)
const label = process.argv[4] || `${teamASize}v${teamBSize}`
if (!['smp', 'nethpot'].includes(mode)) throw new Error('team-battle supports smp and nethpot')
if (teamASize + teamBSize > 20) throw new Error('the benchmark server has at most 20 player slots')
const kitClaim = mode === 'smp' ? 'smp' : 'nethpot'
const targetKills = Math.max(0, Number(process.env.TARGET_KILLS) || 0)
const botRoot = path.resolve(__dirname, '..')
const architectures = [
  { tag: 'ours', prefix: 'K1', root: botRoot },
  { tag: 'mia', prefix: 'MS', root: '/media/yui/E67C15877C1553A1/lpk/MiaEldarth-working' },
  { tag: 'eddie', prefix: 'ES', root: '/media/yui/E67C15877C1553A1/lpk/Eddielpck-working' },
  { tag: 'dash', prefix: 'DS', root: '/media/yui/E67C15877C1553A1/lpk/TheDashKiller2k' },
  { tag: 'jsk', prefix: 'JS', root: '/media/yui/E67C15877C1553A1/lpk/JSKMPotter3100' }
]
const outDir = path.join(__dirname, 'configs', 'team-battle')
const resultDir = path.join(__dirname, 'results')
fs.mkdirSync(outDir, { recursive: true })
fs.mkdirSync(resultDir, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const base = `${mode}-${label}-${stamp}`

function makeRoster() {
  const roster = []
  for (const [team, size] of [['A', teamASize], ['B', teamBSize]]) {
    for (let slot = 0; slot < size; slot += 1) {
      const architecture = architectures[slot % architectures.length]
      const id = `${team}${String(slot + 1).padStart(2, '0')}`
      const name = `${id}${architecture.prefix}${crypto.randomBytes(3).toString('hex')}`
      const styleKey = PLAYSTYLES[roster.length % PLAYSTYLES.length].key
      roster.push({ id, team, slot: slot + 1, name, styleKey, ...architecture })
    }
  }
  return roster
}

function prepare(baseConfig, bot, enemies, allies) {
  const config = baseConfig
  config.connection.username = bot.name
  config.connection.host = 'benchmark.playwithbao.com'
  config.connection.port = 46402
  config.connection.version = '1.21.11'
  config.serverJourney = { ...(config.serverJourney || {}), enabled: false }
  config.fusionLobby = { ...(config.fusionLobby || {}), enabled: false }
  config.fusionKit = { ...(config.fusionKit || {}), enabled: false }
  config.kitpvp = {
    ...(config.kitpvp || {}),
    enabled: false,
    autoJoin: false,
    autoJoinAfterAuth: false,
    behaviorAfterKit: 'none'
  }
  config.commands = { ...(config.commands || {}), owners: [], primaryOwner: '', ackInChat: false }
  config.backup = { ...(config.backup || {}), enabled: false }
  config.shopRefill = { ...(config.shopRefill || {}), enabled: false }
  config.combat = config.combat || {}
  config.combat.mode = mode
  config.combat.playstyle = { ...(config.combat.playstyle || {}), styleKey: bot.styleKey }
  config.combat.owner = { ...(config.combat.owner || {}), name: '' }
  config.combat.friends = allies
  config.combat.team = { ...(config.combat.team || {}), enabled: true, teammates: allies }
  config.combat.targetWhitelist = enemies
  config.combat.targetHostileMobs = false
  config.combat.maxTargetDistance = 64
  config.combat.idleWander = { ...(config.combat.idleWander || {}), enabled: false }
  config.combat.behavior = 'guard'
  config.combat.enabled = true
  config.combat.respawnKit = null
  config.combat.slowFallingCrossbow = { ...(config.combat.slowFallingCrossbow || {}), enabled: false }
  config.combat.blissGems = { ...(config.combat.blissGems || {}), enabled: false }
  config.debug = { ...(config.debug || {}), dashboard: true, dashboardMs: 2000 }
  return config
}

const roster = makeRoster()
for (const bot of roster) {
  const allies = roster.filter(other => other.team === bot.team && other.id !== bot.id).map(other => other.name)
  const enemies = roster.filter(other => other.team !== bot.team).map(other => other.name)
  const source = bot.tag === 'ours'
    ? path.join(__dirname, 'configs', `${mode}-ours.json`)
    : path.join(bot.root, 'config/bot.json')
  const config = prepare(JSON.parse(fs.readFileSync(source, 'utf8')), bot, enemies, allies)
  bot.configPath = path.join(outDir, `${base}-${bot.id}.json`)
  bot.allies = allies
  bot.enemies = enemies
  fs.writeFileSync(bot.configPath, JSON.stringify(config, null, 2))
}

if (process.env.PREPARE_ONLY === '1') {
  console.log(JSON.stringify({
    mode,
    durationSeconds,
    targetKills,
    teams: ['A', 'B'].map(team => ({
      team,
      bots: roster.filter(bot => bot.team === team).map(bot => ({
        id: bot.id,
        name: bot.name,
        architecture: bot.tag,
        styleKey: bot.styleKey,
        allies: bot.allies.length,
        enemies: bot.enemies.length
      }))
    }))
  }, null, 2))
  process.exit(0)
}

const logs = Object.fromEntries(roster.map(bot => [bot.id, '']))
const states = new Map(roster.map(bot => [bot.id, {
  bot,
  child: null,
  spawnedAt: 0,
  startedAt: 0,
  kitClaimed: false,
  kitClaimError: null,
  reclaimPending: false,
  reclaims: 0,
  deaths: 0,
  processExited: false
}]))
const children = []
const timers = new Set()
const deathLines = new Set()
const deathEvents = []
const friendlyFire = []
const scores = { A: 0, B: 0 }
const environmentalDeaths = { A: 0, B: 0 }
let combatStarted = false
let combatStartedAt = 0
let firstBlood = null
let finished = false
let stopTimer = null
let cancelReason = null

function schedule(work, delay) {
  const timer = setTimeout(() => {
    timers.delete(timer)
    work()
  }, delay)
  timers.add(timer)
  return timer
}

function launch(bot) {
  if (finished) return
  const state = states.get(bot.id)
  const args = bot.tag === 'ours'
    ? ['src/index.js', '--config', bot.configPath]
    : [path.join(__dirname, 'opponent-shim.js'), bot.root, bot.configPath]
  const child = spawn(process.execPath, args, {
    cwd: bot.root,
    env: { ...process.env, MC_SERVER_JOURNEY_RESUME_AFTER_PREMIUM: '0' },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  state.child = child
  children.push(child)
  const consume = chunk => {
    const text = chunk.toString()
    logs[bot.id] += text
    process.stdout.write(text.split('\n').filter(Boolean).map(line => `[${bot.id}] ${line}`).join('\n') + '\n')
    onOutput(bot, text)
  }
  child.stdout.on('data', consume)
  child.stderr.on('data', consume)
  child.on('error', error => { logs[bot.id] += `\nPROCESS ERROR: ${error.message}\n` })
  child.on('exit', (code, signal) => {
    if (!finished) {
      state.processExited = true
      console.log(`[harness] ${bot.id} process exited early (code=${code}, signal=${signal})`)
    }
  })
}

function command(bot, value) {
  const child = states.get(bot.id)?.child
  if (child && !child.killed && child.exitCode === null) child.stdin.write(`${value}\n`)
}

function beginKitSequence(bot) {
  const state = states.get(bot.id)
  command(bot, 'stop')
  schedule(() => command(bot, `cmd kit claim ${kitClaim}`), 500)
  schedule(() => {
    command(bot, 'start')
    state.startedAt = Date.now()
    maybeStart()
  }, 3500)
}

function maybeStart() {
  if (combatStarted || ![...states.values()].every(state => state.startedAt)) return
  const latestStart = Math.max(...[...states.values()].map(state => state.startedAt))
  if (Date.now() - latestStart < 1500) {
    schedule(maybeStart, 500)
    return
  }
  combatStarted = true
  combatStartedAt = Date.now()
  for (const bot of roster) command(bot, 'guard')
  console.log(`[harness] all ${roster.length} bots ready; starting ${teamASize}v${teamBSize} team deathmatch`)
  stopTimer = setTimeout(() => finish(false), durationSeconds * 1000)
}

function findDeath(line) {
  for (const victim of roster) {
    for (const phrase of [' was slain by ', ' was shot by ', ' was killed by ', ' was defeated by ']) {
      const marker = `${victim.name}${phrase}`
      if (!line.includes(marker)) continue
      const remainder = line.slice(line.indexOf(marker) + marker.length)
      const killer = roster.find(bot => remainder.startsWith(bot.name)) || null
      return { victim, killer }
    }
    for (const phrase of [
      ' tried to swim in lava', ' burned to death', ' fell ', ' died',
      ' was killed', ' suffocated', ' blew up', ' hit the ground too hard'
    ]) {
      if (line.includes(`${victim.name}${phrase}`)) return { victim, killer: null }
    }
  }
  return null
}

function reclaim(victim) {
  const state = states.get(victim.id)
  if (!state || state.reclaimPending || !state.kitClaimed) return
  state.reclaimPending = true
  state.reclaims += 1
  console.log(`[harness] ${victim.id} died; reclaiming ${kitClaim}`)
  beginKitSequence(victim)
  schedule(() => { state.reclaimPending = false }, 5000)
}

function recordDeath(line) {
  const death = findDeath(line)
  if (!death) return
  const key = line.trim()
  if (deathLines.has(key)) return
  deathLines.add(key)
  const { victim, killer } = death
  states.get(victim.id).deaths += 1
  let creditedTeam = null
  if (killer) {
    if (killer.team === victim.team) {
      friendlyFire.push({ victim: victim.name, killer: killer.name, team: victim.team, line: line.trim() })
    } else {
      scores[killer.team] += 1
      creditedTeam = killer.team
    }
  } else {
    environmentalDeaths[victim.team] += 1
  }
  if (!firstBlood) firstBlood = killer ? `${killer.team}:${killer.name}` : `${victim.team}:${victim.name}:environment`
  const event = {
    victim: victim.name,
    victimTeam: victim.team,
    killer: killer?.name || null,
    killerTeam: killer?.team || null,
    creditedTeam,
    line: line.trim()
  }
  deathEvents.push(event)
  console.log(`[harness] death ${victim.id}${killer ? ` by ${killer.id}` : ' (environment)'}; score A=${scores.A} B=${scores.B}`)
  reclaim(victim)
}

function onOutput(bot, text) {
  const state = states.get(bot.id)
  if (!state) return
  if (text.includes('Spawned as ') && !state.spawnedAt) {
    state.spawnedAt = Date.now()
    beginKitSequence(bot)
  }
  if (/Kit .* received/i.test(text)) state.kitClaimed = true
  if (/enough space in your inventory/i.test(text)) state.kitClaimError = 'inventory-full'
  for (const line of text.split('\n')) recordDeath(line)
  maybeStart()
}

const launchOrder = []
for (let index = 0; index < Math.max(teamASize, teamBSize); index += 1) {
  const a = roster.find(bot => bot.team === 'A' && bot.slot === index + 1)
  const b = roster.find(bot => bot.team === 'B' && bot.slot === index + 1)
  if (a) launchOrder.push(a)
  if (b) launchOrder.push(b)
}
launchOrder.forEach((bot, index) => schedule(() => launch(bot), index * 5000))
console.log(`[harness] launching ${teamASize} Team A bots versus ${teamBSize} Team B bots with 5s join stagger`)

const scoreTimer = setInterval(() => {
  if (targetKills && (scores.A >= targetKills || scores.B >= targetKills)) finish(false)
}, 1000)
const progressTimer = setInterval(() => {
  if (combatStarted) {
    const elapsed = Math.round((Date.now() - combatStartedAt) / 1000)
    console.log(`[harness] ${elapsed}s score A=${scores.A} B=${scores.B}; deaths A=${[...states.values()].filter(s => s.bot.team === 'A').reduce((n, s) => n + s.deaths, 0)} B=${[...states.values()].filter(s => s.bot.team === 'B').reduce((n, s) => n + s.deaths, 0)}`)
  }
}, 30000)
const setupTimer = setTimeout(() => {
  if (!combatStarted) {
    cancelReason = 'setup-timeout'
    finish(true)
  }
}, 180000)

function finish(cancelled) {
  if (finished) return
  finished = true
  clearInterval(scoreTimer)
  clearInterval(progressTimer)
  clearTimeout(setupTimer)
  if (stopTimer) clearTimeout(stopTimer)
  for (const timer of timers) clearTimeout(timer)
  for (const bot of roster) command(bot, 'quit')

  const all = Object.values(logs).join('\n')
  const teamSummary = ['A', 'B'].map(team => {
    const members = roster.filter(bot => bot.team === team)
    return {
      team,
      size: members.length,
      kills: scores[team],
      deaths: members.reduce((total, bot) => total + states.get(bot.id).deaths, 0),
      environmentalDeaths: environmentalDeaths[team],
      bots: members.map(bot => ({
        id: bot.id,
        name: bot.name,
        architecture: bot.tag,
        kitClaimed: states.get(bot.id).kitClaimed,
        kitClaimError: states.get(bot.id).kitClaimError,
        reclaims: states.get(bot.id).reclaims,
        deaths: states.get(bot.id).deaths
      }))
    }
  })
  const unexpectedDisconnect = /Server closed|socketClosed/i.test(all) ||
    [...states.values()].some(state => state.processExited)
  const summary = {
    mode,
    label,
    durationSeconds,
    targetKills: targetKills || null,
    combatStarted,
    combatStartedAt: combatStartedAt ? new Date(combatStartedAt).toISOString() : null,
    cancelled: Boolean(cancelled),
    cancelReason,
    teams: teamSummary,
    winner: scores.A === scores.B ? null : scores.A > scores.B ? 'A' : 'B',
    firstBlood,
    deathEvents,
    friendlyFire,
    invalidMovement: /invalid_player_movement/i.test(all),
    keepaliveTimeout: /client timed out after/i.test(all),
    unexpectedDisconnect
  }
  summary.valid = summary.combatStarted && !summary.cancelled && !summary.invalidMovement &&
    !summary.keepaliveTimeout && !summary.unexpectedDisconnect &&
    [...states.values()].every(state => state.kitClaimed && !state.kitClaimError) &&
    summary.friendlyFire.length === 0

  for (const bot of roster) {
    fs.writeFileSync(path.join(resultDir, `${base}-${bot.id}.log`), logs[bot.id])
  }
  fs.writeFileSync(path.join(resultDir, `${base}.json`), `${JSON.stringify(summary, null, 2)}\n`)
  console.log(`RESULT ${JSON.stringify(summary)}`)
  if (!summary.valid) console.log('ROUND INVALID: exclude this result from rating evidence')
  setTimeout(() => {
    for (const child of children) if (child.exitCode === null) child.kill('SIGTERM')
  }, 2500).unref()
}

process.on('SIGINT', () => {
  cancelReason = 'SIGINT'
  finish(true)
})
process.on('SIGTERM', () => {
  cancelReason = 'SIGTERM'
  finish(true)
})
