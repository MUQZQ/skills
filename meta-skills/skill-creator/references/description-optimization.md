# 描述优化

所有脚本和资源路径以 `skill-creator/` 为基准。在线评估前核实用户授权和预算。

SKILL.md frontmatter 中的 description 字段是决定 Claude 是否调用 skill 的主要机制。创建或改进 skill 后，提供优化描述以提高触发准确率。

## 第 1 步：生成触发 eval 查询

创建 20 个 eval 查询——应触发和不应触发的混合。保存为 JSON：

```json
[
  {"query": "用户的 prompt", "should_trigger": true},
  {"query": "另一个 prompt", "should_trigger": false}
]
```

查询必须真实，是 Claude Code 或 Claude.ai 用户真正会输入的内容。不是抽象的请求，而是具体、有细节的请求。例如，文件路径、关于用户工作或情况的个人信息、列名和值、公司名、URL。一些背景故事。有些可能是小写或包含缩写、错别字或口语。使用不同长度的混合，专注于边缘情况而非让它们清晰明确（用户会有机会签收的）。

不好的示例：`"Format this data"`、`"Extract text from PDF"`、`"Create a chart"`

好的示例：`"ok so my boss just sent me this xlsx file (its in my downloads, called something like 'Q4 sales final FINAL v2.xlsx') and she wants me to add a column that shows the profit margin as a percentage. The revenue is in column C and costs are in column D i think"`

对于**应触发**查询（8-10 个），要考虑覆盖度。相同意图的不同措辞——一些正式，一些随意。包含用户不明确命名 skill 或文件类型但明显需要它的场景。加入一些不常见的用例，以及该 skill 与另一个竞争但应该胜出的情况。

对于**不应触发**查询（8-10 个），最有价值的是那些"差一点就触发"的——与 skill 共享关键词或概念但实际需要别的东西的查询。考虑相邻领域、模糊措辞（naive 关键词匹配会触发但不该触发）、以及查询触及 skill 做的事但在另一个工具更合适的上下文中的情况。

关键要避免的是：不要让不应触发的查询明显不相关。对 PDF skill 用"Write a fibonacci function"做负面测试太容易了——它什么都测试不了。负面用例应该真正 tricky。

## 第 2 步：与用户审查

使用 HTML 模板向用户展示 eval 集合：

1. 从 `assets/eval_review.html` 读取模板
2. 替换占位符：
   - `__EVAL_DATA_PLACEHOLDER__` → eval 项的 JSON 数组（不要加引号——它是 JS 变量赋值）
   - `__SKILL_NAME_PLACEHOLDER__` → skill 的名称
   - `__SKILL_DESCRIPTION_PLACEHOLDER__` → skill 的当前描述
3. 写入临时文件（例如 `/tmp/eval_review_<skill-name>.html`）并打开：`open /tmp/eval_review_<skill-name>.html`
4. 用户可以编辑查询、切换 should-trigger、添加/删除条目，然后点击"Export Eval Set"
5. 文件下载到 `~/Downloads/eval_set.json`——检查 Downloads 文件夹中的最新版本，以防有多个（例如 `eval_set (1).json`）

这一步很重要——糟糕的 eval 查询会导致糟糕的描述。

## 第 3 步：运行优化循环

告诉用户："这需要一些时间——我会在后台运行优化循环并定期检查。"

将 eval 集合保存到工作区，然后在后台运行：

```bash
python -m scripts.run_loop \
  --eval-set <path-to-trigger-eval.json> \
  --skill-path <path-to-skill> \
  --model <model-id-powering-this-session> \
  --max-iterations 5 \
  --verbose
```

使用系统 prompt 中的模型 ID（当前会话所用的模型），这样触发测试与用户实际体验匹配。

运行期间，定期读取输出来向用户更新当前迭代和分数情况。

这会自动处理完整的优化循环。它将 eval 集合分割为 60% 训练集和 40% 留出测试集，评估当前描述（每个查询运行 3 次以获得可靠的触发率），然后调用 Claude 根据失败情况提出改进。它在训练集和测试集上重新评估每个新描述，最多迭代 5 次。完成后，在浏览器中打开 HTML 报告显示每轮迭代的结果，并返回包含 `best_description` 的 JSON——通过测试集分数而非训练集分数选择，避免过拟合。

## Skill 触发机制原理

理解触发机制有助于设计更好的 eval 查询。Skill 以其 name + description 出现在 Claude 的 `available_skills` 列表中，Claude 根据 description 决定是否查阅 skill。重要的是，Claude 只对自己无法轻松处理的任务查阅 skill——像"read this PDF"这样的简单一步式查询即使 description 完美匹配也可能不触发 skill，因为 Claude 可以直接用基础工具处理。复杂的、多步骤的或专业的查询在 description 匹配时可靠地触发 skill。

这意味着你的 eval 查询应该足够复杂，Claude 实际上能从查阅 skill 中受益。像"read file X"这样的简单查询是糟糕的测试用例——无论描述质量如何，它们都不会触发 skill。

## 第 4 步：应用结果

从 JSON 输出中获取 `best_description` 并更新 skill 的 SKILL.md frontmatter。CCS 只在 frontmatter 维护描述。更新后按 [登记器](../../skill-registry/SKILL.md) 的流程同步检索索引并校验。向用户展示前后对比并报告分数。
