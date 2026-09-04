import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { normalizePlanScenario, usePlanScenario } from './planScenario'

const customers = [{ id: 'C1' }, { id: 'C2' }]
afterEach(() => window.history.replaceState(null, '', '/'))
describe('one global plan amplification', () => {
  it('keeps only accessible, valid amplified ratios; baseline is not a scenario', () => {
    expect(normalizePlanScenario({ C1: '100', C2: '150', denied: '120' }, ['C1', 'C2'])).toEqual({ C2: '150.00' })
    for (const value of ['99', '120.001', '10000', '1e3', '', 120, null]) {
      expect(normalizePlanScenario({ C1: value }, ['C1'])).toEqual({})
    }
  })
  it('updates every mounted consumer and restores ratios after navigation without losing unrelated URL state', () => {
    window.history.replaceState(null, '', '/?view=demands&keep=yes#saved')
    function Consumer({ name }: { name: string }) {
      const { scenario, changeScenario } = usePlanScenario(customers)
      return <button onClick={() => changeScenario({ C1: '150' })}>{name}:{scenario.C1 ?? '100'}</button>
    }
    render(<><Consumer name="global" /><Consumer name="table" /></>)
    act(() => screen.getByText('global:100').click())
    expect(screen.getByText('table:150.00')).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('keep')).toBe('yes')
    expect(window.location.hash).toBe('#saved')
    act(() => { window.history.replaceState(null, '', '/?view=full_matrix&planScenario=%7B%22C2%22%3A%22200%22%7D'); window.dispatchEvent(new PopStateEvent('popstate')) })
    expect(screen.getByText('table:100')).toBeInTheDocument()
  })
})
