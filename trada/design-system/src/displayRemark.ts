/** Only suppress exact presentation duplicates; callers own role meanings and aliases. */
export function displayRemark(remark: string | null | undefined, redundantLabels: readonly string[]): string {
  const text = remark?.trim() ?? ''
  return redundantLabels.some((label) => label.trim().toLowerCase() === text.toLowerCase()) ? '' : text
}
