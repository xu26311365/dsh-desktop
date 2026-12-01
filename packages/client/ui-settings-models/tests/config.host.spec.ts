/** The Host entry declares its Config and projects the User-Agent override onto the environment. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import * as hostPlugin from '../src/index.ts'

it('declares a live credential-onboarding switch and a user-agent override without Host behavior', () => {
  expect(hostPlugin.Config({}).credentialOnboarding.get()).toBe(true)
  expect(hostPlugin.Config({ credentialOnboarding: false }).credentialOnboarding.get()).toBe(false)
  expect(hostPlugin.Config({}).userAgentOverride.get()).toBe('')
  expect(hostPlugin.Config['~standard'].validate({ credentialOnboarding: 'false' })).toHaveProperty('issues')
  hostPlugin.apply(new Context(), hostPlugin.Config({}))
})
