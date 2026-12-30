'use strict'

const fs = require('fs')

const args = process.argv.slice(2)
const logFile = args[args.indexOf('--log') + 1]
const run = Number(process.env.PVP_SUPERVISOR_RUN || 1)
fs.appendFileSync(logFile, `${JSON.stringify({ run, at: Date.now(), pid: process.pid })}\n`)
process.stdout.write(`fake bot online (run ${run})\n`)

let exited = false
function quit() {
  if (exited) return
  exited = true
  process.exit(0)
}

process.stdin.on('data', chunk => {
  if (/^(quit|exit)$/im.test(String(chunk))) quit()
})

if (run === 1) {
  setTimeout(quit, 30)
} else {
  setInterval(() => {}, 1000)
}
