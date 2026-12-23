import { useState, type FormEvent } from 'react'
import { MB, settingProblems, themes, type NumberSetting, type Settings, type Theme } from '@shared/settings'
import { canApply, type UpdateStatus } from '@shared/updates'
import { isExtensionCopy } from '../copy'
import { core, describeError } from '../core-client'
import { t } from '../i18n'
import { useModalDialog } from './use-modal-dialog'
import { useAppVersion } from './use-update-status'

interface Props {
  settings: Settings
  update: UpdateStatus
  /** Shows a theme while it is being chosen, or null to go back to the saved one. */
  onPreviewTheme(theme: Theme | null): void
  onManageEnvironments(): void
  /** Opens the extension's VS Code settings, in an Extension Copy. */
  onOpenExtensionSettings?(): void
  onSaved(settings: Settings): void
  onClose(): void
}

// The byte-sized settings are edited in whole megabytes.
const fields: { key: NumberSetting; unit: number; section: 'files' | 'logs' | 'messages' }[] = [
  { key: 'largeFileThreshold', unit: MB, section: 'files' },
  { key: 'openAnywayLimit', unit: MB, section: 'files' },
  { key: 'cacheSizeCap', unit: MB, section: 'files' },
  { key: 'defaultLastNLines', unit: 1, section: 'logs' },
  { key: 'defaultFirstNMessages', unit: 1, section: 'messages' },
  { key: 'lastNMessages', unit: 1, section: 'messages' }
]

/** A typed whole number, or NaN for anything else (which the shared rules then reject). */
const parseWhole = (text: string) => (/^\s*\d+\s*$/.test(text) ? Number(text) : NaN)

const issuesUrl = 'https://github.com/ducttapeworksorg/polyscope/issues'
const licenseUrl = 'https://github.com/ducttapeworksorg/polyscope/blob/main/LICENSE'

/**
 * Edits the app-wide settings. The theme is previewed as soon as it's picked; nothing is saved until Save. An Extension
 * Copy has no theme or updates of its own, but points to its VS Code settings.
 */
export function SettingsDialog(props: Props) {
  const { settings, update, onPreviewTheme, onManageEnvironments, onOpenExtensionSettings, onSaved, onClose } = props
  const extension = isExtensionCopy()
  const close = () => {
    onPreviewTheme(null)
    onClose()
  }
  const modal = useModalDialog(close)
  const [theme, setTheme] = useState(settings.theme)
  const [texts, setTexts] = useState(
    () => Object.fromEntries(fields.map(({ key, unit }) => [key, String(settings[key] / unit)])) as Record<NumberSetting, string>
  )
  const [solclientjsPath, setSolclientjsPath] = useState(settings.solclientjsPath)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [diagnostics, setDiagnostics] = useState<'copied' | 'failed' | null>(null)
  const version = useAppVersion()

  // Settings this dialog doesn't edit, like the sidebar's details toggle, are kept as they are.
  const edited: Settings = {
    ...settings,
    theme,
    solclientjsPath,
    ...(Object.fromEntries(fields.map(({ key, unit }) => [key, parseWhole(texts[key]) * unit])) as Record<NumberSetting, number>)
  }
  const problems = settingProblems(edited)
  const valid = Object.keys(problems).length === 0

  const pickTheme = (next: Theme) => {
    setTheme(next)
    onPreviewTheme(next)
  }

  const browseForSolclientjs = async () => {
    const picked = await window.polyscope.pickFolder()
    if (picked) setSolclientjsPath(picked)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!valid) return
    setBusy(true)
    setError(null)
    try {
      onSaved(await core.updateSettings(edited))
    } catch (e) {
      setError(describeError(e))
      setBusy(false)
    }
  }

  const copyDiagnostics = async () => {
    setDiagnostics(null)
    try {
      await window.polyscope.copyDiagnostics()
      setDiagnostics('copied')
    } catch {
      setDiagnostics('failed')
    }
  }

  const numberField = ({ key }: (typeof fields)[number]) => {
    const problem = problems[key]
    return (
      <label key={key} className="field field--inline">
        <span className="field__label">{t(`settings.${key}`)}</span>
        <input
          className="field__input field__input--number"
          inputMode="numeric"
          value={texts[key]}
          onChange={(e) => setTexts({ ...texts, [key]: e.target.value })}
          aria-invalid={problem ? true : undefined}
          aria-describedby={`setting-${key}-note`}
          spellCheck={false}
        />
        <span id={`setting-${key}-note`} className={problem ? 'field__problem' : 'field__hint'}>
          {problem ? t(`settings.problem.${problem}`) : t(`settings.${key}.hint`)}
        </span>
      </label>
    )
  }

  return (
    <dialog {...modal} className="dialog dialog--settings" aria-label={t('settings.title')}>
      <form className="dialog__form" onSubmit={submit} noValidate>
        <h2 className="dialog__title">{t('settings.title')}</h2>

        {/* What Save changes on the left; Environments, the app itself and help on the right. */}
        <div className="settings-columns">
          <div className="settings-column">
            {!extension && (
              <fieldset className="settings-section">
                <legend className="settings-section__title">{t('settings.appearance')}</legend>
                <div className="segmented" role="radiogroup" aria-label={t('settings.theme')}>
                  {themes.map((option) => (
                    <label key={option} className="segmented__option">
                      <input
                        type="radio"
                        name="theme"
                        value={option}
                        checked={theme === option}
                        onChange={() => pickTheme(option)}
                      />
                      {t(`settings.theme.${option}`)}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}

            <fieldset className="settings-section">
              <legend className="settings-section__title">{t('settings.files')}</legend>
              {fields.filter((f) => f.section === 'files').map(numberField)}
            </fieldset>

            <fieldset className="settings-section">
              <legend className="settings-section__title">{t('settings.logs')}</legend>
              {fields.filter((f) => f.section === 'logs').map(numberField)}
            </fieldset>

            <fieldset className="settings-section">
              <legend className="settings-section__title">{t('settings.messages')}</legend>
              {fields.filter((f) => f.section === 'messages').map(numberField)}
              <div className="field">
                <label className="field__label" htmlFor="setting-solclientjs">
                  {t('settings.solclientjsPath')}
                </label>
                <div className="field__row">
                  <input
                    id="setting-solclientjs"
                    className="field__input field__input--path"
                    value={solclientjsPath}
                    onChange={(e) => setSolclientjsPath(e.target.value)}
                    aria-invalid={problems.solclientjsPath ? true : undefined}
                    aria-describedby="setting-solclientjs-note"
                    spellCheck={false}
                  />
                  <button type="button" className="button button--quiet" onClick={browseForSolclientjs}>
                    {t('network.browse')}
                  </button>
                </div>
                <span id="setting-solclientjs-note" className={problems.solclientjsPath ? 'field__problem' : 'field__hint'}>
                  {problems.solclientjsPath ? t(`settings.problem.${problems.solclientjsPath}`) : t('settings.solclientjsPath.hint')}
                </span>
              </div>
            </fieldset>
          </div>

          <div className="settings-column">
            <fieldset className="settings-section">
              <legend className="settings-section__title">{t('settings.environments')}</legend>
              <p className="field__hint">{t('environments.intro')}</p>
              <div>
                <button type="button" className="button button--quiet" onClick={onManageEnvironments}>
                  {t('settings.manageEnvironments')}
                </button>
              </div>
            </fieldset>

            {extension ? (
              <fieldset className="settings-section">
                <legend className="settings-section__title">{t('settings.vsCode')}</legend>
                {version && <p className="field__hint">{t('settings.version', { version })}</p>}
                <p className="field__hint">{t('settings.vsCode.hint')}</p>
                <div>
                  <button type="button" className="button button--quiet" onClick={onOpenExtensionSettings}>
                    {t('settings.openExtensionSettings')}
                  </button>
                </div>
              </fieldset>
            ) : (
              <fieldset className="settings-section">
                <legend className="settings-section__title">{t('settings.updates')}</legend>
                {version && <p className="field__hint">{t('settings.version', { version })}</p>}
                <div className="settings-action">
                  {canApply(update) ? (
                    <button type="button" className="button button--quiet" onClick={() => void window.polyscope.applyUpdate()}>
                      {t(update.state === 'available' ? 'settings.downloadUpdate' : 'settings.restartToUpdate')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="button button--quiet"
                      disabled={update.state === 'off' || update.state === 'checking' || update.state === 'downloading'}
                      onClick={() => void window.polyscope.checkForUpdates()}
                    >
                      {t('settings.checkForUpdates')}
                    </button>
                  )}
                  {update.state === 'ready' && update.installFailed ? (
                    <span role="status" className="field__problem">
                      {t('settings.update.installFailed', { ...update })}
                    </span>
                  ) : (
                    <span role="status" className={update.state === 'error' ? 'field__problem' : 'field__hint'}>
                      {t(`settings.update.${update.state}`, { ...update })}
                    </span>
                  )}
                </div>
              </fieldset>
            )}

            <fieldset className="settings-section">
              <legend className="settings-section__title">{t('settings.help')}</legend>
              <p className="field__hint">
                {t('settings.diagnostics.hint')}{' '}
                <a href={issuesUrl} target="_blank" rel="noreferrer">
                  {t('settings.reportIssue')}
                </a>
              </p>
              <div className="settings-action">
                <button type="button" className="button button--quiet" onClick={copyDiagnostics}>
                  {t('settings.copyDiagnostics')}
                </button>
                <span role="status" className={diagnostics === 'failed' ? 'field__problem' : 'field__hint'}>
                  {diagnostics && t(`settings.diagnostics.${diagnostics}`)}
                </span>
              </div>
              <p className="field__hint">
                {t('settings.disclaimer')}{' '}
                <a href={licenseUrl} target="_blank" rel="noreferrer">
                  {t('settings.license')}
                </a>
                .
              </p>
            </fieldset>
          </div>
        </div>

        {error && (
          <p className="dialog__error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog__actions">
          <button type="button" className="button button--quiet" onClick={close}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" className="button button--primary" disabled={busy || !valid}>
            {t('settings.save')}
          </button>
        </div>
      </form>
    </dialog>
  )
}
