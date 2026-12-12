import type { BugTicket } from '../types/index.ts'

export function canDeleteLocalBug(bug: BugTicket, managed: boolean): boolean {
  return !managed && !bug.workflowManaged && bug.origin === 'platform' && bug.sourceKey.startsWith('platform:')
    && !bug.url && !bug.number && !bug.issueId && !bug.externalIssue && !bug.sdd
    && !(bug.pullRequests?.length || bug.prNumbers?.length || bug.commitShas?.length)
}

/** Only changed local fields are written; refreshed source facts stay intact. */
export function bugEditPatch(before: BugTicket, current: BugTicket, desired: Partial<BugTicket>) {
  const patch: Partial<BugTicket> = {}
  for (const field of ['title', 'note', 'severity', 'assigneeId', 'iteration', 'status', 'foundInVersion', 'fixedInVersion', 'workload', 'monthlyEstimates'] as const) {
    if (!(field in desired)) continue
    if (field === 'title' && before.origin !== 'platform') continue
    const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
    if (equal(before[field], desired[field])) continue
    if (!equal(before[field], current[field]) && !equal(current[field], desired[field])) throw new Error(`BUG 的 ${field} 已被其他人修改，请关闭后重新读取`)
    Object.assign(patch, { [field]: desired[field] })
  }
  return patch
}
