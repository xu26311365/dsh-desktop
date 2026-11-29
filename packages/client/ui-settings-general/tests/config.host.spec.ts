/** Onboarding state and user-agent override use live Config fields. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import * as HostPlugin from '../src/index.ts'
import { liveConfig, omitsGeneratedPage } from '../../../settings/settings/tests/live-config.ts'
import { plainConfig } from '../../../settings/settings/src/schema.ts'
import * as General from '../src/index.ts'

it('validates and updates onboarding preferences without remounting', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const configuration = await liveConfig(ctx, General)
  await configuration.update({ welcomeNoticeVersion: 'v1' })
  expect(plainConfig(configuration.fiber.effectiveConfig)).toMatchObject({ welcomeNoticeVersion: 'v1' })
  expect(configuration.entry.fiber).toBe(configuration.fiber)
})

it('applies the user-agent override to the process environment without remounting', async () => {
  const launchValue = process.env.DSH_USER_AGENT
  const ctx = new Context()
  onTestFinished(() => {
    if (launchValue === undefined) delete process.env.DSH_USER_AGENT
    else process.env.DSH_USER_AGENT = launchValue
    ctx.fiber.dispose()
  })
  const configuration = await liveConfig(ctx, General)
  expect(plainConfig(configuration.fiber.effectiveConfig)).toMatchObject({ userAgentOverride: '' })
  expect(configuration.entry.fiber).toBe(configuration.fiber)
  await configuration.update({ userAgentOverride: 'custom/ua/1.0' })
  expect(process.env.DSH_USER_AGENT).toBe('custom/ua/1.0')
  expect(configuration.entry.fiber).toBe(configuration.fiber)
  await configuration.update({ userAgentOverride: '' })
  if (launchValue === undefined) expect(process.env.DSH_USER_AGENT).toBeUndefined()
  else expect(process.env.DSH_USER_AGENT).toBe(launchValue)
  expect(configuration.entry.fiber).toBe(configuration.fiber)
})

it('keeps its own instance off the generated Settings pages', () => omitsGeneratedPage(ctx => ctx.plugin(HostPlugin)))
