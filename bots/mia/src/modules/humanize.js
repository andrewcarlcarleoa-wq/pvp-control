const { core } = require('./shared-core')
const { Vec3, now, sleep } = require('./util')

const CoreHumanizeController = core('humanize').HumanizeController

class HumanizeController extends CoreHumanizeController {
  constructor(bot, config = {}) {
    super(bot, config, { Vec3, now, sleep })
  }
}

module.exports = HumanizeController
