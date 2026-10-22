import { describe, expect, it } from 'vitest'
import type { SealCaseRecord } from '../shared/types'
import { caseFormText, caseInfoInputFromReason, PENDING_CASE_INPUT, PENDING_CASE_TITLE, statusLabel, titleFromReason } from './casePresentation'

function caseRecord(title: string, sealReason: string): SealCaseRecord {
  return {
    id: 'case-presentation',
    title,
    sealReason,
    status: 'draft',
    operatorAuthUserId: 'presentation-user',
    operatorUsername: 'presentation-user',
    operatorDisplayName: '测试用印员',
    approvalProofFileName: '',
    sourceFileName: '',
    archivedPdfPath: '',
    pageCount: 0,
    layers: [],
    oaExternalRef: '',
    createdAt: '2026-10-22T00:00:00.000Z',
    updatedAt: '2026-10-22T00:00:00.000Z',
    archivedAt: '',
  }
}

describe('statusLabel', () => {
  it.each([
    ['draft', '草稿'],
    ['ready', '待盖章'],
    ['closed', '已关闭'],
    ['archived', '已归档'],
  ] as const)('labels %s as %s', (status, expected) => {
    expect(statusLabel(status)).toBe(expected)
  })
})

describe('caseFormText', () => {
  it.each([
    ['combines distinct title and reason', '采购协议', '审批通过后盖章', '采购协议\n审批通过后盖章'],
    ['trims outer whitespace', '  采购协议\t', '\n审批通过后盖章  ', '采购协议\n审批通过后盖章'],
    ['accepts empty fields', '', '', ''],
    ['accepts whitespace-only fields', ' \t', '\r\n ', ''],
    ['uses the reason without a title', '', '  审批通过后盖章  ', '审批通过后盖章'],
    ['uses the title without a reason', '  采购协议  ', '', '采购协议'],
    ['does not repeat an identical reason', '采购协议', '采购协议', '采购协议'],
    ['does not repeat the exact first line', '采购协议', '采购协议\n审批通过后盖章', '采购协议\n审批通过后盖章'],
    ['keeps a title that is only a prefix', '采购协议', '采购协议补充说明', '采购协议\n采购协议补充说明'],
    ['preserves internal blank lines and spaces', '采购协议', '采购协议\n\n  审批通过后盖章', '采购协议\n\n  审批通过后盖章'],
    ['retains the existing CRLF first-line behavior', '采购协议', '采购协议\r\n审批通过后盖章', '采购协议\n采购协议\r\n审批通过后盖章'],
    ['hides paired pending placeholders', '未填写用印标题', '未填写用印事由', ''],
    ['trims paired pending placeholders', ' 未填写用印标题\t', '\n未填写用印事由 ', ''],
    ['keeps a pending title with a real reason', '未填写用印标题', '审批通过后盖章', '未填写用印标题\n审批通过后盖章'],
    ['keeps a pending reason with a real title', '采购协议', '未填写用印事由', '采购协议\n未填写用印事由'],
  ])('%s', (_description, title, reason, expected) => {
    const record = Object.freeze(caseRecord(title, reason))

    expect(caseFormText(record)).toBe(expected)
    expect(record.title).toBe(title)
    expect(record.sealReason).toBe(reason)
  })

  it('keeps the pending input suitable for an empty draft form', () => {
    expect(PENDING_CASE_TITLE).toBe('未填写用印标题')
    expect(PENDING_CASE_INPUT).toEqual({ title: '未填写用印标题', sealReason: '未填写用印事由' })
    expect(caseFormText(caseRecord(PENDING_CASE_INPUT.title, PENDING_CASE_INPUT.sealReason))).toBe('')
  })
})

describe('titleFromReason', () => {
  it.each([
    ['single line', '  采购协议  ', '采购协议'],
    ['multiple lines', '采购协议\n审批通过后盖章', '采购协议'],
    ['leading blank lines and CRLF', '\r\n \t\r\n  采购协议  \r\n审批通过后盖章', '采购协议'],
    ['empty input', '', ''],
    ['whitespace-only input', ' \t\r\n ', ''],
    ['bare CR inside a line', '采购\r协议', '采购\r协议'],
    ['59 characters', '合'.repeat(59), '合'.repeat(59)],
    ['60 characters', '合'.repeat(60), '合'.repeat(60)],
    ['61 characters', '合'.repeat(61), '合'.repeat(60)],
    ['a long first line', `${'合'.repeat(61)}\n第二行`, '合'.repeat(60)],
    ['a short first line and long reason', `采购协议\n${'合'.repeat(61)}`, '采购协议'],
    ['UTF-16 boundary', `${'合'.repeat(59)}📄`, `${'合'.repeat(59)}\ud83d`],
  ])('extracts the title for %s', (_description, value, expected) => {
    expect(titleFromReason(value)).toBe(expected)
  })
})

describe('caseInfoInputFromReason', () => {
  it.each(['', ' ', '\t\r\n ', '\u3000'])('returns null for empty input %j', (value) => {
    expect(caseInfoInputFromReason(value)).toBeNull()
  })

  it('creates a trimmed single-line input', () => {
    expect(caseInfoInputFromReason('  采购协议  ')).toEqual({ title: '采购协议', sealReason: '采购协议' })
  })

  it('preserves internal whitespace and CRLF in the reason', () => {
    const input = '\r\n  采购协议  \r\n\r\n  审批通过后盖章  \r\n'

    expect(caseInfoInputFromReason(input)).toEqual({
      title: '采购协议',
      sealReason: '采购协议  \r\n\r\n  审批通过后盖章',
    })
  })

  it('truncates only the title and keeps the full reason', () => {
    const reason = `${'合'.repeat(61)}\n审批通过后盖章`

    expect(caseInfoInputFromReason(reason)).toEqual({ title: '合'.repeat(60), sealReason: reason })
  })

  it('returns an independent input for each call', () => {
    const first = caseInfoInputFromReason('采购协议')!
    const second = caseInfoInputFromReason('采购协议')!
    first.title = '修改后的标题'
    first.sealReason = '修改后的事由'

    expect(second).toEqual({ title: '采购协议', sealReason: '采购协议' })
  })
})
