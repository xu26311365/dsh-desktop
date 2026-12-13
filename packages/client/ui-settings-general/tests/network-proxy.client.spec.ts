import { expect, it, vi } from 'vitest'
import { DesktopNetworkProxySource } from '../src/client/network-proxy-source.ts'
import type { DesktopNetworkProxySaveResult, DesktopNetworkProxyState } from '../src/types.ts'

const stored: DesktopNetworkProxyState = { proxy: 'http://127.0.0.1:7890', noProxy: 'localhost' }

function fixture() {
  const get = Promise.withResolvers<DesktopNetworkProxyState>()
  const set = Promise.withResolvers<DesktopNetworkProxySaveResult>()
  const save = vi.fn(() => set.promise)
  const source = new DesktopNetworkProxySource({ get: () => get.promise, set: save })
  return { source, get, set, save }
}

it('reports the stored configuration once the shell answers', async () => {
  const f = fixture()
  expect(f.source.store.getSnapshot()).toEqual({ failed: false, pending: false })
  f.get.resolve(stored)
  await f.get.promise
  await Promise.resolve()
  expect(f.source.store.getSnapshot()).toEqual({ failed: false, pending: false, state: stored })
})

it('marks a refused read instead of presenting an empty configuration', async () => {
  const f = fixture()
  f.get.reject(new Error('ipc'))
  await f.get.promise.catch(() => {})
  await Promise.resolve()
  expect(f.source.store.getSnapshot()).toEqual({ failed: true, pending: false })
})

it('saves a draft once, reports the verdict, and adopts the returned configuration', async () => {
  const f = fixture()
  f.get.resolve({ proxy: '', noProxy: '' })
  await f.get.promise
  await Promise.resolve()
  const pending = f.source.save({ proxy: 'http://127.0.0.1:7890', noProxy: '' })
  expect(f.source.store.getSnapshot().pending).toBe(true)
  await f.source.save({ proxy: 'http://ignored', noProxy: '' })
  expect(f.save).toHaveBeenCalledExactlyOnceWith({ proxy: 'http://127.0.0.1:7890', noProxy: '' })
  f.set.resolve({ kind: 'saved', state: stored })
  await pending
  expect(f.source.store.getSnapshot()).toEqual({
    failed: false, pending: false, state: stored, notice: { sequence: 1, outcome: 'saved' },
  })
})

it('keeps the stored configuration when the shell rejects a value or the call fails', async () => {
  const f = fixture()
  f.get.resolve(stored)
  await f.get.promise
  await Promise.resolve()
  const rejected = f.source.save({ proxy: 'ftp://host', noProxy: '' })
  f.set.resolve({ kind: 'failed', state: stored, reason: 'format' })
  await rejected
  expect(f.source.store.getSnapshot().notice).toEqual({ sequence: 1, outcome: 'format' })
  expect(f.source.store.getSnapshot().state).toEqual(stored)
  const unavailable = Promise.withResolvers<DesktopNetworkProxySaveResult>()
  f.save.mockImplementationOnce(() => unavailable.promise)
  const failed = f.source.save({ proxy: 'http://127.0.0.1:7890', noProxy: '' })
  unavailable.reject(new Error('ipc'))
  await failed
  expect(f.source.store.getSnapshot()).toMatchObject({ pending: false, notice: { sequence: 2, outcome: 'save' } })
})

it('ignores a reply that lands after the settings page closed', async () => {
  const f = fixture()
  f.source.dispose()
  f.get.resolve(stored)
  await f.get.promise
  await Promise.resolve()
  expect(f.source.store.getSnapshot()).toEqual({ failed: false, pending: false })
  await f.source.save(stored)
  expect(f.save).not.toHaveBeenCalled()
})
