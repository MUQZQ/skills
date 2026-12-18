---
name: qeda-schematic-login
description: >-
  登录启云方原理图站点（方枢、方书、schematic.qyf.df2cloud.com），支持 DeepSeek Harness 内嵌页和独立浏览器。
  自动开发、联调和验收默认随机选可用测试账号，无需人工选号、填表或提交；支持明确指定的本人账号、UIAM 登录、证书、授权工程及原理图桥核对；
  另支持测试账号批量初始化密码（初始密码登录时 UIAM 强制弹改密窗，逐号改密或识别已重置账号跳过）。
  用户说「登录方枢」「登录方书」「登录启云方原理图」「批量改密」「初始化测试账号密码」，或实机验收需要进入该站点的工程或图页时使用。
---

# 登录启云方原理图站点

在 `scripts/` 下用[登录脚本](scripts/login.mjs)连续执行默认流程。登录、工程、图页和工具桥分别验收。

## 选择现有实例

1. **DSH** 沿用任务版本、工作树、隔离档案和端口，从「打开方枢」进入。CDP 只处理同源 `webview`，不操作 `dsh-app://app`。PR #1049 示例为 DSH `0.2.2-rc.1`、CDP `45929`、桥 `8080`。
2. **独立浏览器** 核对用户身份后复用登录档案和调试端口（通常 `9222`）。Edge 157+ 需显式指定数据目录。
3. 用 `check` 识别目标，IPv6 可传 `--cdp http://[::1]:9222`。多页签时按 `/json/list` 标题和 ID 传 `--target <ID>`，核对 `project` 与 `editor: true`，标题「原理图-编辑器」也可能是首页。已打开同工程时 `enter` 直接返回，不刷新未保存的图页。

收到 `ERR_CERT_COMMON_NAME_INVALID (-200)` 时，先核对站点及证书公钥。已有用户授权且公钥与已核实记录一致时，重启目标隔离实例，
使用 `--ignore-certificate-errors-spki-list=<SHA-256 SPKI Base64>` 授予该证书例外。沿用同一档案，并核对监听端口和实际进程。
公钥变化时重新核验来源。DSH 出现 `web boot` 或 `waiting for service: qedaBrowser` 时，先读当前档案 `userdata/logs/` 的最新崩溃日志，
核对 `@qedagent/dsh-browser` 和 `@qedagent/dsh-sds-connector` 加载来源。恢复后从可见入口重新打开方枢，运行 `check` 确认目标。

## 自动登录（默认）

沿用同一隔离档案、`--cdp` 和页签，优先复用已确认的测试会话。

1. 从任务入口打开方枢，执行 `node login.mjs auto --cdp <地址>`。脚本核对会话，沿用合规预填或本实例可用号，否则从[账号池](accounts.json)等概率随机选未占用、`available`、密码非空且已改初始密码的 AITest 账号填表。冲突时保留表单。不打印账号池，不用个人密码。
2. 返回 `LOGIN_OK` 表示业务接口已确认可用测试身份，直接继续原任务。若返回 `CAPTCHA_SAVED` 和 `TARGET`，这是给 Agent 的中间结果，不能当作登录成功或停在此处等待用户。用图像工具读取本轮临时图的 4 位数字（保留前导零），只向提交子进程传入环境变量 `QEDA_SCHEMATIC_CAPTCHA`，立即执行 `node login.mjs auto --cdp <地址> --target <TARGET> --submit`。无论成功失败都清理本轮临时图和临时变量。脚本核对表单、自动进入专业版，业务接口返回与提交一致的账号后才输出 `LOGIN_OK`。
3. 仅 `CAPTCHA_RETRY` 时在原页签重新取图，同号提交合计最多 3 次。加载中或 `FORM_NOT_READY` 时稍后重查。不得覆盖其他任务的表单或退出其会话。
4. `ACCOUNT_MISMATCH`、`FORM_CHANGED` 时核对档案和页签。空池、池异常、密码拒绝、强制改密、MFA、权限或证书无法恢复时返回 `BLOCKED` 和脱敏原因。密码拒绝后不换号试密。登录依赖项保留未通过，继续独立工作。

只有用户明确指定本人账号或任务必须使用本人专属工程时才走个人路径。复用已确认的本人会话，或从已获授权的本机凭据源向当前进程传入 `QEDA_SCHEMATIC_PASSWORD`，执行 `node login.mjs captcha --account <本人账号>` 和 `node login.mjs submit --captcha <4位数字>`，由 Agent 连续完成取图、提交和 `check`。缺少凭据时返回阻断原因，不从历史记录找密码，不回退到测试身份。账号、密码、验证码、SSO code、Cookie 不写入日志、截图证据或提交。

### 本机占用与使用台账

- 自动路径需要 Node.js 22.13+ 内置 SQLite 和 CDP `/json/version`。同用户、同机、同临时目录下仅对本版 `auto` 登记的实例防重。按浏览器调试实例分配账号，选号与登记在同一事务中完成。同实例多页签共用一号，手动登录和其他机器不在防重范围。Windows 临时库 `qeda-schematic-user/instances.db` 仅存回环地址、实例、账号与页签的摘要、恢复期限。进程退出释放锁，浏览器保留占用。下次调用回收已停止或更换的实例，探测超时保留。
- `POOL_BUSY` 时核对实例，等待可用号，勿关闭他人浏览器。提交前锁定实例账号，确认前其他页签不能提交或覆盖占用。
- 提交后遇 `LOGIN_TIMEOUT`、调试断开或导航异常，5 分钟内以原 `--cdp`、`--target` 重跑 `auto`（不加 `--submit`）。原页签重取图保留预期账号和期限，明确失败解除等待。业务身份匹配才算成功。
- 仅 `auto` 确认测试身份后向 [LocalApp 使用台账](https://qedai.df2cloud.com/qinzuoquan/qeda-schematic-usage/) 提交一次测试账号代号及动作（新登录 `login`、复用 `reuse`）。`check`、个人路径、预填和失败不报。台账不作占用依据。
- 从 `LOCALAPP_CONFIG_DIR`（Windows 默认 `%APPDATA%\localapp`）读取 `profiles.json`。仅用 `https://qedai.df2cloud.com` 的个人 `apiKey`，优先同站点 `currentProfile`，否则仅限唯一匹配。选定身份缺密钥时跳过上报，不换身份。配置缺失、歧义、拒绝、重定向、3 秒超时或未确认成功均提示 `USAGE_FAILED`，保留 `LOGIN_OK`，不重登、不重发。

## 登录与进工程

| 操作 | 命令（各步均可传 `--cdp <地址>`） | 通过条件 |
| --- | --- | --- |
| 检查 | `node login.mjs check` | 输出目标类型、登录状态、工程与编辑器状态。`authenticated: true` 仅表示有业务会话，测试身份用 `auto` 核对。 |
| 打开工程 | `node login.mjs enter --project <工程ID>` | `ENTER_OK` 表示工程 ID 匹配且编辑器已挂载。 |
| 打开图页 | `node login.mjs open --sheet <图页标题>` | 核对活动图页 `ACTIVE` 的标题与 `tabid`。 |

- 等待正常跳转和带 `code` 的回调。停在 `versionSelect.html` 时同页点击「进入专业版」，到首页后 `check`。遇 `#/noPermission`、`LOGIN_PORTAL_DENIED` 或 `LOGIN_TIMEOUT` 先 `check` 并核对权限。DSH 跟随宿主跳转，回调、选版或进工程时不强制刷新。
- 按需 `enter`。独立浏览器可沿用进工程后的刷新。若恢复到旧工程，从正常入口打开目标，核对树根与图页 `tabid`。设计树可能加载 30–60 秒，双击标题打开图页。
- 调用原理图工具前从本机查 `http://127.0.0.1:8080/api/bridge/status?projectId=<工程ID>`，核对目标工程的 `active` 连接。网页回环 `fetch` 和页面加载均不能证明桥就绪。

## 故障处理

| 现象 | 操作 |
| --- | --- |
| 登录后白屏、内嵌页消失或报 `qedaBrowser` 等待 | 查看宿主窗口及崩溃日志，记录是否发生了强制刷新或目标关闭。重启同一隔离实例后先复验登录，只在业务会话确认后进入待验工程。 |
| 找不到目标、WebSocket 超时 | 核对调试端口和已打开的方枢页签。重新查询目标 ID，区分页面替换、关闭和宿主退出。 |
| 项目路径出现但未打开编辑器 | 核对路由中的工程 ID、工程权限及实际页签。在 DSH 中通过工程入口重开当前页签，等待设计树加载。 |
| 已登录，8080 返回空连接 | 打开目标工程和业务图页，再查桥侧连接和当前工作树的端口配置。 |

## 测试账号批量改密（resetpw.mjs）与账号池

[accounts.json](accounts.json) 是唯一状态源。日常只读，仅明确要求批量改密时逐号更新。

- 仅用密码与登记一致的 `available`。专人占用的 `assigned` 或缺密码账号严禁尝试。密码拒绝立即停止，不重试，避免锁定。确认他人重置后标 `assigned`、`password: null`，note 记核实日期。
- 初始密码登录时 UIAM 不跳转，弹出「修改密码」，自动带入账号和旧密码。已重置时直接报错。验证码错误不占密码错误计数。
- 2026-11-24 实测密码至少 8 位，大写、小写、数字、特殊字符至少三类。站点超出 `*.df2cloud.com` 单层覆盖。当时证书由 vTrus 签发给深圳启云方，仍需按前述证书流程核验后再授例外。

改密专用循环（逐号执行，**只处理池中 `available` 的账号**）：

| 步骤 | 命令 | 通过条件 |
| --- | --- | --- |
| 1. 填表取码 | `node login.mjs captcha --account <账号> --out <图>` | 验证码图已保存，读 4 位彩色数字 |
| 2. 提交+改密 | `node resetpw.mjs run --captcha <4位> --password <新密码>` | 输出 `RESULT=` 见下表 |

`RESULT=` 判定：

| 输出 | 含义 | 处置 |
| --- | --- | --- |
| `RESET_OK` | 弹窗改密成功（「用户修改密码成功」） | 记成功并**回写账号池密码**，下一账号 |
| `SKIP_ALREADY_RESET` | 「账号或密码验证失败」——初始密码已失效 | **池中标记 `assigned`**，不重试（防锁定），下一账号 |
| `CAPTCHA_RETRY` | 验证码错误 | 重新 `captcha` 取图再提交 |
| `LOGGED_IN_UNEXPECTED` | 未弹改密窗直接登录成功（强制改密被管理端关闭） | 人工处理 |
| `LOCK_RISK` / `TIMEOUT` | 锁定风险 / 无终态 | 用脱敏截图核对页面后人工决策 |

- `resetpw.mjs` 要求仅一个方枢页签。成功后弹窗关闭回到表单，无需登出。
- 初始密码仅通过 `QEDA_SCHEMATIC_PASSWORD` 传给 `captcha`，池中 `initialPassword` 仅作记录。新密码经 `--password` 仅用于页面注入，不记日志。
- 逐号保留脱敏结果，成功即回写 `password` 与 `updated`，收尾核对成功、跳过、异常清单与账号池。

## 回归验证

在能解析 Playwright 且已安装 Chromium 的环境中，从本 Skill 目录执行 `node --test scripts/login.test.mjs`。测试使用断网浏览器、临时账号池、隔离的 LocalApp 配置和模拟台账，覆盖并发选号、实例回收、同号重取、账号变更、专业版跳转、会话校验、延迟恢复及上报失败。实机验收另在任务隔离档案执行上述流程，以 `LOGIN_OK` 为准。
