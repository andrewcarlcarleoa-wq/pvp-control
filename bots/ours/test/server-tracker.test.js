const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { ServerTracker } = require('../dist/server-tracker')

test('server tracker logs in, retries 401, and snapshots without credentials', async () => {
  let loginCalls = 0
  let statsCalls = 0
  const server = http.createServer((req, res) => {
    if (req.url === '/api/csrf') {
      res.setHeader('Set-Cookie', 'session=ok; Path=/')
      res.end(JSON.stringify({ token: 'csrf-token' }))
      return
    }
    if (req.url === '/api/login') {
      loginCalls++
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        const parsed = JSON.parse(body)
        assert.equal(parsed.username, 'console-user')
        assert.equal(parsed.password, 'console-secret')
        assert.equal(parsed.csrf, 'csrf-token')
        res.end(JSON.stringify({ success: true }))
      })
      return
    }
    if (req.url === '/api/stats') {
      statsCalls++
      if (statsCalls === 1) {
        res.statusCode = 401
        res.end('{}')
        return
      }
      assert.equal(req.headers.cookie, 'session=ok')
      res.end(JSON.stringify({
        tps: 19.8,
        players: 1,
        maxPlayers: 20,
        playerList: [{ name: 'MiaEldarth' }]
      }))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const snapshotFile = path.join(os.tmpdir(), `server-tracker-${process.pid}.jsonl`)
  fs.rmSync(snapshotFile, { force: true })

  const bot = new EventEmitter()
  bot.username = 'TrackerBot'
  const combat = {
    status: () => ({ mode: 'smp', health: 18, target: 'MiaEldarth', targetDistance: '2.4', stats: { swings: 12 } })
  }
  const tracker = new ServerTracker(bot, {
    url: `http://127.0.0.1:${port}`,
    user: 'console-user',
    password: 'console-secret',
    snapshotFile
  }, combat)

  try {
    await tracker.start()
    tracker.stop()
    assert.equal(loginCalls, 2)
    assert.equal(statsCalls, 2)
    assert.equal(tracker.status().tps, 19.8)
    assert.deepEqual(tracker.status().playerNames, ['MiaEldarth'])
    const snapshot = fs.readFileSync(snapshotFile, 'utf8')
    assert.ok(snapshot.includes('MiaEldarth'))
    assert.ok(snapshot.includes('"swings":12'))
    assert.ok(!snapshot.includes('console-secret'))
    assert.ok(!snapshot.includes('session=ok'))
  } finally {
    tracker.stop()
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(snapshotFile, { force: true })
  }
})


test('tracker still schedules retries when the console is down at startup', async () => {
  const bot = new EventEmitter()
  bot.username = 'TrackerBot'
  const tracker = new ServerTracker(bot, {
    url: 'http://127.0.0.1:1',
    user: 'console-user',
    password: 'console-secret',
    intervalMs: 100000,
    timeoutMs: 50,
    snapshots: false
  })
  assert.equal(await tracker.start(), true)
  assert.ok(tracker.timer)
  assert.equal(tracker.status().connected, false)
  tracker.stop()
})
