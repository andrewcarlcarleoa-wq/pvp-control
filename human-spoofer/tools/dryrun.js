'use strict'

// Offline verification: feed synthetic aim through the rotation spoofer and
// compare the mouse-count GCD of the raw stream against the spoofed stream.
//
//   node tools/dryrun.js [sensitivity] [packets]
//
// A human mouse produces deltas whose GCD equals the sensitivity's
// degrees-per-count (one mouse count). Unspoofed bot aim has a GCD near zero
// because its deltas are arbitrary floats. This prints both so you can see the
// signature change.

const { RotationSpoofer } = require('../src/rotation')
const { degreesPerCount, wrapDegrees360, shortestDeltaDegrees, gcdArray } = require('../src/util')

const sensitivity = Number(process.argv[2]) || 0.5
const count = Number(process.argv[3]) || 240

const spoofer = new RotationSpoofer({ mouseSensitivity: sensitivity, quantizeGcd: true })
const step = degreesPerCount(sensitivity)

// Simulate a tracking aim loop: yaw drifts toward a moving target with noise,
// pitch bobs. Small per-frame deltas are the case that a GCD check catches.
let yaw = 42
let pitch = 8
let targetYaw = 42
const raw = []
const spoofed = []
let previousSpoofed = null

for (let frame = 0; frame < count; frame++) {
  // Target moves, aim lags slightly, plus hand-ish noise. Pure floats.
  targetYaw += (Math.random() - 0.48) * 0.9
  targetYaw = wrapDegrees360(targetYaw)
  const error = shortestDeltaDegrees(targetYaw, yaw)
  yaw = wrapDegrees360(yaw + error * (0.18 + Math.random() * 0.12) + (Math.random() - 0.5) * 0.05)
  pitch = Math.max(-60, Math.min(60, pitch + (Math.random() - 0.5) * 0.08))

  raw.push(yaw)
  const out = spoofer.spoof({ yaw, pitch })
  spoofed.push(out.yaw)
  if (previousSpoofed !== null) {
    spoofed[spoofed.length - 1] = out.yaw
  }
  previousSpoofed = out.yaw
}

function deltas (values) {
  const result = []
  for (let i = 1; i < values.length; i++) {
    const delta = Math.abs(shortestDeltaDegrees(values[i], values[i - 1]))
    if (delta > 1e-9) result.push(delta)
  }
  return result
}

// GCD in "mouse counts": divide each delta by degrees-per-count, then take the
// GCD of the integer counts that survive rounding noise.
function countsGcd (values) {
  const counts = deltas(values)
    .map(delta => delta / step)
    .filter(countsValue => Math.abs(countsValue - Math.round(countsValue)) < 1e-3)
    .map(Math.round)
    .filter(value => value > 0)
  if (!counts.length) return { gcd: 0, exact: 0, total: deltas(values).length }
  return { gcd: gcdArray(counts), exact: counts.length, total: deltas(values).length }
}

function summarize (label, values) {
  const { gcd, exact, total } = countsGcd(values)
  const offGrid = total - exact
  console.log(`${label}`)
  console.log(`  deltas            ${total}`)
  console.log(`  on the mouse grid ${exact} (${((exact / total) * 100).toFixed(1)}%)`)
  console.log(`  off the grid      ${offGrid}`)
  console.log(`  GCD (counts)      ${gcd || 'n/a'}`)
  console.log(`  GCD (degrees)     ${gcd ? (gcd * step).toFixed(6) : 'n/a'}`)
}

console.log(`sensitivity ${sensitivity}  ->  ${step.toFixed(6)} deg/mouse-count`)
console.log(`frames      ${count}\n`)
summarize('raw aim (what an unspoofed bot sends)', raw)
console.log()
summarize('spoofed aim (what the server receives)', spoofed)
console.log()
console.log(`step degrees/count: ${step.toFixed(6)}`)
