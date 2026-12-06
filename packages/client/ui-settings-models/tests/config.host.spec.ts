/** The Host entry declares its Config and projects the User-Agent override onto the environment. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import * as hostPlugin from '../src/index.ts'

it('declares a live credential-onboarding switch and a user-agent override without Host behavior', () => {
  expect(hostPlugin.Config({}).credentialOnboarding.get()).toBe(true)
  expect(hostPlugin.Config({ credentialOnboarding: false }).credentialOnboarding.get()).toBe(false)
  expect(hostPlugin.Config({}).userAgentOverride.get()).toBe('')
  expect(hostPlugin.Config['~standard'].validate({ credentialOnboarding: 'false' })).toHaveProperty('issues')
  hostPlugin.apply(new Context(), hostPlugin.Config({}))
})

it('treats an illegal launch DSH_USER_AGENT as unset so the restore path cannot re-introduce it', async () => {
  vi.stubEnv('DSH_USER_AGENT', '\u0001bad')
  vi.resetModules()
  const fresh = await import('../src/index.ts')
  // Empty override means the restore path runs: the illegal launch value was folded to unset
  // at module load, so the restore deletes the variable instead of writing it back to throw.
  fresh.apply(new Context(), fresh.Config({}))
  expect(process.env.DSH_USER_AGENT).toBeUndefined()
  vi.unstubAllEnvs()
  vi.resetModules()
})

it('restores a legal launch DSH_USER_AGENT on the clear path', async () => {
  vi.stubEnv('DSH_USER_AGENT', 'Go-http-client/1.1')
  vi.resetModules()
  const fresh = await import('../src/index.ts')
  fresh.apply(new Context(), fresh.Config({}))
  expect(process.env.DSH_USER_AGENT).toBe('Go-http-client/1.1')
  vi.unstubAllEnvs()
  vi.resetModules()
})
