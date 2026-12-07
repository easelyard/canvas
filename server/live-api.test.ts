import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LiveApiError,
  liveAuthorized,
  liveCreateStream,
  liveInstallId,
  liveServerBase,
  liveStreams,
  liveUpdateStream,
} from './live-api.ts'

const server = 'https://asciinema.example'
const installId = '6f1e4a52-3c2c-4b8c-9a5e-0c7b1e2d3f40'

/** A server that answers every request the way the test says, remembering what it was asked. */
function fakeServer(answer: (url: URL, init: RequestInit) => Response) {
  const calls: { url: URL; init: RequestInit }[] = []
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    calls.push({ url, init })
    return answer(url, init)
  }) as typeof fetch
  return { fetchImpl, calls }
}

const authorization = (init: RequestInit) => (init.headers as Record<string, string>).Authorization

test('a credential reaches the server as the password, as the CLI sends it', async () => {
  const { fetchImpl, calls } = fakeServer(() => Response.json([]))
  await liveStreams(server, installId, 'demo', fetchImpl)
  const [call] = calls
  assert.equal(call!.url.origin, server)
  assert.equal(call!.url.pathname, '/api/v1/user/streams')
  assert.equal(call!.url.searchParams.get('prefix'), 'demo')
  assert.equal(call!.url.searchParams.get('limit'), '10')
  assert.equal(
    authorization(call!.init),
    `Basic ${Buffer.from(`canvas:${installId}`).toString('base64')}`,
  )
})

test('a claim is seen in an authenticated read: 401 alone means it was not made', async () => {
  let status = 401
  const { fetchImpl } = fakeServer(() =>
    status === 200 ? Response.json([]) : Response.json({ type: 'unauthenticated' }, { status }),
  )
  assert.equal(await liveAuthorized(server, installId, fetchImpl), false)
  status = 200
  assert.equal(await liveAuthorized(server, installId, fetchImpl), true)
  // A server that cannot answer is a failure to report, not a claim to wait for.
  const { fetchImpl: broken } = fakeServer(() => Response.json({}, { status: 500 }))
  await assert.rejects(liveAuthorized(server, installId, broken), (error: unknown) => {
    assert.ok(error instanceof LiveApiError)
    assert.equal(error.status, 500)
    return true
  })
})

test('a new stream is asked live, and an existing one too', async () => {
  const answer = {
    id: 7,
    url: `${server}/s/7`,
    ws_producer_url: 'wss://x/ws/S/t',
    run_token: 'tok',
  }
  const { fetchImpl, calls } = fakeServer(() => Response.json(answer))
  assert.deepEqual(await liveCreateStream(server, installId, fetchImpl), answer)
  await liveUpdateStream(server, installId, '7', undefined, fetchImpl)
  await liveUpdateStream(server, installId, '7', 'tok', fetchImpl)
  assert.equal(calls[0]!.init.method, 'POST')
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { live: true })
  assert.equal(calls[1]!.init.method, 'PATCH')
  assert.equal(calls[1]!.url.pathname, '/api/v1/streams/7')
  // Without the run token the server begins a new run; with it, it resumes the one in progress.
  assert.deepEqual(JSON.parse(String(calls[1]!.init.body)), { live: true })
  assert.deepEqual(JSON.parse(String(calls[2]!.init.body)), { live: true, run_token: 'tok' })
})

test('a refusal keeps the code that decides what happens next, not the words around it', async () => {
  const { fetchImpl } = fakeServer(() =>
    Response.json(
      { type: 'run_superseded', message: 'This stream run is no longer valid' },
      { status: 409 },
    ),
  )
  await assert.rejects(
    liveUpdateStream(server, installId, '7', 'old', fetchImpl),
    (error: unknown) => {
      assert.ok(error instanceof LiveApiError)
      assert.equal(error.status, 409)
      // The type is the server's short code, which the caller acts on; its sentence is not ours
      // to repeat to a browser.
      assert.equal(error.type, 'run_superseded')
      assert.equal(error.message, 'HTTP 409')
      return true
    },
  )
})

test('a credential is never carried along a redirect', async () => {
  const { fetchImpl, calls } = fakeServer(
    () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }),
  )
  await assert.rejects(liveStreams(server, installId, '', fetchImpl), (error: unknown) => {
    assert.ok(error instanceof LiveApiError)
    assert.equal(error.status, 302)
    assert.equal(error.message, 'Redirected')
    return true
  })
  assert.equal(calls[0]!.init.redirect, 'manual')
})

test('a server base is http or https, without the slash or query a paste may carry', () => {
  assert.equal(liveServerBase('https://asciinema.example/'), 'https://asciinema.example')
  assert.equal(liveServerBase('  http://box.local:4000/  '), 'http://box.local:4000')
  // A server may live under a path, which the API keeps.
  assert.equal(liveServerBase('https://example.org/live/'), 'https://example.org/live')
  assert.equal(liveServerBase('https://example.org/live'), 'https://example.org/live')
  assert.throws(() => liveServerBase('ftp://example.org'))
  assert.throws(() => liveServerBase('not a url'))
})

test('a fresh credential is a UUID, as the CLI makes for a server it has not met', () => {
  const id = liveInstallId()
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
  assert.notEqual(liveInstallId(), id)
})
