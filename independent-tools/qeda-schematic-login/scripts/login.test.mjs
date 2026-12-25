import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

// 仅测试需要 Playwright。隔离浏览器断网，所有页面和账号均来自临时夹具。
const require = createRequire(import.meta.url)
let chromium
try {
  require.resolve('playwright')
  chromium = require('playwright').chromium
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND' || !error.message.startsWith("Cannot find module 'playwright'")) throw error
}
const site = 'https://schematic.qyf.df2cloud.com'
const login = site + '/uiam/#/login'
const rows = [
  { account: 'AITest01', password: 'fixture-a', status: 'available' },
  { account: 'AITest02', password: 'fixture-b', status: 'available' },
  { account: 'AITest03', password: 'fixture-c', status: 'assigned' },
  { account: 'AITest04', password: ' ', status: 'available' },
  { account: 'AITest05', password: 'initial', status: 'available' },
  { account: 'personal', password: 'fixture-p', status: 'available' },
]
const form = `
  <input class="el-input__inner"><input class="el-input__inner" type="password">
  <input class="el-input__inner"><button class="el-button--primary">登录</button>
  <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
  <script>
    document.querySelector('button').onclick = () => {
      const value = document.querySelectorAll('input')[2].value
      if (value === '0123') location.href = '/versionSelect.html'
      else if (value === '0000') document.body.append('账号或密码验证失败')
      else document.body.append('验证码错误')
    }
  </script>`

test('test_自动登录拒绝指定个人凭据和远程端口', async () => {
  const cli = fileURLToPath(new URL('./login.mjs', import.meta.url))
  const run = (...args) =>
    promisify(execFile)(process.execPath, [cli, 'auto', ...args], { timeout: 5000, windowsHide: true })
  await assert.rejects(run('--account', 'personal'), /仅使用测试账号池/)
  await assert.rejects(run('--cdp', 'http://example.invalid'), /CDP 必须是本机/)
})

const skip = !chromium || !existsSync(chromium.executablePath()) ? '需要 Playwright 和 Chromium' : false
test('test_隔离浏览器自动登录', { skip }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'qeda-login-test-'))
  let context
  t.after(async () => {
    await context?.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  mkdirSync(join(root, 'scripts'))
  const cli = join(root, 'scripts/login.mjs')
  copyFileSync(new URL('./login.mjs', import.meta.url), cli)
  copyFileSync(new URL('./reservations.mjs', import.meta.url), join(root, 'scripts/reservations.mjs'))
  function pool(accounts, origin = site) {
    writeFileSync(join(root, 'accounts.json'), JSON.stringify({ site: origin, initialPassword: 'initial', accounts }))
  }
  // 子进程仅允许访问夹具的回环调试端口，拦截所有其他请求。
  const hook = join(root, 'offline.mjs')
  const log = join(root, 'requests.jsonl')
  const profilePath = join(root, 'localapp/profiles.json')
  mkdirSync(join(root, 'localapp'))
  const local = { serverUrl: 'https://qedai.df2cloud.com', apiKey: 'fixture-key' }
  function configure(profiles) {
    writeFileSync(profilePath, JSON.stringify({ currentProfile: 'other', profiles }))
  }
  const another = { ...local, apiKey: 'unused' }
  const elsewhere = { serverUrl: 'http://example.invalid', apiKey: 'unused' }
  configure({ default: another, other: local })
  writeFileSync(log, '')
  const events = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse)
  writeFileSync(hook, `
    import { appendFileSync } from 'node:fs'
    // 点击后模拟导航中断，也可同时中断调试端点，下一次 CLI 调用恢复。
    let disconnected = false
    if (['navigation', 'disconnect'].includes(process.env.REPLY)) {
      globalThis.WebSocket = class extends WebSocket {
        send(payload) {
          if (this.clicked) {
            disconnected = process.env.REPLY === 'disconnect'
            this.close()
            throw new Error('测试中断')
          }
          this.clicked = JSON.parse(payload).params?.expression?.includes('button.click()')
          super.send(payload)
        }
      }
    }
    const send = globalThis.fetch
    globalThis.fetch = async (url, options) => {
      const dest = new URL(url)
      if (disconnected) throw new Error('调试端点已断开')
      if (dest.origin.startsWith('http://127.0.0.1:')) return send(url, options)
      const { method, body, redirect, signal, headers } = options
      const keyOK = headers['X-API-Key'] === 'fixture-key'
      appendFileSync('requests.jsonl', JSON.stringify({
        url: dest.href, method, redirect, keyOK, fields: Object.keys(headers).sort(),
        timed: signal instanceof AbortSignal, body: JSON.parse(body)
      }) + '\\n')
      if (process.env.REPLY === 'timeout') throw new DOMException('fixture-key', 'TimeoutError')
      return Response.json({ success: process.env.REPLY !== 'false' },
        { status: process.env.REPLY === 'denied' ? 403 : 200 })
    }
    if (process.env.REPLY === 'late') {
      const now = Date.now
      const start = now()
      Date.now = () => now() + (now() - start > 1500 ? 30000 : 0)
    }
  `)
  const profile = join(root, 'profile')
  context = await chromium.launchPersistentContext(profile, {
    offline: true,
    args: ['--remote-debugging-port=0'],
  })
  const page = context.pages()[0]
  const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]
  let username
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== site) return route.abort()
    if (url.pathname === '/gateway/systemManage/v1/sso/login') return route.fulfill({ json: { data: { username } } })
    const body = {
      '/uiam/': form,
      '/versionSelect.html': `<button class="version-button" onclick="location.href='/'">进入专业版</button>`,
      '/': '首页',
    }[url.pathname]
    return body ? route.fulfill({ contentType: 'text/html; charset=utf-8', body }) : route.abort()
  })
  let warning
  const run = async (args = [], code = '', { cmd = 'auto', cdp = port, reply = '', configDir = '' } = {}) => {
    const env = {
      ...process.env,
      LOCALAPP_CONFIG_DIR: configDir,
      APPDATA: root,
      LOCALAPPDATA: root,
      REPLY: reply,
      TEMP: root,
      TMP: root,
      TMPDIR: root,
      QEDA_SCHEMATIC_PASSWORD: 'unused',
      QEDA_SCHEMATIC_CAPTCHA: code,
    }
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      ['--import', './offline.mjs', cli, cmd, '--cdp', 'http://127.0.0.1:' + cdp, ...args],
      {
        cwd: root,
        env,
        timeout: 35000,
        windowsHide: true,
      },
    )
    warning = stderr
    assert.doesNotMatch(stdout + stderr, /AITest|fixture-|unused|0123/)
    return stdout.trim()
  }
  const inputs = page.locator('input')
  async function prepare() {
    const output = await run()
    const image = /^CAPTCHA_SAVED=(.+)$/m.exec(output)[1]
    assert.ok(image.startsWith(join(root, 'qeda-captcha-')) && existsSync(image))
    const account = await inputs.first().inputValue()
    const row = rows.slice(0, 2).find((item) => item.account === account)
    assert.ok(row)
    assert.equal(await inputs.nth(1).inputValue(), row.password)
    return ['--target', /^TARGET=(.+)$/m.exec(output)[1], '--submit']
  }
  await page.goto(login)
  await t.test('test_空池或错误站点不填表', async () => {
    pool(rows.slice(2))
    await assert.rejects(run(), /POOL_EMPTY/)
    pool(rows, 'https://example.invalid')
    await assert.rejects(run(), /POOL_INVALID/)
    assert.equal(await inputs.first().inputValue(), '')
  })
  pool(rows)
  await t.test('test_保留已分配账号和个人输入', async () => {
    for (const name of ['AITest03', 'personal']) {
      await inputs.first().fill(name)
      await assert.rejects(run(), /ACCOUNT_MISMATCH/)
      assert.equal(await inputs.first().inputValue(), name)
      assert.equal(await inputs.nth(1).inputValue(), '')
    }
    await inputs.first().fill('')
  })
  await t.test('test_两个调试实例同时争用仅剩账号并在关闭后回收', async (child) => {
    const second = join(root, 'other')
    const browser = await chromium.launchPersistentContext(second, {
      offline: true,
      args: ['--remote-debugging-port=0'],
    })
    child.after(async () => {
      await browser.close()
      pool(rows)
      await page.reload()
    })
    await browser.route('**/*', route => route.fulfill({ contentType: 'text/html', body: form }))
    await browser.pages()[0].goto(login)
    const cdp = readFileSync(join(second, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]
    pool([rows[0]])
    const attempts = await Promise.allSettled([run(), run([], '', { cdp })])
    assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1)
    assert.match(attempts.find(item => item.status === 'rejected').reason.stderr, /POOL_BUSY/)
    const winner = attempts[0].status === 'fulfilled' ? port : cdp
    const loser = winner === port ? cdp : port
    assert.match(await run([], '', { cdp: winner }), /^CAPTCHA_SAVED=/)
    await assert.rejects(run([], '', { cdp: loser }), /POOL_BUSY/)
    pool(rows)
    assert.match(await run([], '', { cdp: loser }), /^CAPTCHA_SAVED=/)
    const secondName = await browser.pages()[0].locator('input').first().inputValue()
    assert.notEqual(await inputs.first().inputValue(), secondName)
    await browser.close()
    // 仅开放已关闭实例占用的账号，确保确实回收。
    pool(rows.filter((item) => item.account === secondName))
    await page.reload()
    assert.match(await run(), /^CAPTCHA_SAVED=/)
    assert.equal(await inputs.first().inputValue(), secondName)
  })
  await t.test('test_同一实例的空白页签共用选号', async (child) => {
    const [, target] = await prepare()
    const other = await context.newPage()
    child.after(async () => {
      await other.close()
      await page.reload()
    })
    await other.goto(login)
    const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
    const id = pages.find((item) => item.url === login && item.id !== target).id
    await run(['--target', id])
    assert.equal(await other.locator('input').first().inputValue(), await inputs.first().inputValue())
  })
  await t.test('test_随机取号后拒绝串号', async () => {
    const args = await prepare()
    const other = (await inputs.first().inputValue()) === rows[0].account ? rows[1] : rows[0]
    await inputs.first().fill(other.account)
    await inputs.nth(1).fill(other.password)
    await assert.rejects(run(args, '0123'), /FORM_CHANGED/)
    await page.reload()
  })
  await t.test('test_取码后账号被分配则不提交', async () => {
    const args = await prepare()
    const current = await inputs.first().inputValue()
    pool(rows.map((row) => (row.account === current ? { ...row, status: 'assigned' } : row)))
    await assert.rejects(run(args, '0123'), /ACCOUNT_MISMATCH/)
    assert.equal(await inputs.nth(2).inputValue(), '')
    pool(rows)
    await page.reload()
  })
  await t.test('test_密码拒绝后退出且不自动换号', async () => {
    const args = await prepare()
    const current = await inputs.first().inputValue()
    await assert.rejects(run(args, '0000'), /CREDENTIAL_REJECTED/)
    assert.equal(await inputs.first().inputValue(), current)
    await assert.rejects(run(args, '0123'), /FORM_CHANGED/)
    await page.reload()
  })
  await t.test('test_同号重取并进入专业版及复用', async () => {
    const args = await prepare()
    username = await inputs.first().inputValue()
    await assert.rejects(run(args, '9999'), /CAPTCHA_RETRY/)
    assert.deepEqual(await prepare(), args)
    assert.equal(await inputs.first().inputValue(), username)
    assert.match(await run(args, '0123'), /^LOGIN_OK /)
    assert.equal(page.url(), site + '/')
    assert.match(await run(), /^LOGIN_OK /)
    const requests = events()
    assert.deepEqual(requests.map(({ body }) => body.params.action), ['login', 'reuse'])
    for (const { body, ...meta } of requests) {
      assert.deepEqual(meta, {
        url: 'https://qedai.df2cloud.com/serve/qinzuoquan/qeda-schematic-usage/api/mutations/%24usage.record',
        method: 'POST', redirect: 'error', keyOK: true, fields: ['Content-Type', 'X-API-Key'], timed: true,
      })
      const { action } = body.params
      assert.deepEqual(body, { params: { action, account: username } })
    }
    await run([], '', { cmd: 'check' })
    assert.equal(events().length, 2)
    username = 'personal'
    await assert.rejects(run(), /ACCOUNT_MISMATCH/)
  })
  await t.test('test_台账拒绝超时或配置不明确均保留登录成功', async () => {
    username = rows[0].account
    for (const reply of ['false', 'denied', 'timeout']) {
      assert.match(await run([], '', { reply }), /^LOGIN_OK /)
      assert.match(warning, /USAGE_FAILED/)
    }
    assert.equal(events().length, 5)
    for (const profiles of [
      { default: { ...local, serverUrl: 'http://qedai.df2cloud.com' } },
      { default: { ...local, serverUrl: 'https://qedai.df2cloud.com.invalid' } },
      { a: local, b: local },
      { default: local, second: another, other: elsewhere },
      { default: local, other: { serverUrl: local.serverUrl } },
      { default: { serverUrl: local.serverUrl, token: 'unused' } },
    ]) {
      configure(profiles)
      assert.match(await run(), /^LOGIN_OK /)
      assert.match(warning, /USAGE_FAILED/)
    }
    assert.equal(events().length, 5)
    configure({ default: local, other: elsewhere })
  })
  await t.test('test_同页签提交后超时恢复只记一次登录', async () => {
    await page.goto(login)
    const args = await prepare()
    const expected = await inputs.first().inputValue()
    username = undefined
    await assert.rejects(run(args, '0123', { reply: 'late' }), /LOGIN_TIMEOUT/)
    assert.equal(events().length, 5)
    await page.goto(login)
    assert.deepEqual(await prepare(), args)
    assert.equal(await inputs.first().inputValue(), expected)
    assert.deepEqual(await prepare(), args)
    await page.goto(site + '/')
    username = rows.find(({ account }) => account !== expected).account
    await assert.rejects(run(args.slice(0, 2)), /ACCOUNT_MISMATCH/)
    assert.equal(events().length, 5)
    username = expected
    await run(args.slice(0, 2))
    await run()
    assert.deepEqual(events().slice(5).map(({ body }) => body.params.action), ['login', 'reuse'])
    assert.ok(events().slice(5).every(({ keyOK }) => keyOK))
  })
  await t.test('test_个人路径不写台账', async () => {
    const count = events().length
    await page.goto(login)
    username = 'personal'
    await run(['--account', 'personal'], '', { cmd: 'captcha' })
    assert.match(await run(['--captcha', '0123'], '', { cmd: 'submit' }), /^LOGIN_OK /)
    assert.equal(events().length, count)
  })
  await t.test('test_拒绝业务接口返回另一个可用身份', async () => {
    await page.goto(login)
    const args = await prepare()
    username = (await inputs.first().inputValue()) === rows[0].account ? rows[1].account : rows[0].account
    await assert.rejects(run(args, '0123'), /ACCOUNT_MISMATCH/)
    assert.equal(events().length, 7)
  })
  await t.test('test_优先采用命令行配置目录内的当前同站点身份', async () => {
    const configDir = join(root, 'override')
    mkdirSync(configDir)
    configure({ default: another })
    writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({
      currentProfile: 'mine', profiles: { default: another, mine: local },
    }))
    const count = events().length
    assert.match(await run([], '', { configDir }), /^LOGIN_OK /)
    assert.deepEqual(events().slice(count).map(({ keyOK }) => keyOK), [true])
    assert.match(await run([], '', { configDir: join(root, 'missing') }), /^LOGIN_OK /)
    assert.match(warning, /USAGE_FAILED/)
    assert.equal(events().length, count + 1)
  })
  await t.test('test_提交等待期间其他页签不能提交或用旧会话覆盖占用', async (child) => {
    configure({ default: local })
    const count = events().length
    await page.goto(login)
    const args = await prepare()
    const expected = await inputs.first().inputValue()
    const stale = rows.find(({ account }) => account !== expected).account
    const other = await context.newPage()
    child.after(() => other.close())
    await other.goto(login)
    const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
    const id = pages.find((item) => item.url === login && item.id !== args[1]).id
    const target = ['--target', id]
    await run(target)
    username = undefined
    const submission = run(args, '0123')
    await page.waitForURL(site + '/', { timeout: 10000 })
    try {
      await assert.rejects(run([...target, '--submit'], '9999'), /POOL_BUSY/)
      assert.equal(await other.locator('input').nth(2).inputValue(), '')
      await other.route('**/gateway/systemManage/v1/sso/login', (route) =>
        route.fulfill({ json: { data: { username: stale } } }))
      await other.goto(site + '/')
      await assert.rejects(run(target), /POOL_BUSY/)
      assert.equal(events().length, count)
    } finally {
      username = expected
      assert.match(await submission, /^LOGIN_OK /)
    }
    assert.deepEqual(events().slice(count).map(({ body }) => body.params), [{ account: expected, action: 'login' }])
  })
  for (const reply of ['navigation', 'disconnect']) {
    await t.test('test_点击后中断仍校验原账号并恢复登录_' + reply, async () => {
      const count = events().length
      await page.goto(login)
      const args = await prepare()
      const expected = await inputs.first().inputValue()
      await assert.rejects(run(args, '0123', { reply }), /测试中断/)
      assert.equal(page.url(), site + '/versionSelect.html')
      username = rows.find(({ account }) => account !== expected).account
      await assert.rejects(run(args.slice(0, 2)), /ACCOUNT_MISMATCH/)
      assert.equal(events().length, count)
      username = expected
      assert.match(await run(args.slice(0, 2)), /^LOGIN_OK /)
      assert.deepEqual(events().slice(count).map(({ body }) => body.params), [{ account: expected, action: 'login' }])
    })
  }
})

const cli = fileURLToPath(new URL('./login.mjs', import.meta.url))

// 每个用例都在独立进程内替换网络接口，不连接浏览器或业务站点。
function run(args, pages = [], status = 200) {
  const fixture = `
    globalThis.fetch = async (url) => {
      if (String(url) !== 'http://127.0.0.1:9222/json/list') throw new Error('意外请求')
      return Response.json(${JSON.stringify(pages)}, { status: ${status} })
    }
    globalThis.WebSocket = class { constructor() { throw new Error('不应连接页签') } }
  `
  const preload = 'data:text/javascript,' + encodeURIComponent(fixture)
  const result = spawnSync(process.execPath, ['--import', preload, cli, ...args], {
    encoding: 'utf8', timeout: 10000,
  })
  assert.ifError(result.error)
  return { code: result.status, out: result.stdout.trim(), err: result.stderr.trim() }
}

test('未识别的子命令返回用法错误', () => {
  const result = run(['unknown'])
  assert.equal(result.code, 2)
  assert.match(result.err, /^子命令应为：.*check/)
})

test('拒绝非本机和非 HTTP 调试地址', () => {
  for (const url of ['http://example.invalid', 'https://localhost:9222']) {
    assert.deepEqual(run(['check', '--cdp', url]), {
      code: 1, out: '', err: 'ERROR CDP 必须是本机 HTTP 调试地址',
    })
  }
})

test('调试端口返回错误时不误报为页面不存在', () => {
  assert.deepEqual(run(['check'], [], 503), { code: 1, out: '', err: 'ERROR CDP 返回 503' })
})

const page = {
  id: 'a', type: 'page', url: site + '/',
  webSocketDebuggerUrl: 'ws://127.0.0.1:9222/mock',
}
const empty = { code: 0, out: 'NO_SCHEMATIC_PAGE', err: '' }

test('只接受匹配类型、来源、调试端口和目标 ID 的页面', () => {
  assert.deepEqual(run(['check'], [
    { ...page, type: 'worker' },
    { ...page, url: 'https://example.invalid/' },
    { ...page, webSocketDebuggerUrl: 'ws://127.0.0.1:9999/mock' },
    { ...page, url: 'invalid' },
  ]), empty)
  assert.deepEqual(run(['check', '--target', 'other'], [page]), empty)
})

test('独立页面和内嵌页同时匹配时拒绝代选', () => {
  assert.deepEqual(run(['check'], [page, { ...page, id: 'b', type: 'webview' }]), {
    code: 1, out: '', err: 'ERROR 存在多个方枢页签，请用 --target 指定调试目标 ID',
  })
})
