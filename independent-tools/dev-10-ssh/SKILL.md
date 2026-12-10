---
name: dev-10-ssh
description: >-
  使用本机 SSH 私钥连接 dev-10 开发机（dev-10-qinzuoquan@139.9.44.106），核对私钥权限、登录命令、远端系统和工具链。
  用户提到 dev-10、139.9.44.106、dev-10-qinzuoquan、本机 SSH 私钥、Permissions too open、Permission denied (publickey)，
  或需要判断某台 SSH 开发机能否承担打包/构建任务时使用。
---

# dev-10 SSH 私钥登录

## 职责边界

- 只处理 `dev-10` 这台开发机的 SSH 登录、权限排障与基础环境核对。
- 不读取、复制、转发、截图或输出私钥内容；私钥是登录凭证，不是公钥。
- 不上传 `.pub`：服务器已经保存对应公钥。
- 不把这组账号当跳板：账号默认无 sudo，出站 SSH 被封禁；需要运维操作时联系管理员使用 root。
- 连接成功后只执行用户授权的只读检查，不在远端写文件、安装软件或长期启动服务。

## 铁律

| 规则 | 内容 | 违反后果 |
|---|---|---|
| R0 | 私钥只通过 `-i <私钥路径>` 引用，不查看内容、不回显、不提交、不转发、不截图 | 泄露即等于账号失守 |
| R1 | 禁止使用 `.pub` 登录；公钥只用于服务端授权 | 认证失败 |
| R2 | Windows 私钥必须限制为当前用户完全控制，并移除继承权限 | SSH 报 `Permissions ... are too open` |
| R3 | 登录身份固定为 `dev-10-qinzuoquan@139.9.44.106`，不要拿别人的私钥尝试登录 | 触发认证失败或误连 |
| R4 | 私钥无口令时，拿到文件即可登录；丢失或泄露必须立即联系管理员吊销并重发 | 无法事后撤销一次泄露 |

## 私钥路径与权限

本机私钥路径：

```text
C:\Users\30960\.ssh\dev-10-qinzuoquan
```

Windows 上先收紧权限：

```powershell
icacls "$env:USERPROFILE\.ssh\dev-10-qinzuoquan" /inheritance:r /grant:r "$env:USERNAME:F"
```

Linux/macOS 上对应命令是 `chmod 600 ~/.ssh/dev-10-qinzuoquan`。

## 登录

Windows PowerShell：

```powershell
ssh -i "$env:USERPROFILE\.ssh\dev-10-qinzuoquan" dev-10-qinzuoquan@139.9.44.106
```

Linux/macOS：

```bash
ssh -i ~/.ssh/dev-10-qinzuoquan dev-10-qinzuoquan@139.9.44.106
```

自动化或只读核验时加 `-o BatchMode=yes -o ConnectTimeout=10`，避免卡在交互式口令。

## 只读核验

连接后按当前任务检查实际环境，不假设它是 Windows 也不需要的能力。

```bash
uname -a
cat /etc/os-release
for x in node npm pnpm tar 7z 7za pwsh powershell.exe cmd.exe; do
  printf "%s=" "$x"; command -v "$x" || true
done
ls -d /mnt/c /mnt/d 2>/dev/null || true
```

当前已核实事实（2026-12-10）：`dev-10` 是 Ubuntu 24.04.4 LTS，缺少 Node、npm、pnpm、7-Zip、PowerShell，也没有 `/mnt/c`、`/mnt/d`，不是 WSL。它可以做 SSH 登录和 Linux 侧检查，但不能承担当前 QEDAgent Windows `pnpm package:desktop` 构建机职责。

## 故障处理

| 现象 | 处理 |
|---|---|
| `Permissions ... are too open` | Windows 执行上面的 `icacls`；Linux/macOS 执行 `chmod 600`。 |
| `Permission denied (publickey)` | 核对账号、公网 IP、私钥是否与服务器公钥对应；不要换用别人的私钥或 `.pub`。 |
| 连接超时 | 检查 `139.9.44.106:22` 的网络可达性与安全组，不要改用未授权跳板。 |
| 登录成功但找不到 Windows 工具 | 用只读核验确认系统和工具链；不要假装它是 Windows 构建机。 |

## 安全事件

私钥一旦丢失、泄露、被截图或进入日志/提交，立即联系管理员吊销并重发；不要继续使用原私钥“观察是否已失效”。
