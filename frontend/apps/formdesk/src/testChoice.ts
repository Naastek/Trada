import { fireEvent } from '@testing-library/react'

export function selectChoice(trigger: HTMLElement, value: string) {
  fireEvent.click(trigger)
  const option = Array.from(document.querySelectorAll<HTMLButtonElement>('.trada-floating-layer[data-state="open"] [role="option"][data-choice-value]'))
    .find((candidate) => candidate.dataset.choiceValue === value)
  if (!option) throw new Error(`ChoiceSelect option not found: ${value}`)
  fireEvent.click(option)
}
