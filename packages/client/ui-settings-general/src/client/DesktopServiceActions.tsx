/** Desktop-only restart actions, rendered inline in the settings header beside the document action. */

import { useCallback, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './DesktopServiceActions.module.css'

/** Shell operations the header exposes to the Electron service lifetimes. */
export interface DesktopServiceActionsInjected {
  readonly restartService: () => Promise<void>
  readonly restartApplication: () => Promise<void>
}

type RestartTarget = 'service' | 'application'

/**
 * Render the reload, service-restart, and application-restart buttons and their confirmation dialog.
 * @param props - Shell operations and localized copy.
 * @returns The header action group.
 */
export function DesktopServiceActions({ restartService, restartApplication, t }:
  PropsRuntime<'settings.action'> & PropsLocale<'settings'> & InjectFace<DesktopServiceActionsInjected>) {
  const [target, setTarget] = useState<RestartTarget>()
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string>()
  const [failure, setFailure] = useState<string>()

  const close = useCallback((): void => { setTarget(undefined) }, [])
  const reload = useCallback((): void => { window.location.reload() }, [])
  const requestService = useCallback((): void => { setTarget('service') }, [])
  const requestApplication = useCallback((): void => { setTarget('application') }, [])

  const execute = useCallback((): void => {
    if (target === undefined) return
    const restarting = target
    setTarget(undefined)
    setBusy(true)
    setStatus(undefined)
    setFailure(undefined)
    void (restarting === 'service' ? restartService() : restartApplication())
      .then(() => { setStatus(t(restarting === 'service' ? 'desktop.service.statusService' : 'desktop.service.statusApplication')) })
      .catch(() => { setFailure(t('desktop.service.failed')) })
      .finally(() => { setBusy(false) })
  }, [restartApplication, restartService, t, target])

  return <>
    <div className={css.actions} role="group" aria-label={t('desktop.service.title')}>
      <Button variant="outline" size="sm" disabled={busy} onClick={reload}>
        {t('desktop.service.reload')}
      </Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={requestService}>
        {t('desktop.service.restartService')}
      </Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={requestApplication}>
        {t('desktop.service.restartApplication')}
      </Button>
    </div>
    {failure === undefined ? null : <span className={css.error} role="alert">{failure}</span>}
    {status === undefined ? null : <span className={css.status} role="status">{status}</span>}
    <Modal open={target !== undefined} onClose={close} closeLabel={t('desktop.service.cancel')}
      title={t(target === 'application' ? 'desktop.service.confirmApplicationTitle' : 'desktop.service.confirmServiceTitle')}
      description={t(target === 'application' ? 'desktop.service.confirmApplicationBody' : 'desktop.service.confirmServiceBody')}
      footer={<>
        <Button variant="outline" onClick={close}>{t('desktop.service.cancel')}</Button>
        <Button variant="primary" onClick={execute}>
          {t(target === 'application' ? 'desktop.service.restartApplication' : 'desktop.service.restartService')}
        </Button>
      </>} />
  </>
}
