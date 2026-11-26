import type { BootstrapPayload } from './api/client'
import type { FeishuBatchWorkbench, SealAssetFolder, SealAssetVersion, SealCaseRecord, SealLayer } from '../shared/types'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { setSealDesignModeUrlProvider } from './designModeUrls'

type DesignModeEnv = {
  DEV?: boolean
  VITE_DESIGN_MODE?: string
}

const now = '2026-06-18T09:00:00.000+08:00'
const designStampSvg = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320">',
  '<rect width="320" height="320" fill="none"/>',
  '<circle cx="160" cy="160" r="118" fill="none" stroke="#b42318" stroke-width="14"/>',
  '<circle cx="160" cy="160" r="82" fill="none" stroke="#b42318" stroke-width="6"/>',
  '<text x="160" y="150" text-anchor="middle" font-size="34" font-family="Arial, sans-serif" font-weight="700" fill="#b42318">设计模式</text>',
  '<text x="160" y="196" text-anchor="middle" font-size="30" font-family="Arial, sans-serif" fill="#b42318">合同章</text>',
  '</svg>',
].join('')

const designSignatureSvg = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120">',
  '<rect width="320" height="120" fill="none"/>',
  '<path d="M28 72 C70 18, 92 103, 132 48 S205 26, 235 70 S274 92, 298 46" fill="none" stroke="#155eef" stroke-width="8" stroke-linecap="round"/>',
  '<text x="34" y="108" font-size="22" font-family="Arial, sans-serif" fill="#155eef">Design Signature</text>',
  '</svg>',
].join('')

const designApprovalSvg = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">',
  '<rect width="960" height="540" fill="#f8fafc"/>',
  '<rect x="72" y="70" width="816" height="400" rx="18" fill="#ffffff" stroke="#cbd5e1" stroke-width="4"/>',
  '<text x="120" y="145" font-size="42" font-family="Arial, sans-serif" font-weight="700" fill="#0f172a">设计模式 OA 审批截图</text>',
  '<text x="120" y="220" font-size="30" font-family="Arial, sans-serif" fill="#334155">状态：审批通过</text>',
  '<text x="120" y="280" font-size="30" font-family="Arial, sans-serif" fill="#334155">合同：设计模式合同.pdf</text>',
  '<text x="120" y="340" font-size="30" font-family="Arial, sans-serif" fill="#334155">经办人：设计模式用印员</text>',
  '</svg>',
].join('')

const designPdf = [
  '%PDF-1.4',
  '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
  '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
  '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>endobj',
  '4 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj',
  '5 0 obj<</Length 64>>stream',
  'BT /F1 18 Tf 72 760 Td (Seal Design Mode Placeholder) Tj ET',
  'endstream endobj',
  'trailer<</Root 1 0 R>>',
  '%%EOF',
].join('\n')

const designAssetFolder: SealAssetFolder = {
  id: 'DESIGN-SEAL-FOLDER',
  kind: 'stamp',
  name: '设计模式文件夹',
  createdAt: now,
}

const designStamp: SealAssetVersion = {
  id: 'DESIGN-SEAL-STAMP-V1',
  assetId: 'DESIGN-SEAL-STAMP',
  kind: 'stamp',
  name: '设计模式合同章',
  folderId: designAssetFolder.id,
  ownerAuthUserId: 'DESIGN-SEAL-USER',
  imageHash: 'design-seal-stamp',
  widthPx: 320,
  heightPx: 320,
  defaultRotation: 0,
  enabled: true,
  createdAt: now,
}

const designSignature: SealAssetVersion = {
  id: 'DESIGN-SEAL-SIGNATURE-V1',
  assetId: 'DESIGN-SEAL-SIGNATURE',
  kind: 'signature',
  name: '设计模式签名',
  folderId: '',
  ownerAuthUserId: 'DESIGN-SEAL-USER',
  imageHash: 'design-seal-signature',
  widthPx: 320,
  heightPx: 120,
  defaultRotation: 0,
  enabled: true,
  createdAt: now,
}

const draftCase: SealCaseRecord = {
  id: 'DESIGN-SEAL-CASE-DRAFT',
  title: '设计模式待盖章合同',
  sealReason: '设计模式合同审批完成，等待盖章。',
  status: 'ready',
  operatorAuthUserId: 'DESIGN-SEAL-USER',
  operatorUsername: 'design.seal',
  operatorDisplayName: '设计模式用印员',
  approvalProofFileName: '设计模式OA截图.png',
  sourceFileName: '设计模式合同.pdf',
  archivedPdfPath: '',
  pageCount: 1,
  layers: [
    {
      id: 'DESIGN-SEAL-LAYER-STAMP',
      type: 'stamp',
      placement: 'normal',
      pageIndex: 0,
      assetId: designStamp.assetId,
      assetVersionId: designStamp.id,
      assetName: designStamp.name,
      xRatio: 0.62,
      yRatio: 0.68,
      widthRatio: 0.18,
      heightRatio: 0.13,
      rotation: 0,
    },
    {
      id: 'DESIGN-SEAL-LAYER-DATE',
      type: 'date',
      pageIndex: 0,
      text: '2026/06/18',
      xRatio: 0.63,
      yRatio: 0.82,
      widthRatio: 0.16,
      heightRatio: 0.04,
      rotation: 0,
    },
  ],
  oaExternalRef: 'DESIGN-OA-001',
  createdAt: now,
  updatedAt: now,
  archivedAt: '',
  source: 'manual',
  companyName: '',
  companyFolderId: '',
  feishuConnectionId: '',
  feishuInstanceCode: '',
  feishuBatchId: '',
  allowedStampAssetIds: [],
  layersRevision: 0,
  summaryJson: { workingPaperVersion: 'Trada Seal A4 working paper v1' },
}

const archivedCase: SealCaseRecord = {
  id: 'DESIGN-SEAL-CASE-ARCHIVE',
  title: '设计模式已归档合同',
  sealReason: '设计模式归档样例。',
  status: 'archived',
  operatorAuthUserId: 'DESIGN-SEAL-USER',
  operatorUsername: 'design.seal',
  operatorDisplayName: '设计模式用印员',
  approvalProofFileName: '设计模式OA截图-归档.png',
  sourceFileName: '设计模式归档合同.pdf',
  archivedPdfPath: 'design-mode/archive/design-mode.pdf',
  pageCount: 1,
  layers: [
    {
      id: 'DESIGN-SEAL-LAYER-ARCHIVE-STAMP',
      type: 'stamp',
      placement: 'normal',
      pageIndex: 0,
      assetId: designStamp.assetId,
      assetVersionId: designStamp.id,
      assetName: designStamp.name,
      xRatio: 0.58,
      yRatio: 0.7,
      widthRatio: 0.18,
      heightRatio: 0.13,
      rotation: 0,
    },
  ],
  oaExternalRef: 'DESIGN-OA-ARCHIVED',
  createdAt: now,
  updatedAt: now,
  archivedAt: now,
  source: 'manual',
  companyName: '',
  companyFolderId: '',
  feishuConnectionId: '',
  feishuInstanceCode: '',
  feishuBatchId: '',
  allowedStampAssetIds: [],
  layersRevision: 0,
}

const designFeishuBatchId = 'DESIGN-FEISHU-BATCH-20260901'

const feishuBatchCases: SealCaseRecord[] = [
  {
    ...draftCase,
    id: 'DESIGN-SEAL-CASE-FEISHU-1',
    title: '经销协议（华东）',
    sealReason: '设计模式飞书审批：经销协议用印。',
    sourceFileName: '经销协议（华东）.pdf',
    source: 'feishu',
    companyName: '设计模式公司',
    companyFolderId: designAssetFolder.id,
    feishuConnectionId: 'DESIGN-FEISHU-A',
    feishuInstanceCode: 'DESIGN-FEISHU-APPROVAL-01',
    feishuBatchId: designFeishuBatchId,
    allowedStampAssetIds: [designStamp.assetId],
    layersRevision: 3,
  },
  {
    ...draftCase,
    id: 'DESIGN-SEAL-CASE-FEISHU-2',
    title: '补充协议（2026 Q3）',
    sealReason: '设计模式飞书审批：补充协议用印。',
    sourceFileName: '补充协议（2026 Q3）.pdf',
    source: 'feishu',
    companyName: '设计模式公司',
    companyFolderId: designAssetFolder.id,
    feishuConnectionId: 'DESIGN-FEISHU-A',
    feishuInstanceCode: 'DESIGN-FEISHU-APPROVAL-01',
    feishuBatchId: designFeishuBatchId,
    allowedStampAssetIds: [designStamp.assetId],
    layers: [],
    layersRevision: 0,
  },
  {
    ...draftCase,
    id: 'DESIGN-SEAL-CASE-FEISHU-3',
    title: '采购框架协议',
    sealReason: '设计模式飞书审批：采购框架协议用印。',
    sourceFileName: '采购框架协议.pdf',
    source: 'feishu',
    companyName: '设计模式公司',
    companyFolderId: designAssetFolder.id,
    feishuConnectionId: 'DESIGN-FEISHU-A',
    feishuInstanceCode: 'DESIGN-FEISHU-APPROVAL-01',
    feishuBatchId: designFeishuBatchId,
    allowedStampAssetIds: [designStamp.assetId],
    layersRevision: 4,
  },
]

const designBootstrap: BootstrapPayload = {
  assetFolders: [designAssetFolder],
  assets: [designStamp, designSignature],
  cases: [draftCase, archivedCase, ...feishuBatchCases],
  currentUser: {
    authUserId: 'DESIGN-SEAL-USER',
    username: 'design.seal',
    displayName: '设计模式用印员',
    isPlatformAdmin: true,
    role: 'admin',
    effectivePermissionKeys: [
      'page.workbench',
      'page.drafts',
      'page.archive',
      'page.assets',
      'page.feishu.manage',
      'case.create',
      'case.finalize',
      'case.download_pdf',
      'asset.read',
      'asset.stamp.manage',
      'asset.folder.manage',
      'asset.signature.manage',
    ],
    roleLabel: 'Seal 设计管理员',
  },
  feishuConnections: [{ id: 'DESIGN-FEISHU-A', name: '设计租户 A' }, { id: 'DESIGN-FEISHU-B', name: '设计租户 B' }],
  feishuIdentityLinks: [],
}

const designInboxFailureBootstrap: BootstrapPayload = {
  ...designBootstrap,
  cases: [],
  currentUser: {
    authUserId: 'DESIGN-SEAL-USER',
    username: 'jessie',
    displayName: 'Jessie',
    isPlatformAdmin: false,
    role: 'operator',
    effectivePermissionKeys: ['page.drafts', 'case.read'],
    roleLabel: '用印员',
  },
  manualCaseCreationEnabled: false,
  feishuImportFailures: [{
    id: 'DESIGN-FEISHU-FAILURE-XLSX',
    instanceCode: '8CF9FDE3-011F-46D2-A2CF-2DF2CA7AEB3F',
    applicantFeishuUserId: 'DESIGN-FEISHU-USER',
    operatorAuthUserId: 'DESIGN-SEAL-USER',
    tradaUsername: 'jessie',
    feishuUserName: 'Jessie 飞书',
    companyName: '恒伟实创（上海）食品科技有限公司',
    sealReason: '202607 BRF 对账函盖章',
    attempts: 1,
    errorMessage: '附件“202607 BRF对账函.xlsx”格式不支持；仅支持 PDF、Word 或 PNG/JPEG 图片',
    updatedAt: '2026-08-03T12:30:05.372+08:00',
  }],
}

const designFeishuConnection = {
  id: 'DESIGN-FEISHU-A',
  name: '设计租户 A',
  appId: 'cli_design',
  appSecretConfigured: true,
  verificationTokenConfigured: true,
  tenantKey: 'tenant-design',
  approvalCode: 'DESIGN-APPROVAL-CODE',
  oauthRedirectUrl: 'https://example.com/trada/seal/api/integrations/feishu/DESIGN-FEISHU-A/oauth/callback',
  enabled: true,
  fields: {
    company: 'widget-company', stampTypes: 'widget-stamps', reason: 'widget-reason',
    attachments: 'widget-files', title: 'widget-title',
  },
  companyOptions: {
    company_design: { companyName: '设计模式公司', folderId: designAssetFolder.id },
  },
  stampMappings: {
    company_design: { contract: { assetId: designStamp.assetId, stampName: designStamp.name } },
  },
  updatedAt: now,
  connectionUpdatedAt: now,
}

function dataUrl(svg: string) {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

function pdfDataUrl() {
  return `data:application/pdf;base64,${btoa(designPdf)}`
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function svgResponse(svg: string) {
  return new Response(svg, {
    status: 200,
    headers: { 'Content-Type': 'image/svg+xml' },
  })
}

function pdfResponse() {
  return new Response(new TextEncoder().encode(designPdf), {
    status: 200,
    headers: { 'Content-Type': 'application/pdf' },
  })
}

function requestPath(input: RequestInfo | URL) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  const url = new URL(raw, 'http://127.0.0.1')
  const pathname = [
    [TRADA_API_BASE_PATHS.seal, '/api'],
    ['/seal/api', '/api'],
  ].reduce((currentPathname, [prefix, target]) => replaceApiPrefix(currentPathname, prefix, target), url.pathname)

  return `${pathname}${url.search}`
}

function replaceApiPrefix(pathname: string, prefix: string, target: string) {
  if (pathname === prefix) {
    return target
  }

  return pathname.startsWith(`${prefix}/`) ? `${target}${pathname.slice(prefix.length)}` : pathname
}

function caseForPath(pathname: string) {
  const caseId = pathname.match(/^\/api\/cases\/([^/]+)/)?.[1]

  return designBootstrap.cases.find((record) => record.id === caseId) ?? draftCase
}

export function isSealDesignModeEnabled(env: DesignModeEnv) {
  return env.DEV === true && env.VITE_DESIGN_MODE === 'true'
}

export function sealDesignAssetImageUrl(assetId: string, env: DesignModeEnv = import.meta.env) {
  if (!isSealDesignModeEnabled(env)) {
    return null
  }

  if (assetId === designStamp.id) {
    return dataUrl(designStampSvg)
  }

  if (assetId === designSignature.id) {
    return dataUrl(designSignatureSvg)
  }

  return null
}

export function sealDesignPdfUrl(caseId: string, env: DesignModeEnv = import.meta.env) {
  if (!isSealDesignModeEnabled(env) || !caseId.startsWith('DESIGN-SEAL-CASE-')) {
    return null
  }

  return pdfDataUrl()
}

export function sealDesignApprovalProofUrl(caseId: string, env: DesignModeEnv = import.meta.env) {
  if (!isSealDesignModeEnabled(env) || !caseId.startsWith('DESIGN-SEAL-CASE-')) {
    return null
  }

  return dataUrl(designApprovalSvg)
}

export function createSealDesignModeFetch(): typeof fetch {
  let inboxFailureAcknowledged = false
  let cases = designBootstrap.cases.map((record) => ({ ...record, layers: [...record.layers] }))
  const completedCaseIds = new Set<string>([feishuBatchCases[0].id, feishuBatchCases[2].id])
  let feishuBindings: NonNullable<BootstrapPayload['feishuBindings']> = (designBootstrap.feishuConnections ?? []).map((connection) => ({
    connectionId: connection.id,
    connectionName: connection.name,
    status: 'pending',
    feishuUserName: '',
    updatedAt: '',
  }))

  const caseForId = (caseId: string) => cases.find((record) => record.id === caseId) ?? draftCase
  const batchWorkbench = (): FeishuBatchWorkbench => {
    const attachments = feishuBatchCases.map((template, index) => {
      const record = caseForId(template.id)
      const archived = record.status === 'archived'
      const completed = archived || completedCaseIds.has(record.id)
      return {
        case: record,
        attachmentIndex: index + 1,
        completionStatus: archived ? 'archived' as const : completed ? 'completed' as const : 'pending' as const,
        completedAt: completed ? now : '',
        completedLayersRevision: completed ? (record.layersRevision ?? 0) : 0,
      }
    })
    const completedCount = attachments.filter((attachment) => attachment.completionStatus !== 'pending').length
    const allCompleted = completedCount === attachments.length
    return {
      batchId: designFeishuBatchId,
      archiveStatus: attachments.every((attachment) => attachment.completionStatus === 'archived') ? 'archived' : 'active',
      totalCount: attachments.length,
      completedCount,
      allCompleted,
      canFinalize: allCompleted,
      attachments,
    }
  }
  return async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const path = requestPath(input)
    const { pathname } = new URL(path, 'http://127.0.0.1')

    if (pathname === '/api/bootstrap') {
      const inboxFailurePreview = window.location.search.includes('design=inbox-error')
      const selectedBootstrap = inboxFailurePreview && !inboxFailureAcknowledged ? designInboxFailureBootstrap : { ...designBootstrap, cases }
      return jsonResponse({ ...selectedBootstrap, feishuBindings })
    }

    if (pathname === '/trada/folio/api/signing-assets') {
      return jsonResponse({
        actor: {
          authUserId: 'DESIGN-SEAL-USER',
          displayName: '设计模式用印员',
          isPlatformAdmin: true,
          canEditStamps: true,
          readonlyPreview: false,
        },
        folders: [{ id: designAssetFolder.id, kind: 'stamp', name: designAssetFolder.name, entityId: '', createdAt: now, updatedAt: now }],
        owners: [{ id: 'DESIGN-SEAL-USER', displayName: '设计模式用印员', isPlatformAdmin: true }],
        assets: [
          {
            id: designStamp.id,
            assetId: designStamp.assetId,
            kind: 'stamp',
            name: designStamp.name,
            folderId: designStamp.folderId,
            entityId: '',
            ownerAuthUserId: '',
            imageHash: designStamp.imageHash,
            imageSizeBytes: 512,
            widthPx: designStamp.widthPx,
            heightPx: designStamp.heightPx,
            defaultRotation: designStamp.defaultRotation,
            documentSides: ['pickup', 'delivery'],
            defaultLayers: null,
            isDefault: false,
            enabled: true,
            canRestoreCrop: false,
            sourceApp: 'seal',
            createdAt: now,
            updatedAt: now,
          },
          {
            id: designSignature.id,
            assetId: designSignature.assetId,
            kind: 'signature',
            name: designSignature.name,
            folderId: '',
            entityId: '',
            ownerAuthUserId: designSignature.ownerAuthUserId,
            imageHash: designSignature.imageHash,
            imageSizeBytes: 512,
            widthPx: designSignature.widthPx,
            heightPx: designSignature.heightPx,
            defaultRotation: 0,
            documentSides: ['pickup', 'delivery'],
            defaultLayers: null,
            isDefault: false,
            enabled: true,
            canRestoreCrop: false,
            sourceApp: 'seal',
            createdAt: now,
            updatedAt: now,
          },
        ],
      })
    }

    if (pathname === '/trada/folio/api/bootstrap') {
      return jsonResponse({ records: [] })
    }

    if (pathname === `/api/feishu/batches/${designFeishuBatchId}` && method === 'GET') {
      return jsonResponse({ batch: batchWorkbench() })
    }

    const completionMatch = pathname.match(new RegExp(`^/api/feishu/batches/${designFeishuBatchId}/items/([^/]+)/completion$`))
    if (completionMatch && method === 'PUT') {
      const caseId = decodeURIComponent(completionMatch[1])
      completedCaseIds.add(caseId)
      return jsonResponse({ batch: batchWorkbench() })
    }

    if (pathname === `/api/feishu/batches/${designFeishuBatchId}/finalize` && method === 'POST') {
      const batch = batchWorkbench()
      if (!batch.allCompleted) return jsonResponse({ message: '仍有附件待完成' }, 409)
      cases = cases.map((record) => record.feishuBatchId === designFeishuBatchId ? {
        ...record,
        status: 'archived' as const,
        archivedAt: now,
        archivedPdfPath: `design-mode/${record.id}.pdf`,
      } : record)
      const archivedBatch = batchWorkbench()
      return jsonResponse({
        batch: archivedBatch,
        files: archivedBatch.attachments.map((attachment) => ({
          caseId: attachment.case.id,
          attachmentIndex: attachment.attachmentIndex,
          fileName: `${attachment.case.sourceFileName.replace(/\.pdf$/i, '')}-已盖章.pdf`,
        })),
      })
    }

    const skipBindingMatch = pathname.match(/^\/api\/feishu\/connections\/([^/]+)\/skip-binding$/)
    if (skipBindingMatch && method === 'POST') {
      const connectionId = decodeURIComponent(skipBindingMatch[1])
      feishuBindings = feishuBindings.map((binding) => binding.connectionId === connectionId ? {
        ...binding,
        status: 'skipped',
        updatedAt: now,
      } : binding)
      return jsonResponse({ binding: feishuBindings.find((binding) => binding.connectionId === connectionId) })
    }

    if (pathname.endsWith('/api/feishu/import-failures/DESIGN-FEISHU-FAILURE-XLSX/acknowledge') && method === 'POST') {
      inboxFailureAcknowledged = true
      return jsonResponse({ acknowledgedFailureId: 'DESIGN-FEISHU-FAILURE-XLSX' })
    }

    if (pathname === '/api/feishu/admin/configuration') {
      return jsonResponse({
        connections: [designFeishuConnection, { ...designFeishuConnection, id: 'DESIGN-FEISHU-B', name: '设计租户 B' }],
        identityLinks: [{
          id: 'DESIGN-FEISHU-LINK', connectionId: 'DESIGN-FEISHU-A', feishuUserId: 'ou_design_user',
          feishuUserName: '飞书设计用户', authUserId: 'DESIGN-SEAL-USER', createdAt: now, updatedAt: now,
        }],
        profiles: [{
          authUserId: 'DESIGN-SEAL-USER', username: 'design.seal', displayName: '设计模式用印员', role: 'admin', status: 'active', feishuCaseEligible: true,
        }],
      })
    }

    if (pathname.includes('/api/feishu/admin/connections/') && pathname.endsWith('/approval-options')) {
      return jsonResponse({ controls: [
        { id: 'widget-company', name: '公司主体', type: 'radioV2', options: [{ id: 'company_design', label: '设计模式公司' }] },
        {
          id: 'widget-stamps',
          name: '印章类型',
          type: 'checkboxV2',
          options: [
            { id: 'contract', label: '合同专用章' },
            { id: 'company', label: '公章' },
          ],
        },
        { id: 'widget-reason', name: '用印事由', type: 'textarea', options: [] },
        { id: 'widget-files', name: '附件', type: 'attachmentV2', options: [] },
        { id: 'widget-title', name: '用印标题', type: 'input', options: [] },
      ] })
    }

    if (pathname.includes('/api/feishu/admin/connections/') && pathname.endsWith('/mapping') && method === 'PUT') {
      return jsonResponse({ connection: designFeishuConnection })
    }

    if (pathname.includes('/api/feishu/admin/connections/') && method === 'PUT') {
      return jsonResponse({ connection: designFeishuConnection })
    }

    if (pathname === '/api/feishu/identity-links' && method === 'PUT') {
      return jsonResponse({ link: {
        id: 'DESIGN-FEISHU-LINK', connectionId: 'DESIGN-FEISHU-A', feishuUserId: 'ou_design_user',
        feishuUserName: '飞书设计用户', authUserId: 'DESIGN-SEAL-USER', createdAt: now, updatedAt: now,
      } })
    }

    if (pathname.endsWith('/image')) {
      return svgResponse(pathname.includes(designSignature.id) ? designSignatureSvg : designStampSvg)
    }

    if (pathname.endsWith('/pdf') || pathname.endsWith('/approval-proof') || pathname.endsWith('/sealed-pdf')) {
      return pdfResponse()
    }

    if (pathname === '/api/asset-folders' && method === 'POST') {
      return jsonResponse({ folder: designAssetFolder }, 201)
    }

    if (pathname.includes('/asset-folders/')) {
      return jsonResponse({ folder: designAssetFolder })
    }

    if (pathname === '/api/cases' && method === 'POST') {
      return jsonResponse({ case: draftCase }, 201)
    }

    if (pathname.includes('/cases/') && pathname.endsWith('/layers')) {
      const caseId = pathname.match(/^\/api\/cases\/([^/]+)/)?.[1] ?? ''
      const record = caseForId(caseId)
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { layers?: SealLayer[] } : {}
      const next = { ...record, layers: body.layers ?? record.layers, layersRevision: (record.layersRevision ?? 0) + 1, updatedAt: now }
      cases = cases.map((item) => item.id === record.id ? next : item)
      completedCaseIds.delete(record.id)
      return jsonResponse({ case: next })
    }

    if (pathname.includes('/cases/') && method === 'PATCH') {
      const caseId = pathname.match(/^\/api\/cases\/([^/]+)/)?.[1] ?? ''
      return jsonResponse({ case: caseForId(caseId) })
    }

    if (pathname.includes('/cases/') && pathname.endsWith('/finalize')) {
      return jsonResponse({ case: archivedCase })
    }

    if (pathname.includes('/cases/') && (pathname.endsWith('/source-file') || pathname.endsWith('/approval-proof'))) {
      return jsonResponse({ case: caseForPath(pathname) })
    }

    if (pathname === '/api/assets' && method === 'POST') {
      return jsonResponse({ asset: designStamp }, 201)
    }

    if (pathname.includes('/assets/') && pathname.endsWith('/replacement')) {
      return jsonResponse({ asset: designStamp })
    }

    if (method === 'DELETE') {
      return jsonResponse({ deletedCaseId: draftCase.id, deletedAssetId: designStamp.id, deletedVersionIds: [designStamp.id] })
    }

    if (pathname.includes('/assets/')) {
      return jsonResponse({ asset: pathname.includes(designSignature.id) ? designSignature : designStamp })
    }

    return jsonResponse({ message: `Design Mode fixture missing: ${pathname}` }, 404)
  }
}

export function setupSealDesignMode(env: DesignModeEnv = import.meta.env) {
  if (!isSealDesignModeEnabled(env) || typeof window === 'undefined') {
    setSealDesignModeUrlProvider(null)
    return
  }

  setSealDesignModeUrlProvider({
    assetImageUrl: (assetId) => sealDesignAssetImageUrl(assetId, env),
    casePdfUrl: (caseId) => sealDesignPdfUrl(caseId, env),
    approvalProofUrl: (caseId) => sealDesignApprovalProofUrl(caseId, env),
  })
  globalThis.fetch = createSealDesignModeFetch()
}
