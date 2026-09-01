import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { getDraftExportMissingFields } from '../shared/draftModel.js'
import { recognizeDraftFromRawInput } from '../shared/autoFill.js'
import { resolveDocument } from '../shared/documentResolver.js'
import { closePdfRenderer, renderDocumentPdf } from '../server/documentPdfRenderer.js'
import {
  addAcceptanceCargoes,
  createAcceptanceBaseDraft,
  multiVehicleAcceptanceBootstrap,
  multiVehicleAcceptanceCases,
} from './multiVehicleAcceptanceCases.js'

const execFileAsync = promisify(execFile)

interface ManifestFile {
  bytes: number
  filename: string
  sha256: string
  type: 'pickup' | 'delivery'
  vehicleIndex?: number
  vehicleNumber?: string
}

interface ManifestCase {
  files: ManifestFile[]
  id: string
  label: string
  mode: 'multi' | 'single'
  vehicleCount: number
  vehicles: Array<{
    batchLines: string[]
    deliveryQuantity: string
    destinationName: string
    driverName: string
    driverPhone: string
    loadedQuantity: string
    vehicleNumber: string
    vehicleType: string
  }>
}

function outputArgument(): string {
  const outputIndex = process.argv.indexOf('--output')
  const requested = outputIndex >= 0 ? process.argv[outputIndex + 1] : ''

  if (!requested || requested.startsWith('-')) {
    throw new Error('请通过 --output 指定一个尚不存在的验收输出目录')
  }

  return resolve(requested)
}

function pdfFilename(prefix: number, label: string): string {
  return `${String(prefix).padStart(2, '0')}-${label.replace(/[\\/:*?"<>|]/g, '_')}.pdf`
}

function hash(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

function vehicleBatchLines(batch: string): string[] {
  return batch.split('\n').map((line) => line.trim()).filter(Boolean)
}

function expectedVehicleBatchLines(vehicle: typeof multiVehicleAcceptanceCases[number]['vehicles'][number]): string[] {
  return [vehicle.batch, vehicle.additionalCargo?.batch ?? '']
    .flatMap(vehicleBatchLines)
}

async function verifyPdfText(filePath: string, expectedValues: string[], forbiddenValues: string[]) {
  const { stdout } = await execFileAsync('pdftotext', ['-layout', filePath, '-'], { maxBuffer: 4 * 1024 * 1024 })
  const { stdout: info } = await execFileAsync('pdfinfo', [filePath], { maxBuffer: 1024 * 1024 })

  if (!/^Pages:\s+1\s*$/m.test(info)) {
    throw new Error(`${basename(filePath)} 必须恰好为一页 A4 PDF`)
  }

  for (const expectedValue of expectedValues) {
    if (!stdout.includes(expectedValue)) {
      throw new Error(`${basename(filePath)} 缺少预期内容：${expectedValue}`)
    }
  }

  for (const forbiddenValue of forbiddenValues) {
    if (stdout.includes(forbiddenValue)) {
      throw new Error(`${basename(filePath)} 错误包含其他车辆内容：${forbiddenValue}`)
    }
  }
}

async function requirePdfTextTool() {
  try {
    await execFileAsync('pdftotext', ['-v'])
    await execFileAsync('pdfinfo', ['-v'])
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      throw new Error('缺少 pdftotext 或 pdfinfo；请先安装 Poppler 后再生成验收文档')
    }
    throw error
  }
}

async function writeVerifiedPdf(
  directory: string,
  filename: string,
  type: ManifestFile['type'],
  buffer: Buffer,
  expectedValues: string[],
  forbiddenValues: string[] = [],
): Promise<ManifestFile> {
  if (!buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new Error(`${filename} 不是有效的 PDF 输出`)
  }

  const filePath = join(directory, filename)
  await writeFile(filePath, buffer, { flag: 'wx' })
  await verifyPdfText(filePath, expectedValues, forbiddenValues)

  return {
    bytes: buffer.byteLength,
    filename,
    sha256: hash(buffer),
    type,
  }
}

async function main() {
  const outputDirectory = outputArgument()
  await requirePdfTextTool()
  await mkdir(outputDirectory)
  const manifestCases: ManifestCase[] = []
  const sampleSections: string[] = []

  try {
    for (const acceptanceCase of multiVehicleAcceptanceCases) {
      const caseDirectory = join(outputDirectory, `${acceptanceCase.id}-${acceptanceCase.vehicles.length}车`)
      await mkdir(caseDirectory)
      const recognition = recognizeDraftFromRawInput(
        multiVehicleAcceptanceBootstrap,
        createAcceptanceBaseDraft(acceptanceCase),
        acceptanceCase.rawInput,
      )
      const recognizedDraft = addAcceptanceCargoes(recognition.draftValues, acceptanceCase)
      const missingFields = getDraftExportMissingFields(recognizedDraft)

      if (recognition.warnings.length > 0 || missingFields.length > 0) {
        throw new Error(`${acceptanceCase.id} 识别后仍有未匹配或必填缺失项`)
      }

      const resolved = resolveDocument(multiVehicleAcceptanceBootstrap, recognizedDraft)

      if (resolved.deliveryDocuments.length !== acceptanceCase.vehicles.length) {
        throw new Error(`${acceptanceCase.id} 送货单数量不正确`)
      }

      const files: ManifestFile[] = []
      const pickupFilename = pdfFilename(1, `提货单-${acceptanceCase.id}-${acceptanceCase.vehicles.length}车`)
      const pickupBuffer = await renderDocumentPdf(resolved, 'pickup')
      files.push(await writeVerifiedPdf(
        caseDirectory,
        pickupFilename,
        'pickup',
        pickupBuffer,
        acceptanceCase.vehicles.flatMap((vehicle) => [
          vehicle.vehicleNumber,
          vehicle.driverName,
          vehicle.loadedQuantity,
          ...expectedVehicleBatchLines(vehicle),
        ]),
      ))

      for (const [vehicleIndex, vehicle] of acceptanceCase.vehicles.entries()) {
        const deliveryDocument = resolved.deliveryDocuments[vehicleIndex]
        const deliveryFilename = pdfFilename(
          vehicleIndex + 2,
          `送货单-车${vehicleIndex + 1}-${vehicle.vehicleNumber}-${vehicle.destinationName}`,
        )
        const deliveryBuffer = await renderDocumentPdf({ ...resolved, deliveryDocument }, 'delivery')
        const file = await writeVerifiedPdf(
          caseDirectory,
          deliveryFilename,
          'delivery',
          deliveryBuffer,
          [
            vehicle.vehicleNumber,
            vehicle.driverName,
            vehicle.driverPhone,
            vehicle.deliveryQuantity,
            vehicle.receiverWarehouseName,
            ...expectedVehicleBatchLines(vehicle),
          ],
          acceptanceCase.vehicles
            .filter((_, siblingIndex) => siblingIndex !== vehicleIndex)
            .flatMap((siblingVehicle) => [
              siblingVehicle.vehicleNumber,
              siblingVehicle.driverPhone,
              ...expectedVehicleBatchLines(siblingVehicle),
            ]),
        )
        files.push({ ...file, vehicleIndex: vehicleIndex + 1, vehicleNumber: vehicle.vehicleNumber })
      }

      manifestCases.push({
        files,
        id: acceptanceCase.id,
        label: acceptanceCase.label,
        mode: acceptanceCase.mode,
        vehicleCount: acceptanceCase.vehicles.length,
        vehicles: acceptanceCase.vehicles.map((vehicle) => ({
          batchLines: expectedVehicleBatchLines(vehicle),
          deliveryQuantity: vehicle.deliveryQuantity,
          destinationName: vehicle.destinationName,
          driverName: vehicle.driverName,
          driverPhone: vehicle.driverPhone,
          loadedQuantity: vehicle.loadedQuantity,
          vehicleNumber: vehicle.vehicleNumber,
          vehicleType: vehicle.vehicleType,
        })),
      })
      sampleSections.push(`## ${acceptanceCase.id} · ${acceptanceCase.label}\n\n\`\`\`text\n${acceptanceCase.rawInput}\n\`\`\``)
      process.stdout.write(`PASS ${acceptanceCase.id}: 1 张提货单 + ${acceptanceCase.vehicles.length} 张送货单\n`)
    }
  } finally {
    await closePdfRenderer()
  }

  const totalPdfCount = manifestCases.reduce((sum, acceptanceCase) => sum + acceptanceCase.files.length, 0)
  const manifest = {
    generatedAt: new Date().toISOString(),
    notice: '司机姓名、电话、身份证、车牌和地址均为合成验收数据，不对应真实个人或车辆。',
    result: 'PASS',
    summary: {
      caseCount: manifestCases.length,
      totalPdfCount,
      vehicleCounts: manifestCases.map((acceptanceCase) => acceptanceCase.vehicleCount),
    },
    cases: manifestCases,
  }
  await writeFile(join(outputDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' })
  await writeFile(
    join(outputDirectory, '测试样本与验收结果.md'),
    `# FormDesk 多车模式 10 组验收结果\n\n- 结果：PASS\n- 样本组数：${manifestCases.length}\n- PDF 总数：${totalPdfCount}\n- 覆盖车辆数：5、4、3、2、1（单车回归）\n- 校验：每份 PDF 均通过 PDF 文件头、文本提取、车牌、司机、数量和收货仓对应检查。\n- 数据声明：司机姓名、电话、身份证、车牌和地址均为合成验收数据。\n\n${sampleSections.join('\n\n')}\n`,
    { flag: 'wx' },
  )

  process.stdout.write(`PASS 10/10 groups, ${totalPdfCount} PDFs: ${outputDirectory}\n`)
}

await main()
