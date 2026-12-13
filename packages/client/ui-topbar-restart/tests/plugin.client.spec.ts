// @vitest-environment jsdom
/** The restart entry appears only in a desktop shell that answers both verbs. */
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { apply, inject } from '../src/client/index.ts'

afterEach(() => { vi.unstubAllGlobals() })

interface LifecycleStub {
  readonly protocolVersion: 1
  readonly service: { reloadRenderer: () => Promise<void>; restartApplication: () => Promise<void> }
}

/**
 * Boot the plugin over a slot bench.
 * @param bridge - page carrier the plugin reads, or undefined for a browser page.
 * @returns the runtime, its declared overlay entries, and the locale registration spy.
 */
async function bench(bridge: LifecycleStub | { readonly protocolVersion: 1; readonly service: object } | undefined) {
  vi.stubGlobal('dshDesktop', bridge)
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const { ctx } = runtime
  await runtime.declare({ 'shell.overlay': { kind: 'list', scope: 'root' } })
  const registerLocale = vi.fn((_name: string, _dictionaries: Record<string, unknown>) => () => {})
  ctx.provide('locale', { register: registerLocale, bind: () => (key: string) => key } as never)
  const fiber = ctx.plugin({ apply, inject })
  await fiber.await()
  return { runtime, fiber, registerLocale }
}

it('registers the restart menu when the shell answers both verbs', async () => {
  const lifecycle = { reloadRenderer: vi.fn(async () => {}), restartApplication: vi.fn(async () => {}) }
  const { runtime, fiber, registerLocale } = await bench({ protocolVersion: 1, service: lifecycle })
  expect(registerLocale).toHaveBeenCalledOnce()
  const [namespace, dictionaries] = registerLocale.mock.calls[0] ?? ['', {}]
  expect(namespace).toBe('topbarRestart')
  expect(Object.keys(dictionaries)).toEqual(['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])
  expect(runtime.ctx.slots.entries('shell.overlay').map(entry => entry.options.id)).toEqual(['topbar.restart'])
  await fiber.dispose()
  expect(runtime.ctx.slots.entries('shell.overlay')).toEqual([])
})

it('stays out of a browser page and a shell that lacks a verb', async () => {
  const browser = await bench(undefined)
  expect(browser.registerLocale).toHaveBeenCalledOnce()
  expect(browser.runtime.ctx.slots.entries('shell.overlay')).toEqual([])
  await browser.fiber.dispose()

  const partial = await bench({ protocolVersion: 1, service: { reloadRenderer: async () => {} } })
  expect(partial.runtime.ctx.slots.entries('shell.overlay')).toEqual([])
  await partial.fiber.dispose()
})
