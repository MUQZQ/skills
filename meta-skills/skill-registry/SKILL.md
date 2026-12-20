---
name: skill-registry
description: 维护 Skill 体系的注册表与派生物。当新增、移动、改名或下线本仓 Skill，新增或调整领域，做本仓提交前检查，校验根注册表与 README、架构图是否一致，或 Skill 内容写完需要登记入库时使用。只管体系结构，不写 Skill 内容，不同步客户端。
---

# Skill 登记器

## 概述

根注册表 `skill-domain-mapping.yaml` 保存领域边界、意图和入口。`skills_source` 从仓库根目录指向 `<领域>/skills.json`，该文件以规范叶子名为键，值只含 `aliases`。域意图映射决定路由，描述取自 frontmatter，路径按目录名推导。Python 消费方调用 `scripts/registry_view.py` 的 `load_registry(path)` 读取展开后的 `domains[领域]["skills"]`。检索索引由 [skill-indexer](../skill-indexer/SKILL.md) 维护。

| 相邻 Skill | 分工 |
|-----------|------|
| [`skill-creator`](../skill-creator/SKILL.md) | 写 Skill 正文、eval 和描述；写完后交到这里登记 |
| 本 Skill | 登记、移动、改名、下线 Skill，新增领域，提交前检查 |
| [`skill-indexer`](../skill-indexer/SKILL.md) | 维护检索索引；注册器在写入生成区时调用其同步入口 |
| [`agents-sync`](../agents-sync/SKILL.md) | 把权威源同步到各客户端；登记完成后交给它 |

## 铁律

| 规则 | 内容 | 违反后果 |
|------|------|------|
| R0 | **派生物不手改** — README 的领域表与计数句只由 `scripts/registry_view.py --write` 改写 | 手改的内容下次生成时被覆盖；手改的数字与注册表对不上，校验失败 |
| R1 | **改完即校验** — 改动注册表、域映射或架构图后运行 `--check`，提交前运行 `--check --with-tests` | 不一致留到别人的提交才暴露，被归因到无关改动 |
| R2 | **不越界** — 不改 Skill 正文，不同步客户端；`AGENTS.md` 只在通用约束本身变化时才改，不随 Skill 增减而改 | 同一流程在三处各存一份，之后必然漂移 |

## 前置条件

- 开始前按仓库 [README 的维护流程](../../README.md#维护流程) 核对检出分支。
- 待登记的 Skill 已写完，`SKILL.md` 以 `---` 开头，frontmatter 含 `name` 与 `description`。
- 本机有 Python 3.12 或更高：两个契约测试用到了 `os.path.isjunction`。`--with-tests` 另需 `node` 运行其中两个套件。

## 场景路由

| 请求 | 去向 |
|------|------|
| 新增一个 Skill | [新增 Skill](#新增-skill) |
| Skill 换目录、换领域或改名 | [移动或改名](#移动或改名) |
| 删除一个 Skill | [下线](#下线) |
| 新增一个领域 | [新增领域](#新增领域) |
| 提交前检查，或怀疑注册表与文档不一致 | [校验](#校验) |

## 登记环节

每个工作流改的是同一条链。下表说明各环节何时需要动，工作流里只写它们之间的差别。

| 环节 | 位置 | 何时改 |
|------|------|------|
| 根注册表 | `skill-domain-mapping.yaml` 的 `domains.<领域>` | 领域、边界、意图或入口变化时 |
| 叶子清单 | `<领域>/skills.json` | 叶子或别名变化时 |
| 域意图映射 | 注册表里该领域的 `routing_source` | 域内意图路由变化时，按该域格式引用规范名称或执行链，路径由命名约定推导 |
| 领域入口 | `<领域>/SKILL.md` | 路由写在入口文档里的领域，或领域的职责描述变化时 |
| README | `README.md` 的两个生成区 | 总是，由 `--write` 写入 |
| 架构图 | `skill-domain-architecture.drawio` 与两张 PNG | 计数或卡片变化时，手工改 |
| 契约测试 | `tests/` | 测试写死了这次变化涉及的名字时 |

域意图映射在仓内有三种写法，照该领域现有的写法加：

- JSON 域映射（`literary-creation`、`meta-skills`、`independent-tools`、`orchestration`、`management`）：在 `routes` 下加一项，只写 `intent` 与 `skill_name`。
- 自有 YAML 映射：`method-router` 的每个叶子都必须在 `method-mapping.yaml` 的 `skill_registry.available` 声明并带 `category`，是否挂进路由链按需；`design` 通过 `primary_skill` 等字段引用叶子。
- 入口内路由（`code-review`、`coding-standards`、`feature-replication-methodology`）：叶子直接写在 `<领域>/SKILL.md` 的路由表或子技能清单里。

## 工作流

### 新增 Skill

1. 确认 Skill 已放在职责匹配的领域下，路径为 `<领域>/<skill>/SKILL.md`。
2. 在 `<领域>/skills.json` 加入 `"<skill>": {"aliases": ["短词一", "短词二"]}`。从描述中提取 2–3 个中文短词，目录名与 frontmatter 的 `name` 一致。
3. 域内需要按意图区分它时，按上一节的写法更新域意图映射。
4. 运行 `python meta-skills/skill-registry/scripts/registry_view.py --write` 更新 README，并自动调用 skill-indexer 增量同步向量和便携库。同步失败时先按提示补齐配置，再重新运行此命令。
5. 更新架构图：「领域到 Skill」页在该领域容器里加一个叶子方框，容器标题的计数加一；「领域总览」页该领域卡片的子 Skill 数加一，注册表卡片的总数加一。容器放不下时调高度，并给下方的容器让位。按 README「架构图」一节的命令重新导出两张 PNG。
6. 按仓库的[提交前检查](../../README.md#提交前检查)完成[校验](#校验)，由 [`agents-sync`](../agents-sync/SKILL.md) 核对客户端。按 `orchestration/code-review-before-commit` 选择审查模式，通过检查后按仓库维护流程提交。

### 移动或改名

1. 用 `git mv` 移动目录；frontmatter 的 `name` 改成与新目录名一致。
2. 从原领域的 `skills.json` 删除旧条目，在目标领域清单加入新条目。
3. 域意图映射：来源领域与目标领域的映射都要看；规范名称变了时，在全仓搜索旧名称，改掉所有引用。
4. 架构图：把叶子方框从旧容器挪到新容器；来源与目标领域的容器计数、总览页卡片计数都要改，总数不变。
5. 其余步骤同「新增 Skill」的第 4 步起。

### 下线

1. 全仓搜索规范名称和相对路径，确认没有其它文档还引用它。
2. 删除目录、领域 `skills.json` 条目和域意图映射里的对应项。
3. 更新架构图的叶子方框和计数。保留空领域时，清单写 `{}`。撤销整个领域时同步删除领域登记和图中对应节点。
4. 运行「新增 Skill」第 4 步的命令；索引器会移除下线条目并更新关联，再完成校验和客户端核对。其余步骤同「新增 Skill」。

### 新增领域

1. 建 `<领域>/SKILL.md` 和 `<领域>/skills.json`。在根表 `domains` 下登记 `display_name`、`responsibility`、`boundary`、`intents`、`entry_path`、`routing_source`，并设置 `skills_source` 为 `<领域>/skills.json`。
2. 按上一节的写法建域意图映射。
3. 在 `tests/test_additional_skill_domains.py` 登记这个领域：JSON 域映射写进 `MAPPING_FILES`，其它写法加进 `test_agents_references_single_repository_mapping` 里逐个列出的领域集合。该测试逐个比对领域，漏了会直接失败。
4. 架构图：总览页加一张卡片并连到注册表，Skill 页加一个容器；总览页注册表卡片里的域数、Skill 页标题里的领域数各加一。
5. 其余步骤同「新增 Skill」的第 4 步起。`AGENTS.md` 不用改，它只引用注册表，不列领域。

## 校验

提交前运行一条命令：

```powershell
python meta-skills/skill-registry/scripts/registry_view.py --check --with-tests
```

输出被管道、重定向或代理捕获时固定为 UTF-8，直接输出到终端时不改动编码。Windows PowerShell 按控制台代码页解码外部程序的输出，要在其中捕获时先执行 `[Console]::OutputEncoding = [Text.Encoding]::UTF8`。

| 检查项 | 由什么保证 |
|------|------|
| 注册表可解析 | `--check` 先解析注册表并检查结构，语法或结构有误时直接报错退出 |
| 条目与磁盘一致 | `--with-tests` 里的 `tests.test_skill_repository_layout` 与 `tests.test_additional_skill_domains`：登记路径指向的文件存在且带 `name`，`skill_name` 等于 frontmatter 的 `name`，域映射的叶子集合与注册表一致，发布目录里没有未登记的 `SKILL.md` |
| README 与架构图计数 | `--check` 重新生成后比对 README 的两个生成区，并核对架构图里的领域数、Skill 总数、各领域的子 Skill 数，以及「领域到 Skill」页每个容器里实际画出的叶子方框数 |
| 文件末尾换行 | `--check` 检查根表、叶子清单和域映射 |
| 上下文体积预算 | `--check` 的 `budget_drift` 按 `BUDGET` 检查根表、域路由层与叶子正文。超限走 `LEAF_BUDGET_EXEMPT` 棘轮豁免 |
| 测试套件 | `--with-tests` 逐条运行 `scripts/registry_view.py` 里 `TEST_COMMANDS` 列出的全部套件，任一失败、无法启动或超过 10 分钟未结束都以非零状态退出 |

两项不由这条命令保证，别当成已经检查过：

- **行尾风格**：编辑前看原文是 LF 还是 CRLF，写回时保持。
- **客户端是否指向权威源、链接是否完整**：交给 [`agents-sync`](../agents-sync/SKILL.md)，它的检查会验证链接身份。

`--check` 报告过期时：README 的问题用 `--write` 重新生成；架构图不自动生成，按提示里两侧的数字找到对应的卡片、容器标题或总数，手工改源文件并重新导出。

另外三点容易误判：

- 在并行工作树里，两个消费者检查会被跳过，测试输出里标为 skipped。客户端的领域 Junction 指向主检出，工作树里的注册表与客户端那份必然不同，这不是故障；这两项到主检出里运行才有结论。
- `--check` 通过只说明派生物与注册表一致。新 Skill 的内容能否胜任，由 `skill-creator` 的评估回答。
- 新增测试目录或 `*.test.mjs` 文件后，把它加进 `TEST_COMMANDS`。守卫测试 `test_pre_commit_gate_runs_every_tracked_test_file` 会列出受跟踪却没被任何一条命令覆盖的测试，漏了会直接失败。它只认 `test_*.py` 与 `*.test.mjs` 两种命名，清单取自 `git ls-files`，不在 git 检出里或本机没有 git 时跳过。

## 错误处理

| 现象 | 原因 | 处理 |
|------|------|------|
| `无法完成校验：无法解析根注册表` | 注册表的 JSON 语法有误 | 修好语法再校验；不要带着错误继续后续步骤 |
| 领域结构或清单解析报错 | 字段缺失、路径越界或叶子条目有误 | 检查 `skills_source`、本域清单和别名数组 |
| `无法完成校验：架构图不是合法的 XML` | `skill-domain-architecture.drawio` 被改坏 | 从版本库恢复，或用 draw.io 重新保存 |
| `无法写入 README：README 缺少生成区 … 的起止标记` | 生成区的标记行被手工删改 | 从版本库恢复 `README.md` 的标记行，再运行 `--write` |
| `drawio 的…不一致`（计数、叶子方框数，或重复出现的卡片） | 架构图里的数字、方框没跟上，或同一领域画了两张数字不同的卡片 | 按提示里两侧的数字定位并修改，重新导出 PNG |
| 测试报「发布目录泄露评估快照或未注册入口」 | 领域目录下有不属于已登记 Skill 的 `SKILL.md` | 登记它，或把它移出发布目录；评估产物放仓库根的 `.skill-evals/` |
| `test_domain_parents_own_their_children_and_mapping` 失败 | 新领域的映射文件没在 `MAPPING_FILES` 登记，或映射的 `routes` 与注册表的叶子不吻合 | 对照注册表补齐映射与登记项 |
| `test_pre_commit_gate_runs_every_tracked_test_file` 失败 | 有受跟踪的测试目录或测试文件不在 `TEST_COMMANDS` 里 | 按失败信息补进 `TEST_COMMANDS` |
| `无法运行测试套件：无法启动 …` | 本机缺少 `node` 等解释器 | 装上后重跑；装不上就如实记下哪些套件没跑，不把没跑当作通过 |
