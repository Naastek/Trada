import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'
import { clearButtercheckSessionCache } from '../sessionDataCache'
import { clearShellSessionSnapshot } from '../shellSessionSnapshot'

if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:test'
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => undefined

afterEach(() => {
  clearButtercheckSessionCache()
  clearShellSessionSnapshot()
})
