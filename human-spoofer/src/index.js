'use strict'

const fs = require('fs')
const path = require('path')
const { RotationSpoofer } = require('./rotation')
const { IdleBehavior } = require('./idle')
const { BrandSpoofer } = require('./brand')
const { nowMs, randomBetween } = require('./util')

const VERSION = '1.0.0'

// Wire-level human spoofer for Mineflayer clients.
//
//   const HumanSpoofer = require('./human-spoofer')
//   const spoofer = new HumanSpoofer(bot, config)
//   spoofer.start()
//
// It never replaces fight logic. It only adjusts packets and ambient behavior:
//   - outgoing look / position_look rotations are quantized to the mouse-count
//     grid of a chosen vanilla sensitivity (the anti-GCD signature of bots),
//   - optional whole-pixel hand tremor,
//   - idle glances, fidgets, sneak taps and jumps while the bot is otherwise
//     still,
//   - a vanilla-shaped client settings packet after login,
//   - optional small attack-packet jitter (default off; it delays the hit by a
//     few milliseconds and should only be enabled if latency permits).
class HumanSpoofer {
  constructor (bot, config = {}) {
    this.bot = bot
    this.config = config
    this.version = VERSION
    this.enabled = config.enabled !== false
    this.startedAt = 0
    this.stopped = false

    this.rotation = new RotationSpoofer(config.rotation || {})
    this.idle = new IdleBehavior(bot, config.idle || {}, {
      isBusy: () => this.isBusy()
    })
    this.brand = new BrandSpoofer(bot, config.brand || {})

    this.installed = false
    this.originalWrite = null
    this.wrappedWrite = null
    this.errors = 0
    this.attackJitterApplied = 0
    this.statusTimer = null
    this.lastStatusWriteAt = 0

    // An optional external predicate lets the host bot say "combat is active".
    // When absent, idle actions are gated by control states and the quiet timer.
    this.busyPredicate = typeof config.isBusy === 'function' ? config.isBusy : null
  }

  start () {
    if (this.startedAt && !this.stopped) return this
    this.stopped = false
    this.startedAt = nowMs()
    if (this.enabled) {
      this._installWriteHook()
      this.idle.start()
      this.brand.start()
    }
    this._startStatusWriter()
    return this
  }

  stop () {
    this.stopped = true
    this.idle.stop()
    this.brand.stop()
    this._restoreWriteHook()
    if (this.statusTimer) clearInterval(this.statusTimer)
    this.statusTimer = null
    this._writeStatus()
    return this
  }

  setEnabled (enabled) {
    this.enabled = Boolean(enabled)
    if (this.stopped) return this.enabled
    if (this.enabled) {
      this._installWriteHook()
      this.idle.start()
      this.brand.start()
    } else {
      this.idle.stop()
      this.brand.stop()
    }
    this._writeStatus()
    return this.enabled
  }

  configure (config = {}) {
    this.config = { ...this.config, ...config }
    if (config.rotation) this.rotation.configure(config.rotation)
    if (config.idle) this.idle.configure(config.idle)
    if (config.brand) {
      this.brand.stop()
      Object.assign(this.brand.config, config.brand)
      if (this.enabled && !this.stopped && config.brand.enabled !== false) this.brand.start()
    }
    if (typeof config.enabled === 'boolean') this.setEnabled(config.enabled)
    if (typeof config.isBusy === 'function') this.busyPredicate = config.isBusy
  }

  isBusy () {
    if (this.busyPredicate) {
      try {
        if (this.busyPredicate()) return true
      } catch (_) {}
    }
    return false
  }

  _installWriteHook () {
    const client = this.bot?._client
    if (!client || typeof client.write !== 'function') return
    if (this.installed) return
    this.installed = true
    // Keep the raw reference for restore, and a bound copy for calling, so that
    // stop() puts back the exact function object other modules may hold.
    this.originalWrite = client.write
    this.previousWrite = client.write.bind(client)
    const previous = this.previousWrite
    const self = this
    this.wrappedWrite = function humanSpooferWrite (name, packet) {
      let outgoing = packet
      try {
        outgoing = self._transformPacket(name, packet)
        if (outgoing === null) return true
      } catch (_) {
        self.errors++
        outgoing = packet
      }
      return previous(name, outgoing)
    }
    client.write = this.wrappedWrite
  }

  _restoreWriteHook () {
    const client = this.bot?._client
    if (!client) return
    // If another module wrapped our function (for example the bot's tick_end
    // patch), we cannot safely unwrap from here. The hook stays installed but
    // _transformPacket becomes a pass-through while stopped/disabled.
    if (client.write === this.wrappedWrite) {
      client.write = this.originalWrite
      this.installed = false
      this.wrappedWrite = null
      this.previousWrite = null
    }
  }

  _transformPacket (name, packet) {
    if (this.stopped || !this.enabled) return packet
    if (!packet || typeof packet !== 'object') return packet

    if (name === 'look' || name === 'position_look') {
      const beforeYaw = Number(packet.yaw)
      const beforePitch = Number(packet.pitch)
      const spoofed = this.rotation.spoof(packet)
      const yawDelta = Math.abs(Number(spoofed.yaw) - beforeYaw)
      if (Number.isFinite(yawDelta)) this.idle.noteLookPacket(yawDelta)
      return spoofed
    }

    if (name === 'attack' && this.config.input?.enabled === true) {
      const maxJitter = Math.max(0, Number(this.config.input.attackJitterMs) || 0)
      if (maxJitter > 0 && this.previousWrite) {
        const delay = Math.round(randomBetween(0, maxJitter))
        if (delay > 0) {
          this.attackJitterApplied++
          const target = this.previousWrite
          setTimeout(() => {
            try { target('attack', packet) } catch (_) {}
          }, delay)
          return null // swallow the immediate write; the delayed one replaces it
        }
      }
    }

    return packet
  }

  _startStatusWriter () {
    const file = this.config.statusFile
    if (file === false) return
    const interval = Math.max(2000, Number(this.config.statusIntervalMs) || 15000)
    this.statusTimer = setInterval(() => this._writeStatus(), interval)
    if (this.statusTimer.unref) this.statusTimer.unref()
    this._writeStatus()
  }

  statusFile () {
    const configured = this.config.statusFile
    if (configured === false) return null
    const file = typeof configured === 'string' && configured.trim()
      ? configured
      : path.join('runtime', 'human-spoofer.json')
    return path.resolve(process.cwd(), file)
  }

  _writeStatus () {
    const file = this.statusFile()
    if (!file) return
    const data = this.status()
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
      this.lastStatusWriteAt = nowMs()
    } catch (_) {
      // Status output is best-effort; a read-only runtime must not break the bot.
    }
  }

  status () {
    return {
      version: this.version,
      enabled: this.enabled,
      active: this.enabled && !this.stopped,
      stopped: this.stopped,
      username: this.bot?.username || null,
      startedAt: this.startedAt || null,
      updatedAt: nowMs(),
      errors: this.errors,
      rotation: this.rotation.stats(),
      idle: this.idle.status(),
      brand: this.brand.status(),
      attackJitterApplied: this.attackJitterApplied
    }
  }
}

// Mineflayer plugin form:
//   bot.loadPlugin(require('./human-spoofer').plugin)
function plugin (bot, options = {}) {
  const config = options.humanSpoofer || options
  const spoofer = new HumanSpoofer(bot, config)
  spoofer.start()
  bot.humanSpoofer = spoofer
  return spoofer
}

function attach (bot, config = {}) {
  if (bot?.humanSpoofer instanceof HumanSpoofer) return bot.humanSpoofer
  const spoofer = new HumanSpoofer(bot, config)
  spoofer.start()
  bot.humanSpoofer = spoofer
  return spoofer
}

module.exports = HumanSpoofer
module.exports.HumanSpoofer = HumanSpoofer
module.exports.plugin = plugin
module.exports.attach = attach
module.exports.VERSION = VERSION