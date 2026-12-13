// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { allowAllAccess, bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { TriggerContentProps } from '../src/client/chrome.tsx'
import { NetworkProxyRow } from '../src/client/NetworkProxyRow.tsx'
import type { DesktopNetworkProxySnapshot } from '../src/client/network-proxy-source.ts'
import { en } from '../src/client/locales.ts'

afterEach(() => { cleanup() })

const t: TriggerContentProps['t'] = key => (en as Record<string, string>)[key] ?? key
const unusedHook = (() => { throw new Error('unused by settings-general components') }) as never
const useSessionStatus: TriggerContentProps['useSessionStatus'] = selector => selector(new Map())
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })
const kit = {
  useSessions: unusedHook, useSessionStatus,
  usePanelInfo, useSessionRetainInfo: () => undefined, useResource, useWorkspaces: unusedHook,
  ...allowAllAccess, useContextMenu: contextMenuHook(), ...responsiveHooks(), ...themeHooks(),
}

function view(snapshot: DesktopNetworkProxySnapshot, save = vi.fn(async () => {})) {
  return render(<NetworkProxyRow {...kit} t={t}
    useNetworkProxy={bindSnapshotSelector(createSnapshotStore(snapshot))} save={save} />)
}

it('shows the stored configuration and sends both drafts', () => {
  const save = vi.fn(async () => {})
  view({ failed: false, pending: false, state: { proxy: 'http://127.0.0.1:7890', noProxy: 'localhost' } }, save)
  const address = screen.getByLabelText('Proxy address') as HTMLInputElement
  expect(address.value).toBe('http://127.0.0.1:7890')
  fireEvent.change(address, { target: { value: 'http://127.0.0.1:7891' } })
  fireEvent.change(screen.getByLabelText('Bypass list'), { target: { value: 'localhost,127.0.0.1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(save).toHaveBeenCalledExactlyOnceWith({ proxy: 'http://127.0.0.1:7891', noProxy: 'localhost,127.0.0.1' })
})

it('keeps the fields inert until the shell reports its configuration', () => {
  view({ failed: false, pending: false })
  expect((screen.getByLabelText('Proxy address') as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
})

it('reports a saved change as a status line and a rejected one as an alert', () => {
  const saved = view({ failed: false, pending: false, state: { proxy: '', noProxy: '' }, notice: { sequence: 1, outcome: 'saved' } })
  expect(screen.getByRole('status').textContent).toBe('Saved. Restart the app to apply it.')
  saved.unmount()
  view({ failed: false, pending: false, state: { proxy: '', noProxy: '' }, notice: { sequence: 2, outcome: 'format' } })
  expect(screen.getByRole('alert').textContent).toBe(en['desktop.proxy.format'])
})

it('marks the save button busy and explains a refused read', () => {
  view({ failed: false, pending: true, state: { proxy: '', noProxy: '' } })
  expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-busy')).toBe('true')
  cleanup()
  view({ failed: true, pending: false })
  expect(screen.getByRole('alert').textContent).toBe(en['desktop.proxy.readError'])
})
