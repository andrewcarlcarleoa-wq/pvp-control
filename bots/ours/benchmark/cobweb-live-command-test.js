// Controlled mechanics test: place exactly one cobweb under our fighter,
// then remove it after the escape should have happened.
const { spawn } = require('node:child_process')
const path = require('node:path')

const ourName = process.env.OUR_BOT_NAME || `KSCobweb${Math.random().toString(16).slice(2, 6)}`
const miaName = process.env.MIA_BOT_NAME || `MSCobweb${Math.random().toString(16).slice(2, 6)}`
const root = path.resolve(__dirname, '..')
const env = {
  ...process.env,
  OUR_BOT_NAME: ourName,
  MIA_BOT_NAME: miaName,
  MIA_ROOT: '/media/yui/E67C15877C1553A1/lpk/MiaEldarth-working'
}

spawn(process.execPath, ['benchmark/make-configs.js'], { cwd: root, env, stdio: 'ignore' })
setTimeout(() => {
  const duel = spawn(process.execPath, ['benchmark/duel.js', 'smp', '70', 'smp-cobweb-live-command'], {
    cwd: root,
    env,
    stdio: 'inherit'
  })
  duel.on('exit', code => process.exit(code || 0))
}, 500)

function consoleCommand(command) {
  spawn(process.execPath, ['/tmp/opencode/webconsole-command.js', command], { stdio: 'ignore' })
}
setTimeout(() => consoleCommand(`execute at ${ourName} run setblock ~ ~ ~ cobweb`), 23000)
setTimeout(() => consoleCommand(`execute at ${ourName} run setblock ~ ~ ~ air`), 29000)
