# 即梦桌面端本地 Agent 出片通道

用于在 Windows 上通过已登录的「即梦 AI」桌面端本地 Agent 批量生成图片/视频，并把镜头落到指定画布。以下为实测跑通的最小操作与坑点，平台若改版以实际回执为准。

## 发现本地 Agent 与服务端口

1. 进程名通常为 `dreamina-pc-agent.exe`，路径在 `...\dreamina-desktop\resources\agent\bundle\bin\`。
2. 端口是启动时动态分配的，不要在配置里写死。用进程 PID 查回环监听：

```powershell
$p = Get-CimInstance Win32_Process -Filter "Name='dreamina-pc-agent.exe'"
Get-NetTCPConnection -OwningProcess $p.ProcessId | Where-Object State -eq 'Listen' |
  Select-Object LocalAddress,LocalPort
```

3. API 前缀为 `http://127.0.0.1:<port>/videocut/carrier_agent`，全部 JSON POST。先 `POST /ping {}`：
   `status.status_code=0` 且返回 `capabilities` 即连通。

## 会话、线程与消息

- 建会话：`POST /create_session {"project_id":"<workspace_project_id>"}`，返回 `session.session_id`。这里的 project 指工作区工程，不是画布。
- 建主线程：`POST /create_thread {"session_id":"<sid>","is_main":true}`，返回 `thread.thread_id`。
- 提交输入：`POST /submit_input`

```json
{
  "session_id": "<sid>",
  "thread_id": "<tid>",
  "submit_id": "唯一字符串",
  "write_epoch": 0,
  "input": { "parts": [ { "type": "text", "text": "任务说明" } ] }
}
```

  `parts` 必须在 `input` 内，不是顶层；否则报 “parts is required”。`write_epoch` 为 >=0 的整数，实测 0 可用。
- 读事件：`POST /list_timeline {"session_id":"<sid>","thread_id":"<tid>","limit":500}`。只挑 `ASSISTANT_MESSAGE`、`TOOL_CALL_PREPARED/FINISHED`、`CUSTOM` 等，别整包打印（含大量 base64/长文本）。`TURN_FINISHED` 表示一轮结束。

## 画布 project_id（关键坑）

- 桌面端 GUI 新建画布后，页面 URL 形如 `.../ai-tool/ai-canvas/<project_id>?...`，其中 `<project_id>` 就是画布项目 ID（UUID）。
- 本地 Agent 的 `canvas_list_projects` 常返回空，看不到 GUI 里刚建的画布。不要让 Agent 反复等它出现：直接把 `<project_id>` 写进任务指令，让它对显式 project_id 操作。
- 画布类工具（`canvas_video_generate`、`canvas_image_generate`、`canvas_run_nodes`、`canvas_tasks`、`canvas_download_media` 等）都要求显式 `project_id`；先 `tool_search` 加载 `canvas_generation` 等工具组。

## 生成与回执

- 提交：`canvas_video_generate` 返回 `task_id`、`node_id`、`resource_ids`，`status=accepted`；不等出片。
- 跟踪：用 `canvas_tasks` 对同一 `task_id` 轮询至 `succeeded`；单次 `timeout` 属正常，勿重复提交。
- 下载：`canvas_download_media` 按 node/resource 下载到工作区，再 `ffprobe` 核验时长/分辨率/音轨，抽帧做接触表。
- 只对需要运动的镜头用视频；其余用静帧+推拉+声音承接，降低废片与成本。

## 积分确认回复（易错）

生成费用达到客户端确认阈值时，运行时会发 `CUSTOM` 事件：`namespace=canvas_generation`、`name=confirmation_requested`，`data` 含 `request_id`、`total_credits`、`items[].item_id/node_id/credits`。确认必须走对话回复通道（`agent.replyInteraction` → `POST /submit_input`）：

```json
{
  "session_id": "<sid>",
  "thread_id": "<tid>",
  "submit_id": "确认唯一串",
  "write_epoch": 0,
  "reply": {
    "request_id": "<上面的 request_id>",
    "payload": {
      "decision": "confirm",
      "approved_credits": 88,
      "selected_credits": 88,
      "selected_items": [
        { "item_id": "<item_id>", "approved_credits": 28 }
      ]
    }
  }
}
```

实测只传 `selected_item_ids` 会返回 not_submitted「需要明确确认选中的提交项」；缺 `approved_credits` 会「确认项缺少有效的批准积分额度」。最终 `decision=confirm` + `approved_credits/selected_credits` + 每项 `selected_items[].approved_credits` 才 accepted，并给各节点 `task_id`。

## 安全与边界

- 每次报价先与用户确认额度；不要绕过原生确认、不要擅自调高确认阈值；余额与单镜报价工具常读不到，以客户端显示为准。
- 参考图仍受 `reference-ready` 门禁；私测可临时用 draft，但必须在交付里声明“非正式定稿”。
- 本地 Agent 侧画布与 GUI 客户端画布上下文不自动共享；跨端以显式 project_id 对齐。
- 结果链接有有效期，成功即下载留档；失败先查原 `task_id`，不重复扣费重投。
