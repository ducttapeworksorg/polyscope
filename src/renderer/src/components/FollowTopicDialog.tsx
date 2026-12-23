import { useState, type FormEvent } from 'react'
import { t } from '../i18n'
import { useModalDialog } from './use-modal-dialog'

interface Props {
  /** The Source's name. */
  source: string
  /** Follows the Topic Subscription typed in. */
  onFollow(topic: string): void
  onClose(): void
}

/** Asks for a one-off Topic Subscription to Follow, which isn't saved. */
export function FollowTopicDialog({ source, onFollow, onClose }: Props) {
  const modal = useModalDialog(onClose)
  const [typed, setTyped] = useState('')
  const topic = typed.trim()
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (topic) onFollow(topic)
  }
  return (
    <dialog {...modal} className="dialog" aria-label={t('followTopic.title')}>
      <form className="dialog__form" onSubmit={submit}>
        <h2 className="dialog__title">{t('followTopic.title')}</h2>
        <label className="field">
          <span className="field__label">{t('followTopic.topic')}</span>
          <input className="field__input field__input--path" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus spellCheck={false} />
          <span className="field__hint">{t('followTopic.topic.hint', { source })}</span>
        </label>
        <div className="dialog__actions">
          <button type="button" className="button button--quiet" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" className="button button--primary" disabled={!topic}>
            {t('logView.follow')}
          </button>
        </div>
      </form>
    </dialog>
  )
}
