import { describe, expect, expectTypeOf, it } from 'vitest'

import {
  TRADA_MODULE_KEY_DTOS,
  type TradaModuleKeyDto as GeneratedTradaModuleKeyDto,
} from './appManifest.generated'
import type { PlatformModuleAccessResponseDto, TradaModuleKeyDto } from './passauth'

describe('PassAuth module-access wire contract', () => {
  it('exports the generated manifest module-key type without a second DTO union', () => {
    expect(TRADA_MODULE_KEY_DTOS).toContain('expenses')
    expectTypeOf<TradaModuleKeyDto>().toEqualTypeOf<GeneratedTradaModuleKeyDto>()
  })

  it('represents the least-privilege access envelope used by a business-app consumer', () => {
    const response: PlatformModuleAccessResponseDto = {
      access: {
        accountId: 'auth-user-1',
        username: 'operator',
        displayName: 'Operator',
        isPlatformAdmin: false,
        moduleKey: 'expenses',
      },
    }

    expect(response).toEqual({
      access: {
        accountId: 'auth-user-1',
        username: 'operator',
        displayName: 'Operator',
        isPlatformAdmin: false,
        moduleKey: 'expenses',
      },
    })
    expect(response.access).not.toHaveProperty('sessionToken')
    expect(response.access).not.toHaveProperty('modulePermissions')
  })
})
