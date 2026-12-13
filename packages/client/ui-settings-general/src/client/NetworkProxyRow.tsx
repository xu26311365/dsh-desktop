/** Desktop-only proxy fields; validation, persistence, and environment precedence stay in Electron. */
import { useCallback, useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DesktopNetworkProxySource, DesktopNetworkProxySnapshot } from './network-proxy-source.ts'
import type { DesktopNetworkProxyState } from '../types.ts'
import type { SettingsKey } from './locales.ts'
import css from './NetworkProxyRow.module.css'

/** Framework-bound shell state and the explicit save action. */
export interface NetworkProxyRowInjected {
  hooks: { networkProxy: DesktopNetworkProxySource['store'] }
  save(value: DesktopNetworkProxyState): Promise<void>
}

/** Resolve the row's status line for the current observation. */
function statusKey(failed: boolean, notice: DesktopNetworkProxySnapshot['notice']): SettingsKey | undefined {
  if (failed) return 'desktop.proxy.readError'
  if (notice === undefined) return undefined
  return notice.outcome === 'saved' ? 'desktop.proxy.saved'
    : notice.outcome === 'format' ? 'desktop.proxy.format' : 'desktop.proxy.saveError'
}

/**
 * Render the proxy address and bypass list that the launcher reads from the Harness home.
 * @param props - Shell observation, save action and localized copy.
 * @returns The General settings row.
 */
export function NetworkProxyRow({ useNetworkProxy, save, t }:
  PropsRuntime<'settings.general.item'> & PropsLocale<'settings'> & InjectFace<NetworkProxyRowInjected>) {
  const { state, failed, pending, notice } = useNetworkProxy(value => value)
  const [draftProxy, setDraftProxy] = useState<string>()
  const [draftNoProxy, setDraftNoProxy] = useState<string>()
  const proxy = draftProxy ?? state?.proxy ?? ''
  const noProxy = draftNoProxy ?? state?.noProxy ?? ''
  const submit = useCallback((): void => {
    void save({ proxy, noProxy })
  }, [proxy, noProxy, save])
  const status = statusKey(failed, notice)
  const rejected = status !== undefined && status !== 'desktop.proxy.saved'
  return <div className={css.row} role="group" aria-label={t('desktop.proxy.title')}>
    <div className={css.rowText}>
      <div className={css.title}>{t('desktop.proxy.title')}</div>
      <div className={css.description}>{t('desktop.proxy.description')}</div>
    </div>
    <div className={css.form}>
      <label className={css.field}>
        <span className={css.label}>{t('desktop.proxy.address')}</span>
        <input className={css.input} type="text" inputMode="url" spellCheck={false} value={proxy}
          placeholder={t('desktop.proxy.addressPlaceholder')} disabled={state === undefined}
          onChange={(event) => { setDraftProxy(event.target.value) }} />
      </label>
      <label className={css.field}>
        <span className={css.label}>{t('desktop.proxy.bypass')}</span>
        <input className={css.input} type="text" spellCheck={false} value={noProxy}
          placeholder={t('desktop.proxy.bypassPlaceholder')} disabled={state === undefined}
          onChange={(event) => { setDraftNoProxy(event.target.value) }} />
      </label>
      <div className={css.actions}>
        <button type="button" className={css.save} disabled={pending || state === undefined}
          aria-busy={pending} onClick={submit}>
          {t('desktop.proxy.save')}
        </button>
        {status !== undefined && <div className={rejected ? css.error : css.status} role={rejected ? 'alert' : 'status'}>
          {t(status)}
        </div>}
      </div>
    </div>
  </div>
}
