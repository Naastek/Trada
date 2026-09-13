export interface ModulePermissionSaveStep {
  dirty: boolean
  save: () => Promise<boolean>
}

/**
 * The account form saves owning-app permissions in a stable order. A failure
 * stops the sequence so another App's independent draft is never cleared by a
 * later refresh.
 */
export async function saveDirtyModulePermissions(
  steps: readonly ModulePermissionSaveStep[],
): Promise<boolean> {
  for (const step of steps) {
    if (step.dirty && !await step.save()) return false
  }

  return true
}
