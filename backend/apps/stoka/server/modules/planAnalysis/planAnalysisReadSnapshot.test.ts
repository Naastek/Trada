import { describe, expect, it } from 'vitest'

import type { Queryable } from '../../shared/types.js'
import { withPlanAnalysisReadSnapshot } from './planAnalysisReadSnapshot.js'

describe('plan analysis read snapshot', () => {
  it('runs all reads on one repeatable-read, read-only transaction client', async () => {
    const commands: string[] = []
    let released = false
    const client = {
      query: async (text: string) => {
        commands.push(text)
        return { rows: [], rowCount: 0 }
      },
      release: () => { released = true },
    }
    const pool = {
      query: async () => { throw new Error('work must not use the pool outside its snapshot') },
      connect: async () => client,
    } as unknown as Queryable

    const result = await withPlanAnalysisReadSnapshot(pool, async (snapshot) => {
      await snapshot.query('select current plan source')
      await snapshot.query('select posted orders')
      return 'ok'
    })

    expect(result).toBe('ok')
    expect(commands).toEqual([
      'begin isolation level repeatable read read only',
      'select current plan source',
      'select posted orders',
      'commit',
    ])
    expect(released).toBe(true)
  })
})
