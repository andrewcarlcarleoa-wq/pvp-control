'use strict'

// Shared math and small helpers. No external dependencies.

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

function clamp (value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value))
}

function randomBetween (minimum, maximum) {
  return minimum + Math.random() * (maximum - minimum)
}

function randomInt (minimum, maximum) {
  const low = Math.ceil(minimum)
  const high = Math.floor(maximum)
  if (high <= low) return low
  return low + Math.floor(Math.random() * (high - low + 1))
}

function sleep (milliseconds) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, milliseconds)))
}

// Vanilla mouse sensitivity -> degrees of rotation per mouse count.
// Entity.turn() multiplies the raw count by 0.15, and the mouse multiplier is
// ((sensitivity * 0.6 + 0.2) ^ 3) * 8.
function degreesPerCount (sensitivity) {
  const s = clamp(Number(sensitivity) || 0, 0, 1)
  const f = s * 0.6 + 0.2
  return f * f * f * 8.0 * 0.15
}

// Notchian yaw is sent in degrees and may leave the protocol range; keep it in [0, 360).
function wrapDegrees360 (degrees) {
  const wrapped = degrees % 360
  return wrapped < 0 ? wrapped + 360 : wrapped
}

// Shortest signed delta from `from` to `to`, in degrees.
function shortestDeltaDegrees (to, from) {
  let delta = (to - from) % 360
  if (delta > 180) delta -= 360
  else if (delta < -180) delta += 360
  return delta
}

function gcd (a, b) {
  let x = Math.abs(a)
  let y = Math.abs(b)
  while (y > 1e-9) {
    const next = x % y
    x = y
    y = next
  }
  return x
}

function gcdArray (values) {
  return values.reduce((current, value) => gcd(current, value), 0)
}

function nowMs () {
  return Date.now()
}

module.exports = {
  DEG_TO_RAD,
  RAD_TO_DEG,
  clamp,
  randomBetween,
  randomInt,
  sleep,
  degreesPerCount,
  wrapDegrees360,
  shortestDeltaDegrees,
  gcd,
  gcdArray,
  nowMs
}