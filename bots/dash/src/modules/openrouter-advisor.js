const DEFAULT_MODEL = 'anthropic/claude-opus-5.5'
const API_URL = 'https://openrouter.ai/api/v1/chat/completions'

class OpenRouterAdvisor {
  constructor(bot, combat, config = {}) {
    this.bot = bot
    this.combat = combat
    this.config = config
    this.model = String(process.env.OPENROUTER_MODEL || config.model || DEFAULT_MODEL)
    this.enabled = Boolean(config.enabled)
    this.interval = null
    this.inFlight = false
    this.lastRequestAt = 0
    this.minimumIntervalMs = Math.max(60000, Number(config.minimumIntervalMs) || 60000)
    this.requestTimeoutMs = Math.max(3000, Number(config.requestTimeoutMs) || 8000)
  }

  hasKey() {
    return Boolean(String(process.env.OPENROUTER_API_KEY || '').trim())
  }

  start() {
    if (this.interval) return
    this.interval = setInterval(() => {
      if (this.enabled) this.requestAdvice(false).catch(error => this.warn(error))
    }, 10000)
    this.interval.unref?.()
  }

  stop() {
    if (this.interval) clearInterval(this.interval)
    this.interval = null
  }

  enable() {
    if (!this.hasKey()) return { ok: false, message: 'OpenRouter key is missing; set OPENROUTER_API_KEY before starting the bot' }
    this.enabled = true
    return { ok: true, message: `AI strategy advisor enabled (${this.model}; active fights only, at most once per minute)` }
  }

  disable() {
    this.enabled = false
    return { ok: true, message: 'AI strategy advisor disabled; local combat logic remains active' }
  }

  status() {
    return `AI advisor ${this.enabled ? 'on' : 'off'}; key ${this.hasKey() ? 'loaded' : 'missing'}; model ${this.model}`
  }

  warn(error) {
    const message = String(error?.message || error || 'unknown error').replace(/[\r\n]+/g, ' ').slice(0, 180)
    this.bot.emit('botWarning', `OpenRouter advisor: ${message}`)
  }

  allowedModes() {
    const cfg = this.combat.config || {}
    const modes = ['mixed']
    if (cfg.crit?.enabled !== false) modes.push('crit_combo', 'crit_only')
    if (cfg.strafe?.enabled !== false) modes.push('strafe_combo')
    if (cfg.ws?.enabled) modes.push('ws_combo')
    return [...new Set(modes)]
  }

  hasItem(name) {
    return Boolean(this.bot.inventory?.items?.().some(item => item?.name === name))
  }

  snapshot(target, allowedModes) {
    const distance = this.bot.entity.position.distanceTo(target.position)
    const health = typeof this.combat.entityHealth === 'function' ? this.combat.entityHealth(target) : null
    return {
      current_mode: this.combat.mode,
      allowed_modes: allowedModes,
      bot: {
        health: Math.round(Number(this.bot.health || 0) * 10) / 10,
        food: Number(this.bot.food || 0),
        on_ground: Boolean(this.bot.entity.onGround),
        recently_hurt: Date.now() - (this.combat.lastBotHurtAt || 0) < 1500
      },
      opponent: {
        distance_blocks: Math.round(distance * 10) / 10,
        health: Number.isFinite(health) ? Math.round(health * 10) / 10 : null,
        airborne: target.onGround === false,
        holding_mace: Boolean(this.combat.isHoldingMace?.(target))
      },
      available: {
        pearl: this.hasItem('ender_pearl'),
        golden_apple: this.hasItem('golden_apple'),
        totem: this.hasItem('totem_of_undying')
      }
    }
  }

  async requestAdvice(force) {
    if (this.inFlight || (!force && !this.enabled)) return false
    if (!this.hasKey()) {
      if (force) this.warn('OPENROUTER_API_KEY is not set in this bot process')
      return false
    }
    if (!this.combat.enabled || !this.bot.entity || !this.combat.target?.position) return false
    if (this.combat.mode === 'cpvp') return false

    const target = this.combat.target
    const allowedModes = this.allowedModes()
    if (!allowedModes.length) return false
    const at = Date.now()
    if (!force && at - this.lastRequestAt < this.minimumIntervalMs) return false
    this.lastRequestAt = at
    this.inFlight = true
    const targetId = target.id
    const snapshot = this.snapshot(target, allowedModes)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs)

    try {
      const response = await fetch(API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.OPENROUTER_API_KEY.trim()}`,
          'Content-Type': 'application/json'
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.model,
          temperature: 0.1,
          max_tokens: 120,
          messages: [
            {
              role: 'system',
              content: `You advise a Minecraft PvP bot. Choose only an existing combat mode from allowed_modes, or choose "keep". Never invent actions, commands, tactics, targets, or modes. Preserve the bot's current tactics. Use only the compact game state provided. Return one JSON object: {"mode":"keep or allowed mode","confidence":0.0,"reason":"short reason"}. Do not include step-by-step reasoning.`
            },
            { role: 'user', content: JSON.stringify(snapshot) }
          ]
        })
      })
      if (!response.ok) throw new Error(`request failed with HTTP ${response.status}`)
      const payload = await response.json()
      const content = payload?.choices?.[0]?.message?.content
      const output = Array.isArray(content) ? content.map(part => part?.text || '').join('') : String(content || '')
      const jsonText = output.match(/\{[\s\S]*\}/)?.[0]
      if (!jsonText) throw new Error('model response was not valid JSON')
      const decision = JSON.parse(jsonText)
      const mode = String(decision.mode || 'keep').toLowerCase()
      const confidence = Math.max(0, Math.min(1, Number(decision.confidence) || 0))

      if ((!this.enabled && !force) || this.combat.target?.id !== targetId) return false
      if (mode === 'keep' || !allowedModes.includes(mode) || confidence < 0.6 || mode === this.combat.mode) return false
      if (!this.combat.setMode(mode)) return false
      const reason = String(decision.reason || '').replace(/[\r\n]+/g, ' ').slice(0, 120)
      this.bot.emit('botInfo', `OpenRouter selected ${mode}${reason ? `: ${reason}` : ''}`)
      return true
    } catch (error) {
      if (error?.name === 'AbortError') this.warn(`request timed out after ${this.requestTimeoutMs}ms; local combat continues`)
      else this.warn(error)
      return false
    } finally {
      clearTimeout(timeout)
      this.inFlight = false
    }
  }

  requestOnce() {
    return this.requestAdvice(true)
  }
}

module.exports = OpenRouterAdvisor
