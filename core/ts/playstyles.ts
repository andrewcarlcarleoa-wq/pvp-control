export type StrafeSide = 'left' | 'right'
export type ComboPreference = 0 | 1 | 2

export interface PlaystyleDefinition {
  id: number
  key: string
  name: string
  family: string
  variant: string
  aggression: number
  spacingBias: number
  preferredStrafeSide: StrafeSide
  comboPreference: ComboPreference
  reactionScale: number
  aimJitter: number
  verticalJitter: number
  trackingLagSeconds: number
  yawTurnDegreesPerSecond: number
  pitchTurnDegreesPerSecond: number
  turnAccelerationDegreesPerSecond2: number
  turnResponsiveness: number
  maxAimStep: number
  strafeHoldProbability: number
  strafeTempo: number
  punishBias: number
  retreatBias: number
  predictionLeadSeconds: number
}

interface FamilySeed {
  key: string
  name: string
  aggression: number
  spacingBias: number
  side: StrafeSide
  combo: ComboPreference
  reaction: number
  aim: number
  vertical: number
  lag: number
  yaw: number
  pitch: number
  acceleration: number
  response: number
  step: number
  hold: number
  tempo: number
  punish: number
  retreat: number
  lead: number
}

interface VariantSeed {
  key: string
  name: string
  aggression?: number
  spacing?: number
  side?: StrafeSide
  combo?: ComboPreference
  reaction?: number
  aim?: number
  vertical?: number
  lag?: number
  yaw?: number
  pitch?: number
  acceleration?: number
  response?: number
  step?: number
  hold?: number
  tempo?: number
  punish?: number
  retreat?: number
  lead?: number
}

const FAMILIES: readonly FamilySeed[] = [
  { key: 'duelist', name: 'Duelist', aggression: 1.00, spacingBias: 0.00, side: 'right', combo: 2, reaction: 1.00, aim: 0.016, vertical: 0.011, lag: 0.045, yaw: 570, pitch: 450, acceleration: 2500, response: 12, step: 0.62, hold: 0.12, tempo: 1.00, punish: 0.72, retreat: 0.85, lead: 0.12 },
  { key: 'berserker', name: 'Berserker', aggression: 1.18, spacingBias: -0.10, side: 'right', combo: 1, reaction: 0.92, aim: 0.018, vertical: 0.012, lag: 0.035, yaw: 640, pitch: 500, acceleration: 2900, response: 14, step: 0.72, hold: 0.07, tempo: 0.86, punish: 0.92, retreat: 0.55, lead: 0.10 },
  { key: 'counter', name: 'Counter-puncher', aggression: 0.96, spacingBias: 0.06, side: 'left', combo: 2, reaction: 1.04, aim: 0.014, vertical: 0.010, lag: 0.050, yaw: 550, pitch: 440, acceleration: 2350, response: 11, step: 0.58, hold: 0.18, tempo: 1.08, punish: 0.98, retreat: 0.78, lead: 0.14 },
  { key: 'skirmisher', name: 'Skirmisher', aggression: 0.92, spacingBias: 0.18, side: 'left', combo: 0, reaction: 0.98, aim: 0.019, vertical: 0.013, lag: 0.055, yaw: 610, pitch: 470, acceleration: 2700, response: 13, step: 0.68, hold: 0.10, tempo: 0.92, punish: 0.70, retreat: 0.90, lead: 0.15 },
  { key: 'interceptor', name: 'Interceptor', aggression: 1.08, spacingBias: -0.03, side: 'right', combo: 1, reaction: 0.96, aim: 0.016, vertical: 0.011, lag: 0.040, yaw: 620, pitch: 480, acceleration: 2800, response: 13, step: 0.68, hold: 0.08, tempo: 0.90, punish: 0.86, retreat: 0.68, lead: 0.17 },
  { key: 'sentinel', name: 'Sentinel', aggression: 0.88, spacingBias: 0.12, side: 'left', combo: 2, reaction: 1.08, aim: 0.013, vertical: 0.010, lag: 0.052, yaw: 530, pitch: 430, acceleration: 2250, response: 10, step: 0.55, hold: 0.20, tempo: 1.12, punish: 0.66, retreat: 0.96, lead: 0.13 },
  { key: 'controller', name: 'Controller', aggression: 0.98, spacingBias: 0.08, side: 'right', combo: 0, reaction: 1.02, aim: 0.017, vertical: 0.012, lag: 0.048, yaw: 580, pitch: 460, acceleration: 2500, response: 12, step: 0.60, hold: 0.16, tempo: 1.04, punish: 0.82, retreat: 0.82, lead: 0.14 },
  { key: 'mace-diver', name: 'Mace Diver', aggression: 1.14, spacingBias: -0.08, side: 'right', combo: 2, reaction: 0.94, aim: 0.017, vertical: 0.013, lag: 0.036, yaw: 680, pitch: 540, acceleration: 3100, response: 15, step: 0.78, hold: 0.06, tempo: 0.84, punish: 0.94, retreat: 0.62, lead: 0.11 },
  { key: 'support', name: 'Support', aggression: 0.90, spacingBias: 0.10, side: 'left', combo: 1, reaction: 1.03, aim: 0.015, vertical: 0.011, lag: 0.050, yaw: 560, pitch: 445, acceleration: 2400, response: 11, step: 0.58, hold: 0.17, tempo: 1.06, punish: 0.74, retreat: 0.88, lead: 0.14 },
  { key: 'opportunist', name: 'Opportunist', aggression: 1.04, spacingBias: -0.02, side: 'right', combo: 2, reaction: 0.97, aim: 0.015, vertical: 0.010, lag: 0.042, yaw: 600, pitch: 470, acceleration: 2650, response: 13, step: 0.66, hold: 0.11, tempo: 0.96, punish: 1.00, retreat: 0.72, lead: 0.16 }
]

const VARIANTS: readonly VariantSeed[] = [
  { key: 'anchor', name: 'Anchor', aggression: -0.03, hold: 0.05, tempo: 0.06, retreat: 0.04 },
  { key: 'swift', name: 'Swift', reaction: -0.06, yaw: 35, pitch: 25, acceleration: 220, tempo: -0.06, lead: -0.01 },
  { key: 'patient', name: 'Patient', aggression: -0.05, reaction: 0.07, aim: -0.002, hold: 0.06, tempo: 0.10, punish: -0.04 },
  { key: 'relentless', name: 'Relentless', aggression: 0.08, spacing: -0.04, reaction: -0.03, hold: -0.03, tempo: -0.08, retreat: -0.10 },
  { key: 'left', name: 'Left-handed', side: 'left', spacing: 0.01, hold: 0.02 },
  { key: 'right', name: 'Right-handed', side: 'right', spacing: -0.01, tempo: -0.02 },
  { key: 'close', name: 'Close-quarters', aggression: 0.04, spacing: -0.08, combo: 1, yaw: 20, step: 0.04, lead: -0.01 },
  { key: 'wide', name: 'Wide-angle', aggression: -0.02, spacing: 0.10, combo: 0, lag: 0.008, hold: 0.04, lead: 0.02 },
  { key: 'feinting', name: 'Feinting', aggression: 0.02, reaction: 0.03, hold: 0.12, tempo: 0.18, punish: 0.04, lead: 0.01 },
  { key: 'precise', name: 'Precise', aggression: 0.01, reaction: 0.04, aim: -0.005, vertical: -0.004, lag: -0.008, response: -1, step: -0.08, punish: 0.05 }
]

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value))
}

function round(value: number, places = 4): number {
  const scale = Math.pow(10, places)
  return Math.round(value * scale) / scale
}

function makeStyle(family: FamilySeed, familyIndex: number, variant: VariantSeed, variantIndex: number): PlaystyleDefinition {
  return {
    id: familyIndex * VARIANTS.length + variantIndex + 1,
    key: `${family.key}-${variant.key}`,
    name: `${family.name} ${variant.name}`,
    family: family.key,
    variant: variant.key,
    aggression: round(clamp(family.aggression + (variant.aggression || 0), 0.72, 1.32)),
    spacingBias: round(clamp(family.spacingBias + (variant.spacing || 0), -0.25, 0.35)),
    preferredStrafeSide: variant.side || family.side,
    comboPreference: variant.combo ?? family.combo,
    reactionScale: round(clamp(family.reaction + (variant.reaction || 0), 0.78, 1.22)),
    aimJitter: round(clamp(family.aim + (variant.aim || 0), 0.006, 0.028)),
    verticalJitter: round(clamp(family.vertical + (variant.vertical || 0), 0.004, 0.020)),
    trackingLagSeconds: round(clamp(family.lag + (variant.lag || 0), 0.020, 0.085)),
    yawTurnDegreesPerSecond: Math.round(clamp(family.yaw + (variant.yaw || 0), 440, 760)),
    pitchTurnDegreesPerSecond: Math.round(clamp(family.pitch + (variant.pitch || 0), 360, 610)),
    turnAccelerationDegreesPerSecond2: Math.round(clamp(family.acceleration + (variant.acceleration || 0), 1800, 3800)),
    turnResponsiveness: Math.round(clamp(family.response + (variant.response || 0), 8, 17)),
    maxAimStep: round(clamp(family.step + (variant.step || 0), 0.38, 0.88)),
    strafeHoldProbability: round(clamp(family.hold + (variant.hold || 0), 0.03, 0.38)),
    strafeTempo: round(clamp(family.tempo + (variant.tempo || 0), 0.68, 1.42)),
    punishBias: round(clamp(family.punish + (variant.punish || 0), 0.45, 1.15)),
    retreatBias: round(clamp(family.retreat + (variant.retreat || 0), 0.40, 1.10)),
    predictionLeadSeconds: round(clamp(family.lead + (variant.lead || 0), 0.06, 0.24))
  }
}

export const PLAYSTYLES: readonly PlaystyleDefinition[] = Object.freeze(
  FAMILIES.flatMap((family, familyIndex) =>
    VARIANTS.map((variant, variantIndex) => makeStyle(family, familyIndex, variant, variantIndex))
  )
)

export const PLAYSTYLE_COUNT = PLAYSTYLES.length

// Explicit assignments are configuration, not a hash of the username. The other
// 95 styles remain available as the fleet expands.
export const DEFAULT_FLEET_STYLE_KEYS: Readonly<Record<string, string>> = Object.freeze({
  ours: 'berserker-precise',
  mia: 'skirmisher-left',
  eddie: 'interceptor-relentless',
  dash: 'counter-patient',
  jsk: 'duelist-feinting'
})

export function getPlaystyle(reference: number | string): PlaystyleDefinition {
  if (typeof reference === 'number' && Number.isInteger(reference)) {
    const style = PLAYSTYLES[reference - 1]
    if (style) return style
  }
  const key = String(reference || '').toLowerCase()
  const style = PLAYSTYLES.find(candidate => candidate.key === key || candidate.name.toLowerCase() === key)
  if (!style) throw new Error(`unknown playstyle '${reference}'`)
  return style
}

export function playstyleSignature(style: PlaystyleDefinition): string {
  return JSON.stringify([
    style.aggression,
    style.spacingBias,
    style.preferredStrafeSide,
    style.comboPreference,
    style.reactionScale,
    style.aimJitter,
    style.verticalJitter,
    style.trackingLagSeconds,
    style.yawTurnDegreesPerSecond,
    style.pitchTurnDegreesPerSecond,
    style.turnAccelerationDegreesPerSecond2,
    style.turnResponsiveness,
    style.maxAimStep,
    style.strafeHoldProbability,
    style.strafeTempo,
    style.punishBias,
    style.retreatBias,
    style.predictionLeadSeconds
  ])
}

export function validatePlaystyleRegistry(styles: readonly PlaystyleDefinition[] = PLAYSTYLES): void {
  if (styles.length !== 100) throw new Error(`expected 100 playstyles, found ${styles.length}`)
  for (const field of ['id', 'key', 'name'] as const) {
    const values = new Set(styles.map(style => String(style[field])))
    if (values.size !== styles.length) throw new Error(`duplicate playstyle ${field}`)
  }
  const signatures = new Set(styles.map(playstyleSignature))
  if (signatures.size !== styles.length) {
    throw new Error(`playstyles must have unique behavior signatures (${signatures.size}/${styles.length})`)
  }
}

export function nearestPlaystyle(legacy: {
  baseAggression?: number
  spacingBias?: number
  comboPreference?: number
  preferredStrafeSide?: string
} = {}): PlaystyleDefinition {
  const aggression = Number.isFinite(legacy.baseAggression) ? Number(legacy.baseAggression) : 1
  const spacing = Number.isFinite(legacy.spacingBias) ? Number(legacy.spacingBias) : 0
  let best = PLAYSTYLES[0]
  let bestScore = Infinity
  for (const style of PLAYSTYLES) {
    let score = Math.abs(style.aggression - aggression) * 4 + Math.abs(style.spacingBias - spacing) * 3
    if (legacy.comboPreference != null && style.comboPreference !== legacy.comboPreference) score += 0.35
    if (legacy.preferredStrafeSide && style.preferredStrafeSide !== legacy.preferredStrafeSide) score += 0.12
    if (score < bestScore) {
      best = style
      bestScore = score
    }
  }
  return best
}

export function resolvePlaystyle(config: {
  styleKey?: string
  styleId?: number
  baseAggression?: number
  spacingBias?: number
  comboPreference?: number
  preferredStrafeSide?: string
} = {}): PlaystyleDefinition {
  if (config.styleKey) return getPlaystyle(config.styleKey)
  if (config.styleId != null) return getPlaystyle(config.styleId)
  return nearestPlaystyle(config)
}

export function humanizeConfigForStyle<T extends Record<string, unknown>>(base: T, style: PlaystyleDefinition): T & {
  playstyleKey: string
  reactionScale: number
  aimJitter: number
  verticalJitter: number
  trackingLagSeconds: number
  yawTurnDegreesPerSecond: number
  pitchTurnDegreesPerSecond: number
  turnAccelerationDegreesPerSecond2: number
  turnResponsiveness: number
  maxAimStep: number
} {
  return {
    ...base,
    playstyleKey: style.key,
    reactionScale: style.reactionScale,
    aimJitter: style.aimJitter,
    verticalJitter: style.verticalJitter,
    trackingLagSeconds: style.trackingLagSeconds,
    yawTurnDegreesPerSecond: style.yawTurnDegreesPerSecond,
    pitchTurnDegreesPerSecond: style.pitchTurnDegreesPerSecond,
    turnAccelerationDegreesPerSecond2: style.turnAccelerationDegreesPerSecond2,
    turnResponsiveness: style.turnResponsiveness,
    maxAimStep: style.maxAimStep
  }
}

export function assertUniqueFleetStyles(assignments: Readonly<Record<string, string>>): void {
  const seen = new Map<string, string>()
  for (const [bot, reference] of Object.entries(assignments)) {
    const style = getPlaystyle(reference)
    const previous = seen.get(style.key)
    if (previous) throw new Error(`bots '${previous}' and '${bot}' share playstyle '${style.key}'`)
    seen.set(style.key, bot)
  }
}
