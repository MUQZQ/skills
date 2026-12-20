---
name: skill-indexer
description: 维护 CCS 检索索引。用户要求更新向量库、增量向量化、补齐失败向量、重建或检查索引、导出离线索引时使用。日常查询和同步客户端分别由检索入口和同步工具负责。
---

# Skill 索引维护

从权威 ccs 根目录运行，使用 Python 3.12+ 和带 FTS5 的 SQLite。索引是本机可重建的派生数据。
注册信息由 skill-registry（`meta-skills/skill-registry/SKILL.md`）维护。只读取已登记条目。

## 操作

在 PowerShell 中设置 `$indexer = 'meta-skills/skill-indexer/scripts/skill_index.py'`。

| 需求 | 命令 |
|---|---|
| 查看覆盖率和待处理项 | `python $indexer status` |
| 注册、下线后同步工作库与便携库 | `python $indexer sync`（注册器的 `--write` 自动调用） |
| 首次建立、更新、增量向量化、失败续跑 | `python $indexer update` |
| 无模型更新本地文本 | `python $indexer update --offline` |
| 检查索引 | `python $indexer check` |
| 明确要求全量重算 | `python $indexer rebuild` |
| 导出到新文件 | `python $indexer export skills-portable.db` |

1. 核对目标库。默认共享 `~/.cc-switch/cache/skills.db`，其他库用 `--db 路径`。单纯查看或导出不触发构建。
2. 需要向量时确认进程已配置 `CCS_BASE_URL`、`CCS_API_KEY`、`CCS_EMBEDDING_MODEL`。
   仅通过授权网关发送检索元数据，包括名称、别名、意图和描述。敏感资料用离线模式。维护不依赖重排服务。
3. 普通维护执行 update。以检索文本和模型标识判断复用，处理新增、变更、删除和待补项。
4. 完成后检查覆盖率和完整性。报告库路径、现有条目数、向量数、剩余待补数及错误。仍有待补时说明文本可用范围，恢复配置后再次 update。
5. 注册或下线后，注册器自动调用 `sync`：首次使用从便携库恢复工作库，复用未变向量，移除下线项，校验后原子替换 `indexes/skills.db`。同步任务使用本地锁，发布前重新核对注册信息与便携库。Windows 进程未设置任何模型变量时，`sync` 尝试读取当前用户环境中的完整配置组。需要补算而缺配置、编码失败或同步期间源变更时保留原便携库并报错；修复后重新运行注册器 `--write`。模型变更需明确执行重建。手动发布时也须先确认待补为零。
   二进制冲突时按合并后的注册表重新生成。不要直接对仓库便携库执行 update 或 rebuild。
6. 拉取仓库后运行
   `python meta-skills/skill-registry/scripts/search_skills.py "整理浏览器收藏夹" --offline`。
   检查实际阶段和候选。离线可沿已命中的条目展开预计算关联，不能编码全新的查询。

## 约束和恢复

| 规则 | 内容 | 违反后果 |
|---|---|---|
| R0 | 查询不写库，维护时只运行一个更新任务 | 重复消耗额度或写入冲突 |
| R1 | 仅允许已校验的便携库 `indexes/skills.db` 入 Git，排除凭据、工作库与临时文件 | 泄露本地信息 |
| R2 | 保留可用库，损坏时在新路径重建并验证后切换 | 覆盖最后一份可用索引 |

不要把“命令成功”当作“全量向量已就绪”。例如离线新增的条目需要在有模型的环境补算。
已有向量时用离线 update 保留未变的向量。全量重建和模型切换需要可用服务，替换失败会回滚。
模型服务异常先检查进程变量及服务可用性，日志不得输出密钥。索引与仓库不匹配时以当前注册表为准。
