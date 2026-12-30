'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { RotationSpoofer } = require('../src/rotation')
const { degreesPerCount, wrapDegrees360, shortestDeltaDegrees } = require('../src/util')

test('degreesPerCount matches the vanilla sensitivity curve', () => {
  assert.ok(Math.abs(degreesPerCount(0.5) - 0.15) < 1e-9)
  assert.ok(Math.abs(degreesPerCount(1.0) - 0.6144) < 1e-9)
  assert.ok(Math.abs(degreesPerCount(0) - 0.0096) < 1e-9)
  assert.ok(degreesPerCount(2) === degreesPerCount(1), 'out-of-range sensitivity is clamped')
})

test('wrap and shortest delta are stable', () => {
  assert.ok(Math.abs(wrapDegrees360(-10) - 350) < 1e-9)
  assert.ok(Math.abs(wrapDegrees360(370) - 10) < 1e-9)
  assert.ok(Math.abs(shortestDeltaDegrees(350, 10) - -20) < 1e-9)
  assert.ok(Math.abs(shortestDeltaDegrees(10, 350) - 20) < 1e-9)
})

test('first spoofed packet anchors to the sensitivity grid', () => {
  const spoofer = new RotationSpoofer({ mouseSensitivity: 0.5 })
  const out = spoofer.spoof({ yaw: 123.4567, pitch: 12.3456 })
  const step = spoofer.step
  // Compare the unrounded grid values; the wire packet carries Math.fround noise.
  const yawCounts = spoofer.outYaw / step
  assert.ok(Math.abs(yawCounts - Math.round(yawCounts)) < 1e-9)
  const pitchCounts = spoofer.outPitch / step
  assert.ok(Math.abs(pitchCounts - Math.round(pitchCounts)) < 1e-9)
  assert.ok(Number.isFinite(out.yaw) && Number.isFinite(out.pitch))
})

test('every spoofed delta is a whole number of mouse counts', () => {
  const spoofer = new RotationSpoofer({ mouseSensitivity: 0.5 })
  let yaw = 0
  let pitch = 0
  let lastYaw = null
  let lastPitch = null
  let samples = 0

  for (let index = 0; index < 200; index++) {
    yaw = wrapDegrees360(yaw + (Math.random() - 0.5) * 1.7)
    pitch = Math.max(-89, Math.min(89, pitch + (Math.random() - 0.5) * 0.9))
    const out = spoofer.spoof({ yaw, pitch })
    if (lastYaw !== null) {
      const yawDelta = shortestDeltaDegrees(out.yaw, lastYaw)
      const counts = yawDelta / spoofer.step
      assert.ok(Math.abs(counts - Math.round(counts)) < 1e-3, `yaw delta ${yawDelta} is off-grid`)
      const pitchDelta = out.pitch - lastPitch
      const pitchCounts = pitchDelta / spoofer.step
      assert.ok(Math.abs(pitchCounts - Math.round(pitchCounts)) < 1e-3, `pitch delta ${pitchDelta} is off-grid`)
      samples++
    }
    lastYaw = out.yaw
    lastPitch = out.pitch
  }

  assert.ok(samples > 150)
  assert.ok(spoofer.stats().effectiveGcdDegrees > 0)
})

test('pitch stays inside the protocol range', () => {
  const spoofer = new RotationSpoofer({ mouseSensitivity: 0.3 })
  for (let index = 0; index < 50; index++) {
    const out = spoofer.spoof({ yaw: index * 3, pitch: 89 + index })
    assert.ok(out.pitch <= 90.0001)
    const down = spoofer.spoof({ yaw: index * 3, pitch: -89 - index })
    assert.ok(down.pitch >= -90.0001)
  }
})

test('disabled quantizer passes the packet through', () => {
  const spoofer = new RotationSpoofer({ mouseSensitivity: 0.5, quantizeGcd: false })
  const packet = { yaw: 12.3456789, pitch: 4.56789, other: 'kept' }
  const out = spoofer.spoof(packet)
  assert.equal(out, packet)
})

test('reset re-anchors instead of accumulating a giant delta', () => {
  const spoofer = new RotationSpoofer({ mouseSensitivity: 0.5 })
  spoofer.spoof({ yaw: 10, pitch: 5 })
  spoofer.reset()
  const out = spoofer.spoof({ yaw: 190, pitch: -30 })
  // The wire value is Math.fround'ed (float32), so allow float32 epsilon rather
  // than double precision. The internal grid value is exact.
  const internalCounts = spoofer.outYaw / spoofer.step
  assert.ok(Math.abs(internalCounts - Math.round(internalCounts)) < 1e-9)
  const yawCounts = out.yaw / spoofer.step
  assert.ok(Math.abs(yawCounts - Math.round(yawCounts)) < 1e-3)
})