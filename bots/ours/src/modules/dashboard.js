const { entityDistance } = require('./util')

class DashboardController {
  constructor(bot, config = {}, combat = null) {
    this.bot = bot
    this.config = config
    this.combat = combat
    this.interval = null
  }

  enabled() {
    return this.config.dashboard !== false
  }

  start() {
    if (this.interval || !this.enabled()) return
    this.interval = setInterval(() => this.print(), this.config.dashboardMs || 2000)
  }

  stop() {
    if (this.interval) clearInterval(this.interval)
    this.interval = null
  }

  print() {
    if (!this.enabled() || !this.bot.entity) return

    const target = this.combat?.target
    const pos = this.bot.entity.position
    const targetText = target
      ? `${target.username || target.name || 'target'}@${entityDistance(this.bot, target).toFixed(1)}`
      : 'none'

    this.bot.emit(
      'botInfo',
      `DASH hp=${this.bot.health?.toFixed?.(1) ?? '?'} food=${this.bot.food ?? '?'} target=${targetText} pos=${pos.x.toFixed(1)},${pos.y.toFixed(1)},${pos.z.toFixed(1)}`
    )
  }
}

module.exports = DashboardController
