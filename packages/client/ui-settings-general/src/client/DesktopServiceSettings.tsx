/** Desktop-only restart controls; the Electron shell owns both service lifetimes. */
import { useCallback, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './DesktopServiceSettings.module.css'

/** Shell operations the General-settings group forwards to Electron. */
export interface DesktopServiceSettingsInjected {
  readonly restartService: () => Promise<void>
  readonly restartApplication: () => Promise<void>
}

type RestartTarget = 'service' | 'application'

/**
 * Render the page/service restart row and its confirmation dialog.
 * @param props - Shell operations and localized copy.
 * @returns The General settings group body.
 */
export function DesktopServiceSettings({ restartService, restartApplication, t }:
  PropsRuntime<'settings.general.group'> & PropsLocale<'settings'> & InjectFace<DesktopServiceSettingsInjected>) {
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
    {failure !== undefined && <div role="alert" className={css.feedback}>{failure}</div>}
    {status !== undefined && <div role="status" className={css.feedback}>{status}</div>}
    <div className={css.row} role="group" aria-label={t('desktop.service.title')}>
      <div className={css.rowText}>
        <div className={css.title}>{t('desktop.service.title')}</div>
        <div className={css.description}>{t('desktop.service.description')}</div>
      </div>
      <div className={css.actions}>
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
    </div>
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
