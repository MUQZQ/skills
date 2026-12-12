import type { SandboxData, Task } from '@/types'
import { effectiveAcceptance, kindOf, readinessFor } from './requirementModel.ts'

export type ReadinessField = 'design' | 'workload' | 'acceptance' | 'review'
type ReadinessTask = Pick<
  Task,
  | 'kind'
  | 'design'
  | 'workload'
  | 'acceptanceCriteria'
  | 'reviewStatus'
  | 'reviewNote'
  | 'gitea'
  | 'externalIssue'
  | 'legacySource'
>

export { effectiveAcceptance }

/** 需求池、编辑弹窗与写入边界共用的四项 DoR；豁免必须同时留下原因。 */
export function readinessMissing(task: ReadinessTask): ReadinessField[] {
  const missing: ReadinessField[] = []
  if (!task.design?.trim()) missing.push('design')
  if (!Number.isFinite(task.workload) || task.workload <= 0) missing.push('workload')
  if (!effectiveAcceptance(task)) missing.push('acceptance')
  if (task.reviewStatus !== 'passed' && !(task.reviewStatus === 'waived' && task.reviewNote?.trim())) {
    missing.push('review')
  }
  return missing
}

/** 只拦新任务直接进管道、需求池进入管道；历史管道任务的普通编辑不补追 DoR。 */
export function assertTaskAdmission(previousData: SandboxData, nextData: SandboxData): void {
  const previousTasks = new Map(previousData.tasks.map((task) => [task.id, task]))
  const previousStages = new Map(previousData.stages.map((stage) => [stage.id, stage]))
  const nextStages = new Map(nextData.stages.map((stage) => [stage.id, stage]))
  for (const task of nextData.tasks) {
    const previous = previousTasks.get(task.id)
    const stage = nextStages.get(task.stageId)
    if (!stage && (!previous || previous.stageId !== task.stageId)) {
      throw new Error(`任务「${task.title}」的目标阶段不存在`)
    }
    const entering = !previous || previousStages.get(previous.stageId)?.isPool === true
    if (!entering || stage?.isPool) continue
    if (!stage) throw new Error(`任务「${task.title}」的目标阶段不存在`)
    const kind = kindOf(task)
    if (kind === 'RR' || kind === 'IR') {
      throw new Error(`任务「${task.title}」是 ${kind}，不能进入执行管道`)
    }
    const readiness = readinessFor(task)
    if (readiness.missing.length > 0) {
      throw new Error(`任务「${task.title}」不能落管道：缺少${readiness.labels.join('、')}`)
    }
  }
}
