import nodeCron from 'node-cron'

export type BackupScheduledTask = {
  stop?: () => void | Promise<void>
}

export type BackupScheduler = {
  schedule: (expression: string, task: () => void | Promise<void>) => BackupScheduledTask
}

export const nodeCronBackupScheduler: BackupScheduler = {
  schedule(expression, task) {
    return nodeCron.schedule(expression, () => task(), { noOverlap: true })
  },
}

export function startBackupScheduler(input: {
  scheduler: BackupScheduler
  expression: string
  run: () => Promise<void>
}) {
  return input.scheduler.schedule(input.expression, input.run)
}
