import { after, before, beforeEach, describe, it } from 'mocha'
import { expect } from 'chai'
import express from 'express'
import http from 'http'
import jwt from 'jsonwebtoken'
import type { AddressInfo } from 'net'

const SECRET = 'unit-test-secret'
let sequence = 0
const sign = (secret = SECRET) =>
  jwt.sign(
    { username: 'user@example.test', authorized: true, n: sequence++ },
    secret,
    { expiresIn: '1h' },
  )

const listen = (server: http.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve((server.address() as AddressInfo).port),
    ),
  )

describe('authMiddleware (spec 003)', () => {
  const active = new Set<string>()
  let asked = 0
  let apiUrl = ''
  let base = ''
  let app: http.Server
  const saved = { ...process.env }

  // Same answers as the api gives for a listed and an unlisted session.
  const api = http.createServer((req, res) => {
    asked++
    req.resume()
    const ok = active.has(String(req.headers.token))
    res.end(
      JSON.stringify({
        data: {
          getUserPeriods: ok
            ? { status: 'OK', reason: null }
            : { status: 'NOTOK', reason: 'User not found' },
        },
      }),
    )
  })

  // The one Docker call pair §4.10 needs: list the project, inspect `api`.
  const docker = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    const port = new URL(apiUrl).port
    res.end(
      JSON.stringify(
        req.url?.includes('/containers/json')
          ? [
              {
                Id: 'api-container-id',
                Names: ['/api'],
                Image: 'main-app:1',
                Labels: { 'com.docker.compose.service': 'api' },
              },
            ]
          : { Config: { Env: [`GRAPH_QL_PORT=${port}`] } },
      ),
    )
  })

  before(async () => {
    apiUrl = `http://127.0.0.1:${await listen(api)}`
    process.env.JWT_SECRET = SECRET
    process.env.DOCKER_HOST = `tcp://127.0.0.1:${await listen(docker)}`
    process.env.GAINIUM_API_URL = apiUrl
    // env is read once at import, so it has to be set first.
    const { authMiddleware } = await import('../src/auth')
    const server = express()
    server.use('/api', authMiddleware)
    server.get('/api/ping', (_req, res) => {
      res.json({ ok: true })
    })
    app = http.createServer(server)
    base = `http://127.0.0.1:${await listen(app)}`
  })

  beforeEach(() => {
    asked = 0
  })

  after(() => {
    app.close()
    api.close()
    docker.close()
    process.env = saved
  })

  const call = async (token?: string, query = '') => {
    const res = await fetch(`${base}/api/ping${query}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    return {
      status: res.status,
      body: (await res.json()) as { error?: string },
    }
  }

  it('§4.1 lets a session the api lists through', async () => {
    const token = sign()
    active.add(token)
    expect((await call(token)).status).to.equal(200)
  })

  it('§4.2 follows the api when it does not list the session', async () => {
    expect((await call(sign())).status).to.equal(401)
    expect(asked).to.equal(1)
  })

  it('§4.3 a token that fails its own check is not sent to the api', async () => {
    expect((await call()).status).to.equal(401)
    const token = sign('another-secret')
    active.add(token)
    expect((await call(token)).status).to.equal(401)
    expect(asked).to.equal(0)
  })

  it('§4.8 the ?token= form gets the same check', async () => {
    const token = sign()
    active.add(token)
    expect((await call(undefined, `?token=${token}`)).status).to.equal(200)
    expect((await call(undefined, `?token=${sign()}`)).status).to.equal(401)
  })

  it('§4.10 reads the port from the api container without GAINIUM_API_URL', async () => {
    const { resolveApiUrl } = await import('../src/apiSession')
    expect(await resolveApiUrl(apiUrl)).to.equal(apiUrl)
    expect(await resolveApiUrl(undefined)).to.equal(
      `http://api:${new URL(apiUrl).port}`,
    )
    docker.closeAllConnections()
    await new Promise((resolve) => docker.close(resolve))
    expect(await resolveApiUrl(undefined)).to.equal('http://api:7503')
  })

  // Last: takes the api down.
  it('§4.5 §4.6 api down: confirmed session continues, an unconfirmed one gets 503', async () => {
    const token = sign()
    active.add(token)
    expect((await call(token)).status).to.equal(200)
    api.closeAllConnections()
    await new Promise((resolve) => api.close(resolve))
    expect((await call(token)).status).to.equal(200)
    const fresh = sign()
    active.add(fresh)
    const res = await call(fresh)
    expect(res.status).to.equal(503)
    expect(res.body.error).to.contain('docker compose start api')
  })
})
