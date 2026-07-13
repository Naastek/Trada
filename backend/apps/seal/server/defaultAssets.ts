import sharp from 'sharp'

import type { Repository, SealActor } from './repository.js'

const SYSTEM_ACTOR: SealActor = {
  authUserId: 'seal-system',
  username: 'seal-system',
  displayName: 'Seal 系统',
  effectivePermissionKeys: ['asset.read', 'asset.stamp.manage'],
  role: 'admin',
}

const DEFAULT_STAMPS = [
  { name: '合同专用章（测试）', center: '合同专用', ring: 'TRADA SEAL TEST' },
  { name: '骑缝测试章', center: '骑缝测试', ring: 'CONSECUTIVE SEAL' },
  { name: '财务专用章（测试）', center: '财务专用', ring: 'FINANCE SEAL TEST' },
] as const

function stampSvg({ center, ring }: { center: string; ring: string }) {
  return `
    <svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 640 640">
      <rect width="640" height="640" fill="none"/>
      <circle cx="320" cy="320" r="252" fill="none" stroke="#c41414" stroke-width="26"/>
      <circle cx="320" cy="320" r="208" fill="none" stroke="#c41414" stroke-width="10" opacity="0.9"/>
      <text x="320" y="142" fill="#c41414" font-family="Arial, sans-serif" font-size="36" font-weight="700" text-anchor="middle">${ring}</text>
      <text x="320" y="328" fill="#c41414" font-family="Arial, sans-serif" font-size="86" font-weight="800" text-anchor="middle">${center}</text>
      <text x="320" y="424" fill="#c41414" font-family="Arial, sans-serif" font-size="44" font-weight="700" text-anchor="middle">仅供测试</text>
      <polygon points="320,206 350,284 434,284 366,334 392,414 320,366 248,414 274,334 206,284 290,284" fill="#c41414"/>
    </svg>
  `
}

export async function ensureDefaultSealAssets(repository: Repository, enabled = false) {
  if (!enabled) {
    return
  }

  const existingStamps = repository.listAssets(SYSTEM_ACTOR).filter((asset) => asset.kind === 'stamp')
  if (existingStamps.length > 0) {
    return
  }

  for (const stamp of DEFAULT_STAMPS) {
    const buffer = await sharp(Buffer.from(stampSvg(stamp))).png().toBuffer()
    await repository.createAsset({
      buffer,
      kind: 'stamp',
      mimeType: 'image/png',
      name: stamp.name,
      originalName: `${stamp.name}.png`,
    }, SYSTEM_ACTOR)
  }
}
