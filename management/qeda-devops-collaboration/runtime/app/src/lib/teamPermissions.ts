export interface TeamMemberIdentity { id: string; name: string; accountId?: string }

/** An explicit account binding wins over a matching display name. */
export function memberAccountMatches(member: TeamMemberIdentity, account: string): boolean {
  const bound = member.accountId?.trim()
  return bound ? bound === account : member.name === account
}

export function teamPermissions(account: string | null, owner: string | null, editors: string[], members: TeamMemberIdentity[]) {
  const memberIds = account ? members.filter(member => memberAccountMatches(member, account)).map(member => member.id) : []
  const manager = Boolean(account && (account === owner || editors.includes(account)))
  return { manager, memberIds, role: manager ? 'owner' as const : memberIds.length ? 'editor' as const : 'viewer' as const }
}

export function workItemPermissions(account: string | null, memberIds: string[], manager: boolean, member: boolean, pool: boolean, task: { workflowManaged?: boolean; kind?: string; assigneeId: string | null; requesterId?: string | null }) {
  const own = task.assigneeId !== null && memberIds.includes(task.assigneeId)
  const requester = task.kind === 'RR' && Boolean(task.requesterId && (task.requesterId === account || memberIds.includes(task.requesterId)))
  return {
    modify: manager || (member && (task.workflowManaged ? own || requester : pool || !task.assigneeId || own)),
    reassign: manager || (member && !task.workflowManaged && task.assigneeId === null),
  }
}

export function bugPermissions(manager: boolean, member: boolean, memberIds: string[], bug?: { assigneeId?: string | null }) {
  return {
    create: manager || (member && memberIds.length > 0),
    edit: manager || (member && Boolean(bug?.assigneeId && memberIds.includes(bug.assigneeId))),
    reassign: manager,
    remove: manager,
  }
}
