/** Desktop-only OS permission controls; grants stay owned by the operating system. */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Modal, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DesktopPermission, DesktopPermissionSnapshot, DesktopPermissionStatus } from '../types.ts'
import css from './DesktopPermissions.module.css'

/** Shell calls the General-settings group forwards to Electron. */
export interface DesktopPermissionsInjected {
  readonly readPermission: (permission: DesktopPermission) => Promise<DesktopPermissionSnapshot>
  readonly requestPermission: (permission: DesktopPermission) => Promise<DesktopPermissionSnapshot>
  readonly openPermissionSettings: (permission: DesktopPermission) => Promise<void>
}

/** Dictionary key the settings namespace accepts. */
type SettingsKey = Parameters<PropsLocale<'settings'>['t']>[0]

const PERMISSIONS: readonly { permission: DesktopPermission; name: SettingsKey; hint: SettingsKey }[] = [
  { permission: 'screen', name: 'desktop.permissions.screen', hint: 'desktop.permissions.hint.screen' },
  { permission: 'accessibility', name: 'desktop.permissions.accessibility', hint: 'desktop.permissions.hint.accessibility' },
  { permission: 'microphone', name: 'desktop.permissions.microphone', hint: 'desktop.permissions.hint.microphone' },
]

const STATUS: Record<DesktopPermissionStatus, SettingsKey> = {
  'not-determined': 'desktop.permissions.status.notDetermined',
  granted: 'desktop.permissions.status.granted',
  denied: 'desktop.permissions.status.denied',
  restricted: 'desktop.permissions.status.restricted',
  unknown: 'desktop.permissions.status.unknown',
}

/**
 * Render the permission row and its dialog listing each grant the OS owns.
 * @param props - Shell permission calls and localized copy.
 * @returns The General settings group body.
 */
export function DesktopPermissions({ readPermission, requestPermission, openPermissionSettings, t }:
  PropsRuntime<'settings.general.group'> & PropsLocale<'settings'> & InjectFace<DesktopPermissionsInjected>) {
  const [open, setOpen] = useState(false)
  const [snapshots, setSnapshots] = useState<Partial<Record<DesktopPermission, DesktopPermissionSnapshot>>>({})
  const [failure, setFailure] = useState<string>()

  const load = useCallback((): void => {
    void Promise.all(PERMISSIONS.map(entry => readPermission(entry.permission)))
      .then((results) => {
        const next: Partial<Record<DesktopPermission, DesktopPermissionSnapshot>> = {}
        for (const result of results) next[result.permission] = result
        setSnapshots(next)
        setFailure(undefined)
      })
      .catch(() => { setFailure(t('desktop.permissions.failed')) })
  }, [readPermission, t])

  useEffect(() => {
    if (!open) return
    load()
    const onFocus = (): void => { load() }
    window.addEventListener('focus', onFocus)
    return () => { window.removeEventListener('focus', onFocus) }
  }, [load, open])

  const request = useCallback((permission: DesktopPermission): void => {
    void requestPermission(permission)
      .then((snapshot) => { setSnapshots(current => ({ ...current, [snapshot.permission]: snapshot })) })
      .catch(() => { setFailure(t('desktop.permissions.failed')) })
  }, [requestPermission, t])

  const openSettings = useCallback((permission: DesktopPermission): void => {
    void openPermissionSettings(permission).catch(() => { setFailure(t('desktop.permissions.failed')) })
  }, [openPermissionSettings, t])

  const close = useCallback((): void => { setOpen(false) }, [])
  const show = useCallback((): void => { setOpen(true) }, [])

  // Per-permission handlers keep element props referentially stable across renders.
  const rows = useMemo(() => PERMISSIONS.map((entry) => {
    const snapshot = snapshots[entry.permission]
    return {
      entry,
      snapshot,
      request: snapshot?.canRequest === true ? () => { request(entry.permission) } : undefined,
      settings: snapshot?.canOpenSettings === true ? () => { openSettings(entry.permission) } : undefined,
    }
  }), [openSettings, request, snapshots])

  return <>
    <div className={css.row} role="group" aria-label={t('desktop.permissions.title')}>
      <div className={css.rowText}>
        <div className={css.title}>{t('desktop.permissions.title')}</div>
        <div className={css.description}>{t('desktop.permissions.description')}</div>
      </div>
      <div className={css.actions}>
        <Button variant="outline" size="sm" onClick={show}>{t('desktop.permissions.open')}</Button>
      </div>
    </div>
    <Modal open={open} onClose={close} closeLabel={t('desktop.permissions.close')}
      title={t('desktop.permissions.dialogTitle')} description={t('desktop.permissions.dialogDescription')}
      footer={<Button variant="outline" onClick={close}>{t('desktop.permissions.close')}</Button>}>
      {failure !== undefined && <div role="alert" className={css.feedback}>{failure}</div>}
      {rows.map(({ entry, snapshot, request: ask, settings }) => <div key={entry.permission} className={css.permission}>
        <div className={css.permissionText}>
          <div className={css.permissionName}>{t(entry.name)}</div>
          <div className={css.permissionHint}>{t(entry.hint)}</div>
          <div className={css.permissionState} role="status">
            <StateDot state={snapshot?.status === 'granted' ? 'done' : 'idle'} />
            {t(snapshot === undefined ? 'desktop.permissions.checking' : STATUS[snapshot.status])}
          </div>
        </div>
        <div className={css.permissionActions}>
          {ask !== undefined && <Button variant="primary" size="sm" onClick={ask}>{t('desktop.permissions.request')}</Button>}
          {settings !== undefined && <Button variant="outline" size="sm" onClick={settings}>{t('desktop.permissions.settings')}</Button>}
        </div>
      </div>)}
    </Modal>
  </>
}
