import { randomUUID } from 'node:crypto'
import { fail } from './gitea-sync-common.mjs'

/** Cross-machine mutex. Acquire before reading mappings and listing remote Issues. */
export async function withRepositoryLock(api, ref, teamId, operation) {
  const params = { instanceUrl: ref.instanceUrl, repository: ref.repository.toLowerCase(), teamId, runId: randomUUID() }
  const acquired = await api('mutations', 'sync_locks.acquire', params)
  if (acquired?.changes === 0) fail('SYNC_BUSY')
  if (acquired?.changes !== 1) fail('SYNC_LOCK_UNAVAILABLE')
  let ambiguous = false
  try {
    return await operation()
  } catch (error) {
    ambiguous = error?.code === 'GITEA_WRITE_OUTCOME_UNKNOWN'
    throw error
  } finally {
    // A request that timed out may still create its Issue later. Never unlock and blindly retry.
    if (!ambiguous) {
      const released = await api('mutations', 'sync_locks.release', params)
      if (released?.changes !== 1) fail('SYNC_LOCK_RELEASE_FAILED')
    }
  }
}
