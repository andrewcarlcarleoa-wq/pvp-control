function createReconnectPlan(connection = {}, attempt = 0, intentionalShutdown = false) {
  if (intentionalShutdown || connection.autoReconnect === false) return null

  const configuredBase = Number(connection.reconnectDelayMs)
  const configuredMaximum = Number(connection.maxReconnectDelayMs)
  const baseDelayMs = Number.isFinite(configuredBase) && configuredBase > 0 ? configuredBase : 5000
  const maxDelayMs = Math.max(
    baseDelayMs,
    Number.isFinite(configuredMaximum) && configuredMaximum > 0 ? configuredMaximum : 60000
  )
  const retryIndex = Math.min(20, Math.max(0, Math.floor(Number(attempt) || 0)))

  return {
    attempt: retryIndex + 1,
    delayMs: Math.min(maxDelayMs, baseDelayMs * (2 ** retryIndex))
  }
}

module.exports = { createReconnectPlan }
