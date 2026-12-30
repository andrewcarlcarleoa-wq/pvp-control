const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { PLAYSTYLES } = require('../../../pvp-control/core/dist/playstyles')

const mode = process.argv[2] || 'smp'
const durationSeconds = Math.max(15, Number(process.argv[3]) || 60)
const label = process.argv[4] || 'round-1'
if (!['smp', 'uhc', 'nethpot'].includes(mode)) throw new Error('mode must be smp, uhc, or nethpot')

const ourName = process.env.OUR_BOT_NAME || 'PvPBenchmarkBot'
const miaName = process.env.MIA_BOT_NAME || 'MiaHT4'
const botRoot = path.resolve(__dirname, '..')
const miaRoot = process.env.MIA_ROOT || '/media/yui/E67C15877C1553A1/lpk/MiaEldarth-working'
const resultDir = path.join(__dirname, 'results')
fs.mkdirSync(resultDir, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const base = `${mode}-${label}-${stamp}`
const logs = { ours: '', mia: '' }
const children = []
const state = {
  ours: { spawnedAt: 0, kitClaimed: false, startedAt: 0 },
  mia: { spawnedAt: 0, kitClaimed: false, startedAt: 0, reclaimPending: false, reclaims: 0 }
}
let attackSent = false
let firstBlood = null
let firstBloodAt = 0

function launch(name, cwd, config) {
  const style = name === 'ours' ? PLAYSTYLES[0] : PLAYSTYLES[1]
  const styled = JSON.parse(fs.readFileSync(config, 'utf8'))
  styled.combat = styled.combat || {}
  styled.combat.playstyle = { ...(styled.combat.playstyle || {}), styleKey: style.key }
  const styledConfig = path.join(__dirname, 'configs', `${mode}-${name}-${process.pid}-styled.json`)
  fs.writeFileSync(styledConfig, JSON.stringify(styled, null, 2))
  const child = spawn(process.execPath, ['src/index.js', '--config', styledConfig], {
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
  child.on('error', error => {
    logs[name] += `\nPROCESS ERROR: ${error.message}\n`
  })
  return child
}

function command(child, value) {
  if (child && !child.killed && child.exitCode === null) child.stdin.write(`${value}\n`)
}

function onOutput(name, text) {
  const botState = state[name]
  if (!botState) return
  if (text.includes('Spawned as ') && !botState.spawnedAt) {
    botState.spawnedAt = Date.now()
    beginKitSequence(name, children[name === 'ours' ? 0 : 1])
  }
  if (/Kit .* received/i.test(text)) botState.kitClaimed = true
  // A full inventory makes PlayerKits reject the claim. The round then runs
  // with leftover/auto-granted gear and its kills must not count as evidence.
  if (/enough space in your inventory/i.test(text)) botState.kitClaimError = 'inventory-full'
  if (!firstBlood) {
    if (text.includes(`${miaName} was slain by ${ourName}`)) {
      firstBlood = 'ours'
      firstBloodAt = Date.now()
    } else if (text.includes(`${ourName} was slain by ${miaName}`)) {
      firstBlood = 'mia'
      firstBloodAt = Date.now()
    }
  }
  if (name === 'ours') maybeReclaimReference(text)
  maybeAttack()
}

function maybeReclaimReference(text) {
  if (!kitClaim || process.env.MIA_USE_OURS === '1' || process.env.RECLAIM_REFERENCE_ON_DEATH === '0') return
  if (state.mia.reclaimPending || !state.mia.kitClaimed) return
  // Lava, bow and fall deaths also leave the reference without a kit.
  const deathPattern = new RegExp(`${miaName} (was slain by|was shot by|tried to swim in lava|burned to death|fell |died)`)
  if (!deathPattern.test(text)) return

  // The reference bot does not reclaim after dying. Without a kit reset, later
  // kills are spawn-farming a naked opponent and must not be read as a 20-0
  // demonstration of skill. Reset both fighters for a fair next life.
  state.mia.reclaimPending = true
  state.mia.reclaims++
  console.log(`[harness] ${miaName} died; resetting both fighters with a fresh ${kitClaim} kit`)
  command(childRef('ours'), 'stop')
  beginKitSequence('mia', childRef('mia'))
  setTimeout(() => {
    command(childRef('ours'), 'start')
    state.mia.reclaimPending = false
  }, 5000)
}

function beginKitSequence(name, child) {
  if (!kitClaim) {
    state[name].startedAt = Date.now()
    maybeAttack()
    return
  }
  // Combat must be off while the claim command runs, otherwise the kit command
  // is ignored or the bot fights with an empty hotbar.
  command(child, 'stop')
  setTimeout(() => command(child, `cmd kit claim ${kitClaim}`), 500)
  setTimeout(() => {
    command(child, 'start')
    state[name].startedAt = Date.now()
    maybeAttack()
  }, 3500)
}

const kitClaim = mode === 'uhc' ? 'UHC' : mode === 'nethpot' ? 'nethpot' : mode === 'smp' ? 'smp' : null

function maybeAttack() {
  if (attackSent) return
  if (!state.ours.startedAt || !state.mia.startedAt) return
  // Give both clients a further 1.5 s so the claim inventory sync and weapon
  // equipment settle before the first hit.
  if (Date.now() - state.ours.startedAt < 1500 || Date.now() - state.mia.startedAt < 1500) {
    setTimeout(maybeAttack, 500)
    return
  }
  attackSent = true
  command(childRef('ours'), `attack ${miaName}`)
  command(childRef('mia'), `attack ${ourName}`)
}

function childRef(name) {
  return children[name === 'ours' ? 0 : 1]
}

const ours = launch('ours', botRoot, path.join(__dirname, 'configs', `${mode}-ours.json`))
let mia = null
const miaLaunchTimer = setTimeout(() => {
  mia = launch('mia', miaRoot, path.join(__dirname, 'configs', `${mode}-mia.json`))
}, 12000)

function stop() {
  command(ours, 'quit')
  command(mia, 'quit')
  setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGTERM')
    }
  }, 2500).unref()
}

const statusTimer = setInterval(() => {
  command(ours, 'status')
  command(mia, 'status')
}, 20000)
let finished = false
function finish() {
  if (finished) return
  finished = true
  clearInterval(statusTimer)
  clearInterval(scoreTimer)
  clearTimeout(miaLaunchTimer)
  clearTimeout(stopTimer)
  stop()
  const all = `${logs.ours}\n${logs.mia}`
  const ourKillText = `${miaName} was slain by ${ourName}`
  const miaKillText = `${ourName} was slain by ${miaName}`
  const ourKill = all.includes(ourKillText)
  const miaKill = all.includes(miaKillText)
  const count = (text, needle) => text.split(needle).length - 1
  const summary = {
    mode,
    label,
    ourName,
    miaName,
    durationSeconds,
    targetKills: Math.max(0, Number(process.env.FIRST_TO) || 0) || null,
    ourKills: count(logs.ours, ourKillText),
    miaKills: count(logs.ours, miaKillText),
    ourOtherDeaths: count(logs.ours, `${ourName} was shot by`),
    miaOtherDeaths: count(logs.ours, `${miaName} was shot by`),
    ourTargetAcquired: logs.ours.includes(`Target acquired: ${miaName}`),
    miaTargetAcquired: logs.mia.includes(`Target acquired: ${ourName}`),
    ourKitClaimed: kitClaim ? state.ours.kitClaimed : null,
    miaKitClaimed: kitClaim ? state.mia.kitClaimed : null,
    ourKitClaimError: state.ours.kitClaimError || null,
    miaKitClaimError: state.mia.kitClaimError || null,
    referenceKitReclaims: state.mia.reclaims,
    firstBlood,
    firstBloodAt: firstBloodAt ? new Date(firstBloodAt).toISOString() : null,
    combatStarted: attackSent,
    invalidMovement: /invalid_player_movement/i.test(all),
    keepaliveTimeout: /client timed out after/i.test(all),
    // A server restart/disconnect is not a completed duel, even if kits landed.
    unexpectedDisconnect: /Server closed|socketClosed/i.test(all),
    ourKill,
    miaKill
  }
  // Only clean, real-kit rounds are evidence for a tier rating.
  summary.valid = summary.combatStarted && !summary.invalidMovement && !summary.keepaliveTimeout &&
    !summary.unexpectedDisconnect && !summary.ourKitClaimError && !summary.miaKitClaimError &&
    (!kitClaim || (summary.ourKitClaimed && summary.miaKitClaimed))
  fs.writeFileSync(path.join(resultDir, `${base}-ours.log`), logs.ours)
  fs.writeFileSync(path.join(resultDir, `${base}-mia.log`), logs.mia)
  fs.writeFileSync(path.join(resultDir, `${base}.json`), `${JSON.stringify(summary, null, 2)}\n`)
  console.log(`RESULT ${JSON.stringify(summary)}`)
  if (!summary.valid) console.log('ROUND INVALID: exclude these kills from rating evidence')
}

const stopTimer = setTimeout(finish, durationSeconds * 1000)
const firstTo = Math.max(0, Number(process.env.FIRST_TO) || 0)
const scoreTimer = setInterval(() => {
  if (!firstTo) return
  const ourKills = logs.ours.split(`${miaName} was slain by ${ourName}`).length - 1
  const miaKills = logs.ours.split(`${ourName} was slain by ${miaName}`).length - 1
  if (ourKills >= firstTo || miaKills >= firstTo) finish()
}, 1000)

process.on('SIGINT', () => {
  clearTimeout(miaLaunchTimer)
  clearTimeout(stopTimer)
  clearInterval(statusTimer)
  stop()
})
