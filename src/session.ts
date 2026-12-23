import { createHash } from 'crypto'

/** `unavailable` = the api gave no usable answer, not "no". */
export type SessionAnswer = 'active' | 'refused' | 'unavailable'

/** How long a confirmation is reused before the api is asked again. */
const REUSE_MS = 10_000
/** How long a confirmed session keeps working while the api can't answer,
 *  so a stopped api can still be started from the Admin Center. */
const OUTAGE_GRACE_MS = 10 * 60_000
const MAX_SESSIONS = 1_000

// The api's own wording for "no". Any other failure is not an answer.
const REFUSALS = ['User not found', 'Cannot access']
const EXPIRED = 'Session is expired'

interface ApiReply {
  data?: { getUserPeriods?: { status?: string; reason?: string } | null } | null
  errors?: { message?: string }[]
}

export function readAnswer(body: unknown): SessionAnswer {
  const reply = body as ApiReply | null
  const result = reply?.data?.getUserPeriods
  if (result?.status === 'OK') return 'active'
  if (result && REFUSALS.includes(result.reason ?? '')) return 'refused'
  if (reply?.errors?.some((e) => e.message?.startsWith(EXPIRED))) {
    return 'refused'
  }
  return 'unavailable'
}

/**
 * Remembers which sessions the api confirmed, and when. Only confirmations
 * are stored, so whatever isn't in here has to be confirmed first.
 */
export class SessionGate {
  private readonly confirmedAt = new Map<string, number>()
  private readonly pending = new Map<string, Promise<SessionAnswer>>()

  constructor(
    private readonly ask: (token: string) => Promise<SessionAnswer>,
    private readonly now: () => number = Date.now,
    private readonly max: number = MAX_SESSIONS,
  ) {}

  async check(token: string): Promise<SessionAnswer> {
    const key = createHash('sha256').update(token).digest('hex')
    if (this.confirmedWithin(key, REUSE_MS)) return 'active'
    // One question per session at a time. Besides saving requests, this keeps
    // a slow "yes" from landing after a newer "no".
    let pending = this.pending.get(key)
    if (!pending) {
      pending = this.refresh(key, token).finally(() => this.pending.delete(key))
      this.pending.set(key, pending)
    }
    return pending
  }

  private async refresh(key: string, token: string): Promise<SessionAnswer> {
    const askedAt = this.now()
    const answer = await this.ask(token)
    if (answer === 'unavailable') {
      return this.confirmedWithin(key, OUTAGE_GRACE_MS) ? 'active' : answer
    }
    this.confirmedAt.delete(key)
    if (answer === 'active') {
      this.confirmedAt.set(key, askedAt)
      if (this.confirmedAt.size > this.max) {
        // Maps iterate in insertion order: first = confirmed longest ago.
        const [oldest] = this.confirmedAt.keys()
        if (oldest !== undefined) this.confirmedAt.delete(oldest)
      }
    }
    return answer
  }

  private confirmedWithin(key: string, ms: number): boolean {
    const at = this.confirmedAt.get(key)
    return at !== undefined && this.now() - at < ms
  }
}
