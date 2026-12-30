export interface Vec3Like {
  x: number
  y: number
  z: number
}

export type MovementPattern = 'unknown' | 'linear' | 'strafe' | 'jump' | 'jump-strafe' | 'retreating'
export type ComboPattern = 'unknown' | 'single' | 'pressure' | 'combo'
export type OpponentActionType = 'attack' | 'crit' | 'shield' | 'heal' | 'mend' | 'pearl' | 'wind-charge' | 'bow'

export interface OpponentSample {
  at: number
  position: Vec3Like
  observerPosition?: Vec3Like | null
  velocity?: Vec3Like | null
  onGround?: boolean
  health?: number | null
  heldItem?: string
}

export interface OpponentAction {
  type: OpponentActionType
  at: number
}

export interface OpponentSummary {
  key: string
  samples: number
  durationMs: number
  confidence: number
  pattern: MovementPattern
  comboPattern: ComboPattern
  range: number
  closingSpeed: number
  velocity: Vec3Like
  lateralSign: -1 | 0 | 1
  airborne: boolean
  health: number | null
  heldItem: string
  attacksRecent: number
  critShare: number
  lastAttackAt: number
  lastCritAt: number
  lastShieldAt: number
  lastHealAt: number
  lastMendAt: number
  lastPearlAt: number
  lastWindChargeAt: number
  lastBowAt: number
}

function distance(a: Vec3Like, b: Vec3Like): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function lastActionAt(actions: readonly OpponentAction[], type: OpponentActionType): number {
  for (let index = actions.length - 1; index >= 0; index -= 1) {
    if (actions[index].type === type) return actions[index].at
  }
  return 0
}

export class OpponentModel {
  private samples: OpponentSample[] = []
  private actions: OpponentAction[] = []

  constructor(public readonly key: string, private readonly windowMs = 8000) {}

  observe(sample: OpponentSample): void {
    if (!sample?.position || !Number.isFinite(sample.at)) return
    this.samples.push(sample)
    this.prune(sample.at)
  }

  recordAction(type: OpponentActionType, at: number): void {
    if (!Number.isFinite(at)) return
    this.actions.push({ type, at })
    this.prune(at)
  }

  private prune(at: number): void {
    const cutoff = at - this.windowMs
    this.samples = this.samples.filter(sample => sample.at >= cutoff).slice(-120)
    this.actions = this.actions.filter(action => action.at >= cutoff).slice(-160)
  }

  summary(at: number): OpponentSummary {
    this.prune(at)
    const samples = this.samples
    const first = samples[0]
    const latest = samples[samples.length - 1]
    if (!first || !latest) {
      return {
        key: this.key,
        samples: 0,
        durationMs: 0,
        confidence: 0,
        pattern: 'unknown',
        comboPattern: 'unknown',
        range: Infinity,
        closingSpeed: 0,
        velocity: { x: 0, y: 0, z: 0 },
        lateralSign: 0,
        airborne: false,
        health: null,
        heldItem: '',
        attacksRecent: 0,
        critShare: 0,
        lastAttackAt: 0,
        lastCritAt: 0,
        lastShieldAt: 0,
        lastHealAt: 0,
        lastMendAt: 0,
        lastPearlAt: 0,
        lastWindChargeAt: 0,
        lastBowAt: 0
      }
    }

    const durationMs = Math.max(0, latest.at - first.at)
    const seconds = Math.max(0.05, durationMs / 1000)
    const measuredVelocity = latest.velocity || {
      x: (latest.position.x - first.position.x) / seconds,
      y: (latest.position.y - first.position.y) / seconds,
      z: (latest.position.z - first.position.z) / seconds
    }

    let range = Infinity
    let closingSpeed = 0
    let sideChanges = 0
    let lastSide: -1 | 0 | 1 = 0
    let latestSide: -1 | 0 | 1 = 0
    let jumps = 0
    let airborneSamples = 0
    let previous = first

    if (latest.observerPosition) range = distance(latest.position, latest.observerPosition)
    for (let index = 1; index < samples.length; index += 1) {
      const current = samples[index]
      const dt = Math.max(0.02, (current.at - previous.at) / 1000)
      if (current.observerPosition && previous.observerPosition) {
        const previousRange = distance(previous.position, previous.observerPosition)
        const currentRange = distance(current.position, current.observerPosition)
        if (index === samples.length - 1) closingSpeed = (previousRange - currentRange) / dt
        const bearingX = previous.position.x - previous.observerPosition.x
        const bearingZ = previous.position.z - previous.observerPosition.z
        const bearingLength = Math.hypot(bearingX, bearingZ)
        if (bearingLength > 0.05) {
          const perpendicularX = -bearingZ / bearingLength
          const perpendicularZ = bearingX / bearingLength
          const lateral = ((current.position.x - previous.position.x) * perpendicularX +
            (current.position.z - previous.position.z) * perpendicularZ) / dt
          if (Math.abs(lateral) > 0.08) {
            const side: -1 | 1 = lateral > 0 ? 1 : -1
            if (lastSide && side !== lastSide) sideChanges += 1
            lastSide = side
            latestSide = side
          }
        }
      }
      if (previous.onGround === true && current.onGround === false &&
        current.position.y - previous.position.y > 0.015) jumps += 1
      if (current.onGround === false) airborneSamples += 1
      previous = current
    }

    let pattern: MovementPattern = 'unknown'
    if (samples.length >= 4 && durationMs >= 250) {
      if (jumps >= 2 && sideChanges >= 1) pattern = 'jump-strafe'
      else if (sideChanges >= 2) pattern = 'strafe'
      else if (jumps >= 2 || airborneSamples >= Math.max(2, Math.floor(samples.length / 3))) pattern = 'jump'
      else if (closingSpeed < -0.6) pattern = 'retreating'
      else pattern = 'linear'
    }

    const recentAttacks = this.actions.filter(action =>
      (action.type === 'attack' || action.type === 'crit') && at - action.at <= 2000)
    const comboAttacks = this.actions.filter(action =>
      (action.type === 'attack' || action.type === 'crit') && at - action.at <= 4000)
    const crits = recentAttacks.filter(action => action.type === 'crit').length
    let comboPattern: ComboPattern = 'unknown'
    if (comboAttacks.length) {
      comboPattern = recentAttacks.length >= 3 ? 'combo' : comboAttacks.length >= 2 ? 'pressure' : 'single'
    }

    const sampleConfidence = clamp01(samples.length / 12)
    const timeConfidence = clamp01(durationMs / 2000)
    const actionConfidence = clamp01(comboAttacks.length / 4)
    const confidence = clamp01(sampleConfidence * 0.45 + timeConfidence * 0.4 + actionConfidence * 0.15)

    return {
      key: this.key,
      samples: samples.length,
      durationMs,
      confidence,
      pattern,
      comboPattern,
      range,
      closingSpeed,
      velocity: measuredVelocity,
      lateralSign: latestSide,
      airborne: latest.onGround === false,
      health: latest.health ?? null,
      heldItem: latest.heldItem || '',
      attacksRecent: recentAttacks.length,
      critShare: recentAttacks.length ? crits / recentAttacks.length : 0,
      lastAttackAt: lastActionAt(this.actions, 'attack'),
      lastCritAt: lastActionAt(this.actions, 'crit'),
      lastShieldAt: lastActionAt(this.actions, 'shield'),
      lastHealAt: lastActionAt(this.actions, 'heal'),
      lastMendAt: lastActionAt(this.actions, 'mend'),
      lastPearlAt: lastActionAt(this.actions, 'pearl'),
      lastWindChargeAt: lastActionAt(this.actions, 'wind-charge'),
      lastBowAt: lastActionAt(this.actions, 'bow')
    }
  }
}

export class OpponentTracker {
  private readonly models = new Map<string, OpponentModel>()

  constructor(private readonly windowMs = 8000) {}

  private model(key: string): OpponentModel {
    let model = this.models.get(key)
    if (!model) {
      model = new OpponentModel(key, this.windowMs)
      this.models.set(key, model)
    }
    return model
  }

  observe(key: string, sample: OpponentSample): void {
    this.model(key).observe(sample)
  }

  recordAction(key: string, type: OpponentActionType, at: number): void {
    this.model(key).recordAction(type, at)
  }

  summary(key: string, at: number): OpponentSummary {
    return this.model(key).summary(at)
  }

  prune(at: number): void {
    for (const [key, model] of this.models) {
      if (model.summary(at).samples === 0) this.models.delete(key)
    }
  }
}
