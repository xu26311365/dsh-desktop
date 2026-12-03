// ui-settings-models client face: the Request Identity block (deployment-level User-Agent override).
// The persisted value and writer ride the settings transport under this plugin's
// namespace; the Host applies it to process.env.DSH_USER_AGENT on the next volatile update.
import { useState, type FocusEvent, type KeyboardEvent } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './ModelsSection.module.css'

/** The persisted settings section this block edits. */
export interface UserAgentFormValue {
  /** Full `User-Agent` replacement for provider requests; empty keeps the launch-time value. */
  userAgentOverride?: string
}

/** The block's injection face: the persisted value, its writer, and the section copy. */
export interface RequestIdentityInjected {
  hooks: { userAgent: ObservableSnapshot<string> }
  setUserAgent(value: string): Promise<void>
}

/** The block's composed props: the owner share, the bound value hook, the writer, and the section copy. */
export type RequestIdentityProps =
  PropsRuntime<'settings.models.request-identity'> &
  InjectFace<RequestIdentityInjected> &
  PropsLocale<'settings.models'>

// Quick-pick User-Agent identities the block offers in its datalist. The field
// stays free-form: any RFC 9110 field value the Host gate accepts.
const PRESETS = ['Go-http-client/1.1', 'curl/8.5.0', 'Mozilla/5.0 (X11; Linux x64; rv:120.0) Gecko/20100101 Firefox/120.0']

/**
 * The Request Identity block under the provider rows: a grouped card with the
 * active-value echo, an editable quick-pick field (datalist of common
 * identities plus any free text), a restore control, and a rejection alert
 * when the Host gate refuses a value.
 * @param props - value hook, writer, and localized copy.
 * @returns the block.
 */
export function RequestIdentity({ useUserAgent, setUserAgent, t }: RequestIdentityProps): ReactNode {
  const persisted = useUserAgent(value => value)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const write = (next: string): void => {
    setFailed(false)
    setBusy(true)
    void setUserAgent(next).catch(() => { setFailed(true) }).finally(() => { setBusy(false) })
  }
  const commit = (event: FocusEvent<HTMLInputElement>): void => {
    const next = event.target.value.trim()
    if (next !== persisted) write(next)
  }
  const keyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Enter') event.currentTarget.blur()
  }
  return <section className={css['requestIdentity']} aria-label={t('requestIdentity.title')}>
    <div className={css['requestIdentityHead']}>
      <span className={css['requestIdentityTitle']}>{t('requestIdentity.title')}</span>
      <span className={css['requestIdentityActive']}>{persisted === '' ? t('requestIdentity.activeDefault') : t('requestIdentity.activeCustom', { value: persisted })}</span>
    </div>
    <div className={css['requestIdentityFieldset']}>
      <div className={css['requestIdentityText']}>
        <div className={css['requestIdentityLabel']}>{t('requestIdentity.custom')}</div>
        <div className={css['requestIdentityDescription']}>{t('requestIdentity.description')}</div>
      </div>
      <div className={css['requestIdentityControls']}>
        <input
          key={persisted}
          className={css['requestIdentityInput']}
          type="text"
          defaultValue={persisted}
          placeholder={t('requestIdentity.placeholder')}
          aria-label={t('requestIdentity.custom')}
          spellCheck={false}
          autoComplete="off"
          maxLength={512}
          list="user-agent-presets"
          onBlur={commit}
          onKeyDown={keyDown}
        />
        <datalist id="user-agent-presets">
          {PRESETS.map(preset => <option key={preset} value={preset} />)}
        </datalist>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => { if (persisted !== '') write('') }}>
          {t('requestIdentity.restore')}
        </Button>
      </div>
      {failed && <div role="alert" className={css['requestIdentityError']}>{t('requestIdentity.error')}</div>}
    </div>
  </section>
}
