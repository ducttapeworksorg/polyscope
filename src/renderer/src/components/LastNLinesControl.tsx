import { lastNLinesChoices, type LastNLines } from '@shared/core-api'
import { t } from '../i18n'
import { CountControl } from './CountControl'

interface Props {
  value: LastNLines
  onChange(value: LastNLines): void
}

/** The "Last N lines" a log view fetches and keeps (following included). Sits at the start of every log view's toolbar. */
export const LastNLinesControl = ({ value, onChange }: Props) => (
  <CountControl label={t('logView.lastNLines')} typedLabel={t('logView.typed')} choices={lastNLinesChoices} value={value} onChange={onChange} />
)
