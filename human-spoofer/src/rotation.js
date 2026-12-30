'use strict'

const {
  clamp,
  degreesPerCount,
  wrapDegrees360,
  shortestDeltaDegrees,
  randomInt,
  gcdArray,
  nowMs
} = require('./util')

// A human mouse reports integer counts; Minecraft turns those into a rotation
// delta that is always an exact multiple of the configured sensitivity's
// degrees-per-count. Anti-cheat "GCD checks" look at outgoing look packets and
// fail clients that emit arbitrary floats. This quantizer keeps every sent
// yaw/pitch change on that grid while preserving the average motion through an
// error accumulator, so small aim corrections build up and then snap - exactly
// how a low-sensitivity human mouse behaves.

const SAMPLE_LIMIT = 64

class RotationSpoofer {
  constructor (config = {}) {
    this.enabled = config.enabled !== false
    this.quantize = config.quantizeGcd !== false
    this.sensitivity = clamp(Number(config.mouseSensitivity ?? 0.5), 0.02, 1)
    this.step = degreesPerCount(this.sensitivity)
    this.tremorPixels = Math.max(0, Math.floor(Number(config.tremorPixels) || 0))

    this.lastRawYaw = null
    this.lastRawPitch = null
    this.outYaw = null
    this.outPitch = null
    this.yawError = 0
    this.pitchError = 0

    this.packets = 0
    this.delivered = 0
    this.lastPacketAt = 0
    this.lastDeltaPixels = 0
    this.deltaSteps = []
  }

  // Called by the owner whenever the packet stream is interrupted, so the next
  // packet re-anchors on the grid instead of applying a huge catch-up delta.
  reset () {
    this.lastRawYaw = null
    this.lastRawPitch = null
    this.outYaw = null
    this.outPitch = null
    this.yawError = 0
    this.pitchError = 0
  }

  configure (config = {}) {
    if (typeof config.enabled === 'boolean') this.enabled = config.enabled
    if (typeof config.quantizeGcd === 'boolean') this.quantize = config.quantizeGcd
    const sensitivity = Number(config.mouseSensitivity)
    if (Number.isFinite(sensitivity)) {
      this.sensitivity = clamp(sensitivity, 0.02, 1)
      this.step = degreesPerCount(this.sensitivity)
    }
    if (config.tremorPixels != null) this.tremorPixels = Math.max(0, Math.floor(Number(config.tremorPixels) || 0))
  }

  // Returns a new packet object; the input packet is not mutated.
  spoof (packet) {
    if (!this.enabled || !this.quantize) return packet
    const yaw = Number(packet.yaw)
    const pitch = Number(packet.pitch)
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return packet

    this.packets++
    const step = this.step

    const rawYawDelta = this.lastRawYaw === null ? 0 : shortestDeltaDegrees(yaw, this.lastRawYaw)
    const rawPitchDelta = this.lastRawPitch === null ? 0 : pitch - this.lastRawPitch
    this.lastRawYaw = yaw
    this.lastRawPitch = pitch

    if (this.outYaw === null || this.outPitch === null) {
      // First packet after a reset: anchor the absolute angle on the grid.
      this.outYaw = wrapDegrees360(Math.round(yaw / step) * step)
      this.outPitch = clamp(Math.round(pitch / step) * step, -90, 90)
      this.yawError = shortestDeltaDegrees(yaw, this.outYaw)
      this.pitchError = pitch - this.outPitch
      this.lastDeltaPixels = 0
    } else {
      this.yawError += rawYawDelta
      let yawPixels = Math.round(this.yawError / step)
      this.yawError -= yawPixels * step

      this.pitchError += rawPitchDelta
      let pitchPixels = Math.round(this.pitchError / step)
      this.pitchError -= pitchPixels * step

      // Optional hand tremor, expressed in whole mouse counts so the GCD grid
      // is never broken by sub-count noise.
      if (this.tremorPixels > 0) {
        if (Math.random() < 0.5) yawPixels += randomInt(-this.tremorPixels, this.tremorPixels)
        if (Math.random() < 0.3) pitchPixels += randomInt(-this.tremorPixels, this.tremorPixels)
      }

      this.outYaw = wrapDegrees360(this.outYaw + yawPixels * step)
      this.outPitch = clamp(this.outPitch + pitchPixels * step, -90, 90)
      this.lastDeltaPixels = Math.abs(yawPixels)

      if (this.deltaSteps.length >= SAMPLE_LIMIT) this.deltaSteps.shift()
      this.deltaSteps.push(Math.abs(yawPixels))
    }

    this.delivered++
    this.lastPacketAt = nowMs()

    return {
      ...packet,
      yaw: Math.fround(this.outYaw),
      pitch: Math.fround(this.outPitch)
    }
  }

  stats () {
    const samples = this.deltaSteps.filter(value => value > 0)
    const stepGcd = samples.length ? gcdArray(samples) : 0
    return {
      enabled: this.enabled,
      quantizeGcd: this.quantize,
      sensitivity: this.sensitivity,
      stepDegrees: Number(this.step.toFixed(6)),
      packets: this.packets,
      delivered: this.delivered,
      lastDeltaPixels: this.lastDeltaPixels,
      lastDeltaDegrees: Number((this.lastDeltaPixels * this.step).toFixed(4)),
      gcdPixels: stepGcd,
      effectiveGcdDegrees: Number((stepGcd * this.step).toFixed(6)),
      samples: samples.length,
      medianPixels: median(samples)
    }
  }
}

function median (values) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : Number(((sorted[middle - 1] + sorted[middle]) / 2).toFixed(2))
}

module.exports = { RotationSpoofer }