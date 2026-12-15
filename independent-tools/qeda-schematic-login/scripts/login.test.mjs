import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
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
  function pool(accounts, origin = site) {
    writeFileSync(join(root, 'accounts.json'), JSON.stringify({ site: origin, initialPassword: 'initial', accounts }))
  }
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
  const run = async (args = [], code = '') => {
    const env = {
      ...process.env,
      TEMP: root,
      TMP: root,
      TMPDIR: root,
      QEDA_SCHEMATIC_PASSWORD: 'unused',
      QEDA_SCHEMATIC_CAPTCHA: code,
    }
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [cli, 'auto', '--cdp', 'http://127.0.0.1:' + port, ...args],
      {
        cwd: root,
        env,
        timeout: 35000,
        windowsHide: true,
      },
    )
    assert.doesNotMatch(stdout, /AITest|fixture-|unused|0123/)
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
    username = 'personal'
    await assert.rejects(run(), /ACCOUNT_MISMATCH/)
  })
  await t.test('test_拒绝业务接口返回另一个可用身份', async () => {
    await page.goto(login)
    const args = await prepare()
    username = (await inputs.first().inputValue()) === rows[0].account ? rows[1].account : rows[0].account
    await assert.rejects(run(args, '0123'), /ACCOUNT_MISMATCH/)
  })
})
