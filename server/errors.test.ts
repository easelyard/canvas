import test from 'node:test'
import assert from 'node:assert/strict'
import { Hono } from 'hono'
import { RequestError } from './errors.ts'
import { answerError } from './routes/errors.ts'

function failing(error: Error) {
  const app = new Hono()
  app.get('/', () => {
    throw error
  })
  app.onError(answerError)
  return app
}

test('a refused request answers its own status and message', async () => {
  const response = await failing(new RequestError(404, 'Missing thing')).request('/')
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), { error: 'Missing thing' })
})

test('an unexpected failure is logged and its message not answered', async () => {
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => logged.push(args)
  let response: Response
  try {
    response = await failing(new TypeError('cannot read x of undefined')).request('/')
  } finally {
    console.error = original
  }
  assert.equal(response.status, 500)
  assert.deepEqual(await response.json(), { error: 'Internal server error' })
  assert.equal(logged.length, 1)
  assert(logged[0]?.[0] instanceof TypeError)
})
