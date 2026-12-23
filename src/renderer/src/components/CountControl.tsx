import { useEffect, useId, useState, type FormEvent } from 'react'
import { locale, t } from '../i18n'

type Count = number | 'all'

interface Props<C extends Count> {
  /** What it's how many of, like "Last N lines". */
  label: string
  /** Names the box a number is typed in. */
  typedLabel: string
  /** Styles that box, if its label needs more room. */
  inputClassName?: string
  choices: readonly C[]
  value: C
  onChange(value: C | number): void
}

const compact = new Intl.NumberFormat(locale, { notation: 'compact' })

const choiceLabel = (choice: Count) => (choice === 'all' ? t('logView.choice.all') : compact.format(choice))

/** How many lines or Messages a view shows: one of the usual choices, or a number typed in. Sits at the start of its toolbar. */
export function CountControl<C extends Count>({ label, typedLabel, inputClassName = '', choices, value, onChange }: Props<C>) {
  const id = useId()
  const typedValue = choices.includes(value) ? '' : String(value)
  const [typed, setTyped] = useState(typedValue)
  // Picking a choice, or another tab's number, replaces whatever was being typed.
  useEffect(() => setTyped(typedValue), [typedValue])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const count = Number(typed)
    if (Number.isSafeInteger(count) && count > 0 && count !== value) onChange(count)
    else setTyped(typedValue)
  }

  return (
    <form className="log-toolbar__lines" onSubmit={submit}>
      <span className="log-toolbar__label" id={`${id}-label`}>
        {label}
      </span>
      <div className="segmented" role="radiogroup" aria-labelledby={`${id}-label`}>
        {choices.map((choice) => (
          <label key={choice} className="segmented__option">
            <input type="radio" name={`${id}-count`} checked={value === choice} onChange={() => onChange(choice)} />
            {choiceLabel(choice)}
          </label>
        ))}
      </div>
      <input
        className={`field__input log-toolbar__input ${inputClassName}`}
        inputMode="numeric"
        aria-label={typedLabel}
        placeholder={typedLabel}
        value={typed}
        onChange={(e) => setTyped(e.target.value.replace(/\D/g, ''))}
        onBlur={submit}
      />
    </form>
  )
}
