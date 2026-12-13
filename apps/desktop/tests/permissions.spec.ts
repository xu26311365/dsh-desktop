import { describe, expect, it } from 'vitest'
import { DesktopPermissions, permissionSettingsUrl, type PermissionNative } from '../src/permissions.ts'
import type { DesktopPermissionStatus } from '@deepseek-ai/dsh-client-ui-settings-general/types'

/** Fake platform calls that record which prompts the policy ordered. */
function fakeNative(overrides: Partial<PermissionNative> = {}): {
  native: PermissionNative
  asked: string[]
  opened: string[]
  prompts: () => number
} {
  const asked: string[] = []
  const opened: string[] = []
  let prompts = 0
  const base: PermissionNative = {
    platform: 'darwin',
    mediaStatus: (): DesktopPermissionStatus => 'not-determined',
    accessibilityTrusted: () => false,
    askMedia: async () => {},
    promptAccessibility: () => { prompts += 1 },
    openExternal: async (url) => { opened.push(url) },
    ...overrides,
  }
  const native: PermissionNative = {
    ...base,
    askMedia: async (kind) => { asked.push(kind); await base.askMedia(kind) },
  }
  return { native, asked, opened, prompts: () => prompts }
}

describe('Desktop permission policy', () => {
  it('maps every permission to its system settings pane', () => {
    expect(permissionSettingsUrl('darwin', 'microphone')).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone')
    expect(permissionSettingsUrl('darwin', 'screen')).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')
    expect(permissionSettingsUrl('darwin', 'accessibility')).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility')
    expect(permissionSettingsUrl('win32', 'microphone')).toBe('ms-settings:privacy-microphone')
    expect(permissionSettingsUrl('win32', 'screen')).toBeUndefined()
    expect(permissionSettingsUrl('linux', 'microphone')).toBeUndefined()
  })

  it('rejects an unknown permission name from IPC', () => {
    const policy = new DesktopPermissions(fakeNative().native)
    expect(() => policy.query('camera')).toThrow('Unsupported Desktop permission')
  })

  it('reports requestability per platform and permission', () => {
    const mac = new DesktopPermissions(fakeNative().native)
    expect(mac.query('microphone')).toMatchObject({ permission: 'microphone', status: 'not-determined', canRequest: true })
    const denied = new DesktopPermissions(fakeNative({ mediaStatus: (): DesktopPermissionStatus => 'denied' }).native)
    expect(denied.query('screen')).toMatchObject({ status: 'denied', canRequest: true })
    expect(denied.query('microphone')).toMatchObject({ status: 'denied', canRequest: false })
    const windows = new DesktopPermissions(fakeNative({ platform: 'win32' }).native)
    expect(windows.query('microphone')).toMatchObject({ status: 'not-determined', canRequest: false, canOpenSettings: true })
    expect(windows.query('accessibility')).toMatchObject({ status: 'unknown', canRequest: false, canOpenSettings: false })
  })

  it('asks the OS once while a prompt is in flight', async () => {
    const state = { status: 'not-determined' as DesktopPermissionStatus }
    const fake = fakeNative({
      mediaStatus: () => state.status,
      askMedia: async () => { state.status = 'granted' },
    })
    const policy = new DesktopPermissions(fake.native)
    const [first, second] = await Promise.all([policy.request('microphone'), policy.request('microphone')])
    expect(first).toMatchObject({ status: 'granted', canRequest: false })
    expect(second).toEqual(first)
    expect(fake.asked).toEqual(['microphone'])
  })

  it('prompts accessibility instead of a media request', async () => {
    const fake = fakeNative()
    const policy = new DesktopPermissions(fake.native)
    await policy.request('accessibility')
    expect(fake.prompts()).toBe(1)
    expect(fake.asked).toEqual([])
  })

  it('returns the current state when the OS cannot be asked', async () => {
    const fake = fakeNative({ platform: 'win32' })
    const policy = new DesktopPermissions(fake.native)
    await expect(policy.request('microphone')).resolves.toMatchObject({ status: 'not-determined' })
    expect(fake.asked).toEqual([])
  })

  it('opens the settings pane for the permission', async () => {
    const fake = fakeNative({ platform: 'win32' })
    const policy = new DesktopPermissions(fake.native)
    await policy.openSettings('microphone')
    expect(fake.opened).toEqual(['ms-settings:privacy-microphone'])
    await expect(policy.openSettings('screen')).rejects.toThrow('no Desktop permission settings shortcut')
  })

  it('lets a later request retry a failed prompt', async () => {
    const fake = fakeNative({ askMedia: async () => { throw new Error('prompt failed') } })
    const policy = new DesktopPermissions(fake.native)
    await expect(policy.request('microphone')).rejects.toThrow('prompt failed')
    await expect(policy.request('microphone')).rejects.toThrow('prompt failed')
    expect(fake.asked).toEqual(['microphone', 'microphone'])
  })
})
