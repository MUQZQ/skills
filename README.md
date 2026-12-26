# ccs 技能仓库

ccs 是可供多个 Agent 客户端共享的 Skill 权威仓库。Agent 从通用约束出发，经根注册表定位
领域入口，再由领域入口选择具体能力。

| 入口 | 职责 |
|---|---|
| [AGENTS.md](AGENTS.md) | 通用约束，包括任务协调、方法论使用、验收和 Git 安全 |
| [skill-domain-mapping.yaml](skill-domain-mapping.yaml) | 登记领域、入口和指向叶子清单的 `skills_source` |
| `<domain>/skills.json` | 登记该领域的规范 Skill 名称与别名 |
| `<domain>/SKILL.md` 与领域映射 | 解释领域边界，将意图映射到规范 Skill 名称 |
| `<domain>/<skill>/SKILL.md` | 定义具体能力的输入、步骤、产物和完成条件 |

## 路由结构

<!-- BEGIN GENERATED registry_view:domains：由 meta-skills/skill-registry/scripts/registry_view.py 生成，请勿手工编辑 -->
| 领域 | 目录 | 职责 |
|------|------|------|
| 代码审查 | `code-review/` | 按文件和风险类型路由审查规则并汇总结论 |
| 编码规范与重构 | `coding-standards/` | 通用编码约束与安全重构流程路由 |
| 设计与视觉 | `design/` | UI/UX、前端界面、高保真源稿、图示、动效视频、可视化和办公文档设计路由 |
| 功能复刻方法论 | `feature-replication-methodology/` | 跨仓库功能复刻的系统化流程：装配链先通、声明面四处一致、证据驱动验证 |
| 独立工具 | `independent-tools/` | 边界清晰的专业工具能力路由（媒体转换、Git 分支、浏览器测试、U 盘同步、环境管理、QEDAI 报销登记与本地台账、功能级 Token 消耗分析、Magpie 模型路由、QEDAgent 发布测试报告与实例管理）、ZCode 套餐切换 |
| 文学创作 | `literary-creation/` | 小说、网文、短篇故事与微短剧的选题、创作和制作流程路由 |
| 元技能 | `meta-skills/` | Skill 创建、登记、评估、索引维护与多客户端同步路由 |
| 方法论 | `method-router/` | 方法论选择、跨阶段保持与证据反馈后的重选，指导任务判断、规划、检查和改进 |
| 编排 | `orchestration/` | 软件实施、开发验证与 Git 交付阶段的编排路由 |
| 管理 | `management/` | 路由 QEDASDD 原生作业、QEDA Req 协作、成员任务管道、任务清单、排期呈现、个人数字资料整理和本机存储空间管理 |

<!-- END GENERATED registry_view:domains -->

<!-- BEGIN GENERATED registry_view:counts：由 meta-skills/skill-registry/scripts/registry_view.py 生成，请勿手工编辑 -->
当前根注册表包含 10 个领域、107 个注册 Skill；其中 `method-router` 注册 53 个方法论 Skill，按 10 个功能块组织。

<!-- END GENERATED registry_view:counts -->

客户端从根注册表读取领域的 `entry_path` 和 `routing_source`。有些领域直接在入口中路由，
其余领域按映射解析规范名称或执行链。例如元技能使用 `skill_name`，设计领域使用
`primary_skill`，方法论领域用 `chain` 表示执行顺序。仓库内叶子按 `<domain>/<skill_name>/SKILL.md` 定位。
外部 Skill 通过 `resolution: platform_skill_registry` 交给客户端解析。

文学选题和微短剧制作的路由示例见 [文学创作领域入口](literary-creation/SKILL.md)。

### 可选的 Skill 候选检索

在 ccs 根目录用 Python 3.12 或更高版本运行。输出中的 `stages` 列出实际成功的步骤，
`candidates` 给出至多 5 个候选。按候选所属领域继续走正式路由。

```powershell
python meta-skills/skill-registry/scripts/search_skills.py "整理浏览器收藏夹"
python meta-skills/skill-registry/scripts/search_skills.py "整理浏览器收藏夹" --offline
```

精确名称在本地解析。日常查询只读索引，缺库时按名称、别名、域意图和 Skill 描述匹配，
将至多 16 个候选交给可用的模型排序。无匹配时可直接查领域映射。

### 建库与跨机器使用

注册、下线或改名时，注册器的 `--write` 自动调用 [skill-indexer](meta-skills/skill-indexer/SKILL.md) 增量同步工作库和便携库。需要补算而模型不可用时保留原便携库并报告待补项；修复配置后重新运行 `--write`。手动维护索引仍可使用下方命令。
首次运行会把所有已注册的检索元数据交给配置的网关，后续只补齐变化或缺失的向量。
工作库 `~/.cc-switch/cache/skills.db` 由同一用户的各客户端共享，保存在仓库外。
便携库 `indexes/skills.db` 随 Git 分发。离线或缺少向量模型配置时优先读便携库，配置齐全时优先读工作库。
首选库缺失或读取失败时尝试另一个库，两者都不可用时按注册信息匹配。指定 `--db` 时只尝试指定库。

```powershell
$indexer = 'meta-skills/skill-indexer/scripts/skill_index.py'
python $indexer update
python $indexer check
python $indexer export skills-portable.db
```

普通用户拉取仓库即可离线查询，无需复制网关凭据。仅需本地全文索引时用 `update --offline`，
再用 `--db` 指向工作库。便携库更新和冲突处理见 [skill-indexer](meta-skills/skill-indexer/SKILL.md)。

```powershell
python meta-skills/skill-registry/scripts/search_skills.py "同步skills" --offline
```

| 环境变量 | 用途 |
|---|---|
| `CCS_BASE_URL` | HTTPS 模型网关的版本根地址 |
| `CCS_API_KEY` | 网关凭据，仅在本机设置 |
| `CCS_EMBEDDING_MODEL` | 通过 `/embeddings` 构建向量和编码新查询 |
| `CCS_RERANKER_MODEL` | 通过 `/rerank` 对已有候选重排 |

全文检索（`fts`）使用 SQLite FTS5。词面命中可扩展到预计算近邻（`related`）。
有兼容向量时，在线查询只编码查询短语，合并全库向量召回与文本结果，再按配置重排。
没有兼容向量时，在线查询可将查询和候选元数据一起编码。已尝试编码查询但失败时不会再发送候选进行向量化。
离线无法为新问题生成向量，没有词面命中时也无法沿关联扩展。
模型请求可能包含查询短语和候选元数据。敏感查询使用 `--offline`。
缺少配置时跳过对应阶段，接口失败时告警并保留可用结果。

### 方法论路由契约

方法论领域使用 `route_context` 描述任务，按 `highest_priority_then_specificity` 匹配。
分类、优先级和未命中时的处理以 [方法论领域入口](method-router/SKILL.md) 和
[权威映射](method-router/references/method-mapping.yaml) 为准。

- Discovery Sprint 用于几乎没有上下文的探索任务，交付探索简报和首个可验证实验。
- 芒格决策检查的 `sub_type=munger_full` 组合 8 个独立叶子 Skill，不是第九个综合 Skill。

## 维护流程

新增、移动、下线 Skill 与新增领域由 `meta-skills/skill-registry` 负责，步骤见其
[SKILL.md](meta-skills/skill-registry/SKILL.md)。上方领域表与计数句是从根注册表生成的，用
`python meta-skills/skill-registry/scripts/registry_view.py --write` 更新，不手工编辑。

本仓库仅维护 `main`。检查通过后直接提交到 `main`，不另开分支或 PR。具体步骤见[提交前检查](#提交前检查)。

## 跨客户端同步

[agents-sync](meta-skills/agents-sync/SKILL.md) 维护三类入口。全局指令文件和根注册表优先用文件链接，
注册表映射到客户端的 skills 根目录。一级领域使用目录 Junction，具体 Skill 通过父域目录树发现。
客户端路径、修复和冲突处理以该 Skill 为准。

### Windows 一键部署 CodexHost 协作组

先在目标机安装 CPython 3.12+、CodexHost 及需要的客户端，启动 Host。把本仓库克隆或快进到
`~/.cc-switch/skills`，双击 `meta-skills/agents-sync/setup-codexhost.cmd`（保留既有角色），或在仓库根目录执行下面一行严格检查冲突。CLI 不在 PATH 或默认安装目录时，先将
`$env:CODEXHOST_CLI_PATH` 设为可信的 `codexhost.exe` 完整路径。

```powershell
python meta-skills/agents-sync/scripts/setup_codexhost.py --apply --inspect
```

- 省略 `--apply` 只预览。脚本按注册表为 Codex、Claude Code、Pi、ZCode 创建指令、注册表入口和领域 Junction，缺少的客户端目录也会建立。文件符号链接受限时尝试硬链接，跨卷时使用静态副本。静态副本或源文件被替换的硬链接需重新核对。
- 在 `CODEXHOST_DATA_DIR`（默认 `~/.codexhost`）的 `roles` 下安装总控、实现、审查、研究、CCS 治理、白手套的通用模板。模板引用 CCS 协作规范，各角色默认模型和推理档位见脚本 `ROLES`，已有角色可保留旧设置。无需导出本机会话、凭据、权限或项目记忆。
- 同名不同内容默认在写入前停止。加 `--keep-roles` 可保留已有角色及其自定义指令，仅补缺失角色。其他冲突需先核对并自行备份移开。中途失败可重跑。回退时只移除本次输出的新增文件和链接，保留链接目标。
- `--inspect` 在预览或安装后检查 Host 模型与推理档位。退出码 2 表示参数错误或清单未匹配，后者请在 Host 调整对应角色后用 `--keep-roles --inspect` 复查。脚本不自动换模型。文件校验和清单匹配均不能证明模型实际调用成功。
- 在 Host 界面新建或打开群，选择上述六个角色，指定总控为群主，先派一次只读任务验证回执。当前 CLI 不支持建群和添加成员。脚本不会替换席位或覆盖群记忆。

## 提交前检查

本仓库是权威 Skill 源。提交前运行
`python meta-skills/skill-registry/scripts/registry_view.py --check --with-tests`，
再用 `meta-skills/agents-sync` 确认客户端指向权威源。各检查项由哪条命令保证，见
[skill-registry 的校验一节](meta-skills/skill-registry/SKILL.md#校验)。

PPT 预览测试需要 Flask 3（`python -m pip install "flask>=3"`）。动效测试需要 Node.js 20+、npm、sh（Windows 可用 Git Bash）、ffmpeg 和 ffprobe。首次运行前执行 `sh design/motion-showreel/scripts/setup.sh`，按锁文件在用户缓存安装 Playwright 和 Tone.js，复用 `CHROME_PATH` 指定的浏览器或下载 Chromium。不要在发布目录安装 `node_modules`。

## 方法论驱动的运行架构

主 Agent 根据任务目标选择方法和阶段能力，用实际产物与证据验收。方法触发、选择和恢复规则见
[AGENTS.md 的运行约定](AGENTS.md#方法论驱动的整体运行)。

```mermaid
flowchart TB
    U[用户目标与约束] --> A[主 Agent：协调与整体验收]
    A <--> M[方法论核心：判断、规划、检查、改进]
    A --> R[根注册表与领域路由]
    R --> S[当前阶段的专业 Skill]
    S --> T[工具执行与实际产物]
    T -->|证据返回| M
    C[现有任务记录：阶段、输入、产物、证据、卡点] <--> A
    A -->|所有验收条件满足| O[交付]
```

## 体系评估

体系级验收覆盖自然任务的路由、跨阶段执行、证据回传、需求变化、依赖阻断与恢复，以及简单任务的适度执行。可复用用例见 `meta-skills/skill-creator/evals/system-evals.json`；预置 Skill/精确命令的指导性测试与自然路由测试分开报告。

临时评估放在仓库根 `.skill-evals/<skill-name>-workspace/`，排除在客户端发布目录和 Git 提交之外。
长期用例放入对应 Skill 的 `evals/`，其中只保留测试所需材料，避免被客户端识别为 Skill。

## 架构图

可编辑源文件为 [skill-domain-architecture.drawio](skill-domain-architecture.drawio)。

![领域总览](skill-domain-architecture.png)

![领域到具体 Skill](skill-domain-architecture-skills.png)

在仓库根目录运行以下 PowerShell 命令。将变量中的示例路径替换为本机 draw.io 可执行文件的完整路径，保留引号。

```powershell
$drawioExe = 'C:\Program Files\draw.io\draw.io.exe'
& $drawioExe -x -f png --width 2000 --page-index 1 -o skill-domain-architecture.png skill-domain-architecture.drawio
& $drawioExe -x -f png --width 2000 --page-index 2 -o skill-domain-architecture-skills.png skill-domain-architecture.drawio
```
