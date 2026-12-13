---
name: management
description: 管理域统一入口。路由 QEDASDD 原生作业、QEDADevOps 团队协作、成员任务管道、滴答清单任务、甘特图、个人数字资料整理和本机存储空间管理。适用于每日任务、任务总览、排期，Windows 桌面、指定文件夹、Chrome 或 Edge 收藏夹整理，以及磁盘空间盘点、清理、去重和跨盘转移。
---

# 管理域

通用项目架构的基线、接入、复核、升级与平台发布边界见 [通用项目架构管理](references/project-architecture.md)。具体领域的模板、校验和生产流程由各自领域维护。

## 职责

本 Skill 负责识别研发需求、团队协作、成员管道、任务、个人数字资料与本机存储空间的管理意图并路由到域内叶子 Skill，不复制叶子的执行流程。权威映射位于
`references/management-mapping.yaml`。

## 整体任务交接

遵循根 `AGENTS.md` 的“方法论驱动的整体运行”及共同交接约定。本域接收当前方法阶段需要的专业产物与验收条件，返回实际结果、证据和未决项；主 Agent 据此继续原方法阶段。领域完成不等于任务完成，不重启整体规划或另建任务账本。本域的主 Skill 指当前职责的执行能力，与任务推进方法职责互补时可以同时保留。

## 路由规则

1. 用户显式指定子 Skill 时直接执行。
2. 每次只选择一个主 Skill；混合请求由当前主 Agent 保留整体目标、授权和验收，按阶段交接产物。只有软件实施或 Git 交付阶段进入 `orchestration` 已注册入口，非编码任务不转为编码流程。
3. 从映射取得规范 `skill_name`，再通过根注册表解析 `<skill>/SKILL.md` 并严格执行其步骤。
4. 未匹配的管理需求返回缺口，不在本域临时扩展无权威定义的流程。

## 边界

- 需求澄清、规格设计、原生角色任务与项目变更接续交给 qedasdd-native。独立作业无需接入 DevOps，已纳管工作沿用原关联与授权。
- 团队需求与 BUG 登记、编号与 PR 关联、个人工作项查询交给 qeda-devops-collaboration。
- 团队管理先由 team-pipeline-manager（management/team-pipeline-manager/SKILL.md）对照特性责任、DevOps 负载和本地例外，给出分工与介入建议。明确要落单时交 qeda-devops-collaboration（management/qeda-devops-collaboration/SKILL.md）执行，依据回读结果再巡检。
- 只有需要本人行动的事项才交 dida-task-manager（management/dida-task-manager/SKILL.md）。团队状态留在 DevOps，Git Issue 与 PR 用于追溯，日历默认只读。某步失败时只报告已核实事实及待解除的阻塞。
- 任务写入、删除、移动的授权闸门以叶子 Skill 为准；本域不越过叶子直接改数据。
- 方法论层面的时间管理、优先级分析走 `method-router`，任务管理叶子负责具体任务数据的读写与对账。
- 整理 Windows 桌面、文件夹或浏览器收藏夹时交由 workspace-organizer，整理授权只覆盖本次盘点和确认的对象。
- 按体积盘点与清理、跨盘转移、去重和目录联接交由 disk-space-manager；它的破坏性脚本默认只演练，执行范围同样只覆盖本次盘点并确认的对象。按用途归类文件与目录仍归 workspace-organizer。
