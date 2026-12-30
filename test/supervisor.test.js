'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const test = require('node:test')

const { computeBackoff, parseArgs } = require('../supervisor')

const ROOT = path.resolve(__dirname, '..')
const SUPERVISOR = path.join(ROOT, 'supervisor.js')
const FIXTURE = path.join(__dirname, 'fixtures', 'fake-bot.js')

function temporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pvp-supervisor-'))
}

function launchSupervisor(directory, args = [], environment = {}) {
  const starts = path.join(directory, 'starts.jsonl')
  const state = path.join(directory, 'state.json')
  const child = spawn(process.execPath, [
    SUPERVISOR,
    '--name', 'test',
    '--dir', directory,
    '--state-file', state,
    '--stop-timeout-ms', '200',
    ...args,
    '--',
    process.execPath,
    FIXTURE,
    '--log', starts
  ], {
    cwd: directory,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PVP_RECONNECT: '1', ...environment }
  })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  return { child, starts, state, output: () => output }
}

function startsAt(file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}

function stateAt(file) {
  if (!fs.existsSync(file)) return {}
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

async function waitFor(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('timed out waiting for supervisor state')
    await new Promise(resolve => setTimeout(resolve, 15))
  }
}

function waitForExit(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
}

test('backoff doubles to a cap, applies bounded jitter, and never exceeds the cap', () => {
  const options = { initialDelayMs: 5000, maxDelayMs: 120000, jitterRatio: 0.2 }
  assert.equal(computeBackoff(1, options, () => 0.5), 5000)
  assert.equal(computeBackoff(2, options, () => 0.5), 10000)
  assert.equal(computeBackoff(3, options, () => 0.5), 20000)
  assert.equal(computeBackoff(4, options, () => 0.5), 40000)
  assert.equal(computeBackoff(5, options, () => 0.5), 80000)
  assert.equal(computeBackoff(6, options, () => 0.5), 120000)
  assert.equal(computeBackoff(20, options, () => 0.5), 120000)
  assert.equal(computeBackoff(1, options, () => 0), 4000)
  assert.equal(computeBackoff(1, options, () => 1), 6000)
})

test('arguments support a custom command and no-reconnect', () => {
  const parsed = parseArgs([
    '--name', 'mia',
    '--dir', '/tmp/example',
    '--initial-delay-ms', '25',
    '--max-restarts', '4',
    '--no-reconnect',
    '--', process.execPath, 'fake.js', '--flag'
  ])
  assert.equal(parsed.options.name, 'mia')
  assert.equal(parsed.options.initialDelayMs, 25)
  assert.equal(parsed.options.maxRestarts, 4)
  assert.equal(parsed.options.enabled, false)
  assert.deepEqual(parsed.command, [process.execPath, 'fake.js', '--flag'])
})

test('restarts after a disconnect and quit stops without another child', async t => {
  const directory = temporaryDirectory()
  const session = launchSupervisor(directory, [
    '--initial-delay-ms', '30',
    '--max-delay-ms', '60',
    '--stable-uptime-ms', '5000',
    '--jitter-ratio', '0'
  ])
  t.after(() => { if (session.child.exitCode === null) session.child.kill('SIGTERM') })
  const exited = waitForExit(session.child)

  await waitFor(() => startsAt(session.starts).length === 2)
  const starts = startsAt(session.starts)
  assert.equal(starts[0].run, 1)
  assert.equal(starts[1].run, 2)
  assert.ok(starts[1].at - starts[0].at >= 30, 'the second process waits for reconnect backoff')

  session.child.stdin.write('quit\n')
  const result = await exited
  assert.equal(result.code, 0)
  assert.equal(startsAt(session.starts).length, 2)
  assert.equal(stateAt(session.state).state, 'stopped')
  assert.match(session.output(), /reconnect 1 scheduled/)
  assert.match(session.output(), /stopped without reconnecting/)
})

test('quit during reconnect backoff cancels the pending restart', async t => {
  const directory = temporaryDirectory()
  const session = launchSupervisor(directory, [
    '--initial-delay-ms', '5000',
    '--max-delay-ms', '5000',
    '--jitter-ratio', '0'
  ])
  t.after(() => { if (session.child.exitCode === null) session.child.kill('SIGTERM') })
  const exited = waitForExit(session.child)

  await waitFor(() => stateAt(session.state).state === 'waiting')
  session.child.stdin.write('quit\n')
  const result = await exited
  assert.equal(result.code, 0)
  assert.equal(startsAt(session.starts).length, 1)
  assert.equal(stateAt(session.state).state, 'stopped')
  assert.match(session.output(), /reconnect 1 scheduled in 5000ms/)
})

test('PVP_RECONNECT=0 preserves one-shot behavior', async t => {
  const directory = temporaryDirectory()
  const session = launchSupervisor(directory, ['--initial-delay-ms', '10'], { PVP_RECONNECT: '0' })
  t.after(() => { if (session.child.exitCode === null) session.child.kill('SIGTERM') })
  const result = await waitForExit(session.child)

  assert.equal(result.code, 0)
  assert.equal(startsAt(session.starts).length, 1)
  assert.equal(stateAt(session.state).state, 'exited')
  assert.equal(stateAt(session.state).reconnectEnabled, false)
})
