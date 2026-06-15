import { dateOnly, displayDate, todayLocalDate } from '../utils/format'
import type { ShipmentRow } from '../types'

type MilestoneState = 'done' | 'current' | 'todo' | 'na' | 'exempt' | 'delay'
type MilestonePosition = 'start' | 'mid' | 'end'

type ShipmentMilestone = {
  key: string
  label: string
  state: MilestoneState
  date?: string | null
  badge?: string
  position: MilestonePosition
}

type ShipmentStepKey = 'arrival' | 'customs' | 'inspection' | 'ciq' | 'warehouse'

type ShipmentStep = {
  key: ShipmentStepKey
  date?: string | null
}

function scheduleDaysLabel(days: unknown): string {
  const parsed = Number(days ?? 0)
  return `${Number.isFinite(parsed) ? parsed : 0}天`
}

function milestoneDateState(date: string | null | undefined, currentDate: string): MilestoneState {
  if (!date) return 'na'
  return dateOnly(date) <= currentDate ? 'done' : 'todo'
}

function currentShipmentStep(steps: ShipmentStep[], currentDate: string): ShipmentStepKey | null {
  const nextStep = steps.find((step) => step.date && dateOnly(step.date) > currentDate)
  return nextStep?.key ?? null
}

function milestoneStepState(date: string | null | undefined, step: ShipmentStepKey, currentStep: ShipmentStepKey | null, currentDate: string): MilestoneState {
  const dateState = milestoneDateState(date, currentDate)
  if (dateState !== 'todo') return dateState
  return step === currentStep ? 'current' : 'todo'
}

function milestoneText(milestone: ShipmentMilestone): string {
  if (milestone.state === 'na') return '-'
  if (milestone.state === 'exempt') return '免验'
  return displayDate(milestone.date)
}

function computeShipmentMilestones(row: ShipmentRow, currentDate = todayLocalDate()): ShipmentMilestone[] {
  const arrivalDate = dateOnly(row.expected_arrival_date ?? row.eta)
  const customsDate = row.expected_customs_complete_date ?? row.expected_available_date
  const inspectionDate = row.expected_customs_inspection_complete_date ?? row.expected_customs_complete_date
  const ciqDate = row.expected_ciq_certification_date ?? row.expected_available_date
  const warehouseDate = row.expected_warehouse_date ?? row.expected_available_date
  const delayDays = Number(row.arrival_delay_days ?? 0)
  const hasInspection = Number(row.customs_inspection_days ?? 0) > 0
  const steps: ShipmentStep[] = [
    { key: 'arrival', date: arrivalDate },
    { key: 'customs', date: customsDate },
    ...(hasInspection ? [{ key: 'inspection' as const, date: inspectionDate }] : []),
    { key: 'ciq', date: ciqDate },
    { key: 'warehouse', date: warehouseDate },
  ]
  const currentStep = currentShipmentStep(steps, currentDate)
  const arrivalState = milestoneStepState(arrivalDate, 'arrival', currentStep, currentDate)

  return [
    {
      key: 'delay',
      label: '延期',
      state: delayDays > 0 ? 'delay' : 'na',
      date: arrivalDate,
      badge: delayDays > 0 ? `+${delayDays}天` : '0天',
      position: 'start',
    },
    {
      key: 'arrival',
      label: '到港',
      state: arrivalState === 'done' ? 'done' : 'current',
      date: arrivalDate,
      badge: arrivalState === 'done' ? '到港' : '在途',
      position: 'mid',
    },
    {
      key: 'customs',
      label: '清关',
      state: milestoneStepState(customsDate, 'customs', currentStep, currentDate),
      date: customsDate,
      badge: scheduleDaysLabel(row.customs_days),
      position: 'mid',
    },
    {
      key: 'inspection',
      label: '查验',
      state: hasInspection ? milestoneStepState(inspectionDate, 'inspection', currentStep, currentDate) : 'exempt',
      date: inspectionDate,
      badge: hasInspection ? scheduleDaysLabel(row.customs_inspection_days) : undefined,
      position: 'mid',
    },
    {
      key: 'ciq',
      label: 'CIQ',
      state: milestoneStepState(ciqDate, 'ciq', currentStep, currentDate),
      date: ciqDate,
      badge: scheduleDaysLabel(row.ciq_days),
      position: 'mid',
    },
    {
      key: 'warehouse',
      label: '入仓',
      state: milestoneStepState(warehouseDate, 'warehouse', currentStep, currentDate),
      date: warehouseDate,
      badge: scheduleDaysLabel(row.port_to_warehouse_days),
      position: 'end',
    },
  ]
}

export function MilestoneHeader() {
  return (
    <span className="milestone-header" aria-hidden="true">
      <span>延期</span>
      <span>到港</span>
      <span>清关</span>
      <span>查验</span>
      <span>CIQ</span>
      <span>入仓</span>
    </span>
  )
}

export function MilestoneBar({ row }: { row: ShipmentRow }) {
  const milestones = computeShipmentMilestones(row)

  return (
    <div className="milestone-bar" aria-label={`${row.shipment_code} 到港到入仓里程碑`}>
      {milestones.map((milestone) => (
        <span
          aria-label={[
            milestone.label,
            milestoneText(milestone),
            milestone.badge,
          ].filter(Boolean).join(' ')}
          className={[
            'milestone-cell',
            `milestone-cell--${milestone.state}`,
            `milestone-cell--${milestone.position}`,
          ].join(' ')}
          key={milestone.key}
        >
          <span className="milestone-cell__date">{milestoneText(milestone)}</span>
          {milestone.badge ? <span className="milestone-cell__badge">{milestone.badge}</span> : null}
        </span>
      ))}
    </div>
  )
}
