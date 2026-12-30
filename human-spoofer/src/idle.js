'use strict'

const {
  DEG_TO_RAD,
  clamp,
  randomBetween,
  randomInt,
  sleep,
  nowMs
} = require('./util')

// Idle presence. A real player is never perfectly still: they glance around,
// fidget, tap sneak, or jump while waiting. These actions only run when the
// bot is genuinely idle (no active target, no movement controls, and no aim
// updates in the last lookQuietMs), so they can never fight the combat loop.

class IdleBehavior {
  constructor (bot, config = {}, hooks = {}) {
    this.bot = bot
    this.config = config
    this.hooks = hooks // { isBusy() }
    this.enabled = config.enabled !== false
    this.timer = null
    this.nextActionAt = 0
    this.startedAt = 0
    this.actions = 0
    this.lastAction = null
    this.lastActionAt = 0
    this.busyAction = false
    this.stopped = false
    this.lastLookPacketAt = 0
    this.lastLookDeltaPixels = 0
  }

  start () {
    if (!this.enabled || this.timer) return
    this.stopped = false
    this.startedAt = nowMs()
    this.nextActionAt = this.startedAt + randomBetween(3500, 7000)
    this.timer = setInterval(() => this.tick().catch(() => {}), 1000)
    if (this.timer.unref) this.timer.unref()
  }

  stop () {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  configure (config = {}) {
    if (typeof config.enabled === 'boolean') this.enabled = config.enabled
    if (!this.enabled) this.stop()
  }

  // Feed the quiet heuristic from the packet hook.
  noteLookPacket (deltaPixels) {
    this.lastLookPacketAt = nowMs()
    this.lastLookDeltaPixels = deltaPixels
  }

  ready () {
    if (!this.enabled || this.stopped || this.busyAction) return false
    const bot = this.bot
    if (!bot?.entity) return false
    if (bot._client && bot._client.state && bot._client.state !== 'play') return false
    if (Number.isFinite(bot.health) && bot.health <= 0) return false
    if (this.hooks.isBusy && this.hooks.isBusy()) return false

    if (this.config.onlyWhenStill !== false) {
      const controls = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']
      for (const control of controls) {
        try {
          if (typeof bot.getControlState === 'function' && bot.getControlState(control)) return false
        } catch (_) {}
      }
    }

    // Suppress when the aim pipeline just moved the view: the bot is tracking
    // or the player is actively doing something.
    const quietMs = Number(this.config.lookQuietMs ?? 1500)
    if (this.lastLookPacketAt && nowMs() - this.lastLookPacketAt < quietMs) return false
    if (nowMs() < this.nextActionAt) return false
    return true
  }

  async tick () {
    if (!this.ready()) return
    this.nextActionAt = nowMs() + randomBetween(
      Math.max(1500, Number(this.config.minIntervalMs) || 5000),
      Math.max(3000, Number(this.config.maxIntervalMs) || 14000)
    )
    await this.performAction()
  }

  async performAction () {
    if (this.busyAction) return
    const roll = Math.random()
    const glanceChance = Number(this.config.glanceChance ?? 0.62)
    const fidgetChance = Number(this.config.fidgetChance ?? 0.2)
    const sneakChance = Number(this.config.sneakChance ?? 0.1)
    const jumpChance = Number(this.config.jumpChance ?? 0.04)

    let action = 'idle'
    if (roll < glanceChance) action = 'glance'
    else if (roll < glanceChance + fidgetChance) action = 'fidget'
    else if (roll < glanceChance + fidgetChance + sneakChance) action = 'sneak'
    else if (roll < glanceChance + fidgetChance + sneakChance + jumpChance) action = 'jump'
    else return

    this.actions++
    this.lastAction = action
    this.lastActionAt = nowMs()

    try {
      if (action === 'glance') return await this.glance()
      if (action === 'fidget') return await this.fidget()
      if (action === 'sneak') return await this.sneakTap()
      if (action === 'jump') return await this.jumpTap()
    } catch (_) {
      // The bot may have despawned mid-action; nothing to recover.
    }
  }

  async glance () {
    this.busyAction = true
    try {
      const bot = this.bot
      const entity = bot.entity
      if (!entity) return

      const maxYaw = Number(this.config.maxYawDeg ?? 12)
      const maxPitch = Number(this.config.maxPitchDeg ?? 6)
      const sign = Math.random() < 0.5 ? -1 : 1
      const yawDelta = DEG_TO_RAD * sign * randomBetween(1.5, Math.max(2, maxYaw))
      const pitchDelta = DEG_TO_RAD * (Math.random() < 0.5 ? -1 : 1) * randomBetween(0.5, Math.max(1, maxPitch))

      const startYaw = Number(entity.yaw) || 0
      const startPitch = Number(entity.pitch) || 0
      const steps = randomInt(4, 8)

      for (let index = 1; index <= steps; index++) {
        if (this.stopped || !this.readyForStep()) return
        const t = index / steps
        const eased = t * t * (3 - 2 * t) // smooth human saccade
        const yaw = startYaw + yawDelta * eased
        const pitch = clamp(startPitch + pitchDelta * eased, -1.25, 1.25)
        await this.bot.look(yaw, pitch, true)
        await sleep(randomInt(18, 36))
      }

      // Humans tend to hold the glance for a moment before returning.
      await sleep(randomBetween(350, 1600))
      if (this.stopped || !this.readyForStep()) return

      const returnFraction = randomBetween(0.2, 0.65)
      const currentYaw = Number(this.bot.entity.yaw) || startYaw
      const currentPitch = Number(this.bot.entity.pitch) || startPitch
      await this.bot.look(
        currentYaw - yawDelta * returnFraction,
        clamp(currentPitch - pitchDelta * returnFraction, -1.25, 1.25),
        true
      )
    } finally {
      this.busyAction = false
    }
  }

  async fidget () {
    this.busyAction = true
    try {
      const entity = this.bot.entity
      if (!entity || this.stopped) return
      const maxYaw = Number(this.config.maxFidgetYawDeg ?? 1.2)
      const delta = DEG_TO_RAD * (Math.random() < 0.5 ? -1 : 1) * randomBetween(0.15, Math.max(0.2, maxYaw))
      await this.bot.look((Number(entity.yaw) || 0) + delta, Number(entity.pitch) || 0, true)
    } finally {
      this.busyAction = false
    }
  }

  async sneakTap () {
    this.busyAction = true
    try {
      if (this.stopped || !this.readyForStep()) return
      this.bot.setControlState('sneak', true)
      await sleep(randomBetween(120, 380))
    } finally {
      try { this.bot.setControlState('sneak', false) } catch (_) {}
      this.busyAction = false
    }
  }

  async jumpTap () {
    this.busyAction = true
    try {
      const entity = this.bot.entity
      if (this.stopped || !entity?.onGround || !this.readyForStep()) return
      this.bot.setControlState('jump', true)
      await sleep(randomBetween(90, 140))
    } finally {
      try { this.bot.setControlState('jump', false) } catch (_) {}
      this.busyAction = false
    }
  }

  readyForStep () {
    if (this.stopped) return false
    if (this.hooks.isBusy && this.hooks.isBusy()) return false
    const bot = this.bot
    if (!bot?.entity) return false
    if (Number.isFinite(bot.health) && bot.health <= 0) return false
    if (this.config.onlyWhenStill !== false) {
      const controls = ['forward', 'back', 'left', 'right', 'sprint']
      for (const control of controls) {
        try {
          if (typeof bot.getControlState === 'function' && bot.getControlState(control)) return false
        } catch (_) {}
      }
    }
    return true
  }

  status () {
    return {
      enabled: this.enabled,
      actions: this.actions,
      lastAction: this.lastAction,
      lastActionAgeMs: this.lastActionAt ? nowMs() - this.lastActionAt : null,
      quietForMs: this.lastLookPacketAt ? nowMs() - this.lastLookPacketAt : null
    }
  }
}

module.exports = { IdleBehavior }