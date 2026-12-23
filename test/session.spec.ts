import { describe, it } from 'mocha'
import { expect } from 'chai'
import { readAnswer, SessionGate, type SessionAnswer } from '../src/session'

const SECOND = 1000
const MINUTE = 60 * SECOND

function setup(max?: number) {
  const state = {
    now: 1_000_000,
    answer: 'active' as SessionAnswer,
    asked: 0,
    duration: 0,
  }
  const gate = new SessionGate(
    async () => {
      state.asked++
      state.now += state.duration
      return state.answer
    },
    () => state.now,
    max,
  )
  return { state, gate }
}

describe('readAnswer (spec 003)', () => {
  const periods = (status: string, reason: string | null) => ({
    data: { getUserPeriods: { status, reason } },
  })

  it('§4.1 OK is active', () => {
    expect(readAnswer(periods('OK', null))).to.equal('active')
  })

  it('§4.2 the api refusing the session is refused', () => {
    expect(readAnswer(periods('NOTOK', 'User not found'))).to.equal('refused')
    expect(readAnswer(periods('NOTOK', 'Cannot access'))).to.equal('refused')
    expect(
      readAnswer({
        errors: [{ message: 'Session is expired, please login again' }],
      }),
    ).to.equal('refused')
  })

  it('§4.5 anything else is no usable answer', () => {
    for (const body of [
      periods('NOTOK', 'Something went wrong, please try again later'),
      { errors: [{ message: 'Internal server error' }] },
      { data: null },
      { data: { getUserPeriods: null } },
      {},
      null,
      'OK',
    ]) {
      expect(readAnswer(body), JSON.stringify(body)).to.equal('unavailable')
    }
  })
})

describe('SessionGate (spec 003)', () => {
  it('§4.4 reuses a confirmation for 10 s, then asks again', async () => {
    const { state, gate } = setup()
    await gate.check('t')
    state.now += 9 * SECOND
    expect(await gate.check('t')).to.equal('active')
    expect(state.asked).to.equal(1)
    state.now += SECOND
    await gate.check('t')
    expect(state.asked).to.equal(2)
  })

  it('§4.4 simultaneous requests share one question', async () => {
    const { state, gate } = setup()
    const answers = await Promise.all([1, 2, 3].map(() => gate.check('t')))
    expect(answers).to.deep.equal(['active', 'active', 'active'])
    expect(state.asked).to.equal(1)
  })

  it('§4.2 a refusal is final: an outage right after does not revive it', async () => {
    const { state, gate } = setup()
    await gate.check('t')
    state.now += 11 * SECOND
    state.answer = 'refused'
    expect(await gate.check('t')).to.equal('refused')
    state.answer = 'unavailable'
    expect(await gate.check('t')).to.equal('unavailable')
  })

  it('§4.5 an outage honours a confirmation for 10 minutes, without extending it', async () => {
    const { state, gate } = setup()
    await gate.check('t')
    state.answer = 'unavailable'
    for (let i = 0; i < 9; i++) {
      state.now += MINUTE
      expect(await gate.check('t'), `minute ${i + 1}`).to.equal('active')
    }
    state.now += MINUTE
    expect(await gate.check('t')).to.equal('unavailable')
  })

  it('§4.5 one session being confirmed says nothing about another', async () => {
    const { state, gate } = setup()
    await gate.check('t')
    state.answer = 'unavailable'
    expect(await gate.check('other')).to.equal('unavailable')
  })

  it('§4.7 a slow answer counts from when it was asked', async () => {
    const { state, gate } = setup()
    state.duration = 4 * SECOND
    await gate.check('t')
    state.now += 6 * SECOND
    await gate.check('t')
    expect(state.asked).to.equal(2)
  })

  it('§4.9 forgets the oldest confirmation beyond the limit', async () => {
    const { state, gate } = setup(2)
    await gate.check('a')
    await gate.check('b')
    await gate.check('c')
    state.answer = 'unavailable'
    expect(await gate.check('a')).to.equal('unavailable')
    expect(await gate.check('b')).to.equal('active')
    expect(await gate.check('c')).to.equal('active')
  })
})
