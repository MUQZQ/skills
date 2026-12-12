# PR关联与原生授权：联动边界

用于开发、修复、复发 BUG 或关联异常；普通登记和只读查询不顺带开发。

## 提交PR

接入团队的PR必须关联有效平台US/BUG，原生SDD不增加一个开发前关联阶段；已有受管理工作项的原生和业务授权继续适用。已有原生变更/Issue映射自动复用，无映射不靠占位单绕过。具体prepare-pr/check-pr用法见 [PR关联](pr-work-items.md)。check-change校验工作项当前许可，不等于校验实际PR正文；仓库强制状态检查覆盖手工/API路径，只有模板或Skill提示不能宣称合入已受保护。

## 入口

已有单优先复用。标准新需求走 RR → RAT → IR 串讲／基线 → US。快速小改在团队预授权内可直接 `create-fast-us --team-id N --request-id <稳定值> --file <材料.json>`；普通描述不自动变成 RAT 或未来归档授权。默认预览，明确授权写入时加 `--apply`。

已有待承接 US 草稿时，在材料中指定 existingItemId，保留原编号和原 Issue 映射，不另建单。

快速材料包括 title、design、acceptanceCriteria、workload、priority、sourceChannel、iteration，以及 scope 和 evidence。scope 必须明确 `singlePoint:true`、architectureChange/crossService/migration/publicApiChange/businessBehaviorChange/securityChange 全为 false；未知不能填写 false。evidence 是实际检查范围和依据的非空字符串列表。阈值、来源与授权名单读取团队策略，不能由 Agent 扩权。新功能超边界先走标准；已承接 US 开发中超界在原单走 CCB 并升级，不重建单或重跑既有接纳。

BUG 用既有 `create-bug` 和本人维护命令，不补 RR／IR／US，快速 US 阈值不限制 BUG。改派删除仍按团队管理权限。

## 当前动作校验

`check-change --team-id N --id US/BUG --operation prepare|design|apply|submit-pr|publish|observe|read|archive` 只读返回当前动作的关联和业务许可。正常通过不再找人确认。保存返回的 inputVersion；在当前受控输入版本继续动作时附 `--input-version <实际值>`，发生变化重新读取原生上下文。

prepare/design 允许准备候选材料，不能据此编码或发布。apply 必须同时满足原生 QEDASDD 的当前合同、真实角色权限和有效授权；此命令不授予原生 Apply、归档或发布权限。Spec/Apply 输入变化由原生规则处理，AI 不能凭“意思相同”迁移旧授权。项目既有 CI 可调用同一命令做关联检查；本地检查不承诺阻止任意离线文件编辑。

仅 US／BUG 可关联；编号存在不代表范围对应。检查团队／项目、本人现时权限、状态和承接依据。原单取消、待取消、关闭或权限失效时停止相关新动作，不新建单绕过。观察已发生事实和读历史按权限保留。暂时不可读保留原关联，恢复后原位继续；版本没变不重新问同一确认。

## 复用与复发

同一任务复用原单、Issue、活动变更与有效确认；多候选或范围不清先调查再澄清。已完成单后新增诉求用后继需求／US，保留 `relatedTo` 原单引用；已交付 US 出现缺陷登记 BUG。不能改写旧交付范围。

原 BUG 已完成且真实归档后再次复现，使用 `start-fix-cycle --team-id N --id BUG --reason <复现说明> --request-id <稳定值>`，预览后按本次修复授权加 `--apply`。服务器校验本人现时权限，保留原 BUG 编号、旧变更和发布记录，开启一次新修复周期。重试沿用同一 request-id。源变更仍在活动中时继续原变更，不开第二个周期；新周期按项目路由创建新变更，不重开已归档变更。

## 状态与确认

DevOps 保存接纳、范围、责任和业务决定；QEDASDD／仓库保存原生制品与权限；Gitea 保存 Issue／PR／CI／发布事实；进度由系统计算。Issue 关闭、CI 绿色不生成业务确认。待发布与已发布区分；回滚新增事实，历史发布不删除。

标准 US 保留反串讲与业务验收。新快速 US／启用新版联动的新 BUG 沿原生确认、复核、验收与归档，不叠加第二份业务审批。存量不补审批。确认按对象、范围、受控版本和适用确认人复用；普通缓存刷新、备注或同步时间变化不重新确认。相同版本并发刷新可用原 request-id 重试，来源或结果不明停止建单并对账。
