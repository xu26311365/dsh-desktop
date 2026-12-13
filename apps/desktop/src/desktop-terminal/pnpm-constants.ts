/**
 * Package-manager constants the generated terminal shims embed.
 *
 * Ported from DSH NEXT (`pnpm-policy.ts`, `bundled-pnpm.ts`): the shims carry the same release-age,
 * update-notice, and Electron-headers policy as the application's own pnpm invocation.
 */

/** DSH Desktop accepts explicitly requested package versions immediately. */
export const PNPM_IGNORE_MINIMUM_RELEASE_AGE = '--config.minimumReleaseAge=0'

/** The bundled pnpm cannot update itself, so its update notice would recommend a command that never takes effect. */
export const PNPM_DISABLE_UPDATE_NOTIFIER = '--config.updateNotifier=false'

/** Headers pnpm uses to build native dependencies for the running Electron ABI. */
export const ELECTRON_HEADERS_URL = 'https://electronjs.org/headers'
