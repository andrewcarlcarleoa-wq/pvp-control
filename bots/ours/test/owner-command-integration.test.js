const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')

const roots = [
  '/media/yui/E67C15877C1553A1/lpk/mineflayer-pvp-skills/bot',
  '/media/yui/E67C15877C1553A1/lpk/MiaEldarth-working',
  '/media/yui/E67C15877C1553A1/lpk/Eddielpck-working',
  '/media/yui/E67C15877C1553A1/lpk/TheDashKiller2k',
  '/media/yui/E67C15877C1553A1/lpk/JSKMPotter3100'
]

for (const root of roots) {
  const name = root.split('/').pop()
  test(`${name}: owner recognition includes configured owners and combat owner`, () => {
    const source = fs.readFileSync(`${root}/src/index.js`, 'utf8')
    const definition = source.match(/function commandOwners\(\) \{[\s\S]*?\n\}/)
    assert.ok(definition, 'commandOwners() is missing')
    const config = { commands: { owners: ['Alice'] }, combat: { owner: { name: 'Bob' } } }
    const owners = new Function('config', `${definition[0]}\nreturn commandOwners()`)(config)
    assert.deepEqual(owners, ['bob', 'alice'])
    assert.ok(source.includes('function dispatchMinecraftCommand(username, message)'))
    assert.ok(source.includes('isAuthorizedMinecraftCommander(username)'))
  })
}
