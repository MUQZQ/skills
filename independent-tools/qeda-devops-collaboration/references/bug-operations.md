# BUG 本地作业

从 Skill 的配套 `runtime` 执行 `node <工具根>/scripts/devops-collaborate.mjs ...`，业务项目仍是当前工作目录。沿用 `check-access` 的 LocalApp 本人授权，无需另配 Key。

## 登记

准备本地 JSON，例如：

```json
{"title":"导出后空行重复","note":"复现：……；预期：……；实际：……","severity":"P2","iteration":"2026-12","foundInVersion":"2026.11.0"}
```

```text
create-bug --team-id N --file <JSON> --request-id <本次登记稳定标识>
create-bug --team-id N --file <同一 JSON> --request-id <同一标识> --apply
```

request-id 可由 Agent 为这次登记生成 UUID，并在接续记录中保留；重试沿用原值。标识支持字母、数字、点、下划线和连字符，最多 100 字符。普通成员不要传 assigneeId，后台固定为本人。管理人员可使用实际成员 ID 或 null；未指定时优先记本人，未绑定成员时待认领。

先复用已知编号、链接和原单，不按标题自动合并不同 BUG。登记成功后保留返回的业务编号和内部 ID。失败时先查原请求或原单，不换标识重复登记。

已知外部 Issue 但平台尚未查到时，等待既有入站同步或按主 Skill 的精确关联入口处理；不要为绕过查询失败再登记第二条 BUG。

## 编辑和状态

```text
bug-context --team-id N --id <BUG 号、内部 ID 或已关联 Issue 完整链接>
edit-bug --team-id N --id BUG-... --file <修改 JSON> [--item-version <读取版本>] --apply
set-bug-status --team-id N --id BUG-... --status testing [--item-version <读取版本>] --apply
```

修改 JSON 只放本次要改的字段：title、note、severity、iteration、status。不能携带负责人、提出人、来源、关联或审批字段。Gitea 来源标题只读，本地问题说明仍可编辑。优先携带预览或 context 的 itemVersion；版本变化先读差异，不覆盖他人正常修改。

状态值：analysis（待分析）、fixing（修复中）、testing（测试中）、acceptance（待验收）、closed（已关闭）。它们是跟踪状态，不生成业务验收或发布批准。没有 `--apply` 时只预览。

普通成员仅可操作实际分配给本人的 BUG；本人提出但已交给他人、或仍待认领的 BUG 只读。改派后原负责人不能继续写入，需重新读取权限。

## 管理人员改派和删除

仅在用户明确要求本次操作且本人是创建者或代理 PL 时执行：

```text
reassign-bug --team-id N --id BUG-... --assignee-account <实际登录账号>
reassign-bug --team-id N --id BUG-... --assignee-account <同一账号> --item-version <预览版本> --apply
delete-bug --team-id N --id BUG-... --reason <本次原因>
delete-bug --team-id N --id BUG-... --reason <同一原因> --item-version <预览版本> --apply
```

也可用 `--assignee-id <实际成员 ID>`；值 `none` 表示待认领，不能与 assignee-account 同用。管理人员 context／预览会返回团队成员记录，按精确记录匹配；重名或无法识别时再澄清，不按拼音猜账号。

仅本地、未关联来源及交付事实、未纳管的 BUG 可物理删除。纳管 BUG 走已有取消申请，沿原有 CCB 等规则推进，不直接清除记录。关联来源却尚无可用取消流程时保留原单并提示具体缺项，不自动为存量补审批或改权限。

## 结果和异常

- `dryRun`：只有预览；`applied`：写入完成并回读；`replayed`／`noop`：未重复创建或修改。
- `enqueued`、`recordRetained`：取消申请已提交，继续查原单；不能宣告已取消。
- 权限拒绝、同字段冲突、版本变化：读取当前对象并处理实际差异，不借其他入口或他人凭据绕过。
- 写入结果不明：保留同一 request-id 和原目标，先回读核对；管理人员写入成功但 audit.pending 时报告补录异常，不重复删除或重建单据。

接续原生修复前仍按主 Skill 读取项目当前 schema、Spec 和 Apply 授权，既有有效确认按原规则复用。


## 发现版本与修复版本

先运行 `bug-versions --team-id N`（只读，无需 BUG 编号）查询平台真实发包/发布版本。BUG 使用 foundInVersion（发现版本）和 fixedInVersion（实际修复所在版本），从返回的 version 选择，未知留空；不把目标迭代当作产品版本，也不从 Issue 关闭、标题中的日期或 CI 成功推断版本。create-bug/edit-bug 的 JSON 可填写这两个字段，edit-bug 传 null 可清空。普通成员仍仅维护本人负责的 BUG，改派、删除仍由管理人员控制。

例如 edit-bug 的材料：{"foundInVersion":"2026.11.0","fixedInVersion":"v1.2.4"}。bug-context 和个人事项查询会返回版本。与别人同字段并发修改时停止覆盖，无关字段更新保留。

版本登记不改变 BUG 状态，不是验收或发布证明。真实发布登记在修复版本空着时自动补已验证的 Release 版本；已登记的实际修复版本保留，正式发布另有 source-owned 的 releaseVersion 与证据。复发开启新周期时，旧发现/修复版本留在 executionHistory，当前修复版本清空待重新登记；发现版本需要变更时按本次实际发现情况明确更新。

标题和编号点击打开平台编辑，版本列可以直接选择平台版本。外部 Issue 仅在明确点“查看 Issue”时打开。历史未匹配版本保留展示，其他字段可继续维护；不替换历史值以求通过校验。
