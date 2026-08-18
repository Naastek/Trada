export const QWEN_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1'

export const QWEN_CONTRACT_MODEL_OPTIONS = [
  { id: 'qwen3.8-max', label: 'Qwen 3.8 Max（旗舰，推荐）', family: 'Qwen 3.8' },
  { id: 'qwen3.7-plus', label: 'Qwen 3.7 Plus', family: 'Qwen 3.7' },
  { id: 'qwen3.7-plus-2026-05-26', label: 'Qwen 3.7 Plus 2026-05-26', family: 'Qwen 3.7' },
  { id: 'qwen3.7-flash', label: 'Qwen 3.7 Flash（低成本）', family: 'Qwen 3.7' },
  { id: 'qwen3.7-flash-2026-07-15', label: 'Qwen 3.7 Flash 2026-07-15', family: 'Qwen 3.7' },
  { id: 'qwen3.6-plus', label: 'Qwen 3.6 Plus', family: 'Qwen 3.6' },
  { id: 'qwen3.6-plus-2026-04-02', label: 'Qwen 3.6 Plus 2026-04-02', family: 'Qwen 3.6' },
  { id: 'qwen3.6-flash', label: 'Qwen 3.6 Flash', family: 'Qwen 3.6' },
  { id: 'qwen3.6-flash-2026-04-16', label: 'Qwen 3.6 Flash 2026-04-16', family: 'Qwen 3.6' },
  { id: 'qwen3.6-35b-a3b', label: 'Qwen 3.6 35B A3B', family: 'Qwen 3.6' },
  { id: 'qwen3.5-plus', label: 'Qwen 3.5 Plus', family: 'Qwen 3.5' },
  { id: 'qwen3.5-plus-2026-02-15', label: 'Qwen 3.5 Plus 2026-02-15', family: 'Qwen 3.5' },
  { id: 'qwen3.5-flash', label: 'Qwen 3.5 Flash', family: 'Qwen 3.5' },
  { id: 'qwen3.5-flash-2026-02-23', label: 'Qwen 3.5 Flash 2026-02-23', family: 'Qwen 3.5' },
  { id: 'qwen3.5-397b-a17b', label: 'Qwen 3.5 397B A17B', family: 'Qwen 3.5' },
  { id: 'qwen3.5-122b-a10b', label: 'Qwen 3.5 122B A10B', family: 'Qwen 3.5' },
  { id: 'qwen3.5-35b-a3b', label: 'Qwen 3.5 35B A3B', family: 'Qwen 3.5' },
  { id: 'qwen3.5-27b', label: 'Qwen 3.5 27B', family: 'Qwen 3.5' },
  { id: 'qwen3-vl-plus', label: 'Qwen3-VL Plus', family: 'Qwen3-VL' },
  { id: 'qwen3-vl-plus-2026-01-25', label: 'Qwen3-VL Plus 2026-01-25', family: 'Qwen3-VL' },
  { id: 'qwen3-vl-plus-2025-12-19', label: 'Qwen3-VL Plus 2025-12-19', family: 'Qwen3-VL' },
  { id: 'qwen3-vl-plus-2025-09-23', label: 'Qwen3-VL Plus 2025-09-23', family: 'Qwen3-VL' },
  { id: 'qwen3-vl-flash', label: 'Qwen3-VL Flash', family: 'Qwen3-VL' },
  { id: 'qwen3-vl-flash-2026-01-25', label: 'Qwen3-VL Flash 2026-01-25', family: 'Qwen3-VL' },
  { id: 'qwen3-vl-flash-2026-01-22', label: 'Qwen3-VL Flash 2026-01-22', family: 'Qwen3-VL' },
  { id: 'qwen3-vl-flash-2025-10-15', label: 'Qwen3-VL Flash 2025-10-15', family: 'Qwen3-VL' },
  { id: 'qwen3-vl-235b-a22b-instruct', label: 'Qwen3-VL 235B A22B Instruct', family: 'Qwen3-VL 开源' },
  { id: 'qwen3-vl-32b-instruct', label: 'Qwen3-VL 32B Instruct', family: 'Qwen3-VL 开源' },
  { id: 'qwen3-vl-30b-a3b-instruct', label: 'Qwen3-VL 30B A3B Instruct', family: 'Qwen3-VL 开源' },
  { id: 'qwen3-vl-8b-instruct', label: 'Qwen3-VL 8B Instruct', family: 'Qwen3-VL 开源' },
  { id: 'qwen2.5-vl-72b-instruct', label: 'Qwen2.5-VL 72B Instruct', family: 'Qwen2.5-VL' },
  { id: 'qwen2.5-vl-32b-instruct', label: 'Qwen2.5-VL 32B Instruct', family: 'Qwen2.5-VL' },
] as const

export const QWEN_CONTRACT_MODELS: readonly string[] = QWEN_CONTRACT_MODEL_OPTIONS.map((option) => option.id)
export const DEFAULT_QWEN_MODEL = 'qwen3.8-max'

export function qwenThinkingParameter(model: string): { enable_thinking: boolean } | Record<string, never> {
  if (model.includes('-instruct') || model.startsWith('qwen2.5-')) return {}
  return { enable_thinking: model.startsWith('qwen3.8-max') }
}
