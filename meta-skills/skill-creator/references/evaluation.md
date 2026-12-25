# 评估和改进 Skill

所有脚本和资源路径以 `skill-creator/` 为基准。执行前核对宿主和授权。

## 测试用例

写完 skill 初稿后，提出 2-3 个真实的测试 prompt——真正用户会说出来的那种。与用户分享："这是我想尝试的几个测试用例。这些看起来对吗，还是想增加更多？"然后运行它们。

将测试用例保存到 `evals/evals.json`。此时不要写断言——只写 prompt。你将在下一步运行过程中起草断言。

```json
{
  "skill_name": "example-skill",
  "evals": [
    {
      "id": 1,
      "prompt": "用户的任务 prompt",
      "expected_output": "期望结果的描述",
      "files": []
    }
  ]
}
```

用例集的字段见[数据结构说明](schemas.md)。第 2 步再为每个用例填写 `evals[].expectations`。

## 运行和评估测试用例

本节是一个连续序列——不要中途停下。不要使用 `/skill-test` 或其他任何测试 skill。

将结果放在客户端不会发现的评估目录中；ccs 使用仓库根 `.skill-evals/<skill-name>-workspace/`，不放在发布的父域 Junction 内。其他宿主先核实发现边界，不能假设 `.gitignore` 会阻止 Skill 发现。在工作区内，按迭代组织结果（`iteration-1/`、`iteration-2/` 等），在其中每个测试用例对应一个目录（`eval-0/`、`eval-1/` 等）。不要一次性创建所有这些——随用随建。

### 第 1 步：在同一轮中启动所有运行（带 skill 的 AND 基线）

对于每个测试用例，在同一轮中启动两个子 Agent——一个带有 skill，一个不带。这很重要：不要先启动带 skill 的运行，然后再回来做基线。一次性全部启动，这样所有运行大致同时完成。

**带 skill 的运行：**

```
执行此任务：
- Skill 路径：<path-to-skill>
- 任务：<eval prompt>
- 输入文件：<eval files，如果没有则为 "none">
- 保存输出到：<workspace>/iteration-<N>/eval-<ID>/with_skill/outputs/
- 需要保存的输出：<用户关注的内容——例如，"the .docx file"、"the final CSV">
```

**基线运行**（相同 prompt，但基线取决于上下文）：
- **创建新 skill**：不带任何 skill。相同 prompt，不指定 skill 路径，保存到 `without_skill/outputs/`。
- **改进现有 skill**：使用旧版本。编辑前，先快照 skill（`cp -r <skill-path> <workspace>/skill-snapshot/`），然后将基线子 Agent 指向快照。保存到 `old_skill/outputs/`。

为每个测试用例写一个 `eval_metadata.json`（断言可以先为空）。给每个 eval 一个描述性名称，表示它在测试什么——不要只叫"eval-0"。目录也使用这个名字。如果此迭代使用了新的或修改过的 eval prompt，为每个新 eval 目录创建这些文件——不要假设备份从前面的迭代带过来。

```json
{
  "eval_id": 1,
  "eval_name": "描述性名称-在这里",
  "prompt": "用户的任务 prompt",
  "assertions": []
}
```

### 第 2 步：运行进行中时起草断言

不要干等运行完成——可以利用这段时间高效地工作。为每个测试用例起草量化断言，并向用户解释。如果断言已经存在于 `evals/evals.json` 中，审查它们并解释它们检查的内容。

好的断言是客观可验证的，且具有描述性名称——它们应该在基准查看器中清晰地阅读，让人一瞥就立即理解每个断言检查什么。主观 skill（写作风格、设计质量）更适合定性评估——不要把断言强加在需要人工判断的事情上。

把可验证的陈述按字符串数组写入 `evals/evals.json` 的 `evals[].expectations`，再按 `id` 与 `eval_id` 匹配，将同一组陈述复制到本轮 `eval_metadata.json` 的 `assertions`。保留以前轮次的记录。向用户说明查看器会展示定性输出和量化基准。

### 第 3 步：运行完成时捕获计时数据

任务结束时，若宿主返回 `total_tokens` 和 `duration_ms`，立即写入对应运行目录的 `timing.json`。例如：

```json
{
  "total_tokens": 84852,
  "duration_ms": 23332,
  "total_duration_seconds": 23.3
}
```

缺失的指标标明未知。核对实际运行次数，不得以聚合工具的默认值推断成本或时长。

### 第 4 步：评分、聚合，启动查看器

所有运行完成后：

1. **对每次运行评分**——启动一个评分子 Agent（或内联评分），读取 `agents/grader.md` 并根据输出评估每个断言。将结果保存到每个运行目录的 `grading.json` 中。grading.json 的 expectations 数组必须使用 `text`、`passed` 和 `evidence` 字段（不要用 `name`/`met`/`details` 或其他变体）——查看器依赖这些确切的字段名。对于可以通过编程检查的断言，编写并运行脚本而不是肉眼判断——脚本更快、更可靠，且可以跨迭代复用。

2. **聚合为基准**——从 skill-creator 目录运行聚合脚本：
   ```bash
   python -m scripts.aggregate_benchmark <workspace>/iteration-N --skill-name <name>
   ```
   这会生成 `benchmark.json` 和 `benchmark.md`，包含每种配置的通过率、时间和 token，附带均值 ± 标准差和增量。如果手动生成 benchmark.json，参阅 `references/schemas.md` 了解查看器期望的确切 schema。
将每个 with_skill 版本放在其基线对应版本之前。

3. **做一次分析师扫描**——读取基准数据，发现聚合统计可能隐藏的模式。参阅 `agents/analyzer.md`（"分析基准结果"部分）了解需要关注的内容——像无论 skill 如何都始终通过的断言（无区分力）、高方差 eval（可能不稳定）、时间和 token 的权衡等。

4. **启动查看器**，包含定性输出和量化数据：
   ```bash
   nohup python -X utf8 <skill-creator-path>/eval-viewer/generate_review.py \
     <workspace>/iteration-N \
     --skill-name "my-skill" \
     --benchmark <workspace>/iteration-N/benchmark.json \
     > /dev/null 2>&1 &
   VIEWER_PID=$!
   ```
   对于第 2 轮及以上，还需传入 `--previous-workspace <workspace>/iteration-<N-1>`。

   **无头环境：** 如果 `webbrowser.open()` 不可用或环境没有显示器，使用 `--static <output_path>` 写入独立 HTML 文件而非启动服务器。当用户点击"提交所有审查"时，反馈将以 `feedback.json` 文件形式下载。下载后，将 `feedback.json` 复制到工作区目录，供下一轮迭代使用。

注意：请使用 generate_review.py 来创建查看器；无需写自定义 HTML。含中文输入时以 `python -X utf8 <skill-creator-path>/eval-viewer/generate_review.py ...` 启动（静态和服务模式均适用），避免 Windows 默认 GBK 将 UTF-8 元数据读错；仅设置 PYTHONIOENCODING 不能改变文件读取编码。

5. **告诉用户**类似："我已在浏览器中打开结果。有两个标签页——'Outputs' 让你逐个点击测试用例并留下反馈，'Benchmark' 显示量化对比。完成后回到这里告诉我。"

### 用户在查看器中看到的内容

"Outputs"标签页一次显示一个测试用例：
- **Prompt**：给出的任务
- **Output**：skill 产生的文件，尽量内联渲染
- **Previous Output**（第 2 轮及以上）：折叠显示上次迭代的输出
- **Formal Grades**（如果运行了评分）：折叠显示断言通过/失败
- **Feedback**：自动保存的文本框
- **Previous Feedback**（第 2 轮及以上）：他们上次的评论，显示在文本框下方

"Benchmark"标签页显示统计摘要：每种配置的通过率、时间和 token 用量，包含逐项 eval 分解和分析师观察。

导航通过上一个/下一个按钮或箭头键。完成后，他们点击"提交所有审查"，将所有反馈保存到 `feedback.json`。

### 第 5 步：读取反馈

当用户告诉你他们完成时，读取 `feedback.json`：

```json
{
  "reviews": [
    {"run_id": "eval-0-with_skill", "feedback": "图表缺少坐标轴标签", "timestamp": "..."},
    {"run_id": "eval-1-with_skill", "feedback": "", "timestamp": "..."},
    {"run_id": "eval-2-with_skill", "feedback": "完美，非常喜欢", "timestamp": "..."}
  ],
  "status": "complete"
}
```

空反馈表示用户认为没问题。将改进重点放在用户有具体投诉的测试用例上。

完成后终止查看器服务器：

```bash
kill $VIEWER_PID 2>/dev/null
```

## 改进 Skill

这是循环的核心。你已经运行了测试用例，用户已经审查了结果，现在你需要根据他们的反馈改进 skill。

### 如何思考改进

1. **从反馈中泛化。** 这里的关键大事是，我们正在努力创建能够在海量不同 prompt（可能真的数百万甚至更多）中被重复使用的 skill。在这里你和用户仅在少数几个例子上反复迭代，因为这有助于加快进度。用户对这些例子的输入输出了如指掌，能快速评估新输出。但如果你们共同开发的 skill 只对这些例子有效，那就毫无用处。不要做琐碎过拟合的改动，也不要做过分严格的 MUST 约束——如果有些顽固问题，试试换用不同的比喻，或推荐不同的工作模式。尝试的代价相对低廉，也许你会找到很棒的方法。

2. **保持 prompt 精简。** 删除那些没有实际价值的东西。一定要阅读转录（transcript），而不仅仅是最终输出——如果看起来 skill 让模型浪费时间做无效的事情，可以尝试删除 skill 中导致这种情况的部分，看看效果。

3. **解释为什么。** 努力解释你所要求的一切背后的**为什么**。今天的 LLM 是*聪明的*。它们有很好的心智理论，当有好的框架时，可以超越机械指令去真正实现目标。即使用户的反馈简洁或沮丧，也要尝试真正理解任务、理解用户为什么写下他们所写的以及他们到底写了什么，然后将这种理解传达给指令。如果你发现自己写 ALL CAPS 的 ALWAYS 或 NEVER，或者使用超级死板的结构，那是一个黄色警告——如果可能的话，重新表达并解释推理，让模型理解为什么要求的事情很重要。这是一种更人性化、更有力量、更有效的方法。

4. **寻找跨测试用例的重复工作。** 阅读测试运行的转录，注意是否所有子 Agent 都独立编写了类似的辅助脚本或采取了相同的多步骤方法。如果所有 3 个测试用例都导致子 Agent 写了一个 `create_docx.py` 或 `build_chart.py`，那是一个强烈的信号——skill 应该打包那个脚本。写一次，放在 `scripts/` 中，并告诉 skill 使用它。这节省了每次调用从头造轮子的时间。

这个任务相当重要（我们正在努力创造每年数十亿的经济价值！），你的思考时间不是瓶颈；慢慢来，仔细斟酌。我建议先写修订稿，然后用全新的眼光再看并改进。真的全力以赴地去理解用户的想法和他们想要什么、需要什么。

### 迭代循环

改进 skill 之后：

1. 将你的改进应用到 skill
2. 在新的 `iteration-<N+1>/` 目录中重新运行所有测试用例，包括基线运行。如果是创建新 skill，基线始终是 `without_skill`（无 skill）——这在各迭代间保持不变。如果是改进现有 skill，自行判断什么作为基线合适：用户带来的原始版本，或上一轮迭代版本。
3. 以指向上一轮迭代的 `--previous-workspace` 启动审查器
4. 等待用户审查并告诉你他们完成
5. 读取新反馈，再次改进，重复

持续直到：
- 用户说他们满意
- 反馈全部为空（一切看起来都好）
- 你不再取得有意义的进展

---

## 高级：盲对比

对于需要更严格比较两个 skill 版本的情况（例如用户问"新版本真的更好吗？"），有一个盲对比系统。阅读 `agents/comparator.md` 和 `agents/analyzer.md` 了解详情。基本思路是：将两个输出交给一个独立 Agent，不告诉它哪个是哪个，让它判断质量。然后分析为什么获胜者赢了。

这是可选的，需要子 Agent，大多数用户不需要。人工审查循环通常就足够了。
