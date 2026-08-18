import { describe, expect, it } from 'vitest'

import { DEFAULT_QWEN_MODEL, QWEN_CONTRACT_MODEL_OPTIONS, QWEN_CONTRACT_MODELS, qwenThinkingParameter } from './qwenModels.js'

describe('Richer Qwen visual model catalog', () => {
  it('offers every curated visual structured-output model once, including aliases and snapshots', () => {
    expect(QWEN_CONTRACT_MODEL_OPTIONS).toHaveLength(32)
    expect(new Set(QWEN_CONTRACT_MODELS).size).toBe(QWEN_CONTRACT_MODEL_OPTIONS.length)
    expect(QWEN_CONTRACT_MODELS).toEqual(expect.arrayContaining([
      'qwen3.8-max',
      'qwen3.7-flash',
      'qwen3-vl-flash',
      'qwen3-vl-flash-2026-01-25',
      'qwen3-vl-235b-a22b-instruct',
      'qwen2.5-vl-32b-instruct',
    ]))
    expect(DEFAULT_QWEN_MODEL).toBe('qwen3.8-max')
  })

  it('does not send unsupported thinking controls to instruct models', () => {
    expect(qwenThinkingParameter('qwen3.8-max')).toEqual({ enable_thinking: true })
    expect(qwenThinkingParameter('qwen3-vl-flash')).toEqual({ enable_thinking: false })
    expect(qwenThinkingParameter('qwen3-vl-32b-instruct')).toEqual({})
    expect(qwenThinkingParameter('qwen2.5-vl-32b-instruct')).toEqual({})
  })
})
