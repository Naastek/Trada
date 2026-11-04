import { createContext } from 'react'

export const PreviewReadOnlyContext = createContext(false)

export function renderStaticValue(value: string, className = 'paper-value-text') {
  const normalizedValue = value.trim()
  const displayValue = normalizedValue || '\u00a0'

  return (
    <span
      className={`${className}${
        normalizedValue === '/' || !normalizedValue ? ` ${className}--empty` : ''
      }`}
    >
      {displayValue}
    </span>
  )
}

