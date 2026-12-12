# 原生客户端

以下 CLIENT 是本 Skill 内 scripts/qeda_task.py 的实际绝对路径；SERVER、TASK、CODE 均取自本次本人任务提示词。首次只在 QEDASDD 登录并取得任务授权，不要求开通 DevOps。

```text
python CLIENT --server SERVER --task TASK connect --code CODE
python CLIENT --server SERVER --task TASK task
python CLIENT --server SERVER --task TASK list
python CLIENT --server SERVER --task TASK status
python CLIENT --server SERVER --task TASK instructions --artifact NATIVE_ID
python CLIENT --server SERVER --task TASK read --path NATIVE_PATH
python CLIENT --server SERVER --task TASK write --path NATIVE_PATH --file LOCAL_FILE --version READ_SHA256
python CLIENT --server SERVER --task TASK validate
```

首次文件不存在时按当前原生协议写入，不编造版本。apply、check、review-result、record 等命令只在当前原生合同及授权要求下调用，先看 --help 与原生 instructions。check 可生成待独立复核任务，上传或 HTTP 成功不代表完成。

客户端 validate 返回 exitCode 非0或 completion.ready=false 时以退出码2返回，保留真实阻塞项。归档不在本客户端中另造命令；使用当前平台或项目实际提供的原生 Archive 入口。

任务结束可用 disconnect 撤销该任务连接并删除对应本机认证文件。presence 为可选、最长15分钟的前台心跳，结束后停止，不能作为后台研发已完成的证据。

安装时将整个 qedasdd-native 放进 Codex 的 .agents/skills/ 或 Claude Code 的 .claude/skills/。无需安装联动包；已安装的项目原生 QEDASDD 也可以直接使用，本包不会覆盖它。
