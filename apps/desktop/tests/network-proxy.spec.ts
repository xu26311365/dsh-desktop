import * as atomic from '@deepseek-ai/dsh-atomic-write'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  applyProxySection, networkProxyFilePath, normalizeNoProxy, normalizeProxyUrl, readNetworkProxy, saveNetworkProxy,
} from '../src/network-proxy.ts'

vi.mock('@deepseek-ai/dsh-atomic-write', async original => ({ ...await original<typeof import('@deepseek-ai/dsh-atomic-write')>() }))
afterEach(() => { vi.restoreAllMocks() })

async function fixture(raw?: string) {
  const home = await mkdtemp(join(tmpdir(), 'desktop-network-proxy-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  if (raw !== undefined) await writeFile(networkProxyFilePath(home), raw)
  return home
}

it('reports an unconfigured home for a missing file', async () => {
  const home = await fixture()
  expect(await readNetworkProxy(home)).toEqual({ proxy: '', noProxy: '' })
})

it('writes the proxy section and keeps unrelated entries', async () => {
  const home = await fixture('# user comment\nFOO=bar\nhttp_proxy=http://old:1\n')
  const result = await saveNetworkProxy(home, { proxy: 'http://127.0.0.1:7890/', noProxy: ' localhost , ,127.0.0.1 ' })
  expect(result).toEqual({ kind: 'saved', state: { proxy: 'http://127.0.0.1:7890', noProxy: 'localhost,127.0.0.1' } })
  const text = await readFile(networkProxyFilePath(home), 'utf8')
  expect(text).toBe([
    '# user comment', 'FOO=bar', '',
    '# Network proxy written by DSH Desktop settings; real environment variables still win.',
    'HTTP_PROXY=http://127.0.0.1:7890', 'HTTPS_PROXY=http://127.0.0.1:7890', 'NO_PROXY=localhost,127.0.0.1', '',
  ].join('\n'))
  expect(await readNetworkProxy(home)).toEqual({ proxy: 'http://127.0.0.1:7890', noProxy: 'localhost,127.0.0.1' })
})

it('replaces a previous section instead of appending a second one', async () => {
  const home = await fixture()
  await saveNetworkProxy(home, { proxy: 'http://a:1', noProxy: '' })
  await saveNetworkProxy(home, { proxy: 'https://b:2', noProxy: 'example.com' })
  const text = await readFile(networkProxyFilePath(home), 'utf8')
  expect(text.match(/HTTP_PROXY=/g)).toHaveLength(1)
  expect(text).toContain('HTTPS_PROXY=https://b:2')
  expect(text).toContain('NO_PROXY=example.com')
  expect(await readNetworkProxy(home)).toEqual({ proxy: 'https://b:2', noProxy: 'example.com' })
})

it('clears every owned key when both fields are emptied', async () => {
  const home = await fixture('FOO=bar\n')
  await saveNetworkProxy(home, { proxy: 'http://a:1', noProxy: 'localhost' })
  const result = await saveNetworkProxy(home, { proxy: '', noProxy: '' })
  expect(result).toEqual({ kind: 'saved', state: { proxy: '', noProxy: '' } })
  expect(await readFile(networkProxyFilePath(home), 'utf8')).toBe('FOO=bar\n')
})

it('rejects malformed addresses without touching the stored configuration', async () => {
  const home = await fixture('HTTP_PROXY=http://kept:1\n')
  for (const proxy of ['ftp://host', 'http://user:pw@host', 'http://host?q=1', 'http://ho st', 'not a url']) {
    expect(await saveNetworkProxy(home, { proxy, noProxy: '' })).toEqual({
      kind: 'failed', state: { proxy: 'http://kept:1', noProxy: '' }, reason: 'format',
    })
  }
  expect(await saveNetworkProxy(home, { proxy: 3, noProxy: '' })).toMatchObject({ kind: 'failed', reason: 'format' })
  expect(await readFile(networkProxyFilePath(home), 'utf8')).toBe('HTTP_PROXY=http://kept:1\n')
})

it('reports a refused write while the previous configuration stays in force', async () => {
  const home = await fixture('HTTP_PROXY=http://kept:1\n')
  vi.spyOn(atomic, 'writeFileAtomic').mockRejectedValue(new Error('write failed'))
  expect(await saveNetworkProxy(home, { proxy: 'http://next:2', noProxy: '' })).toEqual({
    kind: 'failed', state: { proxy: 'http://kept:1', noProxy: '' }, reason: 'save',
  })
})

it('normalizes the two fields independently', () => {
  expect(normalizeProxyUrl('  HTTPS://Host:8080/  ')).toBe('https://host:8080')
  expect(normalizeProxyUrl('')).toBe('')
  expect(normalizeNoProxy(' a , ,b,, ')).toBe('a,b')
  expect(applyProxySection('', { proxy: '', noProxy: '' })).toBe('')
  expect(applyProxySection('A=1\n\n\n', { proxy: '', noProxy: '' })).toBe('A=1\n')
})
