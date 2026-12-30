'use strict'

const { clamp, randomBetween, nowMs } = require('./util')

// Client settings spoofing. Vanilla clients announce a reasonable locale, view
// distance, skin parts and main hand; bots that forget to send a settings
// packet or send obvious defaults can be fingerprinted. We re-send a normal
// settings packet shortly after login, mimicking a player whose client applies
// its options after the world joins.

const CHAT_FLAGS = { enabled: 0, commandsOnly: 1, disabled: 2 }
const MAIN_HAND = { left: 0, right: 1 }

class BrandSpoofer {
  constructor (bot, config = {}) {
    this.bot = bot
    this.config = config
    this.sent = 0
    this.lastSentAt = 0
    this.timer = null
    this.loginHandler = null
    this.pendingSend = null
    this.installed = false
  }

  start () {
    if (this.config.enabled === false || this.installed) return
    this.installed = true
    const client = this.bot._client
    if (!client || typeof client.once !== 'function') return

    this.loginHandler = () => this.schedule()
    client.once('login', this.loginHandler)
    // The plugin may be attached after the login packet (for example when a bot
    // loads it from its own entrypoint). Vanilla applies settings on join, so a
    // delayed resend is still a normal-looking packet.
    if (client.state === 'play') this.schedule()

    const refreshMs = Number(this.config.refreshMs) || 0
    if (refreshMs >= 5000) {
      this.timer = setInterval(() => {
        try { this.send() } catch (_) {}
      }, refreshMs)
      if (this.timer.unref) this.timer.unref()
    }
  }

  // Let mineflayer's own settings packet go out first, then overwrite it.
  schedule (delayMs) {
    if (this.config.enabled === false || this.pendingSend) return
    const delay = Number.isFinite(delayMs) ? delayMs : randomBetween(120, 320)
    this.pendingSend = setTimeout(() => {
      this.pendingSend = null
      try { this.send() } catch (_) {}
    }, delay)
    if (this.pendingSend.unref) this.pendingSend.unref()
  }

  stop () {
    this.installed = false
    if (this.pendingSend) clearTimeout(this.pendingSend)
    this.pendingSend = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.loginHandler) {
      try { this.bot._client.removeListener('login', this.loginHandler) } catch (_) {}
      this.loginHandler = null
    }
  }

  send () {
    const client = this.bot._client
    if (!client || typeof client.write !== 'function') return false
    if (client.state && client.state !== 'play') return false
    const config = this.config
    const chatFlags = CHAT_FLAGS[String(config.chatFlags || 'enabled')] ?? CHAT_FLAGS.enabled
    const mainHand = MAIN_HAND[String(config.mainHand || 'right')] ?? 1

    client.write('settings', {
      locale: String(config.locale || 'en_US'),
      viewDistance: clamp(Number(config.viewDistance) || 8, 2, 32),
      chatFlags,
      chatColors: config.chatColors !== false,
      skinParts: Number.isFinite(Number(config.skinParts)) ? Number(config.skinParts) : 127,
      mainHand,
      enableTextFiltering: false,
      enableServerListing: true,
      particleStatus: 'all'
    })
    this.sent++
    this.lastSentAt = nowMs()
    return true
  }

  status () {
    return {
      enabled: this.config.enabled !== false,
      packets: this.sent,
      lastSentAgeMs: this.lastSentAt ? nowMs() - this.lastSentAt : null
    }
  }
}

module.exports = { BrandSpoofer }