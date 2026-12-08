import { defineAsyncComponent, type AsyncComponentLoader, type Component } from 'vue'

/**
 * A component that loads when the surface asking for it appears, and what that surface shows while
 * it loads. The fallback waits `delay` ms, so a chunk that arrives quickly never flashes it; a
 * surface a person opened passes the moment it opened to what it loads, as `since`, so the
 * skeleton keeps that one budget across the chunk and the data instead of waiting on both.
 */
export function lazySurface(loader: AsyncComponentLoader, fallback: Component, delay = 150) {
  return defineAsyncComponent({ loader, loadingComponent: fallback, delay })
}
