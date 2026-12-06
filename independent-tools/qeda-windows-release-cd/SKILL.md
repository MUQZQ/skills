---
name: qeda-windows-release-cd
description: QEDAgent Windows 打包默认使用远端流水线。适用于「打包」「出包」「打个包」、upstream/release1130、DSH 组合安装器、Gitea Actions、Release 与 OBS 交付核验。只有明确指定本地打包才在本机执行构建。
---

# QEDAgent Windows 正式打包与升级验收

## 选择打包入口

- 默认使用仓库现有的远端流水线。「打个包 upstream release1130」先查 Gitea Actions，按目标远端、分支和提交核对正在运行的任务与已有制品。已有符合要求的同提交任务或制品时优先复用。
- 仅打包或验收时使用已配置的远端不发布流程，例如 `publish: 'false'`。新跑构建前先核对触发方式及可获取的制品。若只有会发布的标签入口，说明当前缺口。正式发布须有本次发行授权，然后按仓库规则触发。
- 只有用户明确指定在本机打包，才执行本地构建。候选包、内部验收或远端受阻都沿用远端优先规则。远端没有可用入口、缺权限或失败时，先核实原因并报告具体阻塞。

## 核对本次发行输入

以下输入适用于 `release1130`。其他分支从目标提交读取对应的工作流和发行配置。

1. 确认业务仓、目标分支和提交、产品版本、配置仓标签和本次操作范围。发行前核对标签对应提交。若标签已指向其他提交，报告冲突并确认新版本或其他获授权的远端入口。
2. 从待打标签的提交读取 `.gitea/workflows/windows-release-cd.yml` 和 `release-config/1130/{1130.json,plugins.csv,startup.json}`。用 `git show <ref>:<path>` 核对已有文件。caller 监听受保护的 `v*` 标签，调用 `QEDA/QEDAgent/.gitea/workflows/windows-release-cd-reusable.yml@main`。随版本核对 caller，缺失时才补入。
3. 对照 caller、`1130.json` 和 `QEDA/qedagent-release-config` 对应标签的 `releases/1130/release.json`。核对产品和配置版本、业务仓及分支、OBS 编码路径、固定的 DSH 制品、Skills 提交和 PCB 前端资产的标签及 SHA-256。核实该标签中的 `tools/windows/build-windows.ps1`、`acceptance.ps1`、`combined.nsi` 及组合安装器资源可用。
4. 产品标签取 `v` 加去掉开头 `V` 的产品版本。检查远端标签、已有 Release 及保护规则。相同文件名可能代表不同构建，每个旧包和候选包都记录实际 SHA-256。历史标签和下载地址仅作定位依据。

## 构建与验包

- 业务仓的 `.ci/windows/package.ps1` 生成桌面载荷。配置仓的构建脚本将其与定版的附件、PCB 客户端和安装器资源组装为 NSIS 安装器。沿用当前固定的 DSH/Electron，不单独更新宿主或使用系统 Node 代替运行时验证。
- 检查启动器、`trial.json`、`startup.json`、`app` 和 `harness` 在实际 EXE 内的布局。包含 #1508 修复的版本，将安装根的 `launch.ps1`、`setup-profile.ps1` 以及 `app/probe-profile-plugins.cjs` 与待测源码逐一核对；检查 `trial.json` 的业务提交、宿主版本、业务包声明和实际载荷。只更新启动器时，宿主和业务文件的哈希可以相同。
- 观察 Actions 中的 `PREFLIGHT_OK`、`INSTALLER_OK`、当前用户和所有用户两组 `ACCEPTANCE_OK`、`BUILD_OK`。按 caller 的字符串输入，构建演练应到达 `PUBLISH_SKIPPED`；正式发布应获得 `RELEASE_OK`。

## 验证已装旧版用户的升级

1. 从业务仓执行 `.ci/windows/test-guards.ps1`，有静默升级修复时再在 Windows PowerShell 5.1 执行 `.ci/windows/test-upgrade.ps1 -Focused`。按该版本参数准备固定宿主；支持 `-HostExecutable` 的版本可显式指定包内的 `harness/QEDAgent DSH.exe`。
2. 在独占的 Windows 测试用户或虚拟机中，从真实旧包建立一段可辨认的会话、业务资料、一个启用的客户插件、一个禁用项。保存会话 ID、消息和文件摘要。另备一个旧版可用而新版宿主明确拒绝的客户插件。保留旧档案用于重复试验。
3. 关闭该测试实例，移走旧安装目录，把候选装入带空格或中文的新目录。用独立旧档案分别从正式安装器创建的快捷方式和 `launch.cmd` 启动。核对快捷方式实际目标、此次新建进程的安装路径与用户档案。切换路径、准备复制或移动操作时，校验最终绝对目标属于已创建的专属测试目录；遇到 PowerShell 变量或路径错误即停。
4. 检查本发行的全部随包插件及未启用的间接依赖都来自新位置。用户的启停、配置与兼容扩展仍可使用。正常升级直接进入桌面；若排除客户插件，桌面能启动，提示给出插件名、原因和可打开的恢复目录。检查原登记、实际存在的文件或联接目标可找回。用真实 UI 打开同一个会话 ID 并读到原消息，再启动一次，核对无新隔离和重复提示。
5. 从脚本参数帮助与 `.ci/windows/README.md` 取得本版双包验收入口。候选仅改启动脚本时使用该版本支持的 `MatchCandidate`，比较实际加载位置与候选内容。保留改变宿主和业务模块的独立升级用例。分别记录安装向导、候选解包运行、会话界面和真实模型调用各自的结果及缺项。

## 核对交付物

交付时列出源码提交、配置标签、候选或正式 EXE 名称与 SHA-256、Actions 链接、双安装范围和升级验收结果。正式发布另查 Release 状态、校验单、OBS 实际下载及文件大小。大文件按当次 workflow 的规则从 OBS 下载，从 Release 查校验单。安装或数据保留验收有缺项时，列明哪个入口尚未验证及其原因。
