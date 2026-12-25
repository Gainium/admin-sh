import { after, before, beforeEach, describe, it } from 'mocha'
import { expect } from 'chai'
import express from 'express'
import http from 'http'
import os from 'os'
import path from 'path'
import { promises as fs } from 'fs'
import type { AddressInfo } from 'net'

const listen = (server: http.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve((server.address() as AddressInfo).port),
    ),
  )

interface Created {
  Image: string
  Env: string[]
}

describe('self-upgrade helper (spec 004)', () => {
  const saved = { ...process.env }
  const created: Created[] = []
  let dir = ''
  let base = ''
  let app: http.Server

  const services = ['admin-sh', 'frontend'].map((service) => ({
    Id: `${service}-id`,
    Names: [`/gainium-${service}-1`],
    Image: `registry.test/gainium/${service}:1.0.0`,
    State: 'running',
    Status: 'Up',
    Labels: { 'com.docker.compose.service': service },
  }))

  // A Docker daemon that records the containers it is asked to create.
  const docker = http.createServer((req, res) => {
    const url = req.url ?? ''
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (url.includes('/containers/create')) {
        created.push(JSON.parse(raw) as Created)
        res.statusCode = 201
        res.end(JSON.stringify({ Id: 'new-container-id' }))
      } else if (url.includes('/containers/json')) {
        res.end(JSON.stringify(services))
      } else if (req.method === 'GET' && url.includes('/containers/')) {
        res.end(
          JSON.stringify({
            Id: 'frontend-id',
            Name: '/gainium-frontend-1',
            Config: { Env: ['A=1'] },
            HostConfig: {},
          }),
        )
      } else {
        res.end('{}')
      }
    })
  })

  before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'admin-sh-test-'))
    await fs.writeFile(path.join(dir, 'docker-compose.yml'), 'services: {}\n')
    Object.assign(process.env, {
      DOCKER_HOST: `tcp://127.0.0.1:${await listen(docker)}`,
      JWT_SECRET: 'unit-test-secret',
      COMPOSE_PROJECT_NAME: 'gainium-app',
      COMPOSE_DIR_HOST_PATH: '/host/docker-sh',
      VERSIONS_ENV_PATH: path.join(dir, '.versions.env'),
    })
    // env and the Docker client are set up once per process, and another spec
    // may have done that already: load a fresh copy of both.
    const src = path.join(__dirname, '../src') + path.sep
    for (const file of Object.keys(require.cache)) {
      if (file.startsWith(src)) delete require.cache[file]
    }
    const { upgradeRouter } = await import('../src/routes/upgrade')
    const server = express()
    server.use(express.json())
    server.use('/api/upgrade', upgradeRouter)
    app = http.createServer(server)
    base = `http://127.0.0.1:${await listen(app)}`
  })

  beforeEach(() => {
    created.length = 0
  })

  after(async () => {
    app.close()
    docker.close()
    process.env = saved
    await fs.rm(dir, { recursive: true, force: true })
  })

  const upgrade = async (service: string, tag: string) => {
    const res = await fetch(`${base}/api/upgrade`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ service, tag }),
    })
    expect(res.status, await res.text()).to.equal(200)
  }

  it('§4.1 §4.2 gives compose the tag that was asked for', async () => {
    await upgrade('admin-sh', '2.3.4')
    expect(created).to.have.length(1)
    expect(created[0].Env).to.have.members([
      'COMPOSE_PROJECT_NAME=gainium-app',
      'ADMIN_SH_VERSION=2.3.4',
    ])
  })

  it('§4.3 another service is recreated directly, with its own environment', async () => {
    await upgrade('frontend', '2.3.4')
    expect(created).to.have.length(1)
    expect(created[0].Image).to.equal('registry.test/gainium/frontend:2.3.4')
    expect(created[0].Env).to.deep.equal(['A=1'])
  })
})
