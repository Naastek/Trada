interface SealDesignModeUrlProvider {
  assetImageUrl(assetId: string): string | null
  casePdfUrl(caseId: string): string | null
  approvalProofUrl(caseId: string): string | null
}

let provider: SealDesignModeUrlProvider | null = null

export function setSealDesignModeUrlProvider(next: SealDesignModeUrlProvider | null) {
  provider = next
}

export function sealDesignAssetImageUrl(assetId: string) {
  return provider?.assetImageUrl(assetId) ?? null
}

export function sealDesignPdfUrl(caseId: string) {
  return provider?.casePdfUrl(caseId) ?? null
}

export function sealDesignApprovalProofUrl(caseId: string) {
  return provider?.approvalProofUrl(caseId) ?? null
}
