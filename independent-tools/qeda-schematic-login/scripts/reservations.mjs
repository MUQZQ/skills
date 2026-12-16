// 临时占用按浏览器实例共享。仅对同一用户、同一临时目录下的 auto 调用生效。
import { createHash, randomInt } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const digest = (value) => createHash('sha256').update(value).digest('hex')
const accountId = (row) => digest(row.account.toLowerCase())
const RECOVERY_MS = 5 * 60_000

async function browserId(origin) {
  if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost)(?::\d+)?$/.test(origin)) throw new Error('CDP 地址异常')
  const response = await fetch(origin + '/json/version', { redirect: 'error', signal: AbortSignal.timeout(1000) })
  if (!response.ok) throw new Error('CDP 实例信息不可用')
  const { webSocketDebuggerUrl } = await response.json()
  const path = new URL(webSocketDebuggerUrl).pathname
  if (!path.startsWith('/devtools/browser/')) throw new Error('CDP 缺少浏览器标识')
  return digest(path)
}

async function prune(db, lease) {
  try {
    if ((await browserId(lease.origin)) === lease.instance) return
  } catch (error) {
    // 超时或不可判定时保留占用，避免短暂卡顿导致冲突。
    if (error.cause?.code !== 'ECONNREFUSED') return
  }
  db.prepare('DELETE FROM leases WHERE instance=?').run(lease.instance)
}

// 进程退出时 SQLite 自动释放事务锁。锁内不执行页面操作或台账请求。
export async function reserve(cdp, target, rows, phase) {
  const origin = new URL(cdp).origin
  const instance = await browserId(origin)
  const tab = digest(target)
  const dir = join(tmpdir(), 'qeda-schematic-' + (process.getuid?.() ?? 'user'))
  mkdirSync(dir, { mode: 0o700, recursive: true })
  const { DatabaseSync } = await import('node:sqlite')
  const path = join(dir, 'instances.db')
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS leases(' +
      'instance TEXT PRIMARY KEY, origin TEXT, account TEXT, pending TEXT, expires INTEGER)')
    const others = db.prepare('SELECT * FROM leases WHERE instance<>?').all(instance)
    await Promise.all(others.map((lease) => prune(db, lease)))
    const occupied = new Set(db.prepare('SELECT account FROM leases WHERE instance<>?').all(instance)
      .map((lease) => lease.account))
    const own = db.prepare('SELECT * FROM leases WHERE instance=?').get(instance)
    const free = rows.filter((row) => !occupied.has(accountId(row)))
    if (!free.length) throw new Error('POOL_BUSY 测试账号已被其他调试实例占用')
    const row = free.find((item) => accountId(item) === own?.account) ?? free[randomInt(free.length)]
    const account = accountId(row)
    // 点击前占用整个实例；超时后仅原页签可恢复，重新取图不改变预期身份或期限。
    const active = 'active:' + tab
    const waiting = own?.pending && own.expires > Date.now()
    const recovering = waiting && own.pending === tab
    if (waiting && own.pending !== active && !recovering) {
      throw new Error('POOL_BUSY 同一实例其他页签的提交仍在等待确认')
    }
    if (waiting && own.account !== account) {
      throw new Error('ACCOUNT_MISMATCH 业务账号与提交账号不一致')
    }
    if (phase === 'submit' && own?.account !== account) throw new Error('FORM_CHANGED 账号占用已变化')
    if (phase === 'prefill' && own && own.account !== account) {
      throw new Error('FORM_CHANGED 当前调试实例已有其他测试账号')
    }
    if (waiting && own.pending === active && ['submit', 'confirm'].includes(phase)) {
      throw new Error('POOL_BUSY 原页签的提交仍在等待确认')
    }
    let pending = null
    let expires = 0
    if (phase === 'submit') {
      pending = active
      expires = Date.now() + RECOVERY_MS
    } else if (waiting && ['prepare', 'prefill'].includes(phase)) {
      pending = own.pending
      expires = own.expires
    }
    db.prepare('INSERT OR REPLACE INTO leases VALUES (?,?,?,?,?)')
      .run(instance, origin, account, pending, expires)
    db.exec('COMMIT')
    // 调试端点可能已断开，按提交前的标识更新本地状态，不再请求 CDP。
    function onSubmitError(isRejected) {
      const local = new DatabaseSync(path)
      try {
        local.exec('PRAGMA busy_timeout=5000')
        local.prepare('UPDATE leases SET pending=?, expires=? WHERE instance=? AND account=? AND pending=?')
          .run(isRejected ? null : tab, isRejected ? 0 : Date.now() + RECOVERY_MS, instance, account, active)
      } finally {
        local.close()
      }
    }
    return { row, recovering, onSubmitError }
  } finally {
    db.close()
  }
}
