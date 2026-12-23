import jwt from 'jsonwebtoken'
import type { NextFunction, Request, Response } from 'express'
import { sessionGate } from './apiSession'
import { env } from './env'
import { logger } from './logger'

export interface AuthedRequest extends Request {
  user?: { username: string }
}

export function verifyJwt(token: string): { username: string } {
  const decoded = jwt.verify(token, env.jwtSecret) as jwt.JwtPayload
  // app-sh's user.ts signs tokens as `{ username, authorized }` — see
  // app-sh/src/graphql/handlers/user.ts. The username doubles as the
  // user's email. We don't need anything else for admin actions
  // (every authenticated user is an admin in the self-hosted model).
  // Whether the session is still active is the api's call: apiSession.ts.
  const username = (decoded as { username?: string }).username
  if (!username || typeof username !== 'string') {
    throw new Error('JWT missing username')
  }
  if ((decoded as { authorized?: boolean }).authorized !== true) {
    throw new Error('JWT not marked authorized')
  }
  return { username }
}

/**
 * Pull the token from either the `Authorization: Bearer …` header or
 * a `?token=…` query param. The query fallback exists because
 * EventSource (used by the log-stream UI) can't attach custom headers
 * — it's the standard workaround for browser-native SSE auth.
 */
function extractToken(req: Request): string | null {
  const header = req.header('authorization') || req.header('Authorization')
  if (header && /^bearer /i.test(header)) {
    return header.slice('bearer '.length).trim()
  }
  const q = req.query['token']
  if (typeof q === 'string' && q.length > 0) return q
  return null
}

const API_UNREACHABLE =
  "Can't reach the api to check your session. If the api is stopped, start " +
  'it from the docker-sh directory with: docker compose start api. If it is ' +
  'running, check GAINIUM_API_URL on admin-sh.'

export async function authMiddleware(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractToken(req)
  if (!token) {
    res.status(401).json({ error: 'Missing bearer token' })
    return
  }
  let user: { username: string }
  try {
    user = verifyJwt(token)
  } catch (err) {
    logger.warn('jwt verify failed', {
      err: err instanceof Error ? err.message : String(err),
    })
    res.status(401).json({ error: 'Invalid token' })
    return
  }
  const session = await sessionGate.check(token)
  if (session === 'refused') {
    res.status(401).json({ error: 'Invalid token' })
    return
  }
  if (session === 'unavailable') {
    res.status(503).json({ error: API_UNREACHABLE })
    return
  }
  req.user = user
  next()
}
