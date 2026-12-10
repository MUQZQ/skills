export interface SddSnapshot {
  server: string
  taskId?: string
  observationMode?: 'user-api'
  observerAccount?: string
  changeId: string
  role?: string
  sourceKind?: 'project'
  designFlowVersion?: 1
  designReady?: boolean
  designInputVersions?: {path: string;version?: string}[]
  native?: {baselineVersion?: string;schema?: string;changeName?: string;entryMode?: string;applyReady: boolean;applyInputs?: {path: string;version?: string}[];applyState?: string;provenance?: string;publicationCommit?: string}
  observedAt: string
  lastAttemptAt?: string
  lastError?: string
  receivedBy?: string
  receivedAt?: string
  projectionRevision?: number
  businessReferences?: string[]
  completed: boolean
  archiveReady?: boolean
  canAdvance: boolean
  stage?: string
  taskProgress?: Record<string, number>
  baseline?: Record<string, { commit?: string }>
  artifacts: { id?: string; kind?: string; role?: string; path: string; version?: string; status?: string; ready: boolean }[]
  blockers: { path: string; role?: string; status?: string }[]
}

/** Preserve the source association across page loads; it never becomes a business approval. */
export function normalizeSdd(value: unknown): SddSnapshot | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const text = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined
  const server = text(raw.server), taskId = text(raw.taskId), changeId = text(raw.changeId), observedAt = text(raw.observedAt)
  const userApi = raw.observationMode === 'user-api' && !!text(raw.observerAccount)
  if (!server || !changeId || !observedAt || !Number.isFinite(Date.parse(observedAt)) || (!userApi && (!taskId || !/^[A-Za-z0-9-]{1,80}$/.test(taskId)))) return undefined
  try {
    const url = new URL(server)
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) || url.username || url.password || url.search || url.hash || url.pathname !== '/') return undefined
  } catch { return undefined }
  if (!Array.isArray(raw.artifacts) || !Array.isArray(raw.blockers)) return undefined
  const progress = raw.taskProgress && typeof raw.taskProgress === 'object' ? raw.taskProgress as Record<string, unknown> : {}
  const baseline = raw.baseline && typeof raw.baseline === 'object' ? raw.baseline as Record<string, { commit?: unknown }> : {}
  const native=raw.sourceKind==='project'&&raw.native&&typeof raw.native==='object'?raw.native as Record<string,unknown>:undefined
  return { server, taskId, changeId, observedAt, observationMode: userApi ? 'user-api' : undefined, observerAccount: userApi ? text(raw.observerAccount) : undefined, role: text(raw.role), stage: text(raw.stage),
    ...(native?{sourceKind:'project' as const,native:{baselineVersion:text(native.baselineVersion),schema:text(native.schema),changeName:text(native.changeName),entryMode:text(native.entryMode),applyReady:native.applyReady===true,applyInputs:Array.isArray(native.applyInputs)?native.applyInputs.filter(a=>a&&typeof a.path==='string').map(a=>({path:a.path,version:text(a.version)})):[],applyState:text(native.applyState),provenance:text(native.provenance),publicationCommit:text(native.publicationCommit)}}:{}),
    ...(raw.designFlowVersion===1?{designFlowVersion:1 as const,designReady:raw.designReady===true,designInputVersions:Array.isArray(raw.designInputVersions)?raw.designInputVersions.filter(a=>a&&typeof a.path==='string').map(a=>({path:a.path,version:text(a.version)})):[]}:{}),
    lastAttemptAt: text(raw.lastAttemptAt), lastError: typeof raw.lastError === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(raw.lastError) ? raw.lastError : undefined,
    receivedBy:text(raw.receivedBy),receivedAt:text(raw.receivedAt),projectionRevision:Number.isSafeInteger(raw.projectionRevision)&&Number(raw.projectionRevision)>=0?Number(raw.projectionRevision):undefined,businessReferences:Array.isArray(raw.businessReferences)?raw.businessReferences.filter((x): x is string=>typeof x==='string'):undefined,
    taskProgress: Object.fromEntries(Object.entries(progress).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]))),
    baseline: Object.fromEntries(Object.entries(baseline).filter(([, value]) => value && typeof value === 'object').map(([key, value]) => [key, { commit: text(value.commit) }])),
    completed: raw.completed === true, archiveReady: typeof raw.archiveReady==='boolean'?raw.archiveReady:undefined, canAdvance: raw.canAdvance === true,
    artifacts: raw.artifacts.filter(a => a && typeof a === 'object' && text(a.path)).map(a => ({
      id: text(a.id), kind: text(a.kind), role: text(a.role), path: text(a.path)!, version: text(a.version), status: text(a.status), ready: a.ready === true && !!text(a.version),
    })),
    blockers: raw.blockers.filter(a => a && typeof a === 'object' && text(a.path)).map(a => ({ path: text(a.path)!, role: text(a.role), status: text(a.status) })),
  }
}
