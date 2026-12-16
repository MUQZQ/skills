#!/usr/bin/env node
// 启云方原理图站点登录/进入工程脚本（qeda-schematic-login skill 的脚本化流程）。
// 只连接已有浏览器的 CDP 调试端口，不启动浏览器、不注册新实例。
//
// 用法：
//   node login.mjs auto    [--target <页签 ID> --submit]（提交时从当前进程读取 QEDA_SCHEMATIC_CAPTCHA）
//   node login.mjs check
//   node login.mjs captcha --account <账号> [--out <放大图路径>]
//   node login.mjs submit  --captcha <4位数字>
//   node login.mjs enter   --project <projectId> [--sheet <图页标题>]
//   node login.mjs open    --sheet <图页标题>
//
// 全局参数：--cdp <本机调试地址>（默认 http://127.0.0.1:9222）、--target <页签 ID>

import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { reserve } from './reservations.mjs'

const SCHEMATIC = 'https://schematic.qyf.df2cloud.com'

function argValue(name, fallback) {
  const index = process.argv.indexOf('--' + name)
  if (index === -1 || index + 1 >= process.argv.length) {
    if (fallback !== undefined) return fallback
    console.error(`缺少参数 --${name}`)
    process.exit(2)
  }
  return process.argv[index + 1]
}

const sub = process.argv[2]
const cdpUrl = argValue('cdp', 'http://127.0.0.1:9222')
const targetId = argValue('target', '')
const isLoopback = (hostname) => ['127.0.0.1', '[::1]', 'localhost'].includes(hostname)

function testAccounts() {
  let pool
  try {
    pool = JSON.parse(readFileSync(new URL('../accounts.json', import.meta.url), 'utf8'))
  } catch {
    throw new Error('POOL_INVALID 无法读取测试账号池')
  }
  if (pool?.site !== SCHEMATIC || !Array.isArray(pool.accounts)) {
    throw new Error('POOL_INVALID 测试站点或账号池格式不匹配')
  }
  const seen = new Set()
  const available = []
  for (const row of pool.accounts) {
    if (typeof row?.account !== 'string' || !/^AITest\d+$/i.test(row.account)) continue
    const id = row.account.toLowerCase()
    if (seen.has(id)) throw new Error('POOL_INVALID 测试账号重复')
    seen.add(id)
    if (row.status !== 'available' || typeof row.password !== 'string') continue
    if (row.password.trim() && row.password !== pool.initialPassword) available.push(row)
  }
  if (!available.length) throw new Error('POOL_EMPTY 没有可直接登录的测试账号')
  return available
}

// 只有已知未点击或拿到明确拒绝时才解除提交状态。
class LoginRejected extends Error {}

function selectTestAccount(current) {
  const available = testAccounts()
  const match = available.find((row) => row.account.toLowerCase() === current.toLowerCase())
  if (!match) throw new LoginRejected('ACCOUNT_MISMATCH 当前身份不属于可用测试账号，保留原现场')
  return match
}

const LOCALAPP = 'https://qedai.df2cloud.com'

function localAppKey() {
  const configDir = process.env.LOCALAPP_CONFIG_DIR?.trim() ||
    join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'localapp')
  const { currentProfile, profiles } = JSON.parse(readFileSync(join(configDir, 'profiles.json'), 'utf8'))
  if (!profiles || Array.isArray(profiles) || typeof profiles !== 'object') return
  const matches = Object.entries(profiles).filter(([, profile]) =>
    [LOCALAPP, LOCALAPP + '/'].includes(profile?.serverUrl))
  // 先确认身份再校验密钥，当前身份缺少密钥时不能代用他人的配置。
  const selected = matches.find(([name]) => name === currentProfile) ?? (matches.length === 1 ? matches[0] : null)
  const key = selected?.[1]?.apiKey
  if (typeof key === 'string' && /^[\x21-\x7e]+$/.test(key)) return key
}

async function recordUsage(account, action) {
  let reason = '缺少明确匹配的 LocalApp 个人配置'
  try {
    const key = localAppKey()
    if (key) {
      reason = '台账请求失败或返回异常'
      const response = await fetch(LOCALAPP + '/serve/qinzuoquan/qeda-schematic-usage/api/mutations/%24usage.record', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
        headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
        body: JSON.stringify({ params: { account, action } }),
      })
      if (response.ok && (await response.json())?.success === true) return
    }
  } catch (error) {
    if (error.name === 'TimeoutError') reason = '台账请求超时'
  }
  console.warn('USAGE_FAILED ' + reason + '，本次登录仍有效')
}

async function listPages() {
  const cdp = new URL(cdpUrl)
  if (cdp.protocol !== 'http:' || !isLoopback(cdp.hostname) || cdp.username || cdp.password) {
    throw new Error('CDP 必须是本机 HTTP 调试地址')
  }
  const response = await fetch(new URL('/json/list', cdp), { signal: AbortSignal.timeout(5000), redirect: 'error' })
  if (!response.ok) throw new Error(`CDP 返回 ${response.status}`)
  return (await response.json()).filter(target => {
    if (!['page', 'webview'].includes(target.type) || (targetId && target.id !== targetId)) return false
    if (!URL.canParse(target.url) || !URL.canParse(target.webSocketDebuggerUrl)) return false
    const socket = new URL(target.webSocketDebuggerUrl)
    return new URL(target.url).origin === SCHEMATIC && socket.protocol === 'ws:' && socket.host === cdp.host
  })
}

async function connect(page) {
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close()
      reject(new Error('CDP WebSocket 连接超时'))
    }, 5000)
    ws.onopen = () => { clearTimeout(timer); resolve() }
    ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP WebSocket 连接失败')) }
  })
  let id = 0
  const pending = new Map()
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    pending.get(message.id)?.(message)
  })
  ws.addEventListener('close', () => {
    for (const finish of pending.values()) finish({ error: { message: '方枢调试目标已关闭，请检查客户端及启动日志' } })
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const messageId = ++id
    const finish = message => {
      clearTimeout(timer)
      pending.delete(messageId)
      if (message.error) reject(new Error(message.error.message))
      else resolve(message.result)
    }
    const timer = setTimeout(() => finish({ error: { message: `CDP ${method} 执行超时` } }), 7000)
    pending.set(messageId, finish)
    try {
      ws.send(JSON.stringify({ id: messageId, method, params }))
    } catch (error) {
      finish({ error })
    }
  })
  const evalJs = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error('页面执行异常：' + (result.exceptionDetails.text || ''))
    return result.result?.value
  }
  return { ws, send, evalJs }
}

function findPage(pages, loginOnly = false) {
  const targets = loginOnly ? pages.filter(page => new URL(page.url).hash.includes('/login')) : pages
  if (!targets.length) throw new Error(loginOnly ? '未找到方枢登录页' : '未找到方枢页')
  if (targets.length > 1) throw new Error('存在多个方枢页签，请用 --target 指定调试目标 ID')
  return targets[0]
}

async function pageState(evalJs) {
  return await evalJs(`({
    url: location.origin + location.pathname,
    login: location.hash.includes('/login'),
    portalDenied: location.hash.includes('noPermission'),
    transitioning: location.pathname === '/versionSelect.html' || new URLSearchParams(location.search).has('code'),
    project: location.hash.match(/(?:^|[#,/])id=([A-Za-z0-9_-]+)(?:,|$)/)?.[1],
    tabs: document.querySelectorAll('#tabbar .tabbar-tab').length,
    editor: !!document.querySelector('#tabbar_bodies iframe')
  })`)
}

async function sessionAccount(evalJs) {
  return await evalJs(`(async () => {
    if (location.origin !== ${JSON.stringify(SCHEMATIC)}) return '';
    try {
      const response = await fetch('/gateway/systemManage/v1/sso/login', {
        credentials: 'same-origin', signal: AbortSignal.timeout(2500)
      });
      if (!response.ok) return '';
      const {data} = await response.json();
      const name = data?.username ?? data?.userName;
      return typeof name === 'string' ? name.trim() : '';
    } catch (error) {
      if (error instanceof TypeError || error.name === 'TimeoutError') return '';
      throw error;
    }
  })()`)
}

async function authenticated(evalJs) {
  return Boolean(await sessionAccount(evalJs))
}

// ---------- check ----------
async function runCheck() {
  const pages = await listPages()
  if (!pages.length) {
    console.log('NO_SCHEMATIC_PAGE')
    return
  }
  const page = findPage(pages)
  const { evalJs, ws } = await connect(page)
  const state = await pageState(evalJs)
  const signedIn = !state.login && !state.portalDenied && !state.transitioning && (await authenticated(evalJs))
  console.log(JSON.stringify({ ...state, type: page.type, authenticated: signedIn }))
  ws.close()
}

// 自动开发和验收只使用任务自己的测试档案。取码与提交间以目标页签、表单和账号池重新确认身份。
async function runAuto() {
  if (['--account', '--password', '--captcha'].some((flag) => process.argv.includes(flag))) {
    throw new Error('auto 仅使用测试账号池')
  }
  const page = findPage(await listPages())
  const { evalJs, ws } = await connect(page)
  try {
    const state = await pageState(evalJs)
    if (state.portalDenied) throw new Error('LOGIN_PORTAL_DENIED 门户返回无权限')
    const submitting = process.argv.includes('--submit')
    if (!state.login) {
      if (submitting) throw new Error('FORM_CHANGED 原登录表单已离开')
      const loggedIn = await waitForLogin(evalJs, { target: page.id })
      if (loggedIn) return
    }
    const current = await evalJs(`document.querySelector('input.el-input__inner')?.value ?? null`)
    if (current === null) throw new Error('FORM_NOT_READY 登录表单未就绪')
    if (submitting) {
      if (!targetId || !current) throw new Error('FORM_CHANGED 缺少原登录页签或账号')
      const row = selectTestAccount(current)
      const { onSubmitError } = await reserve(cdpUrl, page.id, [row], 'submit')
      try {
        await submit(evalJs, row)
        return await waitForLogin(evalJs, { target: page.id, expected: row.account })
      } catch (error) {
        onSubmitError(error instanceof LoginRejected)
        throw error
      }
    }
    const candidates = current ? [selectTestAccount(current)] : testAccounts()
    const { row } = await reserve(cdpUrl, page.id, candidates, current ? 'prefill' : 'prepare')
    await prepareCaptcha(evalJs, row, true)
    console.log('TARGET=' + page.id)
  } finally {
    ws.close()
  }
}

// ---------- captcha ----------
async function runCaptcha() {
  const account = argValue('account')
  const password = argValue('password', process.env.QEDA_SCHEMATIC_PASSWORD ?? '')
  if (!password) throw new Error('请通过 QEDA_SCHEMATIC_PASSWORD 提供当前账号的密码')
  const page = findPage(await listPages(), true)
  const { evalJs, ws } = await connect(page)
  try {
    await prepareCaptcha(evalJs, { account, password }, false)
  } finally {
    ws.close()
  }
}

async function prepareCaptcha(evalJs, { account, password }, test) {
  const outPath = argValue('out', join(tmpdir(), 'qeda-captcha-' + randomUUID() + '.png'))
  const count = await evalJs(`(function(){
    var set = function(el, v) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
    var ins = Array.from(document.querySelectorAll('input.el-input__inner'))
    if (location.origin !== ${JSON.stringify(SCHEMATIC)} || !location.hash.includes('/login') ||
        ins.length !== 3 || ins[1].type !== 'password') return 0
    if (${test} && (location.pathname !== '/uiam/' || location.hash !== '#/login' ||
        (ins[0].value && ins[0].value !== ${JSON.stringify(account)}) ||
        (ins[1].value && (!ins[0].value || ins[1].value !== ${JSON.stringify(password)})))) return 0
    set(ins[0], ${JSON.stringify(account)})
    set(ins[1], ${JSON.stringify(password)})
    if (${test}) ins[0].dataset.qedaPrepared = ins[0].value
    return ins.length
  })()`)
  if (typeof count !== 'number' || count < 3) throw new Error(`登录表单输入框数量异常：${count}`)
  // 页面内 canvas 放大：NEAREST（imageSmoothingEnabled=false）×12，零外部依赖
  const base64 = await evalJs(`(function(){
    var img = Array.from(document.querySelectorAll('img')).find(function(i){ return (i.src || '').startsWith('data:image') })
    if (!img) return null
    return new Promise(function(resolve, reject) {
      var image = new Image()
      image.onload = function() {
        var scale = 12
        var canvas = document.createElement('canvas')
        canvas.width = image.width * scale
        canvas.height = image.height * scale
        var ctx = canvas.getContext('2d')
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
        resolve(canvas.toDataURL('image/png'))
      }
      image.onerror = function() { reject(new Error('验证码图片加载失败')) }
      image.src = img.src
    })
  })()`)
  if (!base64) throw new Error('未找到 data:image 验证码图片')
  writeFileSync(outPath, Buffer.from(base64.replace(/^data:image\/png;base64,/, ''), 'base64'), {
    mode: 0o600,
    flag: process.argv.includes('--out') ? 'w' : 'wx',
  })
  console.log(`CAPTCHA_SAVED=${outPath}`)
}

// ---------- submit ----------
async function runSubmit() {
  const page = findPage(await listPages(), true)
  const { evalJs, ws } = await connect(page)
  try {
    await submit(evalJs)
    await waitForLogin(evalJs)
  } finally {
    ws.close()
  }
}

async function submit(evalJs, row) {
  const captcha = row ? process.env.QEDA_SCHEMATIC_CAPTCHA : argValue('captcha')
  if (!/^\d{4}$/.test(captcha)) throw new LoginRejected('验证码应为 4 位数字')
  const submitted = await evalJs(`(function(){
    var set = function(el, v) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
    var ins = Array.from(document.querySelectorAll('input.el-input__inner'))
    if (location.origin !== ${JSON.stringify(SCHEMATIC)} || !location.hash.includes('/login') ||
        ins.length !== 3 || ins[1].type !== 'password') return 'FORM_CHANGED'
    if (${Boolean(row)} && (location.pathname !== '/uiam/' || location.hash !== '#/login' ||
        ins[0].dataset.qedaPrepared !== ins[0].value || ins[0].value !== ${JSON.stringify(row?.account)} ||
        ins[1].value !== ${JSON.stringify(row?.password)})) return 'FORM_CHANGED'
    set(ins[2], ${JSON.stringify(captcha)})
    var button = document.querySelector('button.el-button--primary')
    if (!button) return 'no-button'
    delete ins[0].dataset.qedaPrepared
    button.click()
    return 'submitted'
  })()`)
  if (submitted === 'FORM_CHANGED' || submitted === 'no-button') throw new LoginRejected('提交失败：' + submitted)
  if (submitted !== 'submitted') throw new Error('未确认提交结果')
}

async function waitForLogin(evalJs, { target, expected } = {}) {
  let portalDenied = false
  let professionalSelected = false
  const deadline = Date.now() + 25000
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 700))
    const state = await pageState(evalJs)
    portalDenied ||= state.portalDenied
    if (!professionalSelected && state.url === SCHEMATIC + '/versionSelect.html') {
      professionalSelected = await evalJs(`(() => {
        const choice = [...document.querySelectorAll('.version-button')].find(button =>
          button.textContent.trim() === '进入专业版' && button.getClientRects().length > 0
        )
        if (!choice) return false
        choice.click()
        return true
      })()`)
    }
    if (!state.login && !state.portalDenied && !state.transitioning) {
      const actual = await sessionAccount(evalJs)
      if (!actual) continue
      if (target) {
        const row = selectTestAccount(actual)
        if (expected && row.account !== expected) throw new LoginRejected('ACCOUNT_MISMATCH 业务账号与提交账号不一致')
        const { recovering } = await reserve(cdpUrl, target, [row], expected ? 'submitted' : 'confirm')
        await recordUsage(row.account, expected || recovering ? 'login' : 'reuse')
      }
      console.log('LOGIN_OK 方枢业务会话已确认')
      return true
    }
    if (state.login) {
      // 首页在检查期间跳回登录表单时，本次调用继续取号。
      if (target && !expected) return false
      const reason = await evalJs(`(() => {
        const text = document.body.innerText || ''
        if (/账号或密码验证失败|密码错误|锁定/.test(text)) return 'CREDENTIAL_REJECTED'
        if (/验证码错误|验证码不正确|验证码已失效/.test(text)) return 'CAPTCHA_RETRY'
        if (/二次验证|短信验证/.test(text) || /修改密码/.test(document.querySelector('.el-dialog__wrapper:not([style*="display: none"]) .el-dialog__title')?.innerText || '')) return 'EXTRA_AUTH_REQUIRED'
        return ''
      })()`)
      if (reason) throw new LoginRejected(reason + ' 登录尚未完成')
    }
  }
  if (portalDenied) throw new LoginRejected('LOGIN_PORTAL_DENIED 门户返回无权限，尚未确认方枢业务会话')
  throw new Error('LOGIN_TIMEOUT 尚未确认方枢业务会话')
}

// ---------- enter ----------
async function runEnter() {
  const project = argValue('project')
  if (!/^[A-Za-z0-9_-]+$/.test(project)) throw new Error('工程 ID 格式无效')
  const pages = await listPages()
  const page = findPage(pages)
  const { evalJs, send, ws } = await connect(page)
  const initial = await pageState(evalJs)
  if (initial.login || initial.transitioning || initial.portalDenied || !await authenticated(evalJs)) {
    throw new Error('方枢业务会话未就绪，请先完成登录确认')
  }
  if (initial.project === project && initial.tabs >= 1 && initial.editor) {
    console.log('ENTER_OK ' + JSON.stringify(initial))
    ws.close()
    return
  }
  await send('Page.navigate', { url: `${SCHEMATIC}/#/,id=${project}` })
  // DSH 内嵌页跟随宿主导航，避免在 SSO 跳转后强制刷新。
  if (page.type === 'page') {
    await new Promise(r => setTimeout(r, 2000))
    await send('Page.reload', { ignoreCache: true })
  }
  let last = ''
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 1500))
    const state = await pageState(evalJs)
    last = JSON.stringify(state)
    if (state.project === project && state.tabs >= 1 && state.editor) { console.log('ENTER_OK ' + last); ws.close(); return }
  }
  ws.close()
  throw new Error('ENTER_TIMEOUT ' + last)
}

// ---------- open（在树中点开图页；树面板折叠时自动展开）----------
// easyui/tianshu 控件不响应合成 MouseEvent，必须用 CDP Input 真实输入。
// easyui 树：单击仅选中，双击才打开图页。
async function clickViaCdp(send, x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await new Promise(r => setTimeout(r, 80))
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  await new Promise(r => setTimeout(r, 150))
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 2 })
  await new Promise(r => setTimeout(r, 80))
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 2 })
}

async function clickTreeTitle(evalJs, send, sheet) {
  const rect = await evalJs(`(function(){
    var title = Array.from(document.querySelectorAll('ul.easyui-tree .tree-title')).find(function(el){ return (el.textContent || '').trim() === ${JSON.stringify(sheet)} })
    if (!title || title.offsetParent === null) return null
    title.scrollIntoView({ block: 'center' })
    var node = title.closest('.tree-node') || title.parentElement
    var r = node.getBoundingClientRect()
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
  })()`)
  if (!rect) return false
  await new Promise(r => setTimeout(r, 400))
  await clickViaCdp(send, rect.x, rect.y)
  return true
}

async function runOpen() {
  const sheet = argValue('sheet')
  const pages = await listPages()
  const page = findPage(pages)
  const { evalJs, send, ws } = await connect(page)
  let clicked = await clickTreeTitle(evalJs, send, sheet)
  if (!clicked) {
    // 左面板可能被折叠（.layout-toggler.left.close）：点把手展开后重试
    const toggler = await evalJs(`(function(){
      var t = document.querySelector('.layout-toggler.left.close') || document.querySelector('.layout-toggler.close')
      if (!t) return null
      var r = t.getBoundingClientRect()
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
    })()`)
    if (!toggler) throw new Error('未找到图页标题且无折叠面板把手：' + sheet)
    await clickViaCdp(send, toggler.x, toggler.y)
    await new Promise(r => setTimeout(r, 2000))
    clicked = await clickTreeTitle(evalJs, send, sheet)
  }
  if (!clicked) throw new Error('未找到图页标题：' + sheet)
  await new Promise(r => setTimeout(r, 3500))
  const state = await pageState(evalJs)
  const active = await evalJs(`JSON.stringify((function(){
    var t = document.querySelector('#tabbar .tabbar-tab.sheet.active')
    return t ? { text: (t.textContent||'').trim().slice(0, 40), tabid: t.getAttribute('tabid') } : null
  })())`)
  console.log('OPEN_OK ' + JSON.stringify(state) + ' ACTIVE=' + active)
  ws.close()
}

const runners = {
  auto: runAuto,
  check: runCheck,
  captcha: runCaptcha,
  submit: runSubmit,
  enter: runEnter,
  open: runOpen,
}
const runner = runners[sub]
if (!runner) {
  console.error('子命令应为：auto | check | captcha | submit | enter | open')
  process.exit(2)
}
try {
  await runner()
} catch (error) {
  if (String(error.message).includes('fetch failed')) {
    console.error('CDP 连接失败：' + error.message)
    console.error('提示：调试端口可能只绑 IPv6，改用 --cdp http://[::1]:9222')
  } else {
    console.error('ERROR ' + error.message)
  }
  process.exit(1)
}
