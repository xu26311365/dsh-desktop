/**
 * The Harness proxy keys the Desktop settings page edits. The launcher loads `$DSH_HOME/.env` before it
 * installs its HTTP policy, so these values reach the model providers, web search, and external MCP servers;
 * a real environment variable still wins over the file.
 */

import type { DesktopNetworkProxySaveResult, DesktopNetworkProxyState } from '@deepseek-ai/dsh-client-ui-settings-general/types'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

/** Environment names this page owns; `HTTP_PROXY` and `HTTPS_PROXY` receive the same URL. */
const PROXY_NAMES = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'] as const
const NO_PROXY_NAMES = ['NO_PROXY', 'no_proxy'] as const
const PROXY_KEY_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/
const SECTION = '# Network proxy written by DSH Desktop settings; real environment variables still win.'

/**
 * Resolve the proxy file of one Harness home.
 * @param dshHome - shared Harness home.
 * @returns the `.env` path the launcher loads.
 */
export function networkProxyFilePath(dshHome: string): string {
  return join(dshHome, '.env')
}

/**
 * Read the proxy URL and bypass list, preferring the uppercase names this page writes.
 * @param dshHome - shared Harness home.
 * @returns the stored configuration; both fields are empty when the file or the keys are absent.
 */
export async function readNetworkProxy(dshHome: string): Promise<DesktopNetworkProxyState> {
  let text = ''
  try {
    text = await readFile(networkProxyFilePath(dshHome), 'utf8')
  } catch {
    // A missing file is an unconfigured Harness home.
    return { proxy: '', noProxy: '' }
  }
  const values = parseEnv(text)
  const proxy = PROXY_NAMES.reduce<string>((found, name) => found === '' ? values.get(name) ?? '' : found, '')
  const noProxy = NO_PROXY_NAMES.reduce<string>((found, name) => found === '' ? values.get(name) ?? '' : found, '')
  return { proxy, noProxy }
}

/**
 * Validate the two fields and write them into the Harness home `.env` without disturbing other keys.
 * @param dshHome - shared Harness home.
 * @param request - the two fields as the settings page sent them.
 * @returns the saved configuration, or the current one with the rejection reason.
 */
export async function saveNetworkProxy(
  dshHome: string, request: { readonly proxy?: unknown; readonly noProxy?: unknown },
): Promise<DesktopNetworkProxySaveResult> {
  const previous = await readNetworkProxy(dshHome)
  if (typeof request.proxy !== 'string' || typeof request.noProxy !== 'string') {
    return { kind: 'failed', state: previous, reason: 'format' }
  }
  let proxy: string
  let noProxy: string
  try {
    proxy = normalizeProxyUrl(request.proxy)
    noProxy = normalizeNoProxy(request.noProxy)
  } catch {
    return { kind: 'failed', state: previous, reason: 'format' }
  }
  const state: DesktopNetworkProxyState = { proxy, noProxy }
  let existing = ''
  try {
    existing = await readFile(networkProxyFilePath(dshHome), 'utf8')
  } catch {
    // A missing file is the first save.
    existing = ''
  }
  try {
    await writeFileAtomic(networkProxyFilePath(dshHome), applyProxySection(existing, state), { mode: 0o600 })
  } catch {
    // A refused write leaves the previous configuration in force.
    return { kind: 'failed', state: previous, reason: 'save' }
  }
  return { kind: 'saved', state }
}

/**
 * Validate one proxy URL: an `http` or `https` URL without embedded credentials or a query.
 * @param raw - the address as typed.
 * @returns the normalized address, or an empty string when the field is empty.
 */
export function normalizeProxyUrl(raw: string): string {
  const value = raw.trim()
  if (value === '') return ''
  if (/[\s"']/.test(value)) throw new Error('proxy address contains whitespace or quotes')
  const url = new URL(value)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('proxy address must be http or https')
  if (url.hostname === '') throw new Error('proxy address has no host')
  if (url.username !== '' || url.password !== '') throw new Error('proxy address must not embed credentials')
  if (url.search !== '' || url.hash !== '') throw new Error('proxy address must not carry a query or fragment')
  return url.href.replace(/\/$/, '')
}

/**
 * Validate a bypass list: comma-separated hosts, with the empty entries Node's matcher would ignore removed.
 * @param raw - the list as typed.
 * @returns the normalized list; empty when nothing bypasses the proxy.
 */
export function normalizeNoProxy(raw: string): string {
  const entries = raw.split(',').map(entry => entry.trim()).filter(entry => entry !== '')
  return entries.join(',')
}

/**
 * Replace only the proxy keys, keeping every comment, blank line, and unrelated assignment in place.
 * @param existing - the current `.env` text, empty when the file does not exist.
 * @param state - the validated configuration.
 * @returns the complete next file content.
 */
export function applyProxySection(existing: string, state: DesktopNetworkProxyState): string {
  const owned = new Set<string>([...PROXY_NAMES, ...NO_PROXY_NAMES])
  const kept = existing.split(/\r?\n/).filter((line) => {
    if (line === SECTION) return false
    const match = PROXY_KEY_LINE.exec(line)
    return match === null || !owned.has(match[1] ?? '')
  })
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop()
  const additions: string[] = []
  if (state.proxy !== '') {
    additions.push(`HTTP_PROXY=${state.proxy}`, `HTTPS_PROXY=${state.proxy}`)
  }
  if (state.noProxy !== '') additions.push(`NO_PROXY=${state.noProxy}`)
  if (additions.length === 0) return kept.length === 0 ? '' : `${kept.join('\n')}\n`
  return [...kept, ...(kept.length === 0 ? [] : ['']), SECTION, ...additions].join('\n') + '\n'
}

/**
 * Read the assignments of a `.env` file written for `process.loadEnvFile`.
 * @param text - the file content.
 * @returns the last assignment per name, with surrounding quotes removed.
 */
function parseEnv(text: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const match = PROXY_KEY_LINE.exec(line)
    if (match === null) continue
    const name = match[1]
    if (name === undefined) continue
    const raw = (match[2] ?? '').trim()
    const unquoted = raw.length >= 2 && ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith('\'') && raw.endsWith('\'')))
      ? raw.slice(1, -1) : raw
    values.set(name, unquoted)
  }
  return values
}
