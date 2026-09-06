import { createContext, useContext } from 'react'
import type { DeleteTarget } from './deletionPlan'
export const DeleteContext = createContext<(target: DeleteTarget) => void>(() => { throw new Error('Deletion provider missing') })
export const useDeleteResolution = () => useContext(DeleteContext)
