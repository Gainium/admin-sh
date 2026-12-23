import { getServiceEnv } from './docker'
import { env } from './env'
import { logger } from './logger'
import { readAnswer, SessionGate, type SessionAnswer } from './session'

const ASK_TIMEOUT_MS = 5_000
// Resolves the session like every other dashboard query, with no writes and
// no third-party calls (`user` may wait on the licence server).
const QUERY = '{ getUserPeriods { status reason } }'

/**
 * docker-sh passes GAINIUM_API_URL. A compose file older than this image
 * doesn't, and may run the api on another port, so read it off the container.
 */
export async function resolveApiUrl(configured?: string): Promise<string> {
  if (configured) return configured
  const port = await getServiceEnv('api', 'GRAPH_QL_PORT').catch(() => null)
  return `http://api:${port || '7503'}`
}

async function askApi(token: string): Promise<SessionAnswer> {
  let url = env.apiUrl
  try {
    url = await resolveApiUrl(env.apiUrl)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', token },
      body: JSON.stringify({ query: QUERY }),
      redirect: 'error',
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    })
    const answer = readAnswer(await res.json())
    if (answer === 'unavailable') {
      logger.warn('api could not check a session', { url, status: res.status })
    }
    return answer
  } catch (err) {
    logger.warn('api not reachable for a session check', {
      url,
      err: err instanceof Error ? err.message : String(err),
    })
    return 'unavailable'
  }
}

export const sessionGate = new SessionGate(askApi)
