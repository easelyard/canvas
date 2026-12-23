import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from './state.ts'

test('a nested transaction rolls back alone, and is undone with the outer one', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const add = (id: string) => store.db.prepare('INSERT INTO blobs VALUES(?,0,0)').run(id)
  {
    using outer = store.begin()
    add('outer')
    {
      using _inner = store.begin()
      add('abandoned')
    }
    {
      using inner = store.begin()
      add('inner')
      inner.commit()
    }
    outer.commit()
  }
  assert.deepEqual(
    [store.contents.hasBlob('outer'), store.contents.hasBlob('abandoned')],
    [true, false],
  )
  assert.equal(store.contents.hasBlob('inner'), true)
  {
    using _outer = store.begin()
    using inner = store.begin()
    add('undone')
    inner.commit()
  }
  assert.equal(store.contents.hasBlob('undone'), false)
  assert.equal(store.db.isTransaction, false)
})
