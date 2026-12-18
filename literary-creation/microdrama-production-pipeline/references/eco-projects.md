# 开源生态与案例参考

调研时点的 GitHub 星标，数值会变；采用前需核实版本、许可证、维护状态和与本地软件的兼容性。用途栏写“怎么用到本流水线”。

## 剪辑与剪映草稿自动化（最相关，优先采用）

| 项目 | 星 | 用途 / 怎么用 |
|---|---:|---|
| GuanYixuan/pyJianYingDraft | 5.3k | Python 生成剪映草稿，构建全自动剪辑/混剪流水线。用代码写时间线、字幕、音频轨，打开剪映即可编辑。 |
| renezander030/capcut-cli | 1.4k | 直接读写剪映 `draft_content.json`，改字幕、时长、变速、音量、套模板、长剪短。治“拖沓”最直接。 |
| Hommy-master/capcut-mate | 2.3k | 开源剪映自动化工具包/扣子插件，程序化生成与下载草稿。 |
| Ronnie2025/ros-JianyingDraft | 11 | 把“明确剪辑方案 + 源素材”转成剪映可编辑草稿的 Skill，基于 pyJianYingDraft。 |
| risingjerry/jianying-agent-cli | 7 | 让 AI Agent 编辑剪映草稿，原生引擎渲染、按需取素材、ffmpeg 预处理、JSON 输出。（剪映客户端自带同名 CLI，接口为 draft query/plan/apply-patch。） |

## 自动卡节奏 / 解说配音剪辑

| 项目 | 星 | 用途 / 怎么用 |
|---|---:|---|
| linyqh/NarratoAI | 12k | AI 一键解说并自动剪辑。借“解说驱动剪辑 + 自动切镜”思路治拖沓。 |
| zenstory-ai/video-recap-skills | 691 | Agent 技能：自动切镜、写解说词、配音混音成片，可导出剪映/CapCut 草稿，无需 GPU。适合做旁白版。 |
| efarsoft/DramaClip | 97 | 短剧自动高光剪辑，竖屏成片，原片直剪或 AI 解说两种模式。 |
| auto-editor（经典做法） | - | 按静音/停顿自动剪，去拖沓粗剪，再人工精修。 |

## 一键成片 / 全链路（借工程骨架，不照搬口播套路）

| 项目 | 星 | 用途 / 怎么用 |
|---|---:|---|
| harry0703/MoneyPrinterTurbo | 149k | 主题→高清短视频的工程化标杆：脚本、素材、配音、字幕、合成编排。 |
| q1uki/MoneyPrinterAICreate | 344 | 在其上加“分镜大纲 + 万相 wan2.1 文/图生视频”，动态分镜非 PPT，思路最接近本流水线。 |
| RayVentura/ShortGPT | 8.3k | YouTube Shorts/TikTok 自动化框架，适合看其管线编排。 |
| xzx-123-xzx/DocToShortVideo | 23 | LangGraph 全链路：文档→剧本→分镜→HyperFrames 动画→竖屏 MP4，可参考多节点编排。 |

## 画面模型 / 工作流（提高画面质量时评估）

Wan2.1 / Wan2.2、Tencent HunyuanVideo、ComfyUI 工作流（含视频节点）。适合在需要更高分辨率、更强可控性时自建；与商业 API（即梦 Seedance、方舟）组合使用。采用前先小批对比画质与成本。

## 采纳建议

1. **剪辑层优先接** `pyJianYingDraft` 或 `capcut-cli`：让我方用代码生成 9:16 剪映草稿（已排版、可编辑），人只需在剪映选音色、微调、导出。
2. **配音层**用剪映「文本朗读」自然音色或 `video-recap-skills`/`NarratoAI` 的解说配音；禁止系统机械 TTS。
3. **节奏层**先 `auto-editor` 去停顿、再旁白驱动 2–4 秒快切。
4. MoneyPrinterTurbo 类只借“分阶段 + 模板化”的工程骨架，剧情类不照搬口播/图文套路。

## 成片案例（学方法不抄内容）

- 《重生螳螂，觉醒无限吞噬进化》：压缩“接受变虫”的铺垫，快速入戏，把篇幅留给角色互动；续作减少重复打怪。
- 《发配边关，罪妻开荒养出战神》：小批试做、反复修站位/字幕/生活场景、用评论找穿帮，再持续更新。
- 这两者的共同点：快速入戏、控制设定信息量、小批试做 + 人工挑片 + 持续更新。播放量与收入多为宣传口径，不能当作预期。
