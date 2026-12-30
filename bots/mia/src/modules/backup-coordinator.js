const fs = require('fs')
const os = require('os')
const path = require('path')
const { randomBytes } = require('crypto')

const PLAYER_NAME = /^[A-Za-z0-9_]{1,16}$/

class BackupCoordinator {
  constructor(bot, combat, config = {}) {
    this.bot = bot
    this.combat = combat
    this.config = config
    this.enabled = config.enabled !== false
    this.botName = String(bot.username || config.botName || '').toLowerCase()
    this.botNames = new Set((config.botNames || []).map(name => String(name).toLowerCase()))
    if (this.botName) this.botNames.add(this.botName)
    this.sharedDir = path.resolve(config.sharedDir || path.join(os.homedir(), 'Downloads', '.miaeldarth-backup'))
    this.pollMs = Math.max(250, Number(config.pollMs) || 500)
    this.requestLifetimeMs = Math.max(3000, Number(config.requestLifetimeMs) || 15000)
    this.retentionMs = Math.max(this.requestLifetimeMs, Number(config.retentionMs) || 120000)
    this.seen = new Set()
    this.timer = null
  }

  start() {
    if (!this.enabled || this.timer) return
    try {
      fs.mkdirSync(this.sharedDir, { recursive: true })
      this.scan()
      this.timer = setInterval(() => this.scan(), this.pollMs)
      this.timer.unref?.()
    } catch (error) {
      this.bot.emit('botWarning', `Backup coordination unavailable: ${error.message}`)
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  publish(target, reason = 'manual') {
    const attacker = String(target || '').trim()
    if (!this.enabled || !PLAYER_NAME.test(attacker) || !this.botName) return false
    const recipients = [...this.botNames].filter(name => name !== this.botName)
    if (!recipients.length) return false

    try {
      fs.mkdirSync(this.sharedDir, { recursive: true })
      const id = `${Date.now()}-${process.pid}-${randomBytes(5).toString('hex')}`
      const request = {
        id,
        sourceBot: this.botName,
        recipients,
        target: attacker,
        reason: String(reason || 'manual').slice(0, 32),
        createdAt: Date.now(),
        expiresAt: Date.now() + this.requestLifetimeMs
      }
      fs.writeFileSync(path.join(this.sharedDir, `backup-${id}.json`), `${JSON.stringify(request)}\n`, { flag: 'wx', mode: 0o600 })
      this.bot.emit('botInfo', `Backup request sent for ${attacker}`)
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Could not send backup request: ${error.message}`)
      return false
    }
  }

  scan() {
    if (!this.enabled || !this.botName) return
    let files
    try {
      files = fs.readdirSync(this.sharedDir)
    } catch (_) {
      return
    }

    const time = Date.now()
    for (const file of files) {
      if (!/^backup-[A-Za-z0-9_-]+\.json$/.test(file)) continue
      const filePath = path.join(this.sharedDir, file)
      let request
      try {
        const stat = fs.statSync(filePath)
        if (time - stat.mtimeMs > this.retentionMs) {
          fs.unlinkSync(filePath)
          continue
        }
        request = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      } catch (_) {
        continue
      }

      if (!request?.id || this.seen.has(request.id)) continue
      this.seen.add(request.id)
      if (request.expiresAt < time || request.sourceBot === this.botName) continue
      if (!this.botNames.has(String(request.sourceBot).toLowerCase())) continue
      if (!(request.recipients || []).map(name => String(name).toLowerCase()).includes(this.botName)) continue
      if (!PLAYER_NAME.test(String(request.target || ''))) continue

      if (this.combat.setGroupKillTarget(request.target)) {
        this.bot.emit('backupEngaged', { sourceBot: request.sourceBot, target: request.target, reason: request.reason })
      }
    }

    if (this.seen.size > 256) this.seen = new Set([...this.seen].slice(-128))
  }
}

module.exports = BackupCoordinator
