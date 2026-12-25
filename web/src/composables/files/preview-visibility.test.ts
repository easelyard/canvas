import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { usePreviewVisibility } from './preview-visibility.ts'

test('a preview is observed by the window that contains it', async () => {
  const observers: {
    callback: IntersectionObserverCallback
    options: IntersectionObserverInit | undefined
    observed: unknown[]
    disconnected: boolean
  }[] = []
  class Observer {
    readonly callback: IntersectionObserverCallback
    readonly options: IntersectionObserverInit | undefined
    readonly observed: unknown[] = []
    disconnected = false
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      this.callback = callback
      this.options = options
      observers.push(this)
    }
    observe(target: unknown) {
      this.observed.push(target)
    }
    disconnect() {
      this.disconnected = true
    }
  }
  const element = { ownerDocument: { defaultView: { IntersectionObserver: Observer } } }
  const scope = effectScope()
  const root = ref<HTMLElement | null | undefined>(null)
  let visible: ReturnType<typeof usePreviewVisibility>
  scope.run(() => {
    visible = usePreviewVisibility(root, { once: true, rootMargin: '200px' })
  })
  assert.equal(observers.length, 0, 'nothing is observed before an element exists')
  root.value = element as unknown as HTMLElement
  await nextTick()
  assert.equal(observers.length, 1, 'the element own window observes it, not the opener')
  assert.deepEqual(observers[0]!.observed, [element])
  assert.deepEqual(observers[0]!.options, { rootMargin: '200px' })
  assert.equal(visible!.value, false)

  observers[0]!.callback(
    [{ isIntersecting: true } as IntersectionObserverEntry],
    observers[0]! as unknown as IntersectionObserver,
  )
  assert.equal(visible!.value, true)
  assert.equal(observers[0]!.disconnected, true, 'once visible, the observer stops')

  root.value = {
    ownerDocument: { defaultView: { IntersectionObserver: Observer } },
  } as unknown as HTMLElement
  await nextTick()
  assert.equal(observers.length, 2)
  scope.stop()
  assert.equal(observers[1]!.disconnected, true, 'the observer stops with its scope')
})
