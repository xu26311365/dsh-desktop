/**
 * Host entry for the Models settings plugin. Declares the credential-onboarding
 * choice plus the deployment-level User-Agent override, which the Host projects
 * onto the process environment so every provider request picks it up live.
 */
import type { Context, Volatile } from '@deepseek-ai/cordis'
// Type-only: the Loader's `loader/volatile-update` event, re-emitted after a volatile config commit.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import z from '@deepseek-ai/schemastery'
import type { ModelsConfig } from './types.ts'

/** Credential-onboarding choice synced to the browser. */
export type Config = ModelsConfig

/** Credential-onboarding choice plus the deployment-level User-Agent override. */
export const Config = z.object({
  credentialOnboarding: z.boolean().default(true).volatile(),
  userAgentOverride: z.string().default('').volatile(),
})

// Mirrors @deepseek-ai/dsh-llm's attribution gate: only RFC 9110 field values reach the environment,
// so a provider request can never throw on it.
const FIELD_VALUE = /^[\x21-\x7e]+(\s[\x21-\x7e]+)*$/

/**
 * The `DSH_USER_AGENT` value carried when this host module loaded; the clear path restores it.
 * A hand-set launch value the attribution gate would reject (it throws on an illegal field
 * value) is treated as unset, so the restore path can never write back a value that would make
 * every provider request throw.
 */
const LAUNCH_USER_AGENT = (() => {
  const raw = process.env.DSH_USER_AGENT
  return raw !== undefined && FIELD_VALUE.test(raw) ? raw : ''
})()

/**
 * Project the persisted override onto the process environment.
 * @param override - the volatile configuration field.
 * The attribution layer reads `DSH_USER_AGENT` on every request, so a write here takes effect on the
 * very next provider call without a restart; an invalid candidate leaves the environment untouched.
 */
function installUserAgentOverride(override: Volatile<string>): void {
  const value = override.get().trim()
  if (value === '') {
    if (LAUNCH_USER_AGENT === '') delete process.env.DSH_USER_AGENT
    else process.env.DSH_USER_AGENT = LAUNCH_USER_AGENT
    return
  }
  if (FIELD_VALUE.test(value)) process.env.DSH_USER_AGENT = value
}

/**
 * Register the browser plugin and apply the User-Agent override on the Host.
 * @param ctx - Host context.
 * @param config - validated Config; volatile fields are re-read on live updates.
 */
export function apply(ctx: Context, config: Config): void {
  installUserAgentOverride(config.userAgentOverride)
  ctx.on('loader/volatile-update', () => { installUserAgentOverride(config.userAgentOverride) })
}
