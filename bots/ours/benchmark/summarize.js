#!/usr/bin/env node
// Summarize duel evidence without the classic misreadings:
// - [status] is sampled every 20 s, so it cannot show peak damage;
// - entityHurt counts shield blocks too, so it is not proof of damage;
// - kit-claim failures make a round invalid regardless of the kill count.
const fs = require('node:fs')
const path = require('node:path')

const resultDir = path.join(__dirname, 'results')
const filter = process.argv[2] || ''
const limit = Number(process.argv[3]) || 12

function numbers(log, pattern) {
  return [...log.matchAll(pattern)].map(match => Number(match[1])).filter(Number.isFinite)
}

const files = fs.readdirSync(resultDir)
  .filter(name => name.endsWith('.json') && name.includes(filter))
  // Filename order is not chronological (r10 sorts before r2).
  .sort((a, b) => fs.statSync(path.join(resultDir, a)).mtimeMs - fs.statSync(path.join(resultDir, b)).mtimeMs)
  .slice(-limit)

for (const file of files) {
  const base = file.replace(/\.json$/, '')
  const summary = JSON.parse(fs.readFileSync(path.join(resultDir, file), 'utf8'))
  const read = side => {
    const target = path.join(resultDir, `${base}-${side}.log`)
    return fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
  }
  const ours = read('ours')
  const mia = read('mia')
  const ourHp = numbers(ours, /\[health\] hp=([\d.]+)/g)
  const miaHp = numbers(mia, /\[health\] hp=([\d.]+)/g)
  const lastStats = [...ours.matchAll(/"stats":\{([^}]*)\}/g)].pop()?.[1] || ''
  const stat = name => Number(lastStats.match(new RegExp(`"${name}":(\\d+)`))?.[1] || 0)
  const min = values => values.length ? Math.min(...values).toFixed(1) : '-'
  const max = values => values.length ? Math.max(...values).toFixed(1) : '-'
  const valid = summary.valid ?? (summary.combatStarted && !summary.invalidMovement &&
    !summary.keepaliveTimeout && summary.ourKitClaimed !== false && summary.miaKitClaimed !== false)
  console.log([
    summary.label.padEnd(22),
    valid ? 'valid  ' : 'INVALID',
    `kills ${summary.ourKills}-${summary.miaKills}`,
    `ourHP ${min(ourHp)}-${max(ourHp)}`,
    `miaHP ${min(miaHp)}-${max(miaHp)}`,
    `swings ${stat('swings')}`,
    `crit ${stat('critSwings')}`,
    `attempts ${stat('attackAttempts')}`,
    `gap ${stat('gapples')}`,
    `pot ${stat('potions')}`,
    `buff ${stat('buffs')}`
  ].join(' | '))
}
