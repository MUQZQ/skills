---
name: independent-tools
description: 独立工具域统一入口。用于识别并路由边界清晰的专业工具任务，包括媒体转换、Git 分支、浏览器端到端测试、U 盘 Git 同步、环境管理、QEDAgent 桌面打包、OBS 窗口录制与录屏剪辑、Excel 发布测试报告、功能清单生成传统测试用例与脑图、QEDAI 报销登记与本地台账、Magpie 模型路由和 ZCode 套餐切换。只选择一个主工具，不承担跨域编排。
---

# 独立工具域

## 职责

本 Skill 只负责将明确的专业工具意图路由到叶子 Skill。权威映射位于
`references/tool-mapping.yaml`。

## 整体任务交接

遵循根 `AGENTS.md` 的“方法论驱动的整体运行”及共同交接约定。本域接收当前方法阶段需要的专业产物与验收条件，返回实际结果、证据和未决项；主 Agent 据此继续原方法阶段。领域完成不等于任务完成，不重启整体规划或另建任务账本。本域的主 Skill 指当前职责的执行能力，与任务推进方法职责互补时可以同时保留。

## 路由规则

1. 用户显式指定子 Skill 时直接执行。
2. 每次只选择一个主工具；混合请求由当前主 Agent 保留整体目标、授权和验收，按阶段交接产物。只有软件实施或 Git 交付阶段进入 `orchestration` 已注册入口，非编码任务不转为编码流程。
3. 从映射取得规范 `skill_name`，再通过根注册表解析 `<skill>/SKILL.md`；专业约束以叶子 Skill 为准。
4. 未匹配的工具需求返回缺口，不在本域临时扩展无权威定义的流程。

## QEDA 工具速查

QEDA 体系内工具按交付链路分组；具体边界与前置条件以各叶子 `SKILL.md` 为准。

| 分组 | Skill | 何时选它 |
|------|-------|---------|
| 需求与 BUG | `qeda-devops-collaboration` | 已接入 QEDADevOps 团队沙箱的登记、编号关联、PR 关联、个人待办；独立 SDD 作业不用它 |
| 测试用例与报告 | `qeda-feature-test-cases`、`release-test-report` | 出包前从功能清单产用例基线用前者；发布测试阶段回填实测出报告用后者 |
| 浏览器与检视 | `playwright-testing`、`prhelp-review-to-guide` | ParamCompare 浏览器端到端测试用前者；从 PrHelp 提取检视记录与指导用后者 |
| 打包与交付 | `qeda-windows-release-cd`、`qeda-desktop-packaging` | 默认远端流水线出包用前者；仅旧架构（1030 交付线）本地构建用后者 |
| 平台账号与报销 | `qeda-schematic-login`、`qedai-submit-reimbursement` | 方枢/方书登录与测试账号用前者；订阅报销登记与台账用后者 |
