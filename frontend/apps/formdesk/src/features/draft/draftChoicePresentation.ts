import type { ContractRecord, SigningPresetKind, SigningPresetRecord, UpstreamCompanyRecord } from "../../../shared/types"
import { displayDate } from "../../workspaceModel"

export function formatUpstreamCompanyName(company: UpstreamCompanyRecord | undefined): string {
  if (!company) {
    return ''
  }

  return company.shortName && company.shortName !== company.name
    ? company.shortName
    : company.name
}

function formatContractLabel(contract: ContractRecord): string {
  const desc = contract.description.trim()
  const num = contract.contractNumber.trim()
  if (!desc) return contract.contractNumber
  const normDesc = desc.normalize('NFKC').replace(/[\s()（）]+/g, '').toLowerCase()
  const normNum = num.normalize('NFKC').replace(/[\s()（）]+/g, '').toLowerCase()
  if (!normNum || normDesc.includes(normNum)) {
    return contract.folioCode ? `${desc}（${contract.folioCode}）` : desc
  }
  return `${contract.contractNumber}（${contract.description}）`
}

export function formatContractOptionLabel(contract: ContractRecord): string {
  const label = formatContractLabel(contract)

  return contract.addedDate ? `${label} - ${displayDate(contract.addedDate)}` : label
}

export function pickSigningPreset(
  presets: SigningPresetRecord[],
  kind: SigningPresetKind,
  selectedId: string,
): SigningPresetRecord | null {
  const candidates = presets.filter((preset) => preset.kind === kind)

  return (
    candidates.find((preset) => preset.id === selectedId) ??
    candidates.find((preset) => preset.isDefault) ??
    candidates[0] ??
    null
  )
}
