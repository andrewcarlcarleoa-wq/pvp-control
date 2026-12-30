#!/usr/bin/env node
'use strict'

const fs = require('fs')
const path = require('path')
const readline = require('readline')
const { spawn } = require('child_process')

const DEFAULTS = {
  enabled: true,
  initialDelayMs: 5000,
  maxDelayMs: 120000,
  stableUptimeMs: 300000,
  jitterRatio: 0.2,
  maxRestarts: 0,
  stopTimeoutMs: 5000
}

function finiteNumber(value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, number))
}

function computeBackoff(failureCount, options = {}, random = Math.random) {
  const failures = Math.max(1, Math.floor(Number(failureCount) || 1))
  const initial = finiteNumber(options.initialDelayMs, DEFAULTS.initialDelayMs, { min: 1 })
  const maximum = Math.max(initial, finiteNumber(options.maxDelayMs, DEFAULTS.maxDelayMs, { min: 1 }))
  const ratio = finiteNumber(options.jitterRatio, DEFAULTS.jitterRatio, { min: 0, max: 0.95 })
  const base = Math.min(maximum, initial * Math.pow(2, failures - 1))
  const jittered = base * (1 + ((random() * 2) - 1) * ratio)
  return Math.max(1, Math.min(maximum, Math.round(jittered)))
}

function parseArgs(argv) {
  const options = { ...DEFAULTS, name: 'bot', dir: process.cwd(), stateFile: '' }
  let command = []
  const numeric = new Map([
    ['--initial-delay-ms', 'initialDelayMs'],
    ['--max-delay-ms', 'maxDelayMs'],
    ['--stable-uptime-ms', 'stableUptimeMs'],
    ['--jitter-ratio', 'jitterRatio'],
    ['--max-restarts', 'maxRestarts'],
    ['--stop-timeout-ms', 'stopTimeoutMs']
  ])

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--') {
      command = argv.slice(index + 1)
      break
    }
    if (argument === '--no-reconnect') {
      options.enabled = false
      continue
    }
    if (numeric.has(argument)) {
      const key = numeric.get(argument)
      const value = argv[++index]
      if (value == null) throw new Error(`${argument} requires a value`)
      options[key] = finiteNumber(value, options[key], { min: 0 })
      continue
    }
    if (['--name', '--dir', '--state-file'].includes(argument)) {
      const value = argv[++index]
      if (!value) throw new Error(`${argument} requires a value`)
      const key = argument === '--state-file' ? 'stateFile' : argument.slice(2)
      options[key] = value
      continue
    }
    throw new Error(`unknown supervisor argument: ${argument}`)
  }

  if (!command.length) {
    command = [process.execPath, 'src/index.js', '--config', 'config/bot.json']
  }
  options.dir = path.resolve(options.dir)
  options.stateFile = options.stateFile
    ? path.resolve(options.stateFile)
    : path.join(options.dir, 'runtime', 'supervisor.json')
  return { options, command }
}

class ReconnectSupervisor {
  constructor(options, command) {
    this.options = options
    this.command = command
    this.enabled = options.enabled && process.env.PVP_RECONNECT !== '0'
    this.child = null
    this.childStartedAt = 0
    this.run = 0
    this.failures = 0
    this.restarts = 0
    this.state = 'idle'
    this.stopping = false
    this.stopReason = ''
    this.restartTimer = null
    this.forceStopTimer = null
    this.input = null
    this.lastExit = null
    this.nextRestartAt = null
  }

  log(message) {
    process.stdout.write(`[${new Date().toISOString()}] [supervisor:${this.options.name}] ${message}\n`)
  }

  writeState(state = this.state, extra = {}) {
    this.state = state
    const data = {
      version: 1,
      name: this.options.name,
      state,
      supervisorPid: process.pid,
      childPid: this.child?.pid || null,
      run: this.run,
      failures: this.failures,
      restarts: this.restarts,
      reconnectEnabled: this.enabled,
      nextRestartAt: this.nextRestartAt,
      lastExit: this.lastExit,
      stopReason: this.stopReason || null,
      updatedAt: new Date().toISOString(),
      ...extra
    }
    try {
      fs.mkdirSync(path.dirname(this.options.stateFile), { recursive: true })
      const temporary = `${this.options.stateFile}.${process.pid}.tmp`
      fs.writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`)
      fs.renameSync(temporary, this.options.stateFile)
    } catch (error) {
      this.log(`could not write state file: ${error.message}`)
    }
  }

  start() {
    this.input = readline.createInterface({ input: process.stdin, terminal: false })
    this.input.on('line', line => this.handleInput(line))
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.once(signal, () => this.requestStop(signal))
    }
    this.log(`starting ${this.command.join(' ')}`)
    this.log(this.enabled
      ? `auto-reconnect enabled (initial ${this.options.initialDelayMs}ms, max ${this.options.maxDelayMs}ms)`
      : 'auto-reconnect disabled')
    this.spawnChild()
  }

  spawnChild() {
    if (this.stopping) return
    this.run += 1
    this.childStartedAt = Date.now()
    this.nextRestartAt = null
    const environment = {
      ...process.env,
      PVP_SUPERVISOR: '1',
      PVP_SUPERVISOR_RUN: String(this.run),
      PVP_SUPERVISOR_FAILURES: String(this.failures)
    }

    let child
    try {
      child = spawn(this.command[0], this.command.slice(1), {
        cwd: this.options.dir,
        env: environment,
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch (error) {
      this.log(`spawn failed: ${error.message}`)
      this.handleChildClose(null, 1, null)
      return
    }

    this.child = child
    this.writeState('running')
    this.log(`bot process started (run ${this.run}, pid ${child.pid})`)
    child.stdout.on('data', chunk => process.stdout.write(chunk))
    child.stderr.on('data', chunk => process.stderr.write(chunk))
    child.once('error', error => this.log(`process error: ${error.message}`))
    child.once('close', (code, signal) => this.handleChildClose(child, code, signal))
  }

  handleInput(line) {
    const trimmed = String(line || '').trim()
    if (/^(quit|exit)$/i.test(trimmed)) this.requestStop('console quit')
    if (this.child && this.child.stdin.writable) {
      this.child.stdin.write(`${line}\n`)
    } else if (trimmed) {
      this.log(`console command ignored while the bot is offline: ${trimmed.slice(0, 120)}`)
    }
  }

  handleChildClose(child, code, signal) {
    if (child && child !== this.child) return
    const uptimeMs = this.childStartedAt ? Date.now() - this.childStartedAt : 0
    this.child = null
    this.lastExit = {
      code: code == null ? null : code,
      signal: signal || null,
      uptimeMs,
      at: new Date().toISOString()
    }
    if (this.forceStopTimer) {
      clearTimeout(this.forceStopTimer)
      this.forceStopTimer = null
    }

    if (this.stopping) {
      this.finish(code == null ? 0 : code, 'stopped')
      return
    }

    this.log(`bot process exited (code=${code == null ? 'null' : code}, signal=${signal || 'none'}, uptime=${uptimeMs}ms)`)
    if (!this.enabled) {
      this.finish(code == null ? 0 : code, 'exited')
      return
    }

    if (uptimeMs >= this.options.stableUptimeMs) this.failures = 0
    if (this.options.maxRestarts > 0 && this.restarts >= this.options.maxRestarts) {
      this.log(`restart limit reached (${this.options.maxRestarts}); leaving the bot stopped`)
      this.finish(code == null ? 1 : code, 'exhausted')
      return
    }

    this.failures += 1
    this.restarts += 1
    const delay = computeBackoff(this.failures, this.options)
    this.nextRestartAt = Date.now() + delay
    this.writeState('waiting')
    this.log(`reconnect ${this.restarts} scheduled in ${delay}ms (consecutive failures ${this.failures})`)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      this.spawnChild()
    }, delay)
  }

  requestStop(reason) {
    if (this.stopping) return
    this.stopping = true
    this.stopReason = reason
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    this.nextRestartAt = null
    this.writeState('stopping')

    if (!this.child) {
      this.finish(0, 'stopped')
      return
    }

    if (reason !== 'console quit') {
      try { this.child.kill('SIGTERM') } catch (_) {}
    }
    this.forceStopTimer = setTimeout(() => {
      if (!this.child) return
      this.log(`bot did not stop after ${reason}; sending SIGKILL`)
      try { this.child.kill('SIGKILL') } catch (_) {}
    }, this.options.stopTimeoutMs)
  }

  finish(code, state) {
    if (this.restartTimer) clearTimeout(this.restartTimer)
    if (this.forceStopTimer) clearTimeout(this.forceStopTimer)
    this.restartTimer = null
    this.forceStopTimer = null
    this.nextRestartAt = null
    this.writeState(state)
    this.log(state === 'stopped' ? 'stopped without reconnecting' : `supervisor exiting (${state})`)
    if (this.input) this.input.close()
    process.exit(Number.isInteger(code) ? code : 0)
  }
}

function main() {
  let parsed
  try {
    parsed = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`supervisor: ${error.message}`)
    process.exit(2)
  }
  const supervisor = new ReconnectSupervisor(parsed.options, parsed.command)
  supervisor.start()
}

if (require.main === module) main()

module.exports = {
  DEFAULTS,
  ReconnectSupervisor,
  computeBackoff,
  finiteNumber,
  parseArgs
}
