---
name: qedasdd-native
description: 独立使用 QEDASDD 平台或业务仓库原生 SDD，接续需求澄清、规格设计、本地开发、验证及交付；不要求接入 QEDADevOps，不接管已纳管工作项的管理门禁。
---

# QEDASDD 原生作业

本包是独立入口，不要求 DevOps 团队、RR/US/BUG 编号、API Key 或 DevOps 登录。研发规则始终来自实际项目安装的 QEDASDD 路由、schema 和当前平台任务；本包不复制另一套研发流程。

先确认实际业务仓库及本次授权范围。仓库已有 QEDASDD 时，读取该项目的 AGENTS/CLAUDE 指引及已安装 qeda-route、qeda-vibe-coding 等实际入口，使用原生命令查询活动变更、状态和当前 instructions。已有变更原位接续；新工作按实际路由建变更，不把所有工作固定成同一 schema。没有安装原生路由时，说明缺少项目入口或接续已提供的平台任务，不虚构命令、Spec 或审批。

仅使用业务仓库即可完成其原生 SDD 作业；没有平台任务时不为本包强制创建平台单据。需求或设计需在 QEDASDD 平台承载时，使用平台现有变更与角色交接：用户登录 QEDASDD，从当前角色的“本地 Agent”入口取得本人任务提示词，按提示词中的 server、task、一次性 code 连接。使用本包 scripts/qeda_task.py 替代下载路径即可，无需 DevOps 授权。本人登录或原生创建确认仍由本人完成。

客户端只需要 Python 3 标准库，不依赖 Node、DevOps CLI 或另一个 Skill 文件夹。一次性连接后凭据由原生客户端保存在本机；凭据、密码、Cookie 和 code 不输出到对话或业务记录。连接时核对服务器、任务、角色和身份；不使用同事的任务凭据。已有连接直接复用，失效按当前原生入口重新授权，不在错误后改用其他身份。

平台任务先执行 task、list、status，再按实际 nativeId 调用 instructions。遵循返回的当前角色、输入依赖、模板、文件路径和读写版本；需求与适用设计留在平台原位置，开发产物在实际业务仓库。读写文件前 read，写入附读取的完整 version；写入成功不是复核通过。命令细节见 [原生客户端](references/client.md)。

需求澄清、规格/设计、反串讲及 Apply 授权、实现与真实测试、适用独立复核、PR/CI、验收、Achieve/Archive 和发布均按原生合同执行，不压缩或补造阶段。仅执行当前用户授权范围。必要确认展示实际材料和版本；同范围有效确认复用，CI 或 Issue 关闭不替代本人决定。任务勾选和完成、验收、归档声明必须有实际产物和证据。

如果当前原生 context 明确含 devopsRegistration、devopsRequirement、受管理的 businessContext 或强制平台关联规则，继续其管理约束，并使用可选 qeda-devops-collaboration 包执行对应管理操作。独立包不是解除纳管或跳过审批的开关；源平台不可读时保留关联并报告受影响动作，不能自行删除标记、重建独立变更或推断已获批准。没有这些已知管理约束的独立项目，不调用 DevOps 检查或创建占位单。

任务只读查询不顺带写入、编码或发布。独立复核凭据与开发会话分开，作者不自判通过。归档和发布依原生权限办理；管理功能不在本包中重新实现。
