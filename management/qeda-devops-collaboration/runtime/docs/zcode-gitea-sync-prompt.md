# ZCode 定时任务替换指令

本说明随代码交付，未自动修改正在运行的任务。先部署 migration 010 和 sync_locks 后端契约，再更新脚本及本地入口。

在现有 pipeline-sandbox 工作目录运行 `scripts/run-sync-gitea.cmd`，保留脚本原始退出码和完整输出，不追加 grep、管道或忽略错误。不要重写分发、建单、关闭或验收规则；这些由仓库程序负责。

按返回结果报告每个团队、每个步骤的 success / skipped / needs_attention / failed。skipped 同时报告 reason，不能解释为该步骤成功。任何失败报告失败步骤及退出码；结果不明或 SYNC_BUSY 时停止，不再自行运行单独出站脚本、不重建 Issue。

US／BUG 出站共用仓库级服务端锁。GITEA_WRITE_OUTCOME_UNKNOWN 表示写入可能仍在 Gitea 执行，锁会保留；先停止相关执行者，在 Gitea 按 marker 对账并确认远端请求已结束，再由锁持有账号按 run_id 释放。不得按时间自动抢锁或把未知结果当成“未创建”。

人工恢复入口：`node scripts/devops-collaborate.mjs lock-status --team-id N --url <仓库URL>` 查询；完成上述对账后，由持有账号运行 `release-lock --team-id N --url <仓库URL> --run-id <查询到的run_id> --reconciled --apply`。普通 Skill 自动执行不得调用 release-lock。

Issue 关闭、PR 合并、CI 成功均是执行事实；平台业务验收状态保持独立。禁止自动代写 RAT、反串讲、TMG、CCB 或业务验收确认。
