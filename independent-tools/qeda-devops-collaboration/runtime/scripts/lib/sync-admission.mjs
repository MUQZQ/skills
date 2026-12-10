import { assertTaskAdmission, readinessMissing } from '../../app/src/lib/taskAdmission.ts'

/** 合并结果在写入前收口：关闭 Issue 不是 DoR，也不能把跨组新任务直接送入完成列。 */
export function enforceSyncAdmission(previousData, tasks) {
  const previous = new Map(previousData.tasks.map((task) => [task.id, task]))
  const stages = new Map(previousData.stages.map((stage) => [stage.id, stage]))
  const pool = previousData.stages.find((stage) => stage.isPool)
  const nextTasks = tasks.map((task) => {
    const old = previous.get(task.id)
    const entering = !old || stages.get(old.stageId)?.isPool === true
    if (!entering || stages.get(task.stageId)?.isPool || readinessMissing(task).length === 0) return task
    if (!pool) throw new Error('同步需要需求池阶段；不完整需求不能直接进入管道')
    return { ...task, stageId: pool.id, progress: old?.progress ?? 0, stageEnteredAt: old?.stageEnteredAt }
  })
  assertTaskAdmission(previousData, { ...previousData, tasks: nextTasks })
  return nextTasks
}
