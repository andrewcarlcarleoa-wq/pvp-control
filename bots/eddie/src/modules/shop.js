const { now, sleep } = require('./util')

const DEFAULT_ITEMS = [
  { name: 'ender_pearl', title: 'ender pearl', minimum: 1, target: 32 },
  { name: 'totem_of_undying', title: 'totem of undying', minimum: 1, target: 10 },
  { name: 'golden_apple', title: 'golden apple', minimum: 1, target: 64 }
]

class ShopController {
  constructor(bot, config, inventory, combat) {
    this.bot = bot
    this.config = config || {}
    this.inventory = inventory
    this.combat = combat
    this.session = null
    this.busy = false
    this.lastShopAt = 0
    this.lastActivityAt = 0
    this.serverCombatUntil = 0
    this.timer = null
    this.boundWindowOpen = window => {
      if (!this.session || this.busy) return
      this.handleWindow(window).catch(error => this.fail(`Shop GUI handling failed: ${error.message}`))
    }
    this.boundMessage = message => this.observeMessage(message)
    this.boundHurt = entity => {
      const relevant = entity === this.bot.entity || entity?.id === this.combat.target?.id
      if (!relevant) return
      this.lastActivityAt = now()
      if (this.session) this.fail('Shop refill paused because combat activity resumed')
    }
  }

  start() {
    if (this.timer) return
    this.bot.on('windowOpen', this.boundWindowOpen)
    this.bot.on('message', this.boundMessage)
    this.bot.on('entityHurt', this.boundHurt)
    this.timer = setInterval(() => this.tick().catch(error => this.fail(`Shop refill failed: ${error.message}`)), 1500)
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.bot.removeListener('windowOpen', this.boundWindowOpen)
    this.bot.removeListener('message', this.boundMessage)
    this.bot.removeListener('entityHurt', this.boundHurt)
    this.session = null
  }

  observeMessage(message) {
    const text = this.cleanText(message?.toString?.() || message).toLowerCase()
    if (!text) return
    if (text.includes('you are now in combat') || text.includes('entered combat')) {
      this.serverCombatUntil = now() + this.combatDurationMs()
      this.lastActivityAt = now()
      if (this.session) this.fail('Shop refill paused because the server marked the bot in combat')
    } else if (text.includes('you are no longer in combat') || text.includes('left combat')) {
      this.serverCombatUntil = Math.max(this.serverCombatUntil, now())
    }
    if (/not enough money|insufficient funds|cannot afford/.test(text)) {
      this.fail('Shop purchase stopped: the server reported insufficient funds')
    }
  }

  cleanText(value) {
    return String(value || '').replace(/§./g, '').replace(/\\u00a7./g, '').toLowerCase()
  }

  itemText(item) {
    if (!item) return ''
    const values = [item.name, item.displayName]
    try { values.push(JSON.stringify(item.nbt || {})) } catch (_) {}
    try { values.push(JSON.stringify(item.components || {})) } catch (_) {}
    return this.cleanText(values.filter(Boolean).join(' '))
  }

  windowTitle(window) {
    const title = window?.title
    return this.cleanText(title?.toString?.() || title || '')
  }

  guiItems(window) {
    const end = Number.isInteger(window?.inventoryStart) ? window.inventoryStart : window?.slots?.length || 0
    return (window?.slots || []).slice(0, end).map((item, slot) => ({ item, slot })).filter(entry => entry.item)
  }

  inventoryCount(name) {
    const slots = this.bot.inventory?.slots || []
    const seen = new Set()
    let count = 0
    for (let slot = 0; slot < slots.length; slot += 1) {
      const item = slots[slot]
      if (!item || item.name !== name || seen.has(slot)) continue
      seen.add(slot)
      count += Number(item.count) || 1
    }
    return count
  }

  items() {
    return Array.isArray(this.config.items) && this.config.items.length ? this.config.items : DEFAULT_ITEMS
  }

  combatDurationMs() {
    return Math.max(1000, Number(this.config.combatDurationMs) || 15000)
  }

  enemyNearby() {
    const radius = Math.max(4, Number(this.config.safeRadius) || 24)
    return Object.values(this.bot.entities || {}).some(entity =>
      entity?.type === 'player' && entity.isValid !== false && entity.position &&
      !this.combat.isFriendlyPlayer(entity) && this.combat.bot.entity?.position?.distanceTo(entity.position) <= radius
    )
  }

  combatIsRecent() {
    const at = now()
    const recent = [this.lastActivityAt, this.combat.lastAttackAt, this.combat.lastBotHurtAt, this.combat.lastTargetHurtAt]
      .some(time => Number(time) > 0 && at - Number(time) < this.combatDurationMs())
    return recent || this.serverCombatUntil > at
  }

  plan() {
    return this.items().map(entry => ({
      name: String(entry.name || '').toLowerCase(),
      title: String(entry.title || entry.name || '').toLowerCase(),
      minimum: Math.max(0, Number(entry.minimum) || 0),
      target: Math.max(1, Number(entry.target) || 1)
    })).filter(entry => entry.name && this.inventoryCount(entry.name) < entry.minimum)
  }

  async tick() {
    if (this.config.enabled === false || !this.bot.entity || this.session || this.busy) return
    if (now() - this.lastShopAt < (Number(this.config.retryCooldownMs) || 30000)) return
    if (this.bot.currentWindow || this.combat.enabled && this.combat.behavior === 'guard' && this.combat.target?.isValid) return
    if (this.combatIsRecent() || this.enemyNearby()) return
    if (this.inventory.busy || this.inventory.cleanBusy || this.inventory.handUseLockOwner || this.combat.attackBusy ||
      this.combat.emergencyBusy || this.combat.healing?.isEating || this.combat.utility?.busy || this.combat.work?.busy) return

    const plan = this.plan()
    if (!plan.length) return
    this.lastShopAt = now()
    this.session = { phase: 'main', plan, index: 0, expected: null, baseline: 0, deadline: now() + 15000 }
    this.bot.emit('botInfo', 'Combat cooldown ended; opening shop to refill pearls, totems, and golden apples')
    this.bot.chat(this.config.command || '/shop')
    setTimeout(() => {
      if (this.session && now() > this.session.deadline) this.fail('Shop did not open before the refill timeout')
    }, 15500)
  }

  async handleWindow(window) {
    if (!this.session || this.busy || window !== this.bot.currentWindow) return
    this.busy = true
    try {
      const title = this.windowTitle(window)
      if (this.session.phase === 'main') {
        const gear = this.guiItems(window).find(({ item }) => /\bgear\b/.test(this.itemText(item)))
        if (!gear) return this.fail(`Shop category menu did not contain a Gear entry (title: ${title || 'unknown'})`)
        this.session.phase = 'gear'
        await this.bot.clickWindow(gear.slot, 0, 0)
        this.scheduleCurrentWindow()
        return
      }

      if (this.session.phase === 'gear') {
        const need = this.nextNeed()
        if (!need) return this.finish()
        const product = this.guiItems(window).find(({ item }) => item.name === need.name)
        if (!product) return this.fail(`Gear shop did not contain ${need.title} (${need.name})`)
        this.session.expected = need
        this.session.baseline = this.inventoryCount(need.name)
        this.session.phase = 'buy'
        await this.bot.clickWindow(product.slot, 0, 0)
        this.scheduleCurrentWindow()
        return
      }

      if (this.session.phase === 'buy') {
        const expected = this.session.expected
        const purchaseItem = this.guiItems(window).find(({ item }) => item.name === expected?.name)
        if (!title.includes('buying') || !purchaseItem || !title.includes(expected.title)) {
          return this.fail(`Purchase screen did not match ${expected?.title || 'the requested item'}; left it untouched`)
        }
        // The purchase screen starts at one item; quantity buttons add to it.
        const deficit = Math.max(1, expected.target - this.session.baseline)
        let remaining = Math.max(0, deficit - 1)
        while (remaining > 0) {
          const amount = [64, 16, 1].find(size => size <= remaining)
          const increment = this.guiItems(this.bot.currentWindow).find(({ item }) => {
            const text = this.itemText(item)
            return new RegExp(`\\+\\s*${amount}\\b`).test(text)
          })
          if (!increment) return this.fail(`Could not find the +${amount} quantity control for ${expected.title}`)
          await this.bot.clickWindow(increment.slot, 0, 0)
          remaining -= amount
          if (remaining > 0) await sleep(Number(this.config.clickDelayMs) || 120)
        }
        await sleep(Number(this.config.confirmDelayMs) || 180)
        const current = this.bot.currentWindow
        const confirm = this.guiItems(current).find(({ item }) => /\bconfirm\b/.test(this.itemText(item)))
        if (!confirm) return this.fail(`No Confirm button appeared for ${expected.title}; purchase was not confirmed`)
        this.session.phase = 'confirming'
        await this.bot.clickWindow(confirm.slot, 0, 0)
        await sleep(Number(this.config.purchaseWaitMs) || 700)
        if (!this.session) return
        const after = this.inventoryCount(expected.name)
        if (after <= this.session.baseline) return this.fail(`Shop confirmed ${expected.title}, but inventory did not increase`)
        this.bot.emit('botInfo', `Shop refill: ${expected.title} increased from ${this.session.baseline} to ${after}`)
        this.session.index += 1
        this.session.expected = null
        this.session.phase = 'gear'
        if (this.bot.currentWindow) {
          const nextWindow = this.bot.currentWindow
          setTimeout(() => this.handleWindow(nextWindow).catch(error => this.fail(`Shop GUI handling failed: ${error.message}`)), 120)
        } else this.reopenShopForNextItem()
      }
    } finally {
      this.busy = false
    }
  }

  scheduleCurrentWindow() {
    setTimeout(() => {
      const window = this.bot.currentWindow
      if (window && this.session) {
        this.handleWindow(window).catch(error => this.fail(`Shop GUI handling failed: ${error.message}`))
      }
    }, Number(this.config.windowTransitionDelayMs) || 150)
  }

  nextNeed() {
    if (!this.session) return null
    while (this.session.index < this.session.plan.length) {
      const item = this.session.plan[this.session.index]
      if (this.inventoryCount(item.name) < item.target) return item
      this.session.index += 1
    }
    return null
  }

  reopenShopForNextItem() {
    if (!this.session) return
    this.session.phase = 'main'
    this.bot.chat(this.config.command || '/shop')
  }

  finish() {
    const window = this.bot.currentWindow
    this.session = null
    if (window) this.bot.closeWindow(window)
    this.bot.emit('botInfo', 'Shop refill finished')
  }

  fail(message) {
    if (!this.session) return
    const window = this.bot.currentWindow
    this.session = null
    this.bot.emit('botWarning', message)
    if (window && /shop|buying|gear/i.test(this.windowTitle(window))) this.bot.closeWindow(window)
  }
}

module.exports = ShopController
