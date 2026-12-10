# 编号关联与平台规格接续

主线为 DevOps RR → QEDASDD 平台需求与设计 → 各自可验收的 US → 本地原生变更 → Gitea 交付。首次先 check-access；编号是展示引用，团队 ID 与内部工作项 ID 保持真实身份。编号无横线；历史整理后的条目按平台当前编号接续，旧号仅留审计，不作别名。工作项内部 ID 和已有 Issue／变更 ID 保持不变。

## 领取当前设计任务

```text
requirement-context --team-id N --id RR2026120001
sdd-context --team-id N --id RR2026120001
sdd-handoff --team-id N --id RR2026120001 --role <实际就绪角色> --apply
```

读取返回的原生 task；按 workflow.handoffs 和 preparation 选择当前任务，读 instructions、文件、输入版本和个人规则，再写回原路径。PM/BA/SE/UCD/TE 的交付件和依赖由原生 schema 决定。只做设计的请求不扩大为编码。平台设计写入不能修改 DevE 实现、测试结果或发布事实。

PM 材料按当前原生模板形成可供确认的完整候选。confirmable 表示可以展示给提出方进行原 IR 串讲，不是审批或原生复核通过。取得实际确认后由原 confirm 接口记录对应 IR 的当前版本；原生任务的 businessContext.requirement.businessBaselines 和 confirmedRequirementInputs 会提供该回执与准确快照，供 PM 及独立复核核验、复用同一份确认。不能用 RAT 代替未形成文稿的确认，也不能只写“本次聊天已确认”。原生校验、任务和独立复核仍须真实完成。

系统只在业务承接/基线就绪、原生依赖通过后自动跨产品规划和业务分析阶段；开发前仍保留反串讲及适用 Apply 授权。缺门禁返回当前待办，不创建占位审批或新单绕过。

首次需要时会从团队已批准的同一 QEDASDD 服务器取得原生 qeda_task.py 并缓存；已有 QEDASDD_TASK_CLIENT 优先。用现成 Python（可由 Agent 配置 QEDASDD_PYTHON），凭据仍交给原生客户端保存，不进入对话。

## 接续有效 US

开启 independentUsDeliveryEnabled 的新 US 按 US＋仓库独立接续原生项目，共用平台确认输入；用 sdd-context 读取 requirementSource.snapshot 与 planning.native 的当前角色材料。原生路由已形成真实 change 后，可运行 `sdd-import-spec --team-id N --id US编号 --project-root 实际项目 --change 实际变更` 预览，再按本次授权加 --apply。固定程序核对仓库、路径和逐文件 SHA，将已确认基线与设计候选分别写入该 change 的 inputs/qedasdd/不可变版本目录，不改原生模板、Spec 或授权。按原Git流程把输入与原生Spec一起提交，随实际Gitea提交和CI回读；写本地文件不等于已经落库。

US 已绑定平台角色变更时，继续 sdd-context / sdd-handoff，不创建第二份变更或 Spec；DevE 任务在当前 Apply 门禁通过后领取。当前 Spec 与设计文件版本一并参与授权检查。已有 kind: project 则使用实际业务项目已有 QEDASDD 路由，回传原生观测。

## 复用已有平台变更

```text
requirement-register --team-id N --id RR2026120001 --change-id <实际变更ID> --change-revision <刚读取的版本>
```

预览后按本次已授权意图加 --apply。范围、原生界面条件、已有绑定或版本冲突时停止核对，不按标题猜测，不重绑到另一个变更。移除业务关联记录不会顺带删除原生变更；原生删除仍使用其自己的明确操作。

旧平台需求稿继续旧 hosting；不自动迁移已有快照、改号或补审批。修改业务基线仍采用当前候选快照走原 CCB。入队、上传、校验和复核均不得被表述为业务验收或发布。
