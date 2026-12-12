import { fail } from './gitea-sync-common.mjs'

const MARKER_RE = /<!--\s*qedawork:(\d+):([A-Za-z0-9][A-Za-z0-9._-]{0,79})\s*-->/g

/** 平台 → Gitea 的幂等标记；teamId 防止两个团队同时管理同一 Issue。 */
export function markerFor(teamId, platformId) {
  if (!Number.isSafeInteger(teamId) || teamId <= 0) fail('INVALID_TEAM_ID')
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(String(platformId ?? ''))) fail('INVALID_PLATFORM_ID')
  return `<!-- qedawork:${teamId}:${platformId} -->`
}

export function parseMarkers(body) {
  if (typeof body !== 'string') return []
  return [...body.matchAll(MARKER_RE)].map((match) => ({
    teamId: Number(match[1]),
    platformId: match[2],
    raw: match[0],
  }))
}

/** 正文只允许一个标记；重复或团队不符都失败关闭。 */
export function readMarker(body) {
  const markers = parseMarkers(body)
  if (markers.length === 0) return null
  if (markers.length > 1) fail('MARKER_DUPLICATE')
  return markers[0]
}

export function stripMarkers(body) {
  return typeof body === 'string' ? body.replace(MARKER_RE, '') : ''
}
