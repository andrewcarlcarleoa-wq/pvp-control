const { goals } = require('mineflayer-pathfinder')
const MultiTargetController = require('./multi-target')
const PlaystyleController = require('./playstyle')
const AdaptiveRuntime = require('./adaptive-runtime')
const { Vec3, entityDistance, eyePosition, now, sleep, usernameOf } = require('./util')
const CpvpController = require('./cpvp')
const CombatCycle = require('./styles/combat-cycle')
const RangedController = require('./styles/ranged')
const UhcController = require('./styles/uhc')
const MaceController = require('./styles/mace')
// TypeScript sources live in ts/ and compile to dist/ (npm run build:ts).
const { SmpController } = require('../../dist/styles/smp')

function clamp01(value) {
  const numeric = Number(value)
  return Math.max(0, Math.min(1, Number.isFinite(numeric) ? numeric : 1))
}

class CombatController {
  constructor(bot, config, inventory, healing, utility, humanize = null) {
    this.bot = bot
    this.config = config
    this.followTargetName = null
    this.inventory = inventory
    this.healing = healing
    this.utility = utility
    this.humanize = humanize || {
      lookAt: (position, force) => this.bot.lookAt(position, force),
      look: (yaw, pitch, force) => this.bot.look(yaw, pitch, force),
      waitClick: async () => {},
      waitAction: async () => {},
      reactionReady: () => true,
      consumeReaction: () => {}
    }
    this.cpvp = new CpvpController(bot, config.cpvp || {}, inventory, utility, this.humanize)
    this.combatCycle = new CombatCycle(config.cycle || {})
    this.lastCycleMode = null
    this.stats = { swings: 0, critSwings: 0, targetHurtEvents: 0, confirmedHits: 0 }
    this.bot.on('entityHurt', entity => {
      if (!entity || entity !== this.target) return
      this.stats.targetHurtEvents++
      // A hurt event on the target within a swing's reach window is the only
      // server-confirmed evidence that our attack actually connected.
      if (now() - (this.lastSwingAt || 0) <= 700) this.stats.confirmedHits++
    })
    this.ranged = new RangedController(bot, config.ranged || {}, inventory, this)
    this.uhc = new UhcController(bot, config.uhc || {}, inventory, healing, utility)
    this.smp = new SmpController(bot, config.smp || {}, inventory, healing, utility, this.ranged, this)
    this.mace = new MaceController(bot, config.mace || {}, inventory, healing, utility, this)
    this.multiTarget = new MultiTargetController(bot, config.multiTarget || {})
    this.playstyle = new PlaystyleController(bot, config.playstyle || {})
    this.adaptive = new AdaptiveRuntime(bot, this.playstyle, {
      ...(config.adaptive || {}),
      allyNames: config.team?.teammates || []
    })
    this.tacticalDecision = null
    this.bot.on('entityHurt', entity => {
      if (entity && now() - (this.lastAttackAt || 0) <= 700) this.multiTarget.recordOutgoing(entity)
    })
    // Dead or despawned players must never remain locked as ghost targets.
    this.bot.on('entityDead', entity => {
      if (!entity) return
      // Death removes the health metadata on some servers. Mark the entity
      // dead ourselves so it cannot be re-acquired as a ghost next tick.
      entity.isValid = false
      entity.health = 0
      if (this.target && entity?.id === this.target.id) this.clearTargetLock('died')
      if (this.forcedTargetName && this.targetTrackingName(entity)?.toLowerCase() === this.forcedTargetName.toLowerCase()) {
        this.clearForcedTarget()
      }
    })
    this.bot.on('entityGone', entity => {
      if (this.target && entity?.id === this.target.id) this.clearTargetLock('despawned')
    })
    this.enabled = Boolean(config.enabled)
    this.mode = config.mode || 'mixed'
    this.behavior = config.behavior || 'guard'
    this.forcedTargetName = null
    this.forcedTargetMode = null
    this.testModeTargetName = null
    this.forcedTargetStartedAt = 0
    this.forcedTargetLastSeenAt = 0
    this.regroupAfterForcedTarget = false
    this.groupTargetQueue = []
    this.interval = null
    this.target = null
    this.trackedTargetName = null
    this.targetLastSeenAt = 0
    this.targetLockUntil = 0
    this.targetTrackingGap = false
    this.lastAttackAt = 0
    this.lastStrafeSwitch = 0
    this.strafeSide = this.playstyle.preferredStrafeSide
    this.nextStrafeIntervalMs = 0
    this.lastCritJumpAt = 0
    this.attackBusy = false
    this.emergencyBusy = false
    this.shieldBusy = false
    this.pathing = false
    this.lastPathRefresh = 0
    this.lastBotHurtAt = 0
    this.knockbackUntil = 0
    this.lastDebuffArrowAt = 0
    this.lastAttackerName = null
    this.lastAttackerAt = 0
    this.lastBackupCallAt = 0
    this.lastStandbyBackupAt = 0
    this.standbyRetaliationUntil = 0
    this.lastCriticalGapAt = 0
    this.lastCriticalGapAttemptAt = 0
    this.lastTargetHurtAt = 0
    this.lastShieldRaiseAt = 0
    this.lastShieldDisableAt = 0
    this.lastAirWindChargeAt = 0
    this.entityHistory = new Map()
    this.lastPredictionCleanupAt = 0
    this.lastWTapAt = 0
    this.lastOwnerFollowAt = 0
    this.lastEscapePearlAt = 0
    this.potionRegistryById = new Map()
    this.bot._client?.on('registry_data', packet => {
      if (!String(packet?.id || '').endsWith(':potion')) return
      for (const [id, entry] of (packet.entries || []).entries()) {
        if (entry?.key) this.potionRegistryById.set(id, entry.key)
      }
    })
    this.lastSlowFallingArrowAt = 0
    this.lastCrossbowAttemptAt = 0
    this.lastAutoCrossbowCheckAt = 0
    this.lastCrossbowWarningAt = 0
    this.crossbowBusy = false
    this.crossbowLoadedByUs = false
    this.manualReloadRequested = false
    this.lastIncomingArrowHitAt = 0
    this.pendingSelfSlowFallingEffectAt = 0
    this.bot.on('entityHurt', (entity, source) => this.trackIncomingArrowHit(entity, source))
    this.bot.on('entityEffect', (entity, effect) => this.trackSelfSlowFallingEffect(entity, effect))
    this.cobwebSince = 0
    this.lastCobwebPearlAttemptAt = 0
    this.cobwebEscapeBusy = false
    this.webAvoidUntil = 0
    this.webAvoidSide = 'left'
    this.webAvoidActive = false
    this.idleWanderDirection = null
    this.idleWanderUntil = 0
    this.idleWanderNextAt = 0
    this.obstacleSince = 0
    this.obstacleLastPosition = null
    this.obstacleLastDistance = null
    this.obstacleLastProgressAt = 0
    this.obstacleTargetId = null
    this.lastObstacleJumpAt = 0
    this.lastObstaclePearlAt = 0
    this.descentState = null
    this.descentBusy = false
    this.lastDescentAt = 0
    this.lastDescentWarningAt = 0
    this.lastChasePearlAt = 0
    this.lastMacePearlAttemptAt = 0
    this.chasePearlTransit = null
    this.postPearlGroundedUntil = 0
    this.bot.on('death', () => {
      this.chasePearlTransit = null
      this.postPearlGroundedUntil = 0
      this.descentState = null
      this.mace.clearComboState()
    })
    this.lastArmorEmergencyAt = 0
    this.mendRetreatState = null
    this.mendRetreatRetryAt = 0
    this.lastMendRetreatNoticeAt = 0
    this.lastBlissGemAt = now()
    this.lastBlissItemWarningAt = 0
    this.pendingBlissGem = false
    this.blissGemBusy = false
    this.blissBoostUntil = 0
    this.blissBoostHits = 0
    this.maceEvasionActive = false
    this.tickBusy = false
  }

  start() {
    if (this.interval) return
    this.bot.emit('botInfo', `Playstyle ${this.playstyle.style.name} (${this.playstyle.style.key})`)
    this.interval = setInterval(() => {
      if (this.tickBusy) return
      this.tickBusy = true
      this.tick()
        .catch(error => this.bot.emit('botWarning',
          `Combat tick failed: ${String(error.stack || error.message).split('\n').slice(0, 3).join(' | ')}`))
        .finally(() => { this.tickBusy = false })
    }, this.config.tickMs || 75)
    this.watchdog = setInterval(() => this.watchdogCheck(), 1000)
  }

  watchdogCheck() {
    const health = this.bot.health ?? 20
    if (!this.enabled || !this.bot.entity) return
    // Pouring/confirming a ledge waterfall legitimately takes seconds; do not
    // report it as a hung combat tick.
    if (this.descentBusy || this.descentState) return
    if (this.tickBusy && now() - (this.lastTickStartAt || 0) > 2000 &&
      now() - (this.lastHangWarnAt || 0) > 3000) {
      this.lastHangWarnAt = now()
      // A hung tick means no healing, no water and no attacks while the
      // dashboard keeps logging. Always surface it instead of dying quietly.
      const windowOp = this.inventory.activeWindowOp
      this.bot.emit('botWarning',
        `Combat tick hung for ${now() - this.lastTickStartAt}ms ` +
        `(last=${this.lastSkip || 'none'} hp=${health.toFixed(1)} ` +
        `rangedStep=${this.ranged.step || 'none'} ` +
        `win=${windowOp ? `${windowOp}@${now() - this.inventory.activeWindowOpAt}ms` : 'none'})`)
    }
    if (health > 7 || !this.target) return
    if (now() - (this.lastLowHpLogAt || 0) < 1000) return
    this.lastLowHpLogAt = now()
    this.bot.emit('botInfo',
      `LOWHP hp=${health.toFixed(1)} d=${entityDistance(this.bot, this.target).toFixed(1)} ` +
      `last=${this.lastSkip || 'none'} fire=${this.bot.entity.fire || 0} ` +
      `lava=${this.utility.isInLava()} water=${this.utility.isStandingInWater?.() || false} ` +
      `eat=${this.healing.isEating} retreat=${this.healing.isRetreating} ` +
      `tickBusy=${this.tickBusy} emerg=${this.emergencyBusy}`)
  }

  stop() {
    if (this.interval) clearInterval(this.interval)
    this.interval = null
    if (this.watchdog) clearInterval(this.watchdog)
    this.watchdog = null
    this.descentState = null
    this.clearMovement()
  }

  setEnabled(enabled) {
    this.enabled = enabled
    if (!enabled) this.clearMovement()
  }

  setMode(mode) {
    const nextMode = String(mode || '').toLowerCase()
    const allowedModes = ['mixed', 'crit_only', 'crit_combo', 'strafe_combo', 'ws_combo', 'cpvp', 'nethpot', 'uhc', 'smp', 'mace']
    if (!allowedModes.includes(nextMode)) {
      this.bot.emit('botWarning', `Unknown combat mode ${nextMode}; use ${allowedModes.join('|')}`)
      return false
    }
    this.mode = nextMode
    if (nextMode === 'crit_only') {
      this.bot.setControlState('left', false)
      this.bot.setControlState('right', false)
    }
    this.bot.emit('botInfo', `Combat mode set to ${nextMode}`)
    return true
  }

  activateStrafeAfterIncomingSlowFallingArrow() {
    this.lastIncomingArrowHitAt = 0
    this.pendingSelfSlowFallingEffectAt = 0
    this.setMode('strafe_combo')
    this.bot.emit('botInfo', 'Hit by a Slow Falling arrow; switching to strafe mode')
  }

  trackIncomingArrowHit(entity, source) {
    if (entity?.id !== this.bot.entity?.id) return
    const sourceName = String(source?.name || source?.displayName || '').toLowerCase()
    if (!sourceName.includes('arrow')) return

    this.lastIncomingArrowHitAt = now()
    if (this.lastIncomingArrowHitAt - this.pendingSelfSlowFallingEffectAt <= 2500 &&
      this.pendingSelfSlowFallingEffectAt > 0) {
      this.activateStrafeAfterIncomingSlowFallingArrow()
    }
  }

  trackSelfSlowFallingEffect(entity, effect) {
    if (entity?.id !== this.bot.entity?.id) return
    const registeredEffect = this.bot.registry?.effects?.[effect?.id]
    const effectName = String(registeredEffect?.name || effect?.name || '')
      .toLowerCase().replace(/^minecraft:/, '')
    if (!effectName.includes('slow_falling') && !effectName.includes('slowfalling')) return

    this.pendingSelfSlowFallingEffectAt = now()
    if (this.pendingSelfSlowFallingEffectAt - this.lastIncomingArrowHitAt <= 2500 &&
      this.lastIncomingArrowHitAt > 0) {
      this.activateStrafeAfterIncomingSlowFallingArrow()
    }
  }

  setBehavior(behavior, followTargetName = null) {
    const next = String(behavior || '').toLowerCase()
    if (!['standby', 'follow', 'guard'].includes(next)) return false
    const previousBehavior = this.behavior
    const previousFollowTarget = this.followTargetName
    this.behavior = next
    const requestedFollowTarget = String(followTargetName || '').trim()
    this.followTargetName = next === 'follow' && requestedFollowTarget ? requestedFollowTarget : null
    if (next === 'follow' &&
      (previousBehavior !== 'follow' || previousFollowTarget !== this.followTargetName)) {
      this.lastOwnerFollowAt = 0
    }
    this.enabled = true
    this.target = null
    if (next === 'standby') {
      this.clearMovement()
      this.checkStandbyArmor().catch(error => {
        this.bot.emit('botWarning', `Standby armor check failed: ${error.message}`)
      })
    }
    this.bot.emit('botInfo', `Behavior set to ${next}`)
    return true
  }

  clearFollowTarget() {
    this.followTargetName = null
    if (this.behavior === 'follow') this.lastOwnerFollowAt = 0
  }

  async checkStandbyArmor() {
    if (this.standbyMendBusy || this.mendRetreatState) return
    const damaged = () => this.wornMendingDurability().some(entry => (entry.remaining ?? 1) < 1)
    if (!damaged()) {
      this.bot.emit('botInfo', 'Standby armor check: all Mending armor is already fully repaired')
      return
    }
    this.standbyMendBusy = true
    this.inventory.isMending = true
    try {
      this.bot.emit('botInfo', 'Standby armor check: damaged Mending armor found; repairing with XP bottles; camera locked straight down at feet (-90 deg)')
      if (!this.inventory.hasExperienceBottles()) {
        this.bot.emit('botWarning', 'Standby repair unavailable without XP bottles; staying in standby')
        return
      }
      while (damaged() && this.behavior === 'standby') {
        if (!this.inventory.hasExperienceBottles()) {
          this.bot.emit('botWarning', 'XP bottles exhausted; staying in standby')
          break
        }
        const used = await this.inventory.autoMendArmor({
          force: true,
          safe: true,
          minimumRemainingRatio: 1,
          minimumRemainingDurability: 9999,
          repairGoalDurability: 9999,
          throwYaw: this.bot.entity?.yaw || 0,
          stationary: true,
          keepMendingActive: true,
          shouldAbort: () => this.behavior !== 'standby'
        })
        if (!used) break
      }
      if (!damaged()) this.bot.emit('botInfo', 'Standby armor repair complete; all Mending pieces are full')
    } finally {
      this.standbyMendBusy = false
      this.inventory.isMending = false
      this.clearMovement()
      try { this.bot.deactivateItem() } catch (_) {}
      this.inventory.releaseHandUse('armor-mend')
      await this.inventory.equipBestWeapon('armor-mend').catch(() => {})
    }
  }

  setForcedTarget(name, mode = 'attack') {
    const targetName = String(name || '').trim()
    const targetMode = mode === 'kill' ? 'kill' : 'attack'
    if (this.testModeTargetName && !this.isTestModeTarget(targetName)) this.testModeTargetName = null
    if (!targetName || (this.isFriendlyName(targetName) && !this.isTestModeTarget(targetName))) return false

    this.forcedTargetName = targetName
    this.forcedTargetMode = targetMode
    this.forcedTargetStartedAt = now()
    this.forcedTargetLastSeenAt = 0
    this.regroupAfterForcedTarget = false
    this.groupTargetQueue = []
    this.behavior = 'guard'
    this.enabled = true
    this.target = null
    this.bot.emit('botInfo', `${targetMode.toUpperCase()}: targeting ${targetName}`)
    return true
  }

  isTestModeTarget(name) {
    return Boolean(this.testModeTargetName &&
      String(this.testModeTargetName).toLowerCase() === String(name || '').toLowerCase())
  }

  startTestMode(targetName) {
    const name = String(targetName || '').trim()
    if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) return false
    this.testModeTargetName = name
    if (this.setForcedTarget(name, 'attack')) return true
    this.testModeTargetName = null
    return false
  }

  stopTestMode() {
    const active = Boolean(this.testModeTargetName)
    if (!active) return false
    this.testModeTargetName = null
    this.clearForcedTarget()
    return true
  }

  setGroupKillTarget(name) {
    return this.setGroupKillTargets([name])
  }

  setGroupKillTargets(names) {
    const targets = Array.isArray(names) ? names.map(name => String(name || '').trim()).filter(Boolean) : []
    if (!targets.length || !this.setForcedTarget(targets[0], 'kill')) return false
    this.groupTargetQueue = targets.slice(1)
    this.regroupAfterForcedTarget = true
    return true
  }

  advanceGroupKillTarget() {
    const [nextTarget, ...remaining] = this.groupTargetQueue
    if (!nextTarget) {
      this.regroupWithOwner()
      return
    }
    if (!this.setForcedTarget(nextTarget, 'kill')) {
      this.groupTargetQueue = remaining
      this.regroupAfterForcedTarget = true
      this.advanceGroupKillTarget()
      return
    }
    this.groupTargetQueue = remaining
    this.regroupAfterForcedTarget = true
  }

  regroupWithOwner() {
    this.groupTargetQueue = []
    this.clearForcedTarget()
    this.setBehavior('follow')
    this.bot.emit('botInfo', `Regrouping with ${this.ownerName() || 'owner'}`)
    return true
  }

  clearForcedTarget(mode = null) {
    if (mode && this.forcedTargetMode !== mode) return false
    const oldName = this.forcedTargetName
    this.testModeTargetName = null
    this.forcedTargetName = null
    this.forcedTargetMode = null
    this.forcedTargetStartedAt = 0
    this.forcedTargetLastSeenAt = 0
    this.regroupAfterForcedTarget = false
    this.groupTargetQueue = []
    this.target = null
    this.bot.emit('botInfo', oldName ? `Stopped forced target ${oldName}` : 'No forced target active')
    return true
  }

  forcedTargetActive() {
    return Boolean(this.forcedTargetName)
  }

  targetablePlayers() {
    return Object.values(this.bot.entities)
      .filter(entity => entity.type === 'player')
      .filter(entity => this.targetAllowed(entity))
  }

  lockNearestTarget(mode = 'attack') {
    const target = this.targetablePlayers()
      .sort((a, b) => entityDistance(this.bot, a) - entityDistance(this.bot, b))[0]
    if (!target) return false
    return this.setForcedTarget(this.playerName(target), mode)
  }

  lockRandomTarget(mode = 'attack') {
    const targets = this.targetablePlayers()
    if (targets.length === 0) return false
    const target = targets[Math.floor(Math.random() * targets.length)]
    return this.setForcedTarget(this.playerName(target), mode)
  }

  recordHurt(entity, source = null) {
    if (!entity) return
    if (entity === this.bot.entity || entity.id === this.bot.entity?.id) {
      this.lastBotHurtAt = now()
      // Hit-stun: let the server knockback velocity play out instead of
      // immediately cancelling it with forward/sprint input.
      this.knockbackUntil = now() + (this.config.knockback?.lockMs ?? 250)
      let attacker = source?.type === 'player' ? source : null
      const sourceName = String(source?.name || source?.mobType || '').toLowerCase()
      if (!attacker && source && (sourceName.includes('arrow') || sourceName.includes('trident') || sourceName.includes('projectile')) && this.target?.type === 'player') {
        attacker = this.target
      }
      if (!attacker && source && this.behavior === 'standby') attacker = this.nearestPossibleAttacker(source)
      const attackerName = this.playerName(attacker)
      if (attackerName && !this.isFriendlyName(attackerName)) {
        this.multiTarget.recordAttack(attacker)
        this.adaptive?.recordAttack(attacker, attacker.onGround === false)
        this.lastAttackerName = attackerName
        this.lastAttackerAt = this.lastBotHurtAt
        if (this.behavior === 'standby') this.retaliateFromStandby(attackerName)
      }
      return
    }
    if (this.target && entity.id === this.target.id) {
      this.lastTargetHurtAt = now()
    }
  }

  nearestPossibleAttacker(source = null) {
    if (source && source.type !== 'player') {
      const sourceName = String(source.name || source.mobType || '').toLowerCase()
      const projectile = /arrow|trident|projectile|fireball|wind_charge|snowball|egg|pearl/.test(sourceName)
      if (!projectile) return null
    }
    const radius = Math.max(4, Number(this.config.backupSafety?.standbyAttackerRadius) || 12)
    return Object.values(this.bot.entities || {})
      .filter(entity => entity?.type === 'player' && entity.isValid !== false && entity.position && !this.isFriendlyPlayer(entity))
      .filter(entity => entityDistance(this.bot, entity) <= radius)
      .sort((a, b) => entityDistance(this.bot, a) - entityDistance(this.bot, b))[0] || null
  }

  retaliateFromStandby(attackerName) {
    const safety = this.config.backupSafety || {}
    this.standbyRetaliationUntil = now() + Math.max(3000, Number(safety.standbyRetaliationMs) || 15000)
    const sameTarget = this.forcedTargetMode === 'attack' &&
      String(this.forcedTargetName || '').toLowerCase() === attackerName.toLowerCase()
    if (!sameTarget && !this.setForcedTarget(attackerName, 'attack')) return false
    this.behavior = 'standby'
    this.bot.emit('botInfo', `Standby interrupted by attack; fighting back against ${attackerName}`)
    if (now() - this.lastStandbyBackupAt >= (Number(safety.backupCooldownMs) || 12000)) {
      this.lastStandbyBackupAt = now()
      this.bot.emit('backupRequested', { target: attackerName, reason: 'standby-attacked' })
    }
    return true
  }

  entityKey(entity) {
    return entity?.id ?? entity?.username ?? entity?.uuid ?? null
  }

  stripMinecraftCodes(text) {
    return String(text || '').replace(/\u00a7./g, '')
  }

  playerName(entity) {
    return this.stripMinecraftCodes(entity?.username || entity?.name || '')
  }

  ownerName() {
    return this.stripMinecraftCodes(this.config.owner?.name || this.config.ownerName || '')
  }

  playerInfo(username) {
    return username ? this.bot.players?.[username] : null
  }

  teamName(team) {
    if (!team) return ''
    if (typeof team === 'string') return team
    return team.name || team.team || team.displayName?.toString?.() || ''
  }

  sameTeam(entity) {
    const cfg = this.config.team || {}
    if (!cfg.enabled || entity?.type !== 'player') return false

    const targetName = this.playerName(entity)
    const botInfo = this.playerInfo(this.bot.username)
    const targetInfo = this.playerInfo(targetName)
    const botTeam = this.teamName(botInfo?.team || botInfo?.teamName || this.bot.team)
    const targetTeam = this.teamName(targetInfo?.team || targetInfo?.teamName || entity.team)

    if (cfg.sameTeamColor !== false && botTeam && targetTeam && botTeam === targetTeam) return true

    if (cfg.sameNamePrefix) {
      const botPrefix = this.bot.username.split(/[_\-.]/)[0]
      const targetPrefix = targetName.split(/[_\-.]/)[0]
      if (botPrefix && targetPrefix && botPrefix.length >= 3 && botPrefix === targetPrefix) return true
    }

    return false
  }

  isFriendlyPlayer(entity) {
    if (entity?.type !== 'player') return false
    const name = this.playerName(entity)
    if (!name) return false

    const owner = this.ownerName()
    const friends = this.config.friends || []
    const teammates = this.config.team?.teammates || []
    const commandOwners = this.config.commandOwners || []

    return name === this.bot.username ||
      (owner && name.toLowerCase() === owner.toLowerCase()) ||
      commandOwners.some(ownerName => String(ownerName).toLowerCase() === name.toLowerCase()) ||
      friends.some(friend => friend.toLowerCase() === name.toLowerCase()) ||
      teammates.some(teammate => teammate.toLowerCase() === name.toLowerCase()) ||
      this.sameTeam(entity)
  }

  isFriendlyName(name) {
    const lower = String(name || '').toLowerCase()
    if (!lower) return false

    const owner = this.ownerName().toLowerCase()
    const friends = this.config.friends || []
    const teammates = this.config.team?.teammates || []
    const commandOwners = this.config.commandOwners || []

    return lower === String(this.bot.username || '').toLowerCase() ||
      (owner && lower === owner) ||
      commandOwners.some(ownerName => String(ownerName).toLowerCase() === lower) ||
      friends.some(friend => String(friend).toLowerCase() === lower) ||
      teammates.some(teammate => String(teammate).toLowerCase() === lower)
  }

  ownerEntity() {
    const owner = this.ownerName()
    if (!owner) return null
    return this.bot.players?.[owner]?.entity ||
      Object.values(this.bot.entities).find(entity => entity.type === 'player' && this.playerName(entity).toLowerCase() === owner.toLowerCase()) ||
      null
  }

  followTargetEntity() {
    const targetName = this.followTargetName || this.ownerName()
    return this.playerEntityByName(targetName)
  }

  playerEntityByName(name) {
    const lower = String(name || '').toLowerCase()
    if (!lower) return null
    return this.bot.players?.[name]?.entity ||
      Object.values(this.bot.entities).find(entity => entity.type === 'player' && this.playerName(entity).toLowerCase() === lower) ||
      null
  }

  rememberEntity(entity) {
    const cfg = this.config.prediction || {}
    if (!cfg.enabled || !entity?.position) return

    const key = this.entityKey(entity)
    if (key === null) return

    const at = now()
    const maxAgeMs = cfg.historyMs || 1200
    const current = this.entityHistory.get(key) || []
    current.push({
      at,
      position: new Vec3(entity.position.x, entity.position.y, entity.position.z),
      velocity: entity.velocity ? new Vec3(entity.velocity.x, entity.velocity.y, entity.velocity.z) : new Vec3(0, 0, 0),
      onGround: entity.onGround
    })

    while (current.length > 1 && at - current[0].at > maxAgeMs) current.shift()
    this.entityHistory.set(key, current)

    if (at - this.lastPredictionCleanupAt > 5000) {
      this.lastPredictionCleanupAt = at
      for (const [historyKey, samples] of this.entityHistory.entries()) {
        if (samples.length === 0 || at - samples[samples.length - 1].at > 8000) {
          this.entityHistory.delete(historyKey)
        }
      }
    }
  }

  historyFor(entity) {
    const key = this.entityKey(entity)
    return key === null ? [] : (this.entityHistory.get(key) || [])
  }

  predictedVelocity(entity) {
    const history = this.historyFor(entity)
    const fallback = entity?.velocity ? new Vec3(entity.velocity.x, entity.velocity.y, entity.velocity.z) : new Vec3(0, 0, 0)
    if (history.length < 2) return fallback

    const first = history[0]
    const last = history[history.length - 1]
    const seconds = Math.max((last.at - first.at) / 1000, 0.05)
    const measured = last.position.minus(first.position).scaled(1 / seconds)

    return new Vec3(
      (measured.x * 0.7) + (fallback.x * 0.3),
      (measured.y * 0.5) + (fallback.y * 0.5),
      (measured.z * 0.7) + (fallback.z * 0.3)
    )
  }

  predictionLeadSeconds(distance) {
    const cfg = this.config.prediction || {}
    const base = this.config.aim?.lead || 0.12
    const min = cfg.aimLeadMin ?? base
    const max = cfg.aimLeadMax ?? Math.max(base, 0.32)
    const scaled = base + Math.max(0, distance - 2) * (cfg.distanceLeadScale || 0.025)
    return Math.max(min, Math.min(max, scaled))
  }

  predictedPosition(entity, leadOverride = null) {
    const cfg = this.config.prediction || {}
    if (!cfg.enabled || !entity?.position) return entity?.position || new Vec3(0, 0, 0)

    const distance = entityDistance(this.bot, entity)
    const lead = leadOverride ?? this.predictionLeadSeconds(distance)
    const velocity = this.predictedVelocity(entity)
    const jumpBoost = velocity.y > 0.08 ? (cfg.jumpLeadY || 0.18) : 0
    return entity.position.offset(velocity.x * lead, velocity.y * lead + jumpBoost, velocity.z * lead)
  }

  predictedEye(entity, leadOverride = null) {
    const cfg = this.config.prediction || {}
    if (!cfg.enabled) {
      return eyePosition(entity, this.config.aim?.headOffset || 1.45, leadOverride ?? this.config.aim?.lead ?? 0.12)
    }

    const adaptiveLead = leadOverride == null ? this.tacticalDecision?.predictionLeadSeconds ?? null : null
    return this.predictedPosition(entity, leadOverride ?? adaptiveLead).offset(0, this.config.aim?.headOffset || 1.45, 0)
  }

  movementPattern(entity) {
    const history = this.historyFor(entity)
    if (history.length < 4) return 'unknown'

    let sideChanges = 0
    let lastSide = 0
    let airborne = 0
    for (let i = 1; i < history.length; i++) {
      const delta = history[i].position.minus(history[i - 1].position)
      const side = Math.abs(delta.x) > Math.abs(delta.z) ? Math.sign(delta.x) : Math.sign(delta.z)
      if (side && lastSide && side !== lastSide) sideChanges++
      if (!history[i].onGround || delta.y > 0.04) airborne++
      if (side) lastSide = side
    }

    if (airborne >= 2 && sideChanges >= 2) return 'jump-strafe'
    if (sideChanges >= 2) return 'strafe'
    if (airborne >= 2) return 'jump'
    return 'linear'
  }

  projectileLanding(entity) {
    if (!entity?.position || !entity?.velocity) return null
    const cfg = this.config.prediction || {}
    let position = new Vec3(entity.position.x, entity.position.y, entity.position.z)
    let velocity = new Vec3(entity.velocity.x, entity.velocity.y, entity.velocity.z)
    const ticks = cfg.pearlLandingTicks || 24

    for (let tick = 0; tick < ticks; tick++) {
      position = position.plus(velocity)
      velocity = velocity.scaled(0.99).offset(0, -(cfg.projectileGravity || 0.03), 0)
      const block = this.bot.blockAt(position.floored())
      if (block && block.boundingBox === 'block') return position
    }

    return position
  }

  nearestPearlLanding() {
    const cfg = this.config.prediction || {}
    if (!cfg.enabled || cfg.pearlTracking === false) return null

    const pearls = Object.values(this.bot.entities).filter(entity => {
      let name = ''
      try {
        name = String(entity.name || entity.mobType || entity.objectType || '').toLowerCase()
      } catch (_) {
        name = String(entity.name || '').toLowerCase()
      }
      return name.includes('ender_pearl') || name.includes('ender pearl')
    })

    const landings = pearls
      .map(entity => this.projectileLanding(entity))
      .filter(Boolean)
      .sort((a, b) => a.distanceTo(this.bot.entity.position) - b.distanceTo(this.bot.entity.position))

    return landings[0] || null
  }

  clearMovement() {
    for (const state of ['forward', 'back', 'left', 'right', 'jump', 'sprint']) {
      this.bot.setControlState(state, false)
    }
    if (this.pathing) {
      this.bot.pathfinder.setGoal(null)
      this.pathing = false
    }
  }

  normalizedMobName(entity) {
    return String(entity.name || entity.displayName || '').toLowerCase().replace(/\s+/g, '_')
  }

  isHostileMob(entity) {
    if (!this.config.targetHostileMobs || !entity || entity.type !== 'mob') return false
    const hostileNames = this.config.hostileMobNames || []
    return hostileNames.includes(this.normalizedMobName(entity))
  }

  textFromEntity(entity) {
    const parts = [
      entity?.username,
      entity?.name,
      entity?.displayName?.toString?.(),
      entity?.metadata ? JSON.stringify(entity.metadata) : ''
    ]
    return this.stripMinecraftCodes(parts.filter(Boolean).join(' '))
  }

  entityHealth(entity) {
    if (Number.isFinite(entity?.health)) return entity.health
    // 1.21.11 LivingEntity metadata index 9 is the float health value.
    // Index 8 is the item-in-use hand state, not health.
    const raw = entity?.metadata?.[9]
    const value = raw?.value ?? raw
    if (value != null && Number.isFinite(Number(value))) return Number(value)
    const text = this.textFromEntity(entity)
    const match = text.match(/(\d+(?:\.\d+)?)\s*(?:hp|health|\u2764|\u2665)/i)
    return match ? Number(match[1]) : null
  }

  isTargetAlive(entity) {
    if (!entity || entity.isValid === false) return false
    const health = this.entityHealth(entity)
    // Missing metadata must not make every player look dead; only an explicit
    // zero/negative health value or an invalid entity clears the target.
    return health === null || health > 0
  }

  equipmentThreat(entity) {
    const equipment = Object.values(entity?.equipment || [])
    let score = 0
    for (const item of equipment) {
      const name = item?.name || ''
      if (!name) continue
      if (name.includes('netherite')) score += 9
      else if (name.includes('diamond')) score += 7
      else if (name.includes('iron')) score += 4
      else if (name.includes('chainmail')) score += 3
      else if (name.includes('golden')) score += 2
      else if (name.includes('leather')) score += 1

      if (name.includes('sword')) score += 7
      if (name.includes('axe')) score += 6
      if (name === 'shield') score += 5
      if (name.includes('bow') || name.includes('crossbow')) score += 4
    }
    return score
  }

  isHoldingMace(entity) {
    if (!entity) return false
    const heldItems = [entity.heldItem, ...Object.values(entity.equipment || {})]
    return heldItems.some(item => {
      const name = String(item?.name || item?.displayName || '')
        .toLowerCase().replace(/^minecraft:/, '').replace(/[^a-z0-9_]/g, '')
      return name === 'mace' || name.endsWith('_mace')
    })
  }

  maceMotion(target) {
    const history = this.entityHistory ? this.historyFor(target).slice(-4) : []
    let measured = null
    if (history.length >= 2) {
      const first = history[0]
      const last = history[history.length - 1]
      const seconds = (last.at - first.at) / 1000
      if (seconds >= 0.04) {
        measured = {
          x: (last.position.x - first.position.x) / seconds / 20,
          y: (last.position.y - first.position.y) / seconds / 20,
          z: (last.position.z - first.position.z) / seconds / 20,
          deltaY: last.position.y - first.position.y
        }
      }
    }
    const reported = target?.velocity || {}
    const component = (axis) => {
      const value = Number(reported[axis])
      if (Number.isFinite(value) && Math.abs(value) > 0.001) return value
      if (measured && Number.isFinite(measured[axis])) return measured[axis]
      return Number.isFinite(value) ? value : 0
    }
    const airborne = target?.onGround === false ||
      (measured && Math.abs(measured.deltaY) > 0.04) ||
      (target?.onGround == null && Math.abs(component('y')) > 0.05)
    return {
      x: component('x'),
      y: component('y'),
      z: component('z'),
      airborne,
      measured: Boolean(measured)
    }
  }

  maceDiveThreat(target, distance, options = {}) {
    const key = `mace-evade:${target?.id ?? target?.username ?? 'target'}`
    const cfg = this.config.maceEvasion || {}
    const reject = () => {
      if (options.reaction !== false) this.reactionReady(key, false)
      return null
    }
    if (cfg.enabled === false || !target?.position || !this.bot.entity?.position) return reject()
    if (!this.isHoldingMace(target) || distance > (cfg.maxDistance ?? this.config.maceEvasionDistance ?? 14)) {
      return reject()
    }

    const motion = this.maceMotion(target)
    const vy = motion.y
    const position = this.bot.entity.position
    const dropHeight = target.position.y - position.y
    const horizontal = Math.hypot(target.position.x - position.x, target.position.z - position.z)
    if (cfg.debug && now() - (this.lastMaceThreatDebugAt || 0) >= 500) {
      this.lastMaceThreatDebugAt = now()
      this.bot.emit('botInfo',
        `MACE probe ${target.username || target.name || 'target'} ground=${target.onGround} ` +
        `air=${motion.airborne} measured=${motion.measured} vy=${Number.isFinite(vy) ? vy.toFixed(3) : 'nan'} ` +
        `drop=${dropHeight.toFixed(2)} horizontal=${horizontal.toFixed(2)} distance=${distance.toFixed(2)}`)
    }
    if (!motion.airborne || !Number.isFinite(vy)) return reject()
    if (dropHeight < (cfg.minDropHeight ?? 1) || horizontal > (cfg.maxHorizontal ?? 10)) return reject()

    const heldName = String(target.heldItem?.name || '').toLowerCase()
    const recentSmash = this.lastAttackerName && target.username &&
      String(this.lastAttackerName).toLowerCase() === String(target.username).toLowerCase() &&
      now() - (this.lastBotHurtAt || 0) <= 1500
    const windBoost = vy > (cfg.boostVelocity ?? 0.08) && (
      heldName.includes('wind_charge') || recentSmash || vy >= (cfg.windBurstVelocity ?? 0.55)
    )
    const elytra = Object.values(target.equipment || {}).some(item =>
      String(item?.name || '').toLowerCase() === 'elytra')
    const rawFlags = target.metadata?.[0]?.value ?? target.metadata?.[0]
    const gliding = Number.isFinite(Number(rawFlags)) && (Number(rawFlags) & 0x80) !== 0
    const horizontalSpeed = Math.hypot(motion.x, motion.z)
    const elytraDive = elytra && (gliding || (vy < -0.15 && horizontalSpeed >= 0.25))
    const diving = vy <= -Math.abs(cfg.diveVelocity ?? 0.35)
    const phase = diving ? 'dive' : elytraDive ? 'elytra' : windBoost ? 'boost' : null
    if (!phase) return reject()

    // Mineflayer velocity is blocks/tick. Estimate time to our height, then
    // widen the trigger window for slower human reaction/playstyle profiles.
    const verticalSpeed = diving ? -vy : Math.max(0.25, Math.abs(vy))
    const impactSeconds = Math.max(0, dropHeight / verticalSpeed / 20)
    const impactTicks = Math.min(40, Math.max(0, Math.round(impactSeconds * 20)))
    const reactionScale = Number(this.humanize?.reactionScale) || 1
    const aggression = Number(this.playstyle?.aggression ?? this.playstyle?.baseAggression) || 1
    const styleScale = Math.max(0.8, Math.min(1.35, 1.15 - (aggression - 1) * 0.35))
    const baseWindowMs = phase === 'boost'
      ? (cfg.boostImpactWindowMs ?? 1300)
      : (cfg.impactWindowMs ?? 700)
    const impactWindow = baseWindowMs / 1000 * reactionScale * styleScale
    const inverseHorizontal = horizontal || 1
    const closingSpeed = (motion.x * (position.x - target.position.x) +
      motion.z * (position.z - target.position.z)) / inverseHorizontal
    const predictedImpact = target.position.offset(
      motion.x * impactTicks,
      0,
      motion.z * impactTicks
    )
    predictedImpact.y = position.y
    const pearlRecommended = phase !== 'boost' && (
      impactSeconds <= impactWindow || horizontal <= Math.max(2.8, closingSpeed * 20 * impactWindow)
    )
    const threat = {
      phase,
      dropHeight,
      horizontal,
      impactSeconds,
      impactWindow,
      pearlRecommended,
      predictedImpact
    }
    if (options.reaction === false) return threat
    return this.reactionReady(key, true) ? threat : null
  }

  shouldEvadeMace(target, distance) {
    return Boolean(this.maceDiveThreat(target, distance))
  }

  async tryMaceEvasionPearl(target, distance, threat = null) {
    const cfg = this.config.maceEvasion || {}
    if (!threat?.pearlRecommended || this.mendingActive() || this.chasePearlTransit) return false
    if (now() - (this.lastMacePearlAttemptAt || 0) < (cfg.attemptCooldownMs ?? 900)) return false
    this.lastMacePearlAttemptAt = now()
    const escaped = await this.tryEscapePearl(target, {
      force: true,
      reason: 'mace-dive',
      threat,
      cooldownMs: cfg.pearlCooldownMs ?? 6000
    })
    if (cfg.debug && !escaped) {
      this.bot.emit('botInfo',
        `MACE pearl blocked phase=${threat.phase} hand=${this.inventory.handUseLockOwner || 'none'} ` +
        `ground=${this.bot.entity?.onGround} maceCombo=${this.maceComboActive()} ` +
        `mending=${this.mendingActive()} transit=${Boolean(this.chasePearlTransit)} ` +
        `escapeAge=${now() - (this.lastEscapePearlAt || 0)}`)
    }
    return escaped
  }

  ownerProtectBonus(entity) {
    const cfg = this.config.owner || {}
    const owner = this.ownerEntity()
    if (!owner || !entity?.position) return 0

    const distanceToOwner = owner.position.distanceTo(entity.position)
    if (distanceToOwner > (cfg.protectDistance || 10)) return 0

    const botDistance = entityDistance(this.bot, entity)
    const urgent = botDistance <= (cfg.protectUrgentDistance || 6)
    return urgent ? 700 : 450
  }

  targetAllowed(entity) {
    if (!entity) return false
    if (!this.isTargetAlive(entity)) return false

    if (entity.type === 'player') {
      const testTarget = this.isTestModeTarget(entity.username)
      if (!entity.username || (this.isFriendlyPlayer(entity) && !testTarget)) return false

      const friends = this.config.friends || []
      const whitelist = this.config.targetWhitelist || []
      if (!testTarget && friends.some(name => name.toLowerCase() === entity.username.toLowerCase())) return false
      if (!testTarget && whitelist.length > 0 && !whitelist.includes(entity.username)) return false

      return entityDistance(this.bot, entity) <= (this.config.maxTargetDistance || 250)
    }

    if (this.isHostileMob(entity)) {
      return entityDistance(this.bot, entity) <= (this.config.hostileMobMaxDistance || 22)
    }

    return false
  }

  targetScore(entity) {
    const distance = entityDistance(this.bot, entity)
    const threatCfg = this.config.threat || {}
    const health = this.entityHealth(entity)
    const lowHealthBonus = health !== null
      ? Math.max(0, (threatCfg.lowHpThreshold || 8) - health) * (threatCfg.lowHpWeight || 30)
      : 0
    const strengthBonus = this.equipmentThreat(entity) * (threatCfg.strongEnemyWeight || 6)
    const currentTargetBonus = this.target?.id === entity.id ? (threatCfg.stickiness || 25) : 0
    const ownerBonus = this.ownerProtectBonus(entity)

    if (this.config.prioritizePlayers !== false) {
      if (entity.type === 'player') {
        return distance - 10000 - lowHealthBonus - strengthBonus - currentTargetBonus - ownerBonus
      }
      if (this.isHostileMob(entity)) {
        const dangerBonus = distance <= (this.config.hostileMobDangerDistance || 8) ? 400 : 0
        return 10000 + distance - dangerBonus - currentTargetBonus
      }
    }
    if (this.isHostileMob(entity) && distance <= (this.config.hostileMobDangerDistance || 8)) {
      return distance - 400 - currentTargetBonus
    }
    return distance - lowHealthBonus - strengthBonus - currentTargetBonus - ownerBonus
  }

  targetTrackingName(entity) {
    if (!entity || entity.type !== 'player') return null
    return String(entity.username || '').trim()
  }

  selectTarget() {
    const entities = Object.values(this.bot.entities)
    for (const entity of entities) this.rememberEntity(entity)

    if (this.forcedTargetActive()) return this.forcedTargetEntity()

    if (this.behavior === 'standby' || this.behavior === 'follow') return null

    const multiTargetChoice = this.multiTarget.selectTarget({
      entities,
      current: this.target,
      targetAllowed: entity => this.targetAllowed(entity),
      targetScore: entity => this.targetScore(entity)
    })
    if (multiTargetChoice) return multiTargetChoice

    const candidates = entities.filter(entity => this.targetAllowed(entity))
    const at = now()
    const reacquireMs = Math.max(0, this.config.targetReacquireMs ?? 1800)

    // Keep the current live target briefly so minor score changes do not make
    // focus flicker between nearby players. During a short entity tracking gap,
    // wait for the same player to reappear before choosing a new target.
    if (this.target && candidates.some(entity => entity.id === this.target.id) && at < this.targetLockUntil) {
      return this.target
    }
    if (this.trackedTargetName && at - this.targetLastSeenAt <= reacquireMs) {
      const trackedName = this.trackedTargetName.toLowerCase()
      const returningTarget = candidates.find(entity =>
        String(entity.username || '').toLowerCase() === trackedName)
      if (returningTarget) {
        if (!this.target || this.target.id !== returningTarget.id) this.targetTrackingGap = true
        return returningTarget
      }
      const stillPresent = entities.some(entity =>
        entity.type === 'player' && String(entity.username || '').toLowerCase() === trackedName)
      if (!stillPresent) {
        this.targetTrackingGap = true
        return null
      }
    }

    candidates.sort((a, b) => this.targetScore(a) - this.targetScore(b))
    return candidates[0] || null
  }

  clearTargetLock(reason = null) {
    if (reason && this.trackedTargetName) {
      this.bot.emit('botInfo', `Target ${this.trackedTargetName} ${reason}; clearing lock`)
    }
    this.target = null
    this.trackedTargetName = null
    this.targetLastSeenAt = 0
    this.targetLockUntil = 0
    this.targetTrackingGap = false
  }

  updateTarget(nextTarget) {
    const at = now()
    const previousName = this.trackedTargetName
    const nextName = this.targetTrackingName(nextTarget)
    const reacquireMs = Math.max(0, this.config.targetReacquireMs ?? 1800)

    if (nextTarget) {
      if (nextName) {
        const sameTarget = previousName && previousName.toLowerCase() === nextName.toLowerCase()
        const reacquired = sameTarget && this.targetTrackingGap
        if (!sameTarget) {
          const distance = entityDistance(this.bot, nextTarget).toFixed(1)
          const event = previousName
            ? `Target switched: ${previousName} -> ${nextName} (${distance} blocks)`
            : `Target acquired: ${nextName} (${distance} blocks)`
          this.bot.emit('botInfo', event)
          this.targetLockUntil = at + Math.max(0, this.config.targetLockMs ?? 1500)
        } else if (reacquired) {
          this.bot.emit('botInfo', `Reacquired target: ${nextName} (${entityDistance(this.bot, nextTarget).toFixed(1)} blocks)`)
          this.targetLockUntil = at + Math.max(0, this.config.targetLockMs ?? 1500)
        }
        this.targetTrackingGap = false
        this.trackedTargetName = nextName
        this.targetLastSeenAt = at
      } else if (previousName) {
        this.bot.emit('botInfo', `Target switched to ${usernameOf(nextTarget)}`)
        this.trackedTargetName = null
        this.targetLastSeenAt = 0
        this.targetLockUntil = at + Math.max(0, this.config.targetLockMs ?? 1500)
        this.targetTrackingGap = false
      }
      this.target = nextTarget
      return
    }

    this.target = null
    if (previousName && at - this.targetLastSeenAt > reacquireMs) {
      this.bot.emit('botInfo', `Target lost: ${previousName}`)
      this.trackedTargetName = null
      this.targetLastSeenAt = 0
      this.targetLockUntil = 0
      this.targetTrackingGap = false
    }
  }

  forcedTargetEntity() {
    if (!this.forcedTargetName) return null
    const testTarget = this.isTestModeTarget(this.forcedTargetName)
    if (this.isFriendlyName(this.forcedTargetName) && !testTarget) {
      this.clearForcedTarget()
      return null
    }

    const maxDistance = this.forcedTargetMode === 'kill'
      ? (this.config.killMaxTargetDistance || 250)
      : (this.config.maxTargetDistance || 250)
    const entity = this.playerEntityByName(this.forcedTargetName)
    // A direct attack/kill command is explicit authorization to target this name.
    // Keep static owner/friend protection above, but do not let dynamic scoreboard
    // team data silently cancel the command after it was accepted.
    if (entity && this.isTargetAlive(entity) &&
      entityDistance(this.bot, entity) <= maxDistance) {
      this.forcedTargetLastSeenAt = now()
      return entity
    }

    const regroupDelay = this.config.groupRegroupDelayMs || 4000
    const acquireTimeout = this.config.groupTargetAcquireTimeoutMs || 30000
    const missingSince = this.forcedTargetLastSeenAt || this.forcedTargetStartedAt
    const missingTimeout = this.forcedTargetLastSeenAt ? regroupDelay : acquireTimeout
    if (this.regroupAfterForcedTarget && missingSince > 0 && now() - missingSince >= missingTimeout) {
      if (this.groupTargetQueue.length) this.advanceGroupKillTarget()
      else this.regroupWithOwner()
    }
    return null
  }

  applyTacticalMode(baseMode, { distance = Infinity } = {}) {
    const selected = this.playstyle?.selectMode?.(baseMode, { distance, health: this.bot.health }) || baseMode
    const decision = this.tacticalDecision
    if (!decision || decision.confidence < 0.35) return selected
    if (!['strafe_combo', 'crit_combo', 'ws_combo', 'hit_select'].includes(selected)) return selected
    if (decision.mode === 'disengage' || decision.mode === 'kite') return 'strafe_combo'
    if (decision.comboPreference === 0) return 'strafe_combo'
    if (decision.comboPreference === 1) return 'ws_combo'
    return 'crit_combo'
  }

  selectedMode(distance) {
    if ((this.mode === 'uhc' || this.mode === 'smp') && this.utility.isTargetWebbed(this.target)) {
      // A landed web should convert straight into the lava/crit punish.
      return 'crit_combo'
    }
    if (this.mode === 'nethpot' || this.mode === 'uhc' || this.mode === 'smp') {
      const cycleMode = this.combatCycle.selectedMode(this.entityKey(this.target))
      if (cycleMode !== this.lastCycleMode) {
        this.lastCycleMode = cycleMode
        this.bot.emit('botInfo', `Combat cycle phase: ${cycleMode}`)
      }
      return this.applyTacticalMode(cycleMode, { distance })
    }
    if (this.mode === 'mace') return 'crit_combo'
    if (this.mode !== 'mixed') return this.mode
    let baseMode = 'strafe_combo'
    if (this.shouldHitSelect(distance)) baseMode = 'hit_select'
    else if (distance <= 2.3 && this.config.ws?.enabled) baseMode = 'ws_combo'
    else if (this.bot.health <= 12 && this.config.strafe?.enabled) baseMode = 'strafe_combo'
    else if (this.config.crit?.enabled) baseMode = 'crit_combo'
    return this.applyTacticalMode(baseMode, { distance })
  }

  shouldHitSelect(distance) {
    const cfg = this.config.hitSelect || {}
    if (!cfg.enabled) return false
    return distance <= (cfg.closeCritDistance || 2.65) &&
      now() - this.lastBotHurtAt <= (cfg.afterHurtMs || 650) &&
      this.lastBotHurtAt > this.lastAttackAt
  }

  targetHasShield(entity) {
    const equipment = Object.values(entity?.equipment || [])
    return equipment.some(item => item?.name === 'shield')
  }

  isShieldRaised(entity) {
    if (!this.targetHasShield(entity)) return false
    // Living-entity metadata index 8 is the item-in-use hand state; bit 0x02
    // marks the offhand as active, which is the actual shield-block state.
    const raw = entity?.metadata?.[8]
    const value = Number(raw?.value ?? raw)
    if (Number.isFinite(value)) return (value & 2) !== 0
    // Legacy fallback: main-hand item use is not an offhand shield raise when
    // the opponent is eating, drinking, drawing a bow, or throwing a potion.
    return entity?.usingHeldItem === true && entity?.heldItem?.name === 'shield'
  }

  hasEntityEffect(entity, names, ids = []) {
    const wanted = (names || []).map(name => String(name).toLowerCase().replace(/^minecraft:/, ''))
    const wantedIds = new Set((ids || []).map(Number))
    return Object.values(entity?.effects || {}).some(effect => {
      if (wantedIds.has(Number(effect?.id))) return true
      const name = String(effect?.name || this.bot.registry?.effects?.[effect?.id]?.name || '')
        .toLowerCase().replace(/^minecraft:/, '')
      return wanted.some(want => name === want || name.includes(want))
    })
  }

  shouldAxeDisable(distance) {
    const cfg = this.config.shield || {}
    if (!cfg.enabled || !cfg.axeDisable) return false
    if (distance > (cfg.disableDistance || 3.2)) return false
    if (now() - this.lastShieldDisableAt < (cfg.disableCooldownMs || 950)) return false
    // SMP and Mace only spend an axe swing on a shield that is actually raised,
    // and only after a human-scale response to the raise animation.
    const key = `shield-break:${this.target?.id ?? this.target?.username ?? 'target'}`
    if (this.mode === 'smp') return this.reactionReady(key, this.smp.shouldUseAxe(this.target))
    if (this.mode === 'mace') return this.reactionReady(key, this.isShieldRaised(this.target))
    return this.targetHasShield(this.target)
  }

  async raiseShieldIfNeeded(distance) {
    const cfg = this.config.shield || {}
    if (!cfg.enabled || !cfg.useDefensively || this.shieldBusy || this.attackBusy) return false
    if (this.healing.isEating || this.utility.busy) return false
    if (now() - this.lastShieldRaiseAt < (cfg.cooldownMs || 1200)) return false

    const lowHealth = this.bot.health <= (cfg.defensiveHealth || 12)
    const hurtRecently = now() - this.lastBotHurtAt <= (this.config.momentumBreak?.afterHurtMs || 450)
    // Raising the shield just because the opponent owns one spent a third of
    // the round blocking instead of attacking. Block reactively instead.
    const inDanger = distance <= (cfg.defensiveDistance || 4.2) && (lowHealth || hurtRecently)
    if (!inDanger) return false
    if (!this.reactionReady('self-defensive-shield', true)) return false

    if (!await this.inventory.equipShield()) return false

    this.shieldBusy = true
    this.lastShieldRaiseAt = now()
    let activated = false
    try {
      await this.humanize.lookAt(this.predictedEye(this.target, 0.05), true, { target: this.target, action: 'shield' })
      this.bot.activateItem(true)
      activated = true
      await sleep(cfg.raiseMs || 420)
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Shield guard failed: ${error.message}`)
      return false
    } finally {
      if (activated) this.bot.deactivateItem()
      this.shieldBusy = false
    }
  }

  followOwnerIfNeeded() {
    const cfg = this.config.owner || {}
    const owner = this.followTargetEntity()
    if ((!this.followTargetName && !this.ownerName()) || cfg.follow === false || !owner?.position) return false

    const distance = entityDistance(this.bot, owner)
    if (distance <= (cfg.followDistance || 8)) return false
    if (now() - this.lastOwnerFollowAt < (cfg.followRefreshMs || 1000)) return true

    this.lastOwnerFollowAt = now()
    this.pathing = true
    this.bot.pathfinder.setGoal(new goals.GoalFollow(owner, cfg.followRange || 3.5), true)
    return true
  }

  wornMendingDurability() {
    return this.inventory.armorStatus(1).entries
      .filter(entry => entry.mending && Number.isFinite(entry.remainingDurability))
  }

  async startArmorMendRetreatIfNeeded(target, stopped = false) {
    const cfg = this.config.mendRetreat || {}
    if (cfg.enabled === false || !this.bot.entity || this.mendRetreatState ||
      (!stopped && (!this.enabled || this.behavior !== 'guard')) || now() < this.mendRetreatRetryAt) return false
    if (!stopped && (this.bot.health ?? 20) <= (this.config.escapePearl?.healthThreshold || 8)) return false
    const threshold = Number(stopped ? cfg.resumeRemainingDurability : cfg.startRemainingDurability) || (stopped ? 200 : 100)
    const worn = this.wornMendingDurability()
    const ratio = Number(stopped ? cfg.resumeRemainingRatio : cfg.startRemainingRatio)
    // SMP asks for a 40% durability repair point; absolute durability values
    // would trigger at different percentages per armor piece.
    const needsRepair = Number.isFinite(ratio) && ratio > 0
      ? worn.some(entry => (entry.remaining ?? 1) <= ratio)
      : worn.some(entry => entry.remainingDurability <= threshold)
    if (!needsRepair) return false
    // Repair remains higher priority than starting new combat actions, but an
    // active Wind Burst combo must finish on the ground before mending takes
    // over the hand. Cancelling it here used to equip a sword in mid-air.
    if (this.mace?.isComboActive()) return false
    if (!this.inventory.hasExperienceBottles()) {
      // Never enter or remain in a retreat with no usable XP. Normal combat,
      // healing and totem recovery continue instead of waiting for a refill.
      this.inventory.isMending = false
      if (now() - this.lastMendRetreatNoticeAt >= 60000) {
        this.lastMendRetreatNoticeAt = now()
        this.bot.emit('botWarning', "Armor is low, but no Bottle o\' Enchanting is available; continuing combat")
      }
      return false
    }

    this.inventory.isMending = true
    this.mendRetreatState = {
      startedAt: now(),
      lastHurtAt: this.lastBotHurtAt,
      targetName: target?.username || target?.name || null,
      targetPosition: target?.position ? new Vec3(target.position.x, target.position.y, target.position.z) : null,
      stopped,
      waypoint: null,
      lastWaypointAt: 0,
      lastPearlAt: 0
    }
    const mendPitchDegrees = -Math.abs(Number(this.inventory.config?.autoMend?.throwPitchDegrees ?? 35) || 35)
    this.bot.emit('botInfo', `Mend camera locked down-forward at ${mendPitchDegrees.toFixed(0)} deg (negative pitch = looking down)`)
    this.stopPathfinder()
    this.clearMovement()
    const repairTarget = Number.isFinite(ratio) && ratio > 0 ? `${Math.round(ratio * 100)}% durability` : `${threshold} durability`
    this.bot.emit('botInfo', `Armor mending retreat started; repairing Mending armor below ${repairTarget}`)
    if (target?.username && cfg.retreatMessage && typeof this.bot.chat === 'function') {
      try {
        this.bot.chat(String(cfg.retreatMessage))
      } catch (error) {
        this.bot.emit('botWarning', `Could not send armor-retreat chat message: ${error.message}`)
      }
    }
    return true
  }

  clearMendRetreatPath() {
    if (this.pathing) this.stopPathfinder()
    this.mendRetreatState && (this.mendRetreatState.waypoint = null)
  }

  safeMendEscapeDirection(target) {
    const position = this.bot.entity.position
    const away = target?.position
      ? { x: position.x - target.position.x, z: position.z - target.position.z }
      : { x: -Math.sin(this.bot.entity.yaw || 0), z: -Math.cos(this.bot.entity.yaw || 0) }
    const length = Math.hypot(away.x, away.z) || 1
    const base = Math.atan2(away.z / length, away.x / length)
    const offsets = [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2, 3 * Math.PI / 4, -3 * Math.PI / 4, Math.PI]
    for (const offset of offsets) {
      const angle = base + offset
      const direction = { x: Math.cos(angle), z: Math.sin(angle) }
      let clear = true
      for (let step = 1; step <= 8; step += 1) {
        const feetPos = position.offset(direction.x * step, 0, direction.z * step).floored()
        const feet = this.bot.blockAt(feetPos)
        const head = this.bot.blockAt(feetPos.offset(0, 1, 0))
        const floor = this.bot.blockAt(feetPos.offset(0, -1, 0))
        if (!feet || !head || !floor || feet.boundingBox === 'block' || head.boundingBox === 'block' ||
          this.utility.isHazardBlock(feet) || this.utility.isHazardBlock(head) ||
          this.utility.isHazardBlock(floor) || floor.boundingBox !== 'block') {
          clear = false
          break
        }
      }
      if (clear) return direction
    }
    return null
  }

  async advanceArmorMendRetreat(target) {
    const state = this.mendRetreatState
    if (!state) return false
    const cfg = this.config.mendRetreat || {}
    // Check before any evasive routing so an empty inventory can never keep
    // the bot fleeing or holding the downward mend camera for another tick.
    if (!this.inventory.hasExperienceBottles()) {
      await this.finishMendRetreat('stopped; no XP bottles left', { cooldown: true })
      return false
    }
    const goal = Number(cfg.resumeRemainingDurability) || 200
    const resumeRatio = Number(cfg.resumeRemainingRatio)
    const pieces = this.wornMendingDurability()
    // The resume ratio was previously accepted by config but ignored here, so
    // a requested 85% repair goal actually stopped at an absolute 200 points.
    const needRepair = Number.isFinite(resumeRatio) && resumeRatio > 0
      ? pieces.some(entry => (entry.remaining ?? 1) < resumeRatio)
      : pieces.some(entry => entry.remainingDurability < goal)

    const criticalHealth = this.config.escapePearl?.healthThreshold || 8
    if (!state.stopped && (this.bot.health ?? 20) <= criticalHealth) {
      await this.finishMendRetreat('canceled at critical health; prioritizing survival', { cooldown: true })
      return false
    }
    if (this.lastBotHurtAt > state.lastHurtAt) {
      // A hit should stop the current XP throw only in the legacy safe-repair
      // mode. Under pressure we keep moving and throwing instead of never
      // repairing at all.
      state.lastHurtAt = this.lastBotHurtAt
      if (cfg.mendWhileChased === false) {
        this.clearMendRetreatPath()
        this.bot.emit('botInfo', 'Damage interrupted XP throws; continuing armor escape before retrying repair')
      } else {
        this.bot.emit('botInfo', 'Damage taken while mending; continuing to run and throw XP bottles')
      }
    }
    // Let an already-running swing finish; the active retreat blocks new ones.
    if (this.attackBusy) return true

    if (!needRepair) {
      await this.finishMendRetreat(`complete; all worn Mending pieces are above ${goal} durability`)
      return false
    }

    const nearbyPlayers = Object.values(this.bot.entities || {})
      .filter(entity => entity?.type === 'player' && entity.isValid !== false && entity.position && !this.isFriendlyPlayer(entity))
      .sort((a, b) => entityDistance(this.bot, a) - entityDistance(this.bot, b))
    const observedTarget = nearbyPlayers[0] || (target?.position ? target : this.playerEntityByName(state.targetName))
    if (observedTarget?.position) {
      state.targetName = observedTarget.username || observedTarget.name || state.targetName
      state.targetPosition = new Vec3(observedTarget.position.x, observedTarget.position.y, observedTarget.position.z)
    }
    const currentTarget = observedTarget || (state.targetPosition ? { username: state.targetName, position: state.targetPosition } : null)
    const distance = currentTarget ? entityDistance(this.bot, currentTarget) : Infinity
    const escapeDistance = Number(cfg.escapeDistance) || 200
    const safeDistance = Number(cfg.safeDistance) || 16

    if (currentTarget && distance < escapeDistance) {
      const direction = this.safeMendEscapeDirection(currentTarget)
      if (!direction) {
        const pearlCooldown = Number(cfg.pearlCooldownMs) || 6000
        if (now() - state.lastPearlAt >= pearlCooldown) {
          this.clearMendRetreatPath()
          state.lastPearlAt = now()
          const escaped = await this.tryEscapePearl(currentTarget, {
            force: true,
            reason: 'mend-retreat',
            cooldownMs: pearlCooldown
          })
          if (escaped) return true
        }
        this.clearMendRetreatPath()
        if (now() - this.lastMendRetreatNoticeAt >= 5000) {
          this.lastMendRetreatNoticeAt = now()
          this.bot.emit('botWarning', 'Armor retreat found no clear safe walking route; checking again and trying a pearl if available')
        }
        return true
      }
      // Lock the escape yaw for the whole repair: forward movement and XP
      // throws both follow this direction, never the chaser behind us.
      state.escapeYaw = Math.atan2(-direction.x, direction.z)
      // No waypoint stop while chased: autoMendArmor below keeps throwing
      // while driveMendEvasion keeps the bot sprinting forward.
    }

    this.clearMendRetreatPath()
    if (cfg.mendWhileChased === false && currentTarget && distance <= safeDistance) return true
    if (cfg.mendWhileChased === false && !this.canSafelyMendArmor()) return true
    const mended = await this.inventory.autoMendArmor({
      // Chased repairs keep every armor piece equipped; stashing is only done
      // when there is genuinely room for the safe repair path.
      safe: !(currentTarget && distance <= safeDistance),
      minimumRemainingRatio: Number.isFinite(resumeRatio) && resumeRatio > 0 ? resumeRatio : undefined,
      minimumRemainingDurability: goal,
      repairGoalDurability: goal + 20,
      force: true,
      keepMendingActive: true,
      shouldAbort: () => cfg.mendWhileChased === false && this.lastBotHurtAt > state.lastHurtAt,
      onThrow: used => this.driveMendEvasion(used),
      throwYaw: state.escapeYaw
    })
    // The next combat tick owns movement again; never leave a mend strafe on.
    for (const control of ['forward', 'back', 'left', 'right', 'sprint']) this.bot.setControlState(control, false)
    // A failed equip or an empty stack is an immediate combat exit, not a
    // reason to keep fleeing. Re-evaluate durability so a completed batch is
    // still allowed to finish normally on the following tick.
    const stillNeedsRepair = Number.isFinite(resumeRatio) && resumeRatio > 0
      ? this.wornMendingDurability().some(entry => (entry.remaining ?? 1) < resumeRatio)
      : this.wornMendingDurability().some(entry => entry.remainingDurability < goal)
    if (!this.inventory.hasExperienceBottles() || (!mended && stillNeedsRepair)) {
      await this.finishMendRetreat('stopped; no usable XP bottles', { cooldown: true })
      return false
    }
    return true
  }

  async finishMendRetreat(reason, { cooldown = false } = {}) {
    const state = this.mendRetreatState
    const cfg = this.config.mendRetreat || {}
    this.mendRetreatState = null
    this.inventory.isMending = false
    this.mendRetreatRetryAt = cooldown ? now() + (Number(cfg.interruptCooldownMs) || 8000) : 0
    this.clearMendRetreatPath()
    this.clearMovement()
    try { this.bot.deactivateItem() } catch (_) {}
    this.inventory.releaseHandUse('armor-mend')
    await this.inventory.equipBestWeapon('armor-mend').catch(() => {})
    if (state?.stopped) {
      this.enabled = true
      this.behavior = 'guard'
    }
    this.bot.emit('botInfo', `Armor repair ${reason}; sword restored, resuming combat`)
    if (this.behavior === 'standby') {
      await this.checkStandbyArmor().catch(error => {
        this.bot.emit('botWarning', `Standby armor check failed: ${error.message}`)
      })
    }
  }

  applyMendAimLock() {
    if (!this.bot.entity || typeof this.bot.look !== 'function') return false
    const cfg = this.inventory.config?.autoMend || {}
    const downDegrees = Math.abs(Number(cfg.throwPitchDegrees ?? 35) || 35)
    let yaw = null
    let pitch = null
    if (this.mendRetreatState) {
      yaw = Number.isFinite(this.mendRetreatState.escapeYaw) ? this.mendRetreatState.escapeYaw : this.bot.entity.yaw
      // Negative pitch looks DOWN in mineflayer; positive aims at the sky.
      pitch = -downDegrees * Math.PI / 180
    } else if (this.standbyMendBusy) {
      yaw = this.bot.entity.yaw
      pitch = -Math.PI / 2
    }
    if (yaw === null || !Number.isFinite(yaw)) return false
    const pending = this.humanize?.look
      ? this.humanize.look(yaw, pitch, true, { action: 'mend-lock' })
      : this.bot.look(yaw, pitch, true)
    pending?.catch?.(() => {})
    return true
  }

  driveMendEvasion(used) {
    const hazardAhead = this.utility.unsafeForwardStep?.(1.2) || false
    const escapeYaw = this.mendRetreatState?.escapeYaw
    if (Number.isFinite(escapeYaw)) {
      const pitch = -Math.abs(this.inventory.config.autoMend?.throwPitchDegrees ?? 35) * Math.PI / 180
      const pending = this.humanize?.look
        ? this.humanize.look(escapeYaw, pitch, true, { action: 'mend-lock' })
        : this.bot.look(escapeYaw, pitch, true)
      pending?.catch?.(() => {})
    }
    // Sprint straight along the escape path; strafing threw the camera off the
    // forward XP trajectory and made the bot miss its own orbs.
    this.bot.setControlState('sprint', true)
    this.bot.setControlState('forward', !hazardAhead)
    this.bot.setControlState('back', false)
    this.bot.setControlState('left', false)
    this.bot.setControlState('right', false)
  }

  canSafelyMendArmor() {
    const radius = Number(this.config.mendRetreat?.safeDistance) || 16
    return !Object.values(this.bot.entities || {}).some(entity =>
      entity?.type === 'player' && entity.isValid !== false && entity.position &&
      !this.isFriendlyPlayer(entity) && entityDistance(this.bot, entity) <= radius
    )
  }

  async tick() {
    this.stallDistance = null
    this.lastTickStartAt = now()
    try {
      this.applyMendAimLock()
      await this.runTick()
    } finally {
      // Re-assert the down-forward camera after any combat look handler ran;
      // a mend must never end a tick looking back up at the opponent.
      this.applyMendAimLock()
      this.lastTickEndAt = now()
      const tickElapsed = this.lastTickEndAt - this.lastTickStartAt
      if (tickElapsed > 600) {
        this.bot.emit('botInfo', `TICK ${tickElapsed}ms last=${this.lastSkip || 'none'}`)
      }
      // Log after the tick so STALL names the branch this tick actually took,
      // not whatever the previous tick happened to be doing.
      if (this.stallDistance != null) this.maybeLogCombatStall(this.stallDistance)
    }
  }

  async runTick() {
    // These landing lifecycles run in every mode and even after combat is
    // disabled, so a mode switch or kit claim cannot strand a mace/pearl state.
    await this.updateChasePearlTransit()
    await this.mace?.update?.()
    if (this.chasePearlTransit?.defensive) {
      // Freeze combat actions, including mending, until the defensive landing
      // is confirmed and the hand can safely return to sword/healing.
      this.stopPathfinder()
      this.clearMovement()
      this.lastSkip = 'defensivePearl'
      return
    }
    // A started descent must finish even if combat is disabled mid-fall; the
    // water is already under the landing and abandoning the steering can miss it.
    if (this.descentState && await this.advanceLedgeDescent(this.target)) {
      this.lastSkip = 'descent'
      return
    }
    if (this.enabled && this.bot.entity && await this.tryCobwebEscapePearl()) return
    await this.inventory.equipTotem()
    await this.inventory.equipBestArmor()
    // Do not re-arrange the hotbar mid-fight. The refill rules evicted tactical
    // items (cobweb, planks, crossbow), so every use needed another inventory
    // move and the next refill evicted it again — constant window-click churn.
    if (!this.target && !this.mendingActive()) await this.inventory.refillHotbar()
    if (!this.enabled || !this.bot.entity) {
      const stoppedTarget = this.target || this.selectTarget()
      if (this.mendRetreatState) {
        await this.advanceArmorMendRetreat(stoppedTarget)
        return
      }
      if (this.bot.entity && await this.startArmorMendRetreatIfNeeded(stoppedTarget, true)) {
        await this.advanceArmorMendRetreat(stoppedTarget)
        return
      }
      await this.inventory.cleanJunk()
      await this.inventory.autoMendArmor({
        safe: this.canSafelyMendArmor(),
        minimumRemainingDurability: this.config.mendRetreat?.resumeRemainingDurability || 200,
        repairGoalDurability: (this.config.mendRetreat?.resumeRemainingDurability || 200) + 20
      })
      return
    }
    if (!this.mendingActive()) await this.reloadCrossbow({ automatic: true })
    if (this.behavior === 'standby' && this.standbyRetaliationUntil > 0 && now() >= this.standbyRetaliationUntil) {
      if (this.forcedTargetMode === 'attack') this.clearForcedTarget('attack')
      this.standbyRetaliationUntil = 0
      this.bot.emit('botInfo', 'Standby retaliation ended')
    }
    const standbyRetaliating = this.behavior === 'standby' && this.standbyRetaliationUntil > now() && this.forcedTargetActive()
    if (this.behavior === 'standby' && !standbyRetaliating) {
      if (this.config.owner?.autoFollowFromStandby && this.ownerEntity()) {
        this.behavior = 'follow'
        this.bot.emit('botInfo', `Owner ${this.ownerName()} found; switching to follow`)
      } else {
        this.target = null
        this.clearMovement()
        // Standby repair owns the inventory/hand while it runs; concurrent junk
        // cleanup would abort or corrupt the XP-bottle throw loop.
        if (this.standbyMendBusy) return
        await this.inventory.cleanJunk()
        await this.inventory.autoMendArmor({ safe: this.canSafelyMendArmor() })
        return
      }
    }
    if (this.behavior === 'follow') {
      this.target = null
      if (!this.followOwnerIfNeeded()) this.clearMovement()
      await this.inventory.cleanJunk()
      await this.inventory.autoMendArmor({ safe: this.canSafelyMendArmor() })
      return
    }
    this.healing.updateRetreatState()

    this.updateTarget(this.selectTarget())
    if (!this.target) {
      if (this.maceComboActive()) {
        this.clearMovement()
        this.lastSkip = 'maceComboNoTarget'
        return
      }
      if (this.mendRetreatState) {
        await this.advanceArmorMendRetreat(null)
        return
      }
      if (this.utility.isInCobweb()) this.clearMovement()
      else this.updateIdleMovement()
      // Idle bots still need to eat: healing used to run only with a target,
      // so a bot that escaped a fight at critical health sat there at 1 HP.
      if (this.healing.shouldHeal(null)) {
        await this.healing.useBestHeal(null, { retreat: false, emergency: false })
        return
      }
      await this.inventory.cleanJunk()
      await this.inventory.autoMendArmor({
        safe: this.canSafelyMendArmor(),
        minimumRemainingDurability: this.config.mendRetreat?.resumeRemainingDurability || 200,
        repairGoalDurability: (this.config.mendRetreat?.resumeRemainingDurability || 200) + 20
      })
      return
    }

    if (this.mendRetreatState) {
      if (await this.advanceArmorMendRetreat(this.target)) return
    }
    if (await this.handleEmergencySurvival(this.target)) return
    if (await this.startArmorMendRetreatIfNeeded(this.target, false)) {
      await this.advanceArmorMendRetreat(this.target)
      return
    }
    // Awaited control paths can drop the target (death, despawn, retreat).
    // Re-check before dereferencing it; a null target used to throw and leave
    // the combat tick hung for seconds.
    if (!this.target || this.target.isValid === false) {
      this.clearMovement()
      this.lastSkip = 'targetLost'
      return
    }
    const distance = entityDistance(this.bot, this.target)
    this.stallDistance = distance
    const maceThreatObserved = this.maceDiveThreat(this.target, distance, { reaction: false })
    const maceThreat = maceThreatObserved && this.maceDiveThreat(this.target, distance)
    if (maceThreat?.pearlRecommended && await this.tryMaceEvasionPearl(this.target, distance, maceThreat)) {
      this.lastSkip = 'maceEvasionPearl'
      return
    }
    // Never answer an incoming smash with a pursuit pearl or a ledge jump,
    // including during the human reaction window before evasive steering starts.
    if (!maceThreatObserved && await this.tryLedgeDescent(this.target, distance)) {
      this.lastSkip = 'descent'
      return
    }
    if (!this.target || !this.bot.entity?.position) return
    const armorEntries = this.inventory.armorStatus?.(1)?.entries || []
    const armorRatio = armorEntries.length
      ? armorEntries.reduce((sum, entry) => sum + clamp01(entry.remaining ??
          (Number.isFinite(entry.remainingDurability) && entry.item?.maxDurability ? entry.remainingDurability / entry.item.maxDurability : 1)), 0) / armorEntries.length
      : null
    const targetId = this.target.id ?? this.target.username ?? 'target'
    const heldName = String(this.target.heldItem?.name || '').toLowerCase()
    const useState = Number(this.target.metadata?.[8]?.value ?? this.target.metadata?.[8])
    const usingItem = this.target.usingHeldItem === true || (Number.isFinite(useState) && (useState & 3) !== 0)
    const drinking = usingItem && (heldName.includes('potion') || heldName.includes('golden_apple'))
    const launching = this.target.onGround === false && Number(this.target.velocity?.y) > 0.08 &&
      (heldName === 'wind_charge' || this.isHoldingMace(this.target))
    const opponentRecovering = this.reactionReady(`opponent-recovery:${targetId}`, drinking)
    const opponentLaunching = this.reactionReady(`opponent-launch:${targetId}`, launching)
    this.playstyle?.update({
      health: this.bot.health ?? 20,
      targetHealth: this.entityHealth(this.target),
      armorRatio,
      opponentRecovering,
      opponentLaunching
    })
    this.tacticalDecision = this.adaptive?.update({
      target: this.target,
      health: this.bot.health ?? 20,
      targetHealth: this.entityHealth(this.target),
      armorRatio,
      distance,
      enemiesNearby: this.multiTarget.status().attackers,
      shieldRaised: this.isShieldRaised(this.target)
    }) || null
    const maceEvasion = Boolean(maceThreat)
    const macePursuitBlocked = Boolean(maceThreatObserved)
    if (maceEvasion) {
      this.stopPathfinder()
      this.driveMovement(distance, 'strafe_combo')
    }
    if (this.attackBusy) {
      this.lastSkip = 'attackBusy'
      const activeDistance = entityDistance(this.bot, this.target)
      if (this.blissGemDue(activeDistance)) this.pendingBlissGem = true
      return
    }
    if (this.emergencyBusy || this.healing.isEating || this.utility.busy || this.blissGemBusy || this.ranged.busy ||
      this.inventory.handUseLockOwner || this.inventory.busy || this.inventory.cleanBusy) {
      this.lastSkip = `locked(${[
        this.emergencyBusy && 'emergency',
        this.healing.isEating && 'eating',
        this.utility.busy && 'utility',
        this.blissGemBusy && 'bliss',
        this.ranged.busy && 'ranged',
        this.inventory.handUseLockOwner && `hand:${this.inventory.handUseLockOwner}`,
        this.inventory.busy && 'inventory',
        this.inventory.cleanBusy && 'clean'
      ].filter(Boolean).join(',')})`
      return
    }

    if (this.maceComboActive()) {
      this.lastSkip = 'maceCombo'
      this.stopPathfinder()
      // Ground contact during Wind Burst is not permission for a sword swing.
      // mace.update() ends the combo only after the landing has settled.
      if (this.bot.entity.onGround === true) {
        this.clearMovement()
        return
      }
      this.bot.setControlState('left', false)
      this.bot.setControlState('right', false)
      await this.mace.steerAerial(this.target, distance)
      if (this.mace.isDescending() && this.isShieldRaised(this.target) &&
        await this.mace.tryShieldBreaker(this.target, distance)) return
      await this.tryAttack(distance, 'mace_smash')
      return
    }

    const mode = maceEvasion ? 'strafe_combo' : this.selectedMode(distance)
    // A ready swing beats a tactical placement. Traps/blocks can wait for the
    // weapon cooldown window; otherwise spawn-protected arenas turned every
    // close-range tick into a placement attempt and swings never happened.
    const preferSwing = !this.tacticalUtilityAllowed(distance, maceEvasion)

    if (this.mode === 'uhc') {
      if (await this.uhc.trySelfExtinguish()) {
        this.lastSkip = 'selfExtinguish'
        await this.inventory.equipBestWeapon()
        return
      }
      if (await this.uhc.tryCounterWater(this.target)) {
        this.lastSkip = 'counterWater'
        await this.inventory.equipBestWeapon()
        return
      }
      if (!preferSwing && await this.uhc.tryTrapCombo(this.target, distance)) {
        this.lastSkip = 'trapCombo'
        await this.inventory.equipBestWeapon()
        return
      }
      if (await this.ranged.maybeBackgroundReload(this.target, distance)) {
        this.lastSkip = 'bgReload'
        return
      }
      if (await this.ranged.tryCombat(this.target, distance)) {
        this.lastSkip = 'ranged'
        return
      }
    }

    if (this.mode === 'smp') {
      if (await this.smp.tryDefensiveShield(this.target, distance)) {
        this.lastSkip = 'smpShield'
        await this.inventory.equipBestWeapon()
        return
      }
      if (!preferSwing && await this.smp.tryTrapAndRanged(this.target, distance)) {
        this.lastSkip = 'smpTrapRanged'
        await this.inventory.equipBestWeapon()
        return
      }
    }

    // Inventory loadout detection also works in mixed mode and while the sword
    // is equipped between combos; explicit mace mode still forces the tactics.
    if (!macePursuitBlocked && (this.mode === 'mace' || this.mace.hasMaceLoadout?.())) {
      if (await this.mace.tryShieldBreaker(this.target, distance)) {
        this.lastSkip = 'maceShieldBreak'
        return
      }
      if (await this.mace.tryCutoffPearl(this.target, distance)) {
        this.lastSkip = 'maceCutoff'
        return
      }
      // A ready floor launch outranks an ordinary sword swing. Its own 5 s
      // cooldown, 1-2 block range and healing/mending gates limit the attempt.
      if (await this.mace.trySelfLaunch(this.target, distance)) {
        this.lastSkip = 'maceLaunch'
        return
      }
    }

    if (await this.tryAirborneWindCharge(this.target, distance)) {
      this.lastSkip = 'windCharge'
      return
    }
    if (await this.tryDebuffArrow(this.target, distance)) {
      this.lastSkip = 'debuffArrow'
      return
    }
    if (await this.cpvp.tryCombat(this.target, !this.attackBusy && !this.emergencyBusy &&
      !this.healing.isEating && !this.utility.busy && !this.blissGemBusy &&
      !this.crossbowBusy && !this.inventory.busy && !this.inventory.cleanBusy &&
      !this.inventory.handUseLockOwner)) {
      this.lastSkip = 'cpvp'
      return
    }
    await this.humanize.lookAt(this.predictedEye(this.target), true, { target: this.target, action: 'track' })
    if (this.avoidCobwebAhead()) {
      this.lastSkip = 'cobwebAhead'
      return
    }

    if (await this.handleHazards(this.target)) {
      this.lastSkip = 'hazard'
      return
    }

    if (this.healing.isRetreating) {
      this.lastSkip = 'retreat'
      await this.handleRetreatHealing(this.target)
      return
    }

    if (!macePursuitBlocked && await this.tryChasePearl(this.target, distance)) {
      this.lastSkip = 'pearl'
      return
    }

    if (await this.healing.tryUseBuffPotions(this.target)) {
      this.lastSkip = 'buffs'
      await this.inventory.equipBestWeapon()
      return
    }

    if (await this.healing.tryPreFightGapple(this.target)) {
      this.lastSkip = 'preFightGap'
      await this.inventory.equipBestWeapon()
      return
    }

    // Keep healing first, then give the timed boost priority over the ordinary
    // swing and utility actions so it can still fire during an active fight.
    if (await this.tryUseBlissGem(distance)) {
      this.lastSkip = 'bliss'
      return
    }

    if (this.healing.shouldHeal(this.target)) {
      this.lastSkip = 'heal'
      await this.healing.useBestHeal(this.target, { retreat: false, emergency: false })
      await this.inventory.equipBestWeapon()
      return
    }

    if (await this.raiseShieldIfNeeded(distance)) {
      this.lastSkip = 'shield'
      await this.inventory.equipBestWeapon()
      return
    }

    // Direct UHC placements use the cobweb/lava weights; webCombo/lavaCombo
    // are independent rolls in UhcController.tryTrapCombo.
    if (!preferSwing && (this.mode !== 'uhc' || this.uhc.priorityAllowed('cobweb')) &&
      await this.utility.tryCobweb(this.target)) {
      this.lastSkip = 'cobweb'
      await this.inventory.equipBestWeapon()
      return
    }

    if (!preferSwing && (this.mode !== 'uhc' || this.uhc.priorityAllowed('lava')) &&
      await this.utility.tryLava(this.target)) {
      this.lastSkip = 'lava'
      await this.inventory.equipBestWeapon()
      return
    }

    const placedTacticalBlock = !preferSwing && (this.bot.health <= 14
      ? await this.utility.tryBlock(this.target, true)
      : await this.utility.tryBlock(this.target, false))
    if (placedTacticalBlock) {
      this.lastSkip = 'block'
      await this.inventory.equipBestWeapon()
      return
    }

    // Melee does not require line of sight, so an obstacle must not cancel a
    // swing we can already land. Only recover when still outside sword reach.
    const obstacleAhead = this.utility.solidBlockAhead()
    if (distance > (this.config.attackRange || 3) &&
      await this.recoverFromObstacle(this.target, distance, obstacleAhead, maceEvasion)) {
      this.lastSkip = 'obstacle'
      return
    }

    if (distance > (this.config.pathfindDistance || 7) && !maceEvasion) {
      this.lastSkip = 'pathfind'
      this.pathToTarget()
      return
    }

    this.stopPathfinder()
    this.driveMovement(distance, mode)
    this.lastSkip = 'swing'
    await this.tryAttack(distance, mode)
  }

  pressureActive(distance) {
    // Two kits circling at 3-4 blocks produced a minute with zero swings.
    // After a dry spell, commit: stop crit-jumping and close straight in so
    // ordinary hits actually land instead of endless range dancing.
    return distance <= 5 && now() - (this.lastSwingAt || 0) >= (this.config.pressure?.afterNoSwingMs ?? 2500)
  }

  tacticalUtilityAllowed(distance, maceEvasion = false) {
    if (maceEvasion) return true
    if (distance > (this.config.attackRange || 3)) return true
    return now() - this.lastAttackAt < this.attackCooldownMs()
  }

  maybeLogCombatStall(distance) {
    const nowMs = now()
    if (distance > 3.4 || nowMs - this.lastAttackAt < 2500) return
    if (nowMs - (this.lastStallLogAt || 0) < 2000) return
    this.lastStallLogAt = nowMs
    this.bot.emit('botInfo',
      `STALL d=${distance.toFixed(1)} last=${this.lastSkip || 'none'} ` +
      `age=${Math.round((nowMs - (this.lastSwingAt || 0)) / 100) / 10}s ` +
      `press=${this.pressureActive(distance)} ` +
      `hp=${Math.round(this.bot.health)} ` +
      `atkBusy=${this.attackBusy} hand=${this.inventory.handUseLockOwner} ` +
      `inv=${this.inventory.busy}/${this.inventory.cleanBusy} util=${this.utility.busy} ` +
      `eat=${this.healing.isEating} retreat=${this.healing.isRetreating} shield=${this.shieldBusy} ` +
      `ranged=${this.ranged.busy} cpvp=${this.cpvp.busy} mode=${this.mode}`)
  }

  itemComponents(item) {
    if (Array.isArray(item?.components)) return item.components
    if (item?.componentMap instanceof Map) return [...item.componentMap.values()]
    return []
  }

  async tryAirborneWindCharge(target, distance) {
    const cfg = this.config.airborneWindCharge || {}
    // A detected mace loadout owns wind charges just like explicit mace mode.
    // In particular, no second charge can interrupt a Wind Burst combo.
    if (this.mode === 'mace' || this.mace.hasMaceLoadout?.() || this.maceComboActive()) return false
    if (cfg.enabled === false || !target?.position || target.type !== 'player' ||
      this.attackBusy || this.emergencyBusy || this.crossbowBusy || this.blissGemBusy ||
      this.healing.isEating || this.utility.busy || this.inventory.busy ||
      this.inventory.cleanBusy || this.inventory.handUseLockOwner) return false

    const targetVelocityY = Number(target.velocity?.y)
    const airborne = target.onGround === false ||
      (Number.isFinite(targetVelocityY) && Math.abs(targetVelocityY) > (cfg.minVerticalVelocity || 0.08))
    if (!airborne || distance < (cfg.minDistance || 4) || distance > (cfg.maxDistance || 18)) return false
    if (now() - this.lastAirWindChargeAt < (cfg.cooldownMs || 2500)) return false

    const charge = this.inventory.findItemByNames(['wind_charge'])
    if (!charge || !this.inventory.reserveHandUse('airborne-wind-charge')) return false

    let activated = false
    try {
      await this.inventory.waitForHandIdle()
      if (!await this.inventory.equipHand(charge, 'airborne-wind-charge')) return false
      await this.humanize.lookAt(this.predictedEye(target, cfg.aimLeadSeconds ?? 0.18), true, {
        target,
        action: 'airborne-wind-charge'
      })
      this.bot.activateItem()
      activated = true
      await sleep(cfg.useDelayMs || 60)
      this.bot.deactivateItem()
      activated = false
      this.lastAirWindChargeAt = now()
      this.bot.emit('botInfo', `Threw a wind charge at airborne ${target.username || target.name || 'target'}`)
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Could not throw wind charge: ${error.message}`)
      return false
    } finally {
      if (activated) this.bot.deactivateItem()
      try {
        await this.inventory.equipBestWeapon('airborne-wind-charge')
      } catch (error) {
        this.bot.emit('botWarning', `Could not restore weapon after wind charge: ${error.message}`)
      } finally {
        this.inventory.releaseHandUse('airborne-wind-charge')
      }
    }
  }

  maceComboActive() {
    return Boolean(this.mace?.isComboActive?.())
  }

  mendingActive() {
    return Boolean(this.mendRetreatState || this.standbyMendBusy || this.inventory.isMending)
  }

  reactionReady(key, active = true, options = {}) {
    return this.humanize?.reactionReady?.(key, active, options) ?? active
  }

  consumeReaction(key) {
    this.humanize?.consumeReaction?.(key)
  }

  hotbarItemByName(name) {
    return this.inventory.items().find(item => item.name === name && item.slot >= 36 && item.slot <= 44) || null
  }

  async tryStunSlam(distance) {
    const cfg = this.config.stunSlam || {}
    if (cfg.enabled === false || !this.maceComboActive()) return false
    // Use the same lifecycle as every other aerial shield break. The old path
    // restored bestWeapon immediately after axe -> mace, cutting off Wind Burst.
    return this.mace.tryShieldBreaker(this.target, distance)
  }

  itemComponentData(item, name) {
    return this.itemComponents(item).find(component => component?.type === name)?.data ?? null
  }

  potionEffectNames(item) {
    const contents = this.itemComponentData(item, 'potion_contents')
    const names = []
    const potionId = contents?.potionId
    if (Number.isInteger(potionId)) names.push(this.potionRegistryById.get(potionId) || '')

    for (const effect of contents?.customEffects || []) {
      const effectId = effect?.id ?? effect?.effectId
      const effectName = this.bot.registry?.effects?.[effectId]?.name || ''
      names.push(String(effectName).toLowerCase())
    }
    const text = this.inventory.itemFullText(item)
    names.push(text)
    return names.map(name => String(name).toLowerCase().replace(/^minecraft:/, ''))
  }

  isSlowFallingArrow(item) {
    const itemName = String(item?.name || '').toLowerCase().replace(/^minecraft:/, '')
    if (!['arrow', 'tipped_arrow'].includes(itemName)) return false
    return this.potionEffectNames(item)
      .some(name => name.includes('slow_falling') || name.includes('slow falling') || name.includes('slowfalling'))
  }

  crossbowQuickChargeLevel(item) {
    const enchantments = item?.enchants || []
    const quickCharge = enchantments.find(enchant =>
      String(enchant?.name || '').toLowerCase().replace(/^minecraft:/, '') === 'quick_charge'
    )
    if (quickCharge) return Number(quickCharge.level || quickCharge.lvl) || 0

    const text = this.inventory.itemFullText(item)
    const match = text.match(/quick_charge.{0,120}?(?:lvl|level).{0,24}?(\d+)/)
    return match ? Number(match[1]) : 0
  }

  crossbowProjectiles(item) {
    const data = this.itemComponentData(item, 'charged_projectiles')
    if (Array.isArray(data)) return data
    if (Array.isArray(data?.projectiles)) return data.projectiles

    const legacy = item?.nbt?.value || item?.nbt || {}
    const charged = legacy.Charged?.value ?? legacy.Charged
    if (charged === true || charged === 1) return [{ legacy: true }]
    const legacyProjectiles = legacy.ChargedProjectiles?.value?.value || legacy.ChargedProjectiles?.value
    return Array.isArray(legacyProjectiles) ? legacyProjectiles : []
  }

  crossbowIsLoaded(item) {
    return this.crossbowProjectiles(item).length > 0 ||
      (this.crossbowLoadedByUs && item?.name === 'crossbow')
  }

  loadedCrossbowHasSlowFalling(item, expectedArrow) {
    const expectedContents = this.itemComponentData(expectedArrow, 'potion_contents')
    for (const projectile of this.crossbowProjectiles(item)) {
      const contents = this.itemComponentData(projectile, 'potion_contents')
      if (contents && expectedContents && JSON.stringify(contents) === JSON.stringify(expectedContents)) return true
      const effects = this.potionEffectNames(projectile)
      if (effects.some(name => name.includes('slow_falling') || name.includes('slow falling'))) return true
    }
    return false
  }

  bestCrossbow() {
    return this.inventory.items()
      .filter(item => item.name === 'crossbow')
      .sort((a, b) => {
        const score = item => {
          const text = this.inventory.itemFullText(item)
          return (text.includes('multishot') ? 100 : 0) + this.crossbowQuickChargeLevel(item) * 10
        }
        return score(b) - score(a)
      })[0] || null
  }

  async chargeCrossbow() {
    const level = this.crossbowQuickChargeLevel(this.bot.heldItem)
    const chargeMs = Math.max(250, 1250 - level * 250)
    this.bot.activateItem()
    await sleep(chargeMs)
    this.bot.deactivateItem()
    this.crossbowLoadedByUs = true
    await sleep(200)
  }

  async reloadCrossbow(options = {}) {
    const cfg = this.config.slowFallingCrossbow || {}
    if (options.automatic) {
      if (cfg.enabled === false || cfg.autoReload === false) return false
      if (now() - this.lastAutoCrossbowCheckAt < (cfg.autoReloadMs || 2000)) return false
      this.lastAutoCrossbowCheckAt = now()
    }
    const crossbow = this.bestCrossbow()
    if (!crossbow) {
      const currentTime = now()
      if (!options.automatic && currentTime - this.lastCrossbowWarningAt >= 1000) {
        this.lastCrossbowWarningAt = currentTime
        this.bot.emit('botWarning', 'Cannot reload crossbow: no crossbow is in inventory')
      }
      return options.manual ? 'missing-crossbow' : false
    }

    if (this.crossbowIsLoaded(crossbow)) {
      const arrow = this.inventory.items().find(item => this.isSlowFallingArrow(item)) || null
      return this.crossbowLoadedByUs || this.loadedCrossbowHasSlowFalling(crossbow, arrow)
        ? 'loaded'
        : 'loaded-with-other-arrow'
    }

    const arrow = this.inventory.items().find(item => this.isSlowFallingArrow(item))
    if (!arrow) {
      const currentTime = now()
      if (!options.automatic && currentTime - this.lastCrossbowWarningAt >= 1000) {
        this.lastCrossbowWarningAt = currentTime
        this.bot.emit('botWarning', 'Cannot reload crossbow: no Slow Falling arrow is in inventory')
      }
      return options.manual ? 'missing-arrow' : false
    }

    if (options.manual) {
      // Give an in-progress attack a chance to finish, then hold off new attacks
      // while the explicit reload command owns the hand.
      this.manualReloadRequested = true
      const deadline = now() + 4000
      while (this.attackBusy && now() < deadline) await sleep(40)
      if (this.attackBusy) {
        this.manualReloadRequested = false
        return 'busy'
      }
    }

    if (this.crossbowBusy || this.emergencyBusy || this.healing.isEating || this.utility.busy ||
      this.inventory.busy || this.inventory.cleanBusy || this.inventory.handUseLockOwner) {
      if (options.manual) this.manualReloadRequested = false
      return options.manual ? 'busy' : false
    }
    if (!this.inventory.reserveHandUse('slow-falling-crossbow')) {
      if (options.manual) this.manualReloadRequested = false
      return options.manual ? 'busy' : false
    }

    this.crossbowBusy = true
    this.emergencyBusy = true
    this.lastCrossbowAttemptAt = now()
    let activated = false
    try {
      await this.inventory.waitForHandIdle()
      if (!await this.inventory.equipHand(crossbow, 'slow-falling-crossbow')) return false
      this.stopPathfinder()
      this.clearMovement()
      const level = this.crossbowQuickChargeLevel(this.bot.heldItem)
      this.bot.activateItem()
      activated = true
      await sleep(Math.max(250, 1250 - level * 250))
      this.bot.deactivateItem()
      activated = false
      this.crossbowLoadedByUs = true
      await sleep(200)
      this.bot.emit('botInfo', 'Crossbow loaded with a Slow Falling arrow')
      return 'reloaded'
    } catch (error) {
      this.bot.emit('botWarning', `Crossbow reload failed: ${error.message}`)
      return false
    } finally {
      try {
        if (activated) this.bot.deactivateItem()
        await this.inventory.equipBestWeapon('slow-falling-crossbow')
      } catch (error) {
        this.bot.emit('botWarning', `Could not restore weapon after crossbow reload: ${error.message}`)
      } finally {
        this.inventory.releaseHandUse('slow-falling-crossbow')
        this.crossbowBusy = false
        this.emergencyBusy = false
        this.manualReloadRequested = false
      }
    }
  }

  firstAmmoSlot() {
    // Vanilla ammo order: offhand, hotbar 0-8, then main inventory 9-35.
    const order = [45]
    for (let slot = 36; slot <= 44; slot++) order.push(slot)
    for (let slot = 9; slot <= 35; slot++) order.push(slot)
    for (const slot of order) {
      const item = this.bot.inventory?.slots?.[slot]
      if (item && (item.name === 'arrow' || item.name === 'tipped_arrow' || item.name.endsWith('_arrow'))) return slot
    }
    return null
  }

  async withAmmoPriority(arrow, work) {
    const firstSlot = this.firstAmmoSlot()
    if (firstSlot == null || firstSlot === arrow.slot) return work()
    // Swap the debuff stack into the first ammo slot so the bow/crossbow
    // actually consumes the Slow Falling arrow instead of an ordinary arrow.
    const swapped = await this.inventory.swapSlots(arrow.slot, firstSlot)
    if (!swapped) return false
    try {
      return await work()
    } finally {
      await this.inventory.swapSlots(arrow.slot, firstSlot)
    }
  }

  debuffAimPoint(target) {
    const cfg = this.config.debuffArrows || {}
    const distance = entityDistance(this.bot, target)
    const speed = cfg.arrowSpeed ?? 55
    const flightSeconds = distance / speed
    const velocity = this.predictedVelocity(target)
    const ticks = flightSeconds * 20
    const drop = 0.5 * (cfg.gravity ?? 0.05) * ticks * ticks
    return target.position.offset(
      velocity.x * flightSeconds,
      1.45 + velocity.y * flightSeconds + drop,
      velocity.z * flightSeconds
    )
  }

  async fireDebuffBow(target, bow, arrow, distance) {
    const cfg = this.config.debuffArrows || {}
    if (!this.inventory.reserveHandUse('debuff-arrow')) return false
    let activated = false
    try {
      return await this.withAmmoPriority(arrow, async () => {
        await this.inventory.waitForHandIdle()
        if (!await this.inventory.equipHand(bow, 'debuff-arrow')) return false
        this.stopPathfinder()
        this.clearMovement()
        this.bot.activateItem()
        activated = true
        const until = now() + (cfg.drawMs ?? 750)
        while (now() < until) {
          if (!target?.isValid || entityDistance(this.bot, target) < (cfg.minDistance ?? 6) - 1) return false
          await this.humanize.lookAt(this.debuffAimPoint(target), true, { target, action: 'debuff-bow' })
          await sleep(60)
        }
        this.bot.deactivateItem()
        activated = false
        this.lastDebuffArrowAt = now()
        this.bot.emit('botInfo', `Fired a Slow Falling arrow at ${usernameOf(target)}`)
        return true
      })
    } catch (error) {
      this.bot.emit('botWarning', `Slow Falling bow shot failed: ${error.message}`)
      return false
    } finally {
      if (activated) this.bot.deactivateItem()
      try {
        await this.inventory.equipBestWeapon('debuff-arrow')
      } finally {
        this.inventory.releaseHandUse('debuff-arrow')
      }
    }
  }

  async tryDebuffArrow(target, distance) {
    const cfg = this.config.debuffArrows || {}
    if (cfg.enabled === false || !target?.position || target.type !== 'player') return false
    if (this.attackBusy || this.emergencyBusy || this.crossbowBusy || this.healing.isEating ||
      this.utility.busy || this.inventory.busy || this.inventory.cleanBusy || this.inventory.handUseLockOwner) return false
    if (distance < (cfg.minDistance ?? 6) || distance > (cfg.maxDistance ?? 40)) return false
    if (now() - (this.lastDebuffArrowAt || 0) < (cfg.cooldownMs ?? 9000)) return false
    if (now() - (this.lastDebuffAttemptAt || 0) < (cfg.retryCooldownMs ?? 2000)) return false
    // Slow Falling is a debuff: no reason to re-apply it while it is active.
    if (this.hasEntityEffect(target, ['slow_falling'], [28])) return false
    if (this.bot.canSee && !this.bot.canSee(target)) return false
    const reactionKey = `debuff-opening:${target.id ?? target.username ?? 'target'}`
    if (!this.reactionReady(reactionKey, true)) return false
    const arrow = this.inventory.items().find(item => this.isSlowFallingArrow(item))
    if (!arrow) return false

    this.lastDebuffAttemptAt = now()
    let used = false
    if (this.bestCrossbow()) {
      used = await this.trySlowFallingArrow(target, distance)
    }
    if (!used) {
      const bow = this.inventory.findItemByNames(['bow'])
      if (bow) used = await this.fireDebuffBow(target, bow, arrow, distance)
    }
    if (used) {
      this.consumeReaction(reactionKey)
      this.lastDebuffArrowAt = now()
    }
    return used
  }

  async trySlowFallingArrow(target, distance) {
    const cfg = this.config.slowFallingCrossbow || {}
    if (cfg.enabled === false || !target?.position || this.crossbowBusy || this.emergencyBusy ||
      this.healing.isEating || this.utility.busy || this.blissGemBusy || this.attackBusy ||
      this.inventory.busy || this.inventory.cleanBusy || this.inventory.handUseLockOwner) return false
    if (distance < (cfg.minDistance || 6) || distance > (cfg.maxDistance || 64)) return false
    if (this.hasEntityEffect(target, ['slow_falling'], [28])) return false

    const currentTime = now()
    if (currentTime - this.lastSlowFallingArrowAt < (cfg.cooldownMs || 31000)) return false
    if (currentTime - this.lastCrossbowAttemptAt < (cfg.retryCooldownMs || 1500)) return false

    const arrow = this.inventory.items().find(item => this.isSlowFallingArrow(item))
    const crossbow = this.bestCrossbow()
    if (!arrow || !crossbow) {
      if (currentTime - this.lastCrossbowWarningAt >= 60000) {
        this.lastCrossbowWarningAt = currentTime
        this.bot.emit('botWarning', !arrow
          ? 'Slow Falling crossbow shot is due, but no Arrow of Slow Falling was found in inventory'
          : 'Slow Falling crossbow shot is due, but no crossbow was found in inventory')
      }
      return false
    }

    if (!this.inventory.reserveHandUse('slow-falling-crossbow')) return false
    this.lastCrossbowAttemptAt = currentTime
    this.crossbowBusy = true
    this.emergencyBusy = true
    let activated = false
    try {
      this.stopPathfinder()
      this.clearMovement()
      await this.inventory.waitForHandIdle()
      if (!await this.inventory.equipHand(crossbow, 'slow-falling-crossbow')) return false

      let heldCrossbow = this.bot.heldItem
      let chargedByThisAction = false
      if (!this.crossbowIsLoaded(heldCrossbow)) {
        // Force the debuff arrow to the front of the ammo order while charging;
        // otherwise a normal arrow stack silently becomes the projectile.
        await this.withAmmoPriority(arrow, () => this.chargeCrossbow())
        chargedByThisAction = true
        heldCrossbow = this.bot.heldItem
      }

      if (!this.crossbowIsLoaded(heldCrossbow) && !chargedByThisAction) {
        this.bot.emit('botWarning', 'Crossbow is not loaded; will retry shortly')
        return false
      }

      const loadedSlowFalling = this.loadedCrossbowHasSlowFalling(heldCrossbow, arrow) ||
        this.crossbowLoadedByUs || chargedByThisAction
      await this.humanize.lookAt(this.debuffAimPoint(target), true, { target, action: 'slow-falling-crossbow' })
      await sleep(cfg.aimSettleMs || 100)
      this.bot.activateItem()
      activated = true
      this.bot.deactivateItem()
      activated = false
      this.crossbowLoadedByUs = false

      if (!loadedSlowFalling) {
        this.bot.emit('botWarning', 'Crossbow was loaded with a different arrow; fired it and will load another projectile')
        await sleep(150)
        if (this.bot.heldItem?.name === 'crossbow' && !this.crossbowIsLoaded(this.bot.heldItem)) {
          await this.chargeCrossbow()
        }
        return true
      }

      this.lastSlowFallingArrowAt = now()
      this.bot.emit('botInfo', `Fired a Slow Falling arrow at ${usernameOf(target)}; next shot is available in 31s`)
      await sleep(150)
      if (this.bot.heldItem?.name === 'crossbow' && !this.crossbowIsLoaded(this.bot.heldItem)) {
        await this.chargeCrossbow()
      }
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Slow Falling crossbow action failed: ${error.message}`)
      return false
    } finally {
      try {
        if (activated) this.bot.deactivateItem()
        await this.inventory.equipBestWeapon('slow-falling-crossbow')
      } catch (error) {
        this.bot.emit('botWarning', `Could not restore weapon after crossbow use: ${error.message}`)
      } finally {
        this.inventory.releaseHandUse('slow-falling-crossbow')
        this.crossbowBusy = false
        this.emergencyBusy = false
      }
    }
  }

  updateCobwebState() {
    const inWeb = this.utility.isInCobweb()
    if (!inWeb) {
      this.cobwebSince = 0
      this.cobwebBlockedSince = 0
      return false
    }
    if (!this.cobwebSince) this.cobwebSince = now()
    return true
  }

  async tryCobwebEscapePearl() {
    const cfg = this.config.cobwebEscapePearl || {}
    const inWeb = cfg.enabled !== false && this.updateCobwebState()
    if (!inWeb) {
      this.cobwebEscapeBusy = false
      return false
    }

    const currentTime = now()
    // Immediate escape by default; any nonzero delay is an explicit choice.
    if (currentTime - this.cobwebSince < (cfg.stuckMs ?? 0)) return false

    this.stopPathfinder()
    this.clearMovement()
    if (this.cobwebEscapeBusy) return true

    const blocked = this.emergencyBusy || this.healing.isEating || this.utility.busy ||
      this.inventory.handUseLockOwner || this.inventory.busy
    if (blocked) {
      if (!this.cobwebBlockedSince) this.cobwebBlockedSince = currentTime
      if (currentTime - this.cobwebBlockedSince < (cfg.blockedEscapeMs ?? 1000)) return true
      // A stale hand action must not become a permanent cobweb prison. Abort
      // eating and release the flag; the underlying packet operation may still
      // finish, but survival and the next hand action are serialized again.
      this.bot.emit('botWarning', 'Cobweb escape was blocked; releasing the stale hand action')
      this.healing.abortEating?.()
      if (this.inventory.handUseLockOwner) this.inventory.releaseHandUse(this.inventory.handUseLockOwner)
    }
    this.cobwebBlockedSince = 0
    if (currentTime - this.lastCobwebPearlAttemptAt < (cfg.attemptCooldownMs ?? 1000)) return true

    this.lastCobwebPearlAttemptAt = currentTime
    this.cobwebEscapeBusy = true
    try {
      const escaped = await this.tryEscapePearl(this.target, { force: true, reason: 'cobweb' })
      if (escaped) {
        this.cobwebSince = 0
        this.lastCobwebEscapeAt = currentTime
        this.lastChasePearlAt = now()
      } else if (!this.utility.busy && !this.inventory.busy) {
        await this.utility.tryWaterBucket('cobweb-pearl-fallback')
        // Water may be unavailable or clear only one of the feet/head webs.
        // Never remain motionless in a self-web after pearl and water fail.
        if (this.utility.isInCobweb() && !this.utility.busy) {
          await this.utility.tryClearCobweb()
        }
      }
      return true
    } finally {
      this.cobwebEscapeBusy = false
    }
  }

  avoidCobwebAhead() {
    const cfg = this.config.cobwebAvoidance || {}
    if (cfg.enabled === false || this.utility.isInCobweb()) return false
    const at = now()
    const detectedSide = this.utility.cobwebAheadDirection(cfg.lookAhead ?? 1.6, this.strafeSide)
    if (detectedSide) {
      this.webAvoidSide = detectedSide
      this.webAvoidUntil = at + (cfg.sidestepMs || 550)
      if (!this.webAvoidActive) {
        this.webAvoidActive = true
        this.bot.emit('botInfo', 'Cobweb ahead; sidestepping to avoid it')
      }
    } else if (at >= this.webAvoidUntil) {
      if (this.webAvoidActive) this.bot.emit('botInfo', 'Cobweb path clear; resuming movement')
      this.webAvoidActive = false
      return false
    }

    this.stopPathfinder()
    this.bot.setControlState('forward', false)
    this.bot.setControlState('back', this.webAvoidSide === 'back')
    this.bot.setControlState('sprint', false)
    this.bot.setControlState('jump', false)
    this.bot.setControlState('left', this.webAvoidSide === 'left')
    this.bot.setControlState('right', this.webAvoidSide === 'right')
    return true
  }

  updateIdleMovement() {
    const cfg = this.config.idleWander || {}
    if (cfg.enabled === false || this.behavior !== 'guard' || !this.enabled) {
      this.clearMovement()
      return false
    }
    if (this.avoidCobwebAhead()) return true

    const at = now()
    if (this.idleWanderDirection && at < this.idleWanderUntil) {
      this.bot.setControlState('sprint', false)
      if (this.idleWanderDirection === 'forward' && this.utility.solidBlockAhead()) {
        if (this.bot.entity?.onGround && at - this.lastObstacleJumpAt >= 300) {
          this.lastObstacleJumpAt = at
          this.bot.setControlState('jump', true)
          setTimeout(() => this.bot.setControlState('jump', false), 180)
        }
      }
      for (const state of ['forward', 'back', 'left', 'right']) {
        this.bot.setControlState(state, state === this.idleWanderDirection)
      }
      return true
    }
    if (this.idleWanderDirection) {
      this.idleWanderDirection = null
      this.clearMovement()
    }
    if (at < this.idleWanderNextAt) return false

    const choices = ['forward', 'left', 'right', 'back']
    if (this.utility.solidBlockAhead()) choices.splice(choices.indexOf('forward'), 1)
    this.idleWanderDirection = choices[Math.floor(Math.random() * choices.length)] || 'left'
    const walkMin = cfg.walkMinMs || 350
    const walkMax = cfg.walkMaxMs || 900
    const pauseMin = cfg.pauseMinMs || 500
    const pauseMax = cfg.pauseMaxMs || 1400
    const duration = walkMin + Math.random() * Math.max(0, walkMax - walkMin)
    this.idleWanderUntil = at + duration
    this.idleWanderNextAt = this.idleWanderUntil + pauseMin + Math.random() * Math.max(0, pauseMax - pauseMin)
    this.bot.setControlState('sprint', false)
    for (const state of ['forward', 'back', 'left', 'right', 'jump']) {
      this.bot.setControlState(state, state === this.idleWanderDirection)
    }
    return true
  }

  async handleEmergencySurvival(target) {
    if (this.emergencyBusy) return false

    // Lava/fire outranks healing. The critical-health gapple loop used to keep
    // the bot eating inside lava until it died before hazards were checked.
    if (this.utility.isInLava() || (this.bot.entity.fire || 0) > 0) {
      if (this.healing.isEating) this.healing.abortEating()
      if (await this.handleHazards(target)) return true
    }
    if (this.healing.isEating) return false

    const safety = this.config.backupSafety || {}
    const criticalHealth = safety.criticalHealth ?? 5
    if ((this.bot.health ?? 20) <= criticalHealth) {
      const attackerName = this.recentAttackerName(safety.attackerMemoryMs || 6000)
      if (attackerName) {
        const alreadyCounteringAttacker = this.forcedTargetMode === 'kill' &&
          String(this.forcedTargetName || '').toLowerCase() === attackerName.toLowerCase() &&
          this.regroupAfterForcedTarget
        if (!alreadyCounteringAttacker) this.setGroupKillTargets([attackerName])
        if (now() - this.lastBackupCallAt >= (safety.backupCooldownMs || 12000)) {
          this.lastBackupCallAt = now()
          this.bot.emit('backupRequested', { target: attackerName, reason: 'low-health' })
        }

        const criticalPotion = this.healing.criticalPotionReady()
        const gap = this.healing.gapItem()
        const postGapMs = safety.postGapFightMs || 5000
        const gapReady = now() - this.lastCriticalGapAt >= postGapMs &&
          now() - this.lastCriticalGapAttemptAt >= (safety.criticalGapRetryMs || 1000)
        if ((criticalPotion || gap) && gapReady) {
          this.lastCriticalGapAttemptAt = now()
          this.emergencyBusy = true
          try {
            this.stopPathfinder()
            const attacker = this.playerEntityByName(attackerName)
            const healed = criticalPotion
              ? await this.healing.useBestHeal(attacker || target, { emergency: true, retreat: true })
              : await this.healing.eatGapple(attacker || target, { emergency: true, retreat: true })
            if (healed) {
              this.lastCriticalGapAt = now()
              await this.inventory.refillHotbar(true)
              return true
            }
          } finally {
            this.emergencyBusy = false
          }
        }
      }
    }

    if (await this.tryEmergencyArmorMend(target)) return true
    const justGappedAtCriticalHealth = now() - this.lastCriticalGapAt < (safety.postGapFightMs || 5000)
    if (!justGappedAtCriticalHealth && await this.tryEscapePearl(target)) return true

    const selfTrapHealth = this.utility.config.selfTrap?.health || 2
    const selfTrapEscapeDelay = this.utility.config.selfTrap?.escapeDelayMs || 1800
    const inCobweb = this.utility.isInCobweb()
    const recentlySelfTrapped = now() - this.utility.lastSelfTrapAt < selfTrapEscapeDelay

    if (this.bot.health <= selfTrapHealth) {
      this.emergencyBusy = true
      try {
        this.stopPathfinder()
        this.clearMovement()
        await this.utility.trySelfTrap()
        if (this.healing.shouldEmergencyHeal(target)) {
          await this.healing.useBestHeal(target, { emergency: true, retreat: true })
          await this.inventory.refillHotbar(true)
        }
        if (this.utility.isInCobweb() && now() - this.utility.lastSelfTrapAt >= selfTrapEscapeDelay) {
          await this.utility.tryWaterBucket('post-cst')
        }
        await this.inventory.equipBestWeapon()
        return true
      } finally {
        this.emergencyBusy = false
      }
    }

    if (this.healing.shouldEmergencyHeal(target)) {
      this.emergencyBusy = true
      try {
        this.stopPathfinder()
        this.bot.setControlState('forward', false)
        this.bot.setControlState('back', true)
        await this.healing.useBestHeal(target, { emergency: true, retreat: true })
        await this.inventory.refillHotbar(true)
        await this.inventory.equipBestWeapon()
        return true
      } finally {
        this.bot.setControlState('back', false)
        this.emergencyBusy = false
      }
    }

    if (inCobweb && !recentlySelfTrapped) {
      this.clearMovement()
      return true
    }

    if ((this.bot.entity.fire || 0) > 0) {
      await this.utility.tryWaterBucket('fire')
      await this.inventory.equipBestWeapon()
      return true
    }

    return false
  }

  recentAttackerName(maxAgeMs = 6000) {
    if (!this.lastAttackerName || now() - this.lastAttackerAt > maxAgeMs || this.isFriendlyName(this.lastAttackerName)) return null
    return this.lastAttackerName
  }

  async tryEmergencyArmorMend(target) {
    const cfg = this.inventory.config.autoMend || {}
    const retreatCfg = this.config.mendRetreat || {}
    const wornMending = this.wornMendingDurability()
    if (retreatCfg.enabled !== false && wornMending.some(entry =>
      entry.remainingDurability <= (Number(retreatCfg.startRemainingDurability) || 100))) {
      if ((this.bot.health ?? 20) <= (this.config.escapePearl?.healthThreshold || 8)) return false
      return this.startArmorMendRetreatIfNeeded(target, false)
    }
    const status = this.inventory.armorStatus(cfg.emergencyDurabilityThreshold || 0.1)
    if (!status.critical.length) return false
    if (now() - this.lastArmorEmergencyAt < (cfg.emergencyCooldownMs || 10000)) return false

    this.lastArmorEmergencyAt = now()
    this.emergencyBusy = true
    this.stopPathfinder()
    this.clearMovement()
    try {
      // A nearly broken piece is a survival emergency: create distance first,
      // then throw XP bottles down at the bot's feet while Mending is equipped.
      await this.inventory.replaceCriticalArmorWithoutMending(cfg.emergencyDurabilityThreshold || 0.1)
      const escaped = await this.tryEscapePearl(target, { force: true, preserveBusy: true })
      if (escaped) this.lastChasePearlAt = now()
      const repaired = await this.inventory.autoMendArmor({ force: true })
      if (!escaped && !repaired) {
        this.bot.emit('botWarning', 'Armor is near breaking; no pearl or usable Mending repair was available')
      }
      return true
    } finally {
      this.emergencyBusy = false
    }
  }

  defensivePearlBlocked() {
    // Ordinary combat jumps may still evade. Only our own Mace/Wind Burst
    // state makes a defensive pearl unsafe or hands control to the combo.
    return !this.bot.entity || this.maceComboActive() || this.bot.heldItem?.name === 'mace'
  }

  async tryEscapePearl(target, options = {}) {
    const cfg = this.config.escapePearl || {}
    const defensive = options.reason === 'mace-dive'
    // This guard is shared by low-health, cobweb, armor and SMP escape paths.
    // Survival utilities may continue, but none may pearl through a mace state
    // or steal the hand from an active mending/fight-to-the-end lock.
    const aerialBlocked = defensive ? this.defensivePearlBlocked() : this.pearlAerialMaceBlocked()
    if (aerialBlocked || (defensive && this.mendingActive())) return false
    if (cfg.enabled === false || (!target?.position && !options.force)) return false
    if (!options.force && (this.bot.health ?? 20) > (cfg.healthThreshold || 8)) return false
    if (!options.force && entityDistance(this.bot, target) > (cfg.targetDistance || 7)) return false
    const pearlCooldown = options.cooldownMs ?? (cfg.cooldownMs || 20000)
    if (options.reason !== 'cobweb' && now() - this.lastEscapePearlAt < pearlCooldown) return false

    const pearl = this.inventory.findItemByNames(cfg.itemNames || ['ender_pearl'])
    if (!pearl || !this.inventory.reserveHandUse('escape-pearl')) return false

    this.emergencyBusy = true
    let activated = false
    try {
      this.stopPathfinder()
      this.clearMovement()
      await this.inventory.waitForHandIdle()
      if (!await this.inventory.equipHand(pearl, 'escape-pearl')) return false

      const routeTarget = defensive && options.threat?.predictedImpact
        ? { position: options.threat.predictedImpact }
        : target
      const route = this.utility.findPearlRoute(routeTarget, {
        aimDistance: defensive ? (this.config.maceEvasion?.pearlAimDistance ?? 10) : (cfg.aimDistance || 9),
        aimHeight: defensive ? (this.config.maceEvasion?.pearlAimHeight ?? 2) : (cfg.aimHeight || 3),
        prefer: 'away',
        preferOpen: defensive,
        awayOnly: defensive,
        allowUp: defensive ? false : options.allowUp,
        includeForward: defensive ? false : options.reason !== 'mend-retreat'
      })
      if (!route) {
        this.bot.emit('botWarning', 'Escape pearl skipped: no clear route around nearby blocks')
        return false
      }
      let aimPoint = route.aimPoint
      if (defensive && route.landing) {
        const trajectory = this.chasePearlTrajectory(routeTarget, route.distance, {
          landingGoal: route.landing,
          aimPoint: route.landing
        })
        if (!trajectory) {
          this.bot.emit('botWarning', 'Defensive pearl skipped: no accurate arc to the safe landing')
          return false
        }
        aimPoint = trajectory.aimPoint
      }
      await this.humanize.lookAt(aimPoint, true, { target, action: 'escape-pearl' })
      if ((defensive ? this.defensivePearlBlocked() : this.pearlAerialMaceBlocked()) ||
        (defensive && this.mendingActive())) return false
      if (defensive && !this.maceDiveThreat(target, entityDistance(this.bot, target), { reaction: false })) {
        this.bot.emit('botInfo', 'Defensive pearl cancelled: Mace dive ended before release')
        return false
      }
      this.bot.activateItem()
      activated = true
      await sleep(cfg.throwDelayMs || 150)
      this.bot.deactivateItem()
      activated = false
      this.lastEscapePearlAt = now()
      if (defensive) {
        const position = this.bot.entity.position
        this.chasePearlTransit = {
          thrownAt: this.lastEscapePearlAt,
          startPosition: new Vec3(position.x, position.y, position.z),
          targetName: target?.username || target?.name || 'attacker',
          tier: 'defensive',
          defensive: true,
          landingGoal: route.landing,
          macePhase: options.threat?.phase || 'dive'
        }
      }
      this.bot.emit('botInfo', options.reason === 'cobweb'
        ? 'Threw an ender pearl to escape a cobweb'
        : options.reason === 'mend-retreat'
          ? 'Threw an ender pearl to create distance for armor mending'
          : defensive
            ? `Defensive pearl away from incoming Mace ${options.threat?.phase === 'elytra' ? 'Elytra dive' : 'dive'}; preserving Totem`
            : 'Threw an ender pearl to escape low-health pressure')
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Could not throw escape pearl: ${error.message}`)
      return false
    } finally {
      try {
        if (activated) this.bot.deactivateItem()
        if (options.reason !== 'mace-dive' && !this.maceComboActive() && this.bot.entity?.onGround === true) {
          await this.inventory.equipBestWeapon('escape-pearl')
        }
      } catch (error) {
        this.bot.emit('botWarning', `Could not restore weapon after escape pearl: ${error.message}`)
      } finally {
        this.inventory.releaseHandUse('escape-pearl')
        if (!options.preserveBusy) this.emergencyBusy = false
      }
    }
  }

  pearlAerialMaceBlocked() {
    // Fail closed when ground metadata is unavailable. Momentary Wind Burst
    // ground contact remains blocked through mace.isComboActive().
    return !this.bot.entity || this.bot.entity.onGround !== true ||
      this.maceComboActive() || this.bot.heldItem?.name === 'mace'
  }

  chasePearlTier(distance, cfg = this.config.chasePearl || {}) {
    const shortDistance = cfg.minDistance ?? 6
    const midDistance = cfg.midDistance ?? 12
    const longDistance = cfg.longDistance ?? 24
    if (distance >= longDistance) {
      return {
        key: 'long',
        label: 'long-range',
        nominalDistance: longDistance,
        preferredPitchDegrees: cfg.longArcDegrees ?? 38,
        flightScale: 1.45,
        targetHeight: 0,
        landingBackoff: 0,
        rangeTolerance: 4
      }
    }
    if (distance >= midDistance) {
      return {
        key: 'mid',
        label: 'mid-range',
        nominalDistance: midDistance,
        preferredPitchDegrees: cfg.midArcDegrees ?? 18,
        flightScale: 1.15,
        targetHeight: 0.35,
        landingBackoff: 0,
        rangeTolerance: 2.5
      }
    }
    return {
      key: 'short',
      label: 'short-gap',
      nominalDistance: shortDistance,
      preferredPitchDegrees: cfg.shortArcDegrees ?? 4,
      flightScale: 0.85,
      targetHeight: 0.75,
      landingBackoff: 1.5,
      rangeTolerance: 1.75
    }
  }

  chasePearlReasonValid(target, distance, options, cfg) {
    if (!target?.position || !Number.isFinite(distance)) return false
    const cutoff = options.reason === 'escape-cutoff' && options.opponentPearl === true && options.aimPoint
    const pursuitDistance = cutoff && this.bot.entity?.position
      ? options.aimPoint.distanceTo(this.bot.entity.position)
      : distance
    // All grounded chase/obstacle paths share the same 6-block minimum. Only a
    // confirmed opponent-pearl cutoff may substitute its predicted landing for
    // the opponent's current distance.
    return pursuitDistance >= (cfg.minDistance ?? 6) && pursuitDistance <= (cfg.maxDistance ?? 48)
  }

  chasePearlTrajectory(target, distance, options = {}) {
    const cfg = this.config.chasePearl || {}
    if (!target?.position || !this.bot.entity?.position) return null
    const tier = this.chasePearlTier(options.aimPoint && this.bot.entity.position
      ? options.aimPoint.distanceTo(this.bot.entity.position)
      : distance, cfg)
    const eyeHeight = this.bot.entity.eyeHeight ?? 1.62
    const start = this.bot.entity.position.offset(0, eyeHeight, 0)
    let landingGoal = options.landingGoal || options.aimPoint || null

    if (!landingGoal) {
      const velocity = this.predictedVelocity(target)
      const speed = cfg.projectileSpeed ?? 1.5
      const approximateFlightSeconds = Math.max(0.08, distance / (speed * 20) * tier.flightScale)
      landingGoal = target.position.offset(
        (Number(velocity.x) || 0) * approximateFlightSeconds,
        0,
        (Number(velocity.z) || 0) * approximateFlightSeconds
      )
      if (tier.landingBackoff > 0) {
        const dx = landingGoal.x - start.x
        const dz = landingGoal.z - start.z
        const horizontal = Math.hypot(dx, dz)
        if (horizontal > tier.landingBackoff) {
          // Deliberately land just before the opponent on short gaps instead of
          // teleporting through them and losing the 1-2 block Mace window.
          landingGoal = landingGoal.offset(
            -dx / horizontal * tier.landingBackoff,
            0,
            -dz / horizontal * tier.landingBackoff
          )
        }
      }
      landingGoal.y = target.position.y + tier.targetHeight
    }

    const dx = landingGoal.x - start.x
    const dz = landingGoal.z - start.z
    const desiredHorizontal = Math.hypot(dx, dz)
    if (desiredHorizontal < 0.05 || desiredHorizontal > (cfg.maxDistance ?? 48) + 8) return null
    const direction = { x: dx / desiredHorizontal, z: dz / desiredHorizontal }
    const speed = cfg.projectileSpeed ?? 1.5
    const gravity = cfg.projectileGravity ?? 0.03
    const drag = cfg.projectileDrag ?? 0.99
    let best = null

    // Search legal throwing pitches against the same simple pearl physics used
    // by projectileLanding(). The tier preference shapes the arc while range
    // error remains the dominant score, preventing decorative overshoot.
    // Ledge descents need much steeper downward arcs than a ground chase.
    const minPitch = options.steep ? -85 : -25
    for (let pitchDegrees = minPitch; pitchDegrees <= 65; pitchDegrees += 1) {
      const pitch = pitchDegrees * Math.PI / 180
      const horizontalSpeed = Math.cos(pitch) * speed
      let position = start.clone()
      let velocity = new Vec3(
        direction.x * horizontalSpeed,
        Math.sin(pitch) * speed,
        direction.z * horizontalSpeed
      )
      let blocked = false
      for (let tick = 1; tick <= 80; tick++) {
        position = position.plus(velocity)
        velocity = velocity.scaled(drag).offset(0, -gravity, 0)
        if (options.steep && this.bot.blockAt(position)?.boundingBox === 'block') {
          // A steep ledge throw must clear the lip instead of teleporting us
          // onto the platform we are trying to leave.
          blocked = true
          break
        }
        if (tick < 3 || velocity.y >= 0 || position.y > landingGoal.y) continue
        const horizontal = Math.hypot(position.x - start.x, position.z - start.z)
        const rangeError = Math.abs(horizontal - desiredHorizontal)
        const timePenalty = tier.key === 'short' ? 0.06 : tier.key === 'mid' ? 0.015 : 0
        const score = rangeError * 6 + Math.abs(pitchDegrees - tier.preferredPitchDegrees) * 0.08 + tick * timePenalty
        if (!best || score < best.score) best = { score, rangeError, pitchDegrees, flightTicks: tick }
        break
      }
      if (blocked) continue
    }

    if (!best || best.rangeError > tier.rangeTolerance) return null
    const pitch = best.pitchDegrees * Math.PI / 180
    const aimDistance = 100
    return {
      tier,
      landingGoal,
      pitchDegrees: best.pitchDegrees,
      flightTicks: best.flightTicks,
      rangeError: best.rangeError,
      aimPoint: start.offset(
        direction.x * Math.cos(pitch) * aimDistance,
        Math.sin(pitch) * aimDistance,
        direction.z * Math.cos(pitch) * aimDistance
      )
    }
  }

  chasePearlInterrupted() {
    return this.pearlAerialMaceBlocked() || Boolean(this.mendingActive() ||
      this.healing.isEating || this.healing.isRetreating || this.chasePearlTransit)
  }

  async updateChasePearlTransit() {
    const state = this.chasePearlTransit
    if (!state || !this.bot.entity?.position) return false
    const elapsed = now() - state.thrownAt
    const displaced = this.bot.entity.position.distanceTo(state.startPosition) >= 2
    // A long-range chase pearl normally teleports without the thrower first
    // leaving the ground. Displacement therefore proves the landing better
    // than merely observing onGround, which is also true before the throw.
    if (this.bot.entity.onGround !== true || (!displaced && elapsed < 8000)) return false

    this.chasePearlTransit = null
    try {
      const lowHealth = (this.bot.health ?? 20) <= (this.config.escapePearl?.healthThreshold || 8)
      if (state.defensive && lowHealth) {
        // The next survival tick can heal/shield instead of forcing a sword
        // back into the hand at critical health.
        this.bot.emit('botInfo', 'Defensive pearl landed; low-health recovery takes priority')
      } else {
        await this.inventory.equipBestWeapon(state.defensive ? 'defensive-pearl-landing' : 'chase-pearl-landing')
        this.bot.emit('botInfo', state.defensive
          ? 'Defensive pearl landed; sword restored and spacing re-evaluated'
          : 'Chase pearl landed; sword restored for grounded melee')
      }
    } catch (error) {
      this.bot.emit('botWarning', `Could not restore sword after ${state.defensive ? 'defensive' : 'chase'} pearl: ${error.message}`)
    } finally {
      // Require one short grounded settling interval before a mace launch so a
      // chase pearl can never turn directly into an unaligned aerial swing.
      this.postPearlGroundedUntil = now() + 250
    }
    return true
  }

  async tryChasePearl(target, distance, options = {}) {
    const cfg = this.config.chasePearl || {}
    if (cfg.enabled === false || !target?.position || this.emergencyBusy || this.utility.busy || this.chasePearlInterrupted()) return false
    if (!this.chasePearlReasonValid(target, distance, options, cfg)) return false
    if (now() - this.lastChasePearlAt < (options.cooldownMs ?? (cfg.cooldownMs || 10000))) return false
    // Let the low-health escape rule own pearl use when both rules could apply.
    if ((this.bot.health ?? 20) <= (this.config.escapePearl?.healthThreshold || 8)) return false
    const tierDistance = options.aimPoint && this.bot.entity?.position
      ? options.aimPoint.distanceTo(this.bot.entity.position)
      : distance
    const openingTier = this.chasePearlTier(tierDistance, cfg)
    const reactionKey = `chase-pearl:${target.id ?? target.username ?? 'target'}:${openingTier.key}`
    if (!this.reactionReady(reactionKey, true)) return false
    const pearl = this.inventory.findItemByNames(cfg.itemNames || ['ender_pearl'])
    if (!pearl || !this.inventory.reserveHandUse('chase-pearl')) return false

    this.emergencyBusy = true
    let activated = false
    let thrown = false
    try {
      this.stopPathfinder()
      await this.inventory.waitForHandIdle()
      const currentDistance = entityDistance(this.bot, target)
      if (this.chasePearlInterrupted() || !this.chasePearlReasonValid(target, currentDistance, options, cfg)) return false
      if (!await this.inventory.equipHand(pearl, 'chase-pearl')) return false
      const needsSafeRoute = !options.aimPoint && (options.reason === 'obstacle' || this.utility.solidBlockAhead())
      const route = needsSafeRoute
        ? this.utility.findPearlRoute(target, { prefer: 'chase', allowUp: false, aimHeight: 1.2 })
        : null
      if (needsSafeRoute && !route) {
        this.bot.emit('botWarning', 'Chase pearl skipped: no safe route to target')
        return false
      }
      const trajectory = this.chasePearlTrajectory(target, currentDistance, {
        ...options,
        landingGoal: route?.landing || route?.aimPoint || options.landingGoal
      })
      if (!trajectory) return false
      await this.humanize.lookAt(trajectory.aimPoint, true, {
        target,
        action: `chase-pearl-${trajectory.tier.key}`,
        flick: true,
        flickMs: 220
      })
      // Revalidate after aim as well as inventory waits. A launch, heal, mend,
      // or airborne state beginning during either await cancels the throw.
      if (this.chasePearlInterrupted() || !this.chasePearlReasonValid(target, entityDistance(this.bot, target), options, cfg)) return false
      this.bot.activateItem()
      activated = true
      thrown = true
      this.consumeReaction(reactionKey)
      this.lastChasePearlAt = now()
      const position = this.bot.entity.position
      this.chasePearlTransit = {
        thrownAt: this.lastChasePearlAt,
        startPosition: new Vec3(position.x, position.y, position.z),
        targetName: target.username || target.name || 'target',
        tier: trajectory.tier.key,
        landingGoal: trajectory.landingGoal
      }
      await sleep(cfg.throwDelayMs || 150)
      this.bot.deactivateItem()
      activated = false
      this.bot.emit('botInfo', options.reason === 'escape-cutoff'
        ? `Threw a ${trajectory.tier.label} pearl to intercept ${target.username || target.name || 'target'}'s escape`
        : `Threw a ${trajectory.tier.label} chase pearl toward ${target.username || target.name || 'target'} at ${distance.toFixed(1)} blocks (${trajectory.tier.nominalDistance}m tier, pitch ${trajectory.pitchDegrees} deg)`)
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Could not throw chase pearl: ${error.message}`)
      return false
    } finally {
      try {
        if (activated) this.bot.deactivateItem()
        if (!thrown && !this.maceComboActive() && this.bot.entity?.onGround === true) {
          await this.inventory.equipBestWeapon('chase-pearl')
        }
      } catch (error) {
        this.bot.emit('botWarning', `Could not restore weapon after chase pearl: ${error.message}`)
      } finally {
        this.inventory.releaseHandUse('chase-pearl')
        this.emergencyBusy = false
      }
    }
  }

  async tryUseBlissGem(distance) {
    const cfg = this.config.blissGems || {}
    if (cfg.enabled === false || this.blissGemBusy || this.healing.isEating || this.emergencyBusy) return false
    if (now() - this.lastBlissGemAt < (cfg.cooldownMs || 31000)) return false
    const maxDistance = cfg.boostActivateDistance || cfg.activateDistance || (this.config.attackRange || 3) + 1
    if (distance > maxDistance) return false

    const gem = this.inventory.findItemByNames(cfg.itemNames || ['sculk_shard', 'echo_shard']) || this.inventory.findItemByKeywords(cfg.itemKeywords || [
      'bliss gem', 'bliss_gem', 'bliss', 'gem', 'sculk shard', 'sculk_shard', 'echo shard', 'echo_shard'
    ])
    if (!gem) {
      if (now() - this.lastBlissItemWarningAt >= 60000) {
        this.lastBlissItemWarningAt = now()
        this.bot.emit('botWarning', 'BlissGems boost is due, but no configured gem or shard was found in inventory')
      }
      return false
    }
    if (!this.inventory.reserveHandUse('bliss-gem')) return false

    this.blissGemBusy = true
    let activated = false
    try {
      await this.inventory.waitForHandIdle()
      if (!await this.inventory.equipHand(gem, 'bliss-gem')) return false
      this.bot.activateItem()
      activated = true
      await sleep(cfg.useDelayMs || 150)
      this.bot.deactivateItem()
      activated = false
      this.lastBlissGemAt = now()
      this.blissBoostUntil = now() + (cfg.boostDurationMs || 10000)
      this.blissBoostHits = cfg.boostHits || 4
      this.bot.emit('botInfo', `Used ${gem.displayName || gem.name}; BlissGems boost active for up to 10s/4 hits`)
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Could not use BlissGems item: ${error.message}`)
      return false
    } finally {
      this.bot.deactivateItem()
      try {
        if (activated) this.bot.deactivateItem()
        await this.inventory.equipBestWeapon('bliss-gem')
      } catch (error) {
        this.bot.emit('botWarning', `Could not restore weapon after BlissGems item: ${error.message}`)
      } finally {
        this.inventory.releaseHandUse('bliss-gem')
        this.blissGemBusy = false
      }
    }
  }

  recordBlissGemHit() {
    if (this.blissBoostHits <= 0 || now() > this.blissBoostUntil) return
    this.blissBoostHits -= 1
    if (this.blissBoostHits === 0) this.bot.emit('botInfo', 'BlissGems four-hit boost consumed')
  }

  blissGemDue(distance) {
    const cfg = this.config.blissGems || {}
    const maxDistance = cfg.boostActivateDistance || cfg.activateDistance || (this.config.attackRange || 3) + 1
    return cfg.enabled !== false && now() - this.lastBlissGemAt >= (cfg.cooldownMs || 31000) && distance <= maxDistance
  }

  async handleRetreatHealing(target) {
    this.stopPathfinder()
    // eatGapple had the ledge check, but the retreat driver itself kept
    // backing up blindly — the same arena-edge lava death by another route.
    const canBack = !this.utility.safeBackStep || this.utility.safeBackStep()
    this.bot.setControlState('sprint', true)
    this.bot.setControlState('forward', false)
    this.bot.setControlState('back', canBack)
    this.bot.setControlState('left', this.strafeSide === 'left')
    this.bot.setControlState('right', this.strafeSide === 'right')

    if (this.healing.shouldHeal(target, { emergency: true })) {
      await this.healing.useBestHeal(target, { emergency: true, retreat: true })
      await this.inventory.refillHotbar(true)
    }

    const distance = target ? entityDistance(this.bot, target) : Infinity
    if (this.mode === 'uhc' && !this.healing.isEating && distance >= 4) {
      // Kite instead of donating a free heal window: keep shooting while we
      // back off and eat, so the opponent cannot just top up in peace.
      await this.ranged.tryCombat(target, distance)
      return
    }

    await this.inventory.equipBestWeapon()
  }

  async handleHazards(target) {
    if (this.utility.isInCobweb()) {
      this.clearMovement()
      return true
    }

    const inLava = this.utility.isInLava()
    const inFire = this.utility.isInFireBlock ? this.utility.isInFireBlock() : false
    const burningTicks = Number(this.bot.entity.fire) || 0
    if (!inLava && !inFire) {
      if (!burningTicks) return false
      // Water douses the bot but the client fire metadata can keep counting
      // down for ~8 s. Treat a water-covered bot as safe so combat resumes.
      if (this.utility.isStandingInWater?.() ||
        now() - (this.utility.lastWaterAt || 0) < 2500) return false
    }

    // Water is denied in spawn-protected arenas and each attempt costs
    // seconds, so throttle it and spend the time actually swimming out.
    if (now() - (this.lastHazardWaterAt || 0) >= 1455) {
      this.lastHazardWaterAt = now()
      if (await this.utility.tryWaterBucket('lava-fire')) {
        await this.inventory.equipBestWeapon()
        return true
      }
    }
    // Only physically standing in lava/fire demands self-rescue movement.
    if (inLava || inFire) {
      await this.escapeLava()
      await this.inventory.equipBestWeapon()
      return true
    }
    return false
  }

  async escapeLava() {
    this.stopPathfinder()
    this.clearMovement()
    const safe = this.utility.nearestSafeStandPosition(6)
    // A single 300 ms hop just bobbed in place until the bot burned to death.
    // Keep swimming up and steering for solid ground until actually out.
    const deadline = now() + 1800
    this.bot.setControlState('sprint', true)
    this.bot.setControlState('jump', true)
    this.bot.setControlState('forward', true)
    try {
      while (now() < deadline && (this.utility.isInLava() || this.utility.isInFireBlock?.())) {
        if (safe) {
          try {
            await this.humanize.lookAt(safe.offset(0.5, 0.5, 0.5), true, { action: 'safe-pearl-landing' })
          } catch (_) {}
        }
        await sleep(100)
      }
    } finally {
      this.bot.setControlState('jump', false)
      this.bot.setControlState('forward', false)
      this.bot.setControlState('sprint', false)
    }
    return true
  }

  async handleHealthAlert() {
    if (!this.enabled || !this.bot.entity) return
    if (!this.target || !this.targetAllowed(this.target)) {
      this.updateTarget(this.selectTarget())
    }
    await this.handleEmergencySurvival(this.target)
  }

  resetObstacleRecovery() {
    this.obstacleSince = 0
    this.obstacleLastPosition = null
    this.obstacleLastDistance = null
    this.obstacleLastProgressAt = 0
    this.obstacleTargetId = null
  }

  faceDescent(point) {
    if (!this.bot.entity?.position || !point) return
    if (typeof this.bot.lookAt !== 'function') return
    const aim = point.offset(0.5, 0.2, 0.5)
    const pending = this.bot.lookAt(aim, true)
    pending?.catch?.(() => {})
  }

  finishLedgeDescent(reason = null) {
    const state = this.descentState
    this.descentState = null
    this.clearMovement()
    this.lastDescentAt = now()
    if (reason) this.bot.emit('botInfo', `LEDGE: descent finished (${reason})`)
    // Only the source block is pickable; after a tall drop it is far above us.
    if (state?.poured && state.plan?.pour && this.bot.entity?.position &&
      this.bot.entity.position.distanceTo(state.plan.pour) <= 4.2) {
      this.utility.tryPickupLiquid?.('water', state.plan.pour)?.catch?.(() => {})
    }
    const pending = this.inventory.equipBestWeapon?.()
    pending?.catch?.(() => {})
  }

  ledgePearlLanding(plan) {
    const direction = plan?.direction || { x: 0, z: 0 }
    // Land a little beyond the lip column so the pearl clears the platform
    // edge, but only on ground that is verified safe to stand on.
    for (const out of [2.4, 1.6, 0.8, 0]) {
      const candidate = plan.landing.offset(direction.x * out, 0, direction.z * out)
      if (this.utility.safeStandAt?.(candidate.floored())) return candidate
    }
    return null
  }

  async tryLedgeDescent(target, distance) {
    const cfg = this.config.ledgeDescent || {}
    if (cfg.enabled === false || this.descentState) return false
    if (!this.bot.entity?.position || !target?.position) return false
    if (!this.bot.entity.onGround) return false
    if (this.attackBusy || this.emergencyBusy || this.mendRetreatState) return false
    if (this.utility.busy || this.inventory.busy) return false
    if (now() < this.knockbackUntil) return false
    if (now() - this.lastDescentAt < (cfg.cooldownMs ?? 2500)) return false
    if (distance > (cfg.maxHorizontal ?? 48)) return false
    if (this.utility.isInLava?.() || this.utility.isInFireBlock?.()) return false
    if (this.utility.isStandingInWater?.()) return false

    const dropToTarget = this.bot.entity.position.y - target.position.y
    if (dropToTarget < (cfg.minDrop ?? 3.2)) return false

    const plan = this.utility.planLedgeDescent?.(target.position, {
      maxScan: cfg.maxScan ?? 8,
      maxDrop: cfg.maxDrop ?? 64
    })
    if (!plan || plan.drop < (cfg.minDrop ?? 3.2)) return false

    const shortDrop = plan.drop <= (cfg.walkOffMaxDrop ?? 3.4)
    let landingGoal = null
    if (!shortDrop) {
      const pearl = this.inventory.findItemByNames(['ender_pearl'])
      if (!pearl) {
        if (now() - this.lastDescentWarningAt > (cfg.warnIntervalMs ?? 10000)) {
          this.lastDescentWarningAt = now()
          this.bot.emit('botWarning',
            `Ledge descent skipped: ${plan.drop.toFixed(0)}-block drop needs an ender pearl`)
        }
        return false
      }
      landingGoal = this.ledgePearlLanding(plan)
      if (!landingGoal) {
        if (now() - this.lastDescentWarningAt > (cfg.warnIntervalMs ?? 10000)) {
          this.lastDescentWarningAt = now()
          this.bot.emit('botWarning', 'Ledge descent skipped: no safe pearl landing below')
        }
        return false
      }
    }

    this.stopPathfinder()
    this.clearMovement()
    this.descentState = {
      plan,
      landingGoal,
      shortDrop,
      startY: this.bot.entity.position.y,
      startedAt: now(),
      targetName: target.username || target.name || 'target'
    }
    this.bot.emit('botInfo',
      `LEDGE: ${shortDrop ? 'stepping down' : 'pearling down'} ${plan.drop.toFixed(0)} blocks` +
      ` (${this.descentState.targetName})`)
    return await this.advanceLedgeDescent(target)
  }

  async advanceLedgeDescent(target = this.target) {
    const state = this.descentState
    if (!state) return false
    const entity = this.bot.entity
    if (!entity?.position) {
      this.finishLedgeDescent('no-entity')
      return false
    }
    const cfg = this.config.ledgeDescent || {}
    if (now() - state.startedAt > (cfg.timeoutMs ?? 12000)) {
      this.finishLedgeDescent('timeout')
      return false
    }

    const position = entity.position
    const plan = state.plan
    const dropped = state.startY - position.y >= 0.75
    if (dropped) {
      this.finishLedgeDescent('landed')
      return false
    }
    if (!entity.onGround) {
      // A short walk-off is already airborne; keep steering toward the landing.
      this.faceDescent(plan.landing)
      this.bot.setControlState('forward', true)
      return true
    }

    const edge = plan.edge
    const horizontal = Math.hypot(edge.x + 0.5 - position.x, edge.z + 0.5 - position.z)
    this.faceDescent(edge)
    this.bot.setControlState('back', false)
    this.bot.setControlState('left', false)
    this.bot.setControlState('right', false)
    this.bot.setControlState('jump', false)
    this.bot.setControlState('sprint', false)

    if (horizontal > (cfg.lipDistance ?? 1.2)) {
      this.bot.setControlState('forward', true)
      return true
    }

    if (state.shortDrop) {
      this.bot.setControlState('forward', true)
      return true
    }

    // At the lip: throw a steep pearl to the verified landing below instead of
    // jumping. The chase-pearl transit handler restores the weapon on landing.
    this.clearMovement()
    const currentTarget = target?.position ? target : this.target
    if (!currentTarget?.position) {
      this.finishLedgeDescent('no-target')
      return false
    }
    const thrown = await this.tryChasePearl(currentTarget, entityDistance(this.bot, currentTarget), {
      reason: 'ledge-descent',
      landingGoal: state.landingGoal,
      steep: true
    })
    if (thrown) {
      this.finishLedgeDescent('pearl')
      return true
    }
    if (now() - state.startedAt > (cfg.pearlWaitMs ?? 2500)) {
      this.finishLedgeDescent('pearl-unavailable')
      return false
    }
    return true
  }

  async recoverFromObstacle(target, distance, obstacleAhead, maceEvasion = false) {
    if (!target?.position || !this.bot.entity?.position) {
      this.resetObstacleRecovery()
      return false
    }

    // Walls must not disable navigation at range: pathfinder can route around
    // them and is more reliable than repeatedly jumping against them.
    if (distance > (this.config.pathfindDistance || 7) && !maceEvasion) {
      this.resetObstacleRecovery()
      this.pathToTarget(!this.pathing)
      return true
    }

    const targetId = target.id ?? target.username ?? target.name
    if (targetId !== this.obstacleTargetId) {
      this.resetObstacleRecovery()
      this.obstacleTargetId = targetId
    }
    if (!obstacleAhead || maceEvasion) {
      this.resetObstacleRecovery()
      return false
    }

    const at = now()
    const position = this.bot.entity.position
    if (this.obstacleLastPosition) {
      const horizontalMovement = Math.hypot(
        position.x - this.obstacleLastPosition.x,
        position.z - this.obstacleLastPosition.z
      )
      const distanceImprovement = this.obstacleLastDistance - distance
      if (horizontalMovement >= 0.12 || distanceImprovement >= 0.12) {
        this.obstacleLastPosition = position.clone()
        this.obstacleLastDistance = distance
        this.obstacleLastProgressAt = at
        this.obstacleSince = 0
        return false
      }
    } else {
      this.obstacleLastPosition = position.clone()
      this.obstacleLastDistance = distance
      this.obstacleLastProgressAt = at
    }

    // A one-block obstacle should first get an immediate jump while normal
    // combat movement and attacks continue.
    const cfg = this.config.obstaclePearl || {}
    const jumpCooldown = cfg.jumpCooldownMs || 300
    if (this.bot.entity.onGround && at - this.lastObstacleJumpAt >= jumpCooldown) {
      this.lastObstacleJumpAt = at
      this.bot.setControlState('jump', true)
      setTimeout(() => this.bot.setControlState('jump', false), 180)
    }

    const stalledFor = at - this.obstacleLastProgressAt
    const pathfindMs = cfg.pathfindMs ?? 450
    const stuckMs = Math.max(pathfindMs, cfg.stuckMs ?? 1100)

    // Only pearl after local path recovery has actually been attempted. This
    // avoids spending pearls for ordinary one-block jumps.
    if (stalledFor >= stuckMs && this.obstacleSince && this.pathing &&
      distance >= (this.config.chasePearl?.minDistance ?? 6) &&
      at - this.lastObstaclePearlAt >= (cfg.cooldownMs || 12000) &&
      !this.emergencyBusy && !this.healing.isEating && !this.utility.busy &&
      !this.inventory.handUseLockOwner && !this.inventory.busy) {
      this.lastObstaclePearlAt = at
      if (await this.tryChasePearl(target, distance, { reason: 'obstacle' })) return true
    }

    if (stalledFor >= pathfindMs) {
      if (!this.obstacleSince) this.obstacleSince = at
      // Force only the first recovery goal; subsequent ticks retain it instead
      // of resetting pathfinder's dynamic path every combat tick.
      this.pathToTarget(!this.pathing)
      return true
    }
    return false
  }

  pathToTarget(force = false) {
    if (this.pathing && !force) return
    if (!force && now() - this.lastPathRefresh < 800) return
    this.lastPathRefresh = now()
    this.pathing = true
    const range = this.forcedTargetMode === 'kill' ? 1.8 : 2.4
    this.bot.pathfinder.setGoal(new goals.GoalFollow(this.target, range), true)
  }

  stopPathfinder() {
    if (!this.pathing) return
    this.bot.pathfinder.setGoal(null)
    this.pathing = false
  }

  driveMovement(distance, mode) {
    if (mode === 'cpvp') mode = 'crit_combo'
    if (now() < this.knockbackUntil) {
      // Do not fight the server's knockback with movement input. The velocity
      // packet still applies through Mineflayer physics; inputs resume after
      // the short hit-stun window.
      this.stopPathfinder()
      this.clearMovement()
      return
    }
    const pressure = this.pressureActive(distance)
    const targetPattern = this.movementPattern(this.target)
    const maceThreat = this.isHoldingMace(this.target)
    const maceEvasion = this.shouldEvadeMace(this.target, distance)
    if (maceEvasion !== this.maceEvasionActive) {
      this.maceEvasionActive = maceEvasion
      if (maceEvasion) this.bot.emit('botInfo', `Mace threat from ${this.playerName(this.target)}; evasive movement active`)
      else this.bot.emit('botInfo', 'Mace threat passed; resuming normal movement')
    }
    const movementStyle = this.playstyle?.movement?.() || { spacingOffset: 0, aggression: 1 }
    if (this.tacticalDecision) {
      movementStyle.aggression = this.tacticalDecision.aggression
      movementStyle.spacingOffset = this.tacticalDecision.spacingOffset
    }
    const sideSwitchMs = maceThreat
      ? (this.config.maceEvasionSideSwitchMs || 180)
      : targetPattern === 'strafe' || targetPattern === 'jump-strafe'
      ? (this.config.prediction?.strafeSideSwitchMs || 360)
      : (this.config.strafe?.sideSwitchMs || 520)

    if (!this.nextStrafeIntervalMs) {
      this.nextStrafeIntervalMs = this.playstyle?.nextStrafeInterval?.(sideSwitchMs) || sideSwitchMs
    }
    if (now() - this.lastStrafeSwitch > this.nextStrafeIntervalMs) {
      this.lastStrafeSwitch = now()
      this.nextStrafeIntervalMs = this.playstyle?.nextStrafeInterval?.(sideSwitchMs) || sideSwitchMs
      const counterSide = this.tacticalDecision?.confidence >= 0.55 && Math.random() < 0.45
      this.strafeSide = counterSide
        ? this.tacticalDecision.strafeSide
        : this.playstyle?.nextStrafeSide?.(this.strafeSide) ||
          (this.strafeSide === 'left' ? 'right' : 'left')
    }

    const wsWindow = now() - this.lastAttackAt
    const wsRetreat = mode === 'ws_combo' && wsWindow < (this.config.ws?.retreatMs || 110)
    const mbCfg = this.config.momentumBreak || {}
    // Backing off after every hit is correct while trading, but during a dry
    // spell it is exactly why the bot never closes the last half block.
    const breakingMomentum = !pressure && mode !== 'crit_only' && mbCfg.enabled &&
      now() - this.lastBotHurtAt <= (mbCfg.afterHurtMs || 450)
    const comboCfg = this.config.combo || {}
    const spacingOffset = Math.max(-0.25, Math.min(0.35, Number(movementStyle.spacingOffset) || 0))
    const minSpacing = Math.max(0.9, (comboCfg.spacingMin || 2.05) + spacingOffset)
    const maxSpacing = Math.max(minSpacing + 0.25,
      (comboCfg.spacingMax || Math.min(this.config.attackRange || 3.05, 3.05)) + spacingOffset)
    const tooClose = distance < minSpacing
    const strafeMode = mode === 'strafe_combo' || mode === 'crit_combo' || mode === 'hit_select'
    const normalStrafe = strafeMode && distance <= (this.config.strafe?.closeDistance || 3.4)
    const shouldStrafe = maceEvasion || (!pressure && this.config.strafe?.enabled && normalStrafe)

    // Chasing an opponent across an arena edge is how the bot burned to death
    // in UHC. Refuse the forward step and strafe along the ledge instead.
    const hazardAhead = this.utility.unsafeForwardStep?.(1.4) || false

    // Sprinting can invalidate critical hits in Java combat, so crit_only
    // keeps forward movement but releases sprint while jumping and falling.
    this.bot.setControlState('sprint', mode !== 'crit_only' && !hazardAhead)
    this.bot.setControlState('forward', !hazardAhead && !wsRetreat && !breakingMomentum && !tooClose && distance > 1.35)
    this.bot.setControlState('back', wsRetreat || breakingMomentum || tooClose)
    this.bot.setControlState('left', (shouldStrafe || hazardAhead) && this.strafeSide === 'left')
    this.bot.setControlState('right', (shouldStrafe || hazardAhead) && this.strafeSide === 'right')

    const obstacleAhead = this.utility.solidBlockAhead()
    if (maceEvasion) {
      // Stay grounded and change lateral direction quickly to avoid falling-mace hits.
      this.bot.setControlState('jump', false)
    } else if (obstacleAhead) {
      const jumpCooldown = this.config.obstaclePearl?.jumpCooldownMs || 300
      if (this.bot.entity.onGround && now() - this.lastObstacleJumpAt >= jumpCooldown) {
        this.lastObstacleJumpAt = now()
        this.bot.setControlState('jump', true)
        setTimeout(() => this.bot.setControlState('jump', false), 180)
      }
    } else if (mode === 'crit_only') {
      const critRange = this.config.attackRange || 3
      const shouldStartCritJump = distance <= critRange && this.bot.entity.onGround &&
        now() - this.lastCritJumpAt >= 350
      if (shouldStartCritJump) {
        this.lastCritJumpAt = now()
        this.bot.setControlState('jump', true)
      } else if (!this.bot.entity.onGround || now() - this.lastCritJumpAt >= 100) {
        this.bot.setControlState('jump', false)
      }
    } else if (breakingMomentum && mbCfg.jumpReset && this.bot.entity.onGround) {
      this.bot.setControlState('jump', true)
      setTimeout(() => this.bot.setControlState('jump', false), 90)
    } else if (pressure && !hazardAhead && distance > 2.6 && this.bot.entity.onGround && mode !== 'ws_combo') {
      // Sprint-jump to close a 3-5 block kiting gap; walking it back was the
      // main reason pressure mode still produced multi-second dry spells.
      this.bot.setControlState('jump', true)
      setTimeout(() => this.bot.setControlState('jump', false), 120)
    } else if (distance > maxSpacing && this.bot.entity.onGround && mode !== 'ws_combo') {
      this.bot.setControlState('jump', true)
      setTimeout(() => this.bot.setControlState('jump', false), 90)
    }
  }

  async sprintResetAfterHit(mode) {
    const cfg = this.config.combo || {}
    if (!cfg.enabled || cfg.wTap === false || mode === 'ws_combo' || mode === 'crit_only') return
    if (now() - this.lastWTapAt < (cfg.wTapCooldownMs || 260)) return

    // React to the confirmed swing instead of producing a same-frame key macro.
    await this.humanize?.waitAction?.('sprint-reset')
    if (this.emergencyBusy || this.healing.isEating || !this.target?.isValid) return
    this.lastWTapAt = now()
    const useSTap = cfg.sTap !== false && Math.random() < (cfg.sTapChance ?? 0.62)
    const releaseBase = useSTap ? (cfg.sTapReleaseMs ?? 90) : (cfg.wTapReleaseMs ?? 75)
    const resumeBase = cfg.wTapResumeMs ?? 85
    const releaseMs = Math.max(45, releaseBase + this.humanize?.jitter?.(25) || releaseBase)
    const resumeMs = Math.max(45, resumeBase + this.humanize?.jitter?.(25) || resumeBase)

    this.bot.setControlState('forward', false)
    this.bot.setControlState('sprint', false)
    this.bot.setControlState('back', useSTap)
    try {
      await sleep(releaseMs)
      this.bot.setControlState('back', false)
      if (this.emergencyBusy || this.healing.isEating || !this.target?.isValid) return
      this.bot.setControlState('sprint', true)
      this.bot.setControlState('forward', true)
      await sleep(resumeMs)
    } finally {
      this.bot.setControlState('back', false)
    }
  }

  async jumpUntilCriticalFall(timeoutMs = 800) {
    if (!this.bot.entity) return false
    if (this.bot.entity.onGround) {
      this.bot.setControlState('jump', true)
      // A full 80 ms hold made the jump feel choppy and delayed the swing.
      await sleep(45)
      this.bot.setControlState('jump', false)
    }

    const deadline = now() + timeoutMs
    while (now() < deadline) {
      const entity = this.bot.entity
      const verticalVelocity = Number(entity?.velocity?.y)
      // Attack on the first descending physics sample; polling at 10 ms avoids
      // missing the short clean-crit window while retaining natural aim.
      if (entity && !entity.onGround && Number.isFinite(verticalVelocity) && verticalVelocity < -0.01) {
        return true
      }
      await sleep(10)
    }
    this.bot.setControlState('jump', false)
    return false
  }

  recordSwing(descending = false) {
    if (!this.stats) this.stats = { swings: 0, critSwings: 0, targetHurtEvents: 0, confirmedHits: 0 }
    this.stats.swings++
    this.lastSwingAt = now()
    if (descending) this.stats.critSwings++
  }

  attackCooldownMs() {
    const weapon = String(this.bot.heldItem?.name || '')
    const base = weapon.endsWith('_axe')
      ? (this.config.axeAttackCooldownMs ?? 900)
      : (this.config.attackCooldownMs ?? 610)
    const variance = this.config.attackCooldownVarianceMs ?? 0
    return Math.max(100, base + (Math.random() * 2 - 1) * variance)
  }

  critJumpPriority(distance, mode) {
    const cfg = this.config.crit || {}
    if (cfg.enabled === false || mode === 'crit_only' || mode === 'crit_combo' || mode === 'hit_select' || mode === 'ws_combo') return false
    const maxDistance = cfg.maxDistance || ((this.config.attackRange || 3) + 0.15)
    if (distance > maxDistance) return false
    // Extra burst attempts outside the normal cycle: exactly a 9% focus, not
    // a fabricated damage multiplier.
    return Math.random() < (cfg.priorityChance ?? 0.09)
  }

  async tryMaceSmash(distance) {
    if (this.mendingActive()) return
    const cfg = this.config.maceSlam || {}
    if (cfg.enabled === false || this.manualReloadRequested || distance > (this.config.attackRange || 3)) return
    if (!this.mace.isDescending() || now() - this.lastAttackAt < this.attackCooldownMs() || this.attackBusy) return
    const swingTarget = this.target
    if (!swingTarget?.isValid) return
    if (this.stats) this.stats.attackAttempts = (this.stats.attackAttempts || 0) + 1

    this.attackBusy = true
    const attackStartedAt = now()
    try {
      if (!await this.mace.equipMace()) return
      await this.humanize.lookAt(this.predictedEye(swingTarget, 0.04), true, {
        target: swingTarget,
        action: 'mace-smash'
      })
      await this.humanize.waitClick()
      // Ascending Wind Burst frames and momentary ground contact never fall
      // back to equipBestWeapon or a normal melee swing.
      if (this.target !== swingTarget || !swingTarget.isValid || !this.mace.isDescending() ||
        this.emergencyBusy || this.healing.isEating ||
        entityDistance(this.bot, swingTarget) > (this.config.attackRange || 3)) return
      if (!await this.mace.equipMace()) return
      this.bot.attack(swingTarget)
      this.mace.noteMaceSmash()
      this.recordSwing(true)
      this.recordBlissGemHit()
      this.lastAttackAt = now()
    } finally {
      const elapsed = now() - attackStartedAt
      if (elapsed > 500) this.bot.emit('botInfo', `ATTACKPATH ${elapsed}ms mode=mace_smash d=${distance.toFixed(2)}`)
      this.attackBusy = false
    }
  }

  async tryAttack(distance, mode) {
    if (this.mendingActive()) return
    if (this.maceComboActive()) return this.tryMaceSmash(distance)
    if (this.manualReloadRequested) return
    if (distance > (this.config.attackRange || 3)) return
    // Hit-stun locks movement only; attacks are still allowed during the
    // knockback window so a trade cannot turn into a multi-second stall.
    if (now() - this.lastAttackAt < this.attackCooldownMs()) return
    if (this.attackBusy) return
    if (this.stats) this.stats.attackAttempts = (this.stats.attackAttempts || 0) + 1
    if (mode === 'crit_only') {
      const fallingVelocity = Number(this.bot.entity?.velocity?.y)
      // A critical hit is only possible while airborne and descending.
      if (this.bot.entity?.onGround || !Number.isFinite(fallingVelocity) || fallingVelocity >= -0.01) return
    }

    this.attackBusy = true
    const attackStartedAt = now()
    try {
      if (mode !== 'crit_only' && await this.tryStunSlam(distance)) return

      if (mode !== 'crit_only' && this.shouldAxeDisable(distance)) {
        if (await this.inventory.equipBestAxe()) {
          await this.humanize.lookAt(this.predictedEye(this.target, 0.04), true, { target: this.target, action: 'axe-disable' })
          await this.humanize.waitClick()
          this.bot.attack(this.target)
          this.recordSwing(false)
          this.recordBlissGemHit()
          if (this.mode === 'smp') this.bot.emit('botInfo', 'SMP: axe swing to break raised shield')
          this.lastShieldDisableAt = now()
          this.lastAttackAt = now()
          await this.sprintResetAfterHit(mode)
          await sleep(120)
          await this.inventory.equipBestWeapon()
          return
        }
      }

      // Active mace combos were routed to tryMaceSmash() above. Every other
      // attack is grounded/non-mace combat and uses the sword-first fallback.
      await this.inventory.equipBestWeapon()
      await this.humanize.lookAt(this.predictedEye(this.target, 0.08), true, { target: this.target, action: 'attack' })

      if (mode === 'hit_select') {
        await sleep(this.config.hitSelect?.counterDelayMs || 75)
      }

      const critDistance = this.config.crit?.maxDistance || ((this.config.attackRange || 3) + 0.15)
      const shouldAttemptCrit = ((mode === 'crit_combo' || mode === 'hit_select') &&
        this.config.crit?.enabled && distance <= critDistance) || this.critJumpPriority(distance, mode)
      if (shouldAttemptCrit) {
        // P-crit / hit-select only counts when the sword connects on descent.
        // Releasing sprint also avoids turning the jump into an ordinary sprint hit.
        this.bot.setControlState('sprint', false)
        // Keep moving into the opponent during the jump instead of stopping
        // dead; sprint stays off so the hit remains a valid critical.
        this.bot.setControlState('forward', distance > 1.2)
        // Pressure used to disable crits entirely, which gutted UHC damage.
        // Give the jump a short window instead and take the plain hit if the
        // descent never comes, so pressure costs tempo, not crit damage.
        await this.jumpUntilCriticalFall(this.pressureActive(distance) ? 300 : 800)
      }

      if (this.emergencyBusy || this.healing.isEating) return

      const swingTarget = this.target
      if (swingTarget?.isValid && entityDistance(this.bot, swingTarget) <= (this.config.attackRange || 3)) {
        await this.humanize.waitClick()
        // Crit and hit-select waits can span several movement updates. Refresh
        // velocity-based aim at the actual swing point, then validate the same
        // target again in case it moved out of range during the click delay.
        if (this.emergencyBusy || this.healing.isEating || this.target !== swingTarget || !swingTarget.isValid) return
        await this.humanize.lookAt(this.predictedEye(swingTarget, 0.02), true, { target: swingTarget, action: 'attack' })
        if (this.emergencyBusy || this.healing.isEating || this.target !== swingTarget || !swingTarget.isValid ||
            entityDistance(this.bot, swingTarget) > (this.config.attackRange || 3)) {
          if (this.stats) this.stats.abortedRange = (this.stats.abortedRange || 0) + 1
          return
        }
        const descending = !this.bot.entity?.onGround &&
          Number(this.bot.entity?.velocity?.y) < -0.01
        this.bot.attack(swingTarget)
        this.recordSwing(descending)
        this.recordBlissGemHit()
        this.lastAttackAt = now()
        await this.sprintResetAfterHit(mode)
      }

      if (this.emergencyBusy || this.healing.isEating) return

      if (mode === 'ws_combo' && this.config.ws?.enabled) {
        this.bot.setControlState('forward', false)
        this.bot.setControlState('back', true)
        await sleep(this.config.ws.retreatMs || 110)
        this.bot.setControlState('back', false)
        this.bot.setControlState('forward', true)
        await sleep(this.config.ws.pushMs || 220)
      }
    } finally {
      const attackElapsed = now() - attackStartedAt
      if (attackElapsed > 500) {
        this.bot.emit('botInfo', `ATTACKPATH ${attackElapsed}ms mode=${mode} d=${distance.toFixed(2)}`)
      }
      this.attackBusy = false
      if (this.pendingBlissGem) {
        this.pendingBlissGem = false
        const distance = this.target ? entityDistance(this.bot, this.target) : Infinity
        if (this.blissGemDue(distance)) {
          this.tryUseBlissGem(distance).catch(error => this.bot.emit('botWarning', `Queued BlissGems use failed: ${error.message}`))
        }
      }
    }
  }

  status() {
    const owner = this.behavior === 'follow' ? this.followTargetEntity() : this.ownerEntity()
    const pearlLanding = this.nearestPearlLanding()
    const offhand = this.bot.inventory?.slots?.[45] || null
    const gapNames = ['golden_apple', 'enchanted_golden_apple']
    const gaps = this.inventory.items()
      .filter(item => gapNames.includes(item.name))
      .reduce((total, item) => total + (item.count || 1), 0) +
      (offhand && gapNames.includes(offhand.name) ? (offhand.count || 1) : 0)
    const healingPotions = this.inventory.items()
      .filter(item => this.inventory.isHealingPotion(item)).length
    const waterBuckets = this.inventory.items()
      .filter(item => item.name === 'water_bucket').length
    const emptyBuckets = this.inventory.items()
      .filter(item => item.name === 'bucket').length
    return {
      enabled: this.enabled,
      mode: this.mode,
      cpvp: { enabled: this.cpvp.enabled, strategy: this.cpvp.strategy },
      behavior: this.behavior,
      forcedTarget: this.forcedTargetName,
      forcedTargetMode: this.forcedTargetMode,
      target: this.target ? usernameOf(this.target) : null,
      targetDistance: this.target ? entityDistance(this.bot, this.target).toFixed(2) : null,
      targetHealth: this.target ? this.entityHealth(this.target) : null,
      targetPattern: this.target ? this.movementPattern(this.target) : null,
      targetScore: this.target ? Math.round(this.targetScore(this.target)) : null,
      targetHasShield: this.target ? this.targetHasShield(this.target) : false,
      owner: owner ? usernameOf(owner) : null,
      ownerDistance: owner ? entityDistance(this.bot, owner).toFixed(2) : null,
      followTarget: this.behavior === 'follow' ? (this.followTargetName || this.ownerName() || null) : null,
      pearlLanding: pearlLanding ? `${pearlLanding.x.toFixed(1)},${pearlLanding.y.toFixed(1)},${pearlLanding.z.toFixed(1)}` : null,
      health: this.bot.health,
      food: this.bot.food,
      offhand: offhand?.name || null,
      inventory: { gaps, healingPotions, waterBuckets, emptyBuckets },
      playstyle: this.playstyle?.status?.() || null,
      tactics: this.adaptive?.status?.() || null,
      stats: { swings: 0, critSwings: 0, targetHurtEvents: 0, confirmedHits: 0, ...this.stats, ...this.healing.stats }
    }
  }
}

module.exports = CombatController
