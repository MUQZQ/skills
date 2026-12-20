---
name: qedagent-instance-manager
description: 通过 Windows 上的 QEDAgent Manager 管理 QEDAgent 实例。用户要求拉取或下载 QEDAgent 产品版本、启动或重开独立副本、查看或关闭实例、切换插件版本、恢复配置、检查实例路由时使用。业务设计操作连接目标实例的业务 MCP。
---

# QEDAgent 实例管理

## 连接与识别

1. 确认 QEDAgent Manager 已运行。优先使用客户端已连接的 Manager MCP，先调用 `manager_help` 和 `manager_status`。按实际提供的工具及参数执行；不同版本的接口可能不同。
2. Manager 默认管理端口为 `17835`，可随 `QDM_PORT` 改变。若未连接，在 Manager 的「实例路由」或本机已运行管理器的 `http://127.0.0.1:17835/state` 中查看连接信息。若 `managerMcp.transport` 为 `stdio`，将其 `command` 和 `args` 配到客户端的 MCP 服务；若当前版本提供 Streamable HTTP，使用其公布的管理地址。Codex 可用 `codex mcp add qedagent-manager -- <command> <args>` 登记 stdio，或用 `--url <管理地址>` 登记 HTTP；配置后重新连接。改客户端配置前取得用户授权。
3. 管理器无法连接时说明缺项，请用户打开 Manager 或提供实际端口、连接配置。不要猜测进程或接口。`60080` 通常是产品业务路由；设计业务操作使用 `manager_routes` 返回的目标入口。

本机 Manager 已运行但 MCP 尚未连接时，可只读查询连接信息：

```powershell
$managerState = Invoke-RestMethod -Uri 'http://127.0.0.1:17835/state' -TimeoutSec 5
$managerState.managerMcp
```

该入口随版本变化；不存在时从 Manager 界面获取连接信息。连接配置中的可执行文件路径可能随更新变化，重新连接前核对当前值。

## 选择目标

- `manager_status` 列出运行实例、安装和副本。按用户给出的端口、PID、产品版本和来源核对；多实例且无法唯一确定时询问目标。
- `instanceId` 表示本次运行，`copyId` 用于重开已关闭的副本，`installationId` 用于从本机安装创建副本。重开后重新查询 ID。
- `manager_products` 查看产品基线、缓存和 Alpha 批次。需要版本差异时用 `manager_changelog`；PR 调测核对批次的 PR、作者、分支与提交。

## 操作

| 需求 | 操作与检查 |
| --- | --- |
| 拉取与启动 | `manager_launch` 指定产品编号或 `installationId`，按需下载并创建独立副本，已有缓存时复用。使用 Alpha 批次时传 `alpha`，可指定产品基线，不传 `installationId`。没有完整发布清单或目标版本时报告缺项。 |
| 重开 | 用 `manager_resume` 传已关闭副本的 `copyId`。核对返回的新实例 ID、端口和 PID。 |
| 查看插件 | `manager_plugins` 传 `instanceId`。若结果为 `preview` 或 `runtime` 为假，只能说明清单。需要运行证据时，说明安装版会临时加载状态插件，按授权调用 `manager_verify_plugins`，读取实际版本、来源、`phases` 和可切换原因。 |
| 切换或恢复 | 用 `manager_versions` 查精确版本，再用 `manager_plan_switch` 对指定实例预览 `changes`、`product`、`alpha` 或 `restoreAll`，四选一。`changes` 每项传包名 `name` 和 `version`；`version` 为 `null` 时恢复该包。核对版本、联动重载和跳过项；先结束受影响的业务任务，按用户授权调用 `manager_apply_switch`。取消时调用 `manager_discard_switch`。计划过期或实例变化后重新预览。只有用户明确接受跳过项时才传 `allowPartial`。更换宿主需启动新实例。 |
| 定位或关闭 | `manager_window` 的 `locate` 定位窗口；关闭前确认目标和工作已保存。对管理器创建的副本优先 `exit`；`close` 强制结束进程树，会丢失未保存内容，须获用户明确授权。关闭时按接口要求传 `confirm`，之后复查离线。 |
| 归档 | 经用户授权，对已关闭副本调用 `manager_archive`，保留其文件和用户数据。 |
| 路由 | 用 `manager_routes` 查看各实例的业务入口。优先连接目标直达地址；只有用户要求时才用 `manager_route` 更改默认目标或路由状态，核对变更结果。 |

启动、切换等操作返回 `jobId` 时，用 `manager_job` 查询同一任务，直到 `done` 或 `error`。`running` 表示仍在执行；不要重复提交。失败后先查实际实例与回滚状态。切换可能重载连接插件并改变端口和 ID，按任务返回值及原进程、配置核对目标，再读取插件状态。

## 源码监听

用户要求调试本地插件时，先核对 Windows 路径、包名、构建脚本和依赖，再用 `manager_inspect_source` 查看匹配结果。经授权用 `manager_start_source` 创建副本，或用 `manager_watch` 在指定实例开始监听。已有外部编译时按接口使用 `built`。停止监听保留当前版本；恢复时核对源码链接和运行状态。来源不可信或构建会影响其他工作区时先暂停。

## 结果

报告实际实例的产品版本、`instanceId`、端口、PID 和状态；涉及切换时列出目标版本、跳过项及运行核对结果。区分清单与运行状态，未验证业务功能时如实说明。保留用户未要求关闭的实例。二开部署会写入外部程序，只有用户明确要求并指定路径时才另行处理。
