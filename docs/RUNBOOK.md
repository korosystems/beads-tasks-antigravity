# Beads Tasks 使用与落地 Runbook

> 适用对象：在 Antigravity 中使用 Beads（`bd`）管理任务，并通过 `beads-tasks` 插件获得聊天内联卡片、全页看板与右侧 Sidecar 审核侧栏的开发者。

- 插件仓库：https://github.com/korosystems/beads-tasks-antigravity
- 在线演示：https://korosystems.github.io/beads-tasks-antigravity/
- 问题反馈：https://github.com/korosystems/beads-tasks-antigravity/issues

---

## 1. 定位与三层交互

`beads-tasks` 完全通过本机 `bd` CLI 读写任务数据，**不直接访问数据库**，安装后在 Antigravity 中提供三层交互视图：

1. **聊天内联卡片（MCP Apps）**
   - `show_task_card`：在对话流中直接渲染单条任务的交互卡片。
   - `show_task_batch`：针对当前轮次提到的 2–50 条任务渲染批量卡片。
2. **全页面看板（Global Board）**
   - 可从左侧 Plugins 侧栏打开，或让助手调用 `open_tasks_board` 打开，支持列表 / 泳道看板（含依赖波次）、Epics 视图（父子任务导航）、项目切换、吸顶状态筛选与关键词搜索。
3. **右侧 Sidecar 侧栏（`sidecar://beads-tasks/tasks/`）**
   - 助手回复中首次提到任务 ID 时会自动附加可点击胶囊，并按数量自动分级：
     - **1–5 个 ID**：`<id>` `[⧉]`（复制 ID，不切换当前侧栏视图）`[↗]`（查看详情）
     - **6–10 个 ID**：仅显示 `[↗]`
     - **10+ 个 ID**：正文只保留纯行内代码，由文末统一入口打开
     - **2+ 个 ID**：文末附带单个批量侧栏入口，适合逐条 Review。

---

## 2. 前置依赖与安装

### 2.1 前置依赖

- **Antigravity**（App / CLI / IDE）
- **Node.js >= 18**
- **Beads CLI（`bd`）** 与 **Dolt**

> **实践建议（使用 `mise` 锁定版本）**：多人协作或跨终端使用时，`bd` / `dolt` 版本漂移容易引发 JSON 输出或数据库协议差异。建议在项目根目录 `mise.toml` 中锁定工具版本：
>
> ```toml
> [tools]
> node = "24.21.0"
> "github:steveyegge/beads" = "1.3.2"
> "aqua:dolthub/dolt" = "2.6.1"
> ```

插件查找 `bd` 的默认优先级为：
`BD_BIN` 环境变量 → `~/.local/bin/bd` → `~/.local/share/mise/shims/bd` → `/opt/homebrew/bin/bd` → `/usr/local/bin/bd` → `PATH`。
若使用 `mise` 安装，请确认已执行 `mise reshim`，或在宿主环境中显式配置 `BD_BIN`。

### 2.2 安装插件

首选一键安装：

```bash
agy plugin install https://github.com/korosystems/beads-tasks-antigravity
```

从源码本地构建与安装（适合二开或调试）：

```bash
git clone https://github.com/korosystems/beads-tasks-antigravity.git
cd beads-tasks-antigravity
npm ci --prefix mcp
node scripts/build-mcp.mjs

# 默认复制到 ~/.gemini/config/plugins/beads-tasks
# 开发期可使用 --symlink；卸载使用 --uninstall
./scripts/install.sh
```

### 2.3 首次验证

1. 在目标仓库根目录确认 `bd list` 正常输出（新仓库先执行 `bd init`）。
2. 使用 Antigravity 打开该仓库，向助手发送：
   > 「列出当前仓库最近的 Beads 任务，并用看板或侧栏链接展示」
3. 验证对话中出现内联卡片或 `[⧉]` / `[↗]` 胶囊，点击后右侧 `Beads Tasks` 侧栏能正常加载详情。

---

## 3. 仓库初始化与 Dolt 模式选择

### 模式 A：单人 / 单仓库轻量起步（推荐）

在仓库根目录直接运行 `bd init`，默认使用 **embedded Dolt** 模式，零配置即可使用。

- 当插件检测到 `.beads/metadata.json` 中的 `dolt_mode` 不是 `server` 时，会自动清理子进程环境里残留的 `BEADS_DOLT_SERVER_*` 变量，避免误连其他项目的 Dolt 服务。

### 模式 B：多 Worktree / 多 Agent 并发（`server` 模式）

当多个终端、Git worktree 或多个 Agent 需要同时读写同一个 `.beads` 时，建议使用 `dolt_mode: "server"`：

1. **启动本机常驻 Dolt SQL Server**（示例 `docker-compose.yml` 片段）：

   ```yaml
   services:
     dolt:
       image: dolthub/dolt-sql-server:latest
       container_name: dolt
       ports:
         - "3307:3306"
       environment:
         DOLT_ROOT_PASSWORD: "<your-local-password>"
         DOLT_ROOT_HOST: "%"
       volumes:
         - dolt-data:/var/lib/dolt
       restart: always

   volumes:
     dolt-data:
   ```

2. **配置仓库 `.beads/metadata.json`**：

   ```json
   {
     "database": "dolt",
     "backend": "dolt",
     "dolt_mode": "server",
     "dolt_database": "my_project"
   }
   ```

3. **固定 `.beads/config.yaml` 端口并禁用自动拉起**（防止多个进程抢占端口）：

   ```yaml
   dolt.port: 3307
   dolt.auto-start: false
   ```

4. **统一环境变量（`mise.toml` + 本地 `.env`）**：
   在 `.env`（加入 `.gitignore`，不入库）中控制开关，再由 `mise.toml` 注入：

   ```toml
   [env]
   _.file = ".env"
   BEADS_DIR = "{{ config_root }}/.beads"
   BEADS_DOLT_SERVER_MODE = "1"
   BEADS_DOLT_SERVER_HOST = "127.0.0.1"
   BEADS_DOLT_SERVER_PORT = "3307"
   BEADS_DOLT_AUTO_START = "0"
   ```

5. **备份建议**：
   Dolt 远端同步（`bd dolt push` / `bd dolt pull`）在历史提交变多后容易出现超时或分叉。更稳妥的做法是关闭 Dolt remote，改用定时任务导出 JSONL 快照备份：
   - 导出：`bd export --all > issues.jsonl` 与 `bd config list --json > config.json`
   - 恢复：`bd init` → 回放配置 → 导入 `issues.jsonl`。

---

## 4. 多项目与 Worktree 配置（可选）

单项目无需任何配置文件：插件会通过宿主 `agentapi` 获取当前会话的工作区路径，并自动识别：
- 仓库子目录
- Git worktree（`.beads/redirect` 或相同 `project_id`）
- 仓库内嵌套的独立 `.beads` 子仓库

需要跨仓库切换或统一管理多个项目时，可创建 `~/.config/beads-tasks/projects.json`：

```json
{
  "activeProject": "my-app",
  "projects": [
    {
      "id": "my-app",
      "name": "My App",
      "repo": "/path/to/my-app",
      "bdDir": "/path/to/my-app/.beads"
    },
    {
      "id": "my-tools",
      "name": "My Tools",
      "repo": "/path/to/my-tools"
    }
  ]
}
```

上下文解析优先级：显式 `project` 参数 → 显式 `repo` 参数 → 当前会话工作区 → `activeProject` → 列表首项。

---

## 5. 日常使用、快捷键与内置设置

### 5.1 侧栏与看板内置操作

在任务卡片或详情页中可直接完成以下操作（底层均调用 `bd` CLI）：
- **状态流转**：`open` / `in_progress` / `blocked` / `deferred` / `closed`（关闭或重开支持填写 `--reason`）
- **优先级调整**：`P0`–`P4`
- **标签管理**：新增 / 移除标签
- **追加备注**：走 `bd update <id> --append-notes`（只追加，不覆盖历史内容）
- **联动对话**：点击「发到当前对话」或「带说明发送」，将任务上下文与评审/驳回意见直接发回当前会话

### 5.2 键盘快捷键

| 适用范围 | 快捷键 | 功能 |
| --- | --- | --- |
| 任意视图 | `⌘F` / `Ctrl+F` 或 `/` | 打开页内搜索（可切换「仅匹配」过滤卡片） |
| 页内搜索 | `Enter` / `Shift+Enter`（或 `⌘G` / `F3`） | 下一处 / 上一处匹配 |
| 页内搜索 | `Esc` | 关闭搜索栏 |
| 批量审核详情 | `←` / `[` / `k` | 队列上一条 |
| 批量审核详情 | `→` / `]` / `j` | 队列下一条 |
| 详情页 | `c`（未选中文本时） | 复制当前 Bead ID |
| 详情页 | `Esc` | 返回列表 / 批量队列 |

### 5.3 内置设置（右上角齿轮）

- **界面语言**：`Auto` / `English` / `简体中文`
- **输出时携带 Sidecar 链接**：配置保存在 `~/.config/beads-tasks/settings.json`。关闭后插件自带的 `PreInvocation` hook 会通知助手仅输出纯行内代码 ID（MCP 内联卡片不受影响），**无需重启，下一轮对话立即生效**。

---

## 6. 进阶实战：让 Agent 用好 Beads 的四件套

### 6.1 在仓库维护 `.beads/PRIME.md`（项目建卡规范）

执行 `bd prime` 时会自动输出仓库内的 `.beads/PRIME.md` 与持久记忆。建议放入以下最小规范模板：

```markdown
# 项目 Beads 约定

## 建卡前
- 先查重：`bd search <关键词>`，已有任务优先追加 `--append-notes`，不重复建卡。
- 建卡一律带 `--validate`，创建或修改后跑 `bd lint <id>` 复查。

## 字段与 `bd lint` 校验
`bd lint` 校验英文二级标题，正文可用中文：
- 标题：`范围前缀 + 动作 + 对象`（例：`支付：按环境约束可选渠道`）
- `task` / `feature` / `epic`：必填 `--acceptance`（带编号验收条件与验证命令）
- `bug`：description 须含 `## Steps to Reproduce`，另填 `--acceptance`
- `decision`（仅记录已拍板决策）：description 须含 `## Decision`、`## Rationale`、`## Alternatives Considered`
- `notes`：一律使用 `--append-notes`，禁止使用 `--notes` 覆盖历史

## 核心协作标签
- `human`：需人工答复、拍板或人工执行的事项。
  - 问答型：人工确认后用 `bd human respond <id>` 答复并关闭。
  - 执行型（人做完后还要继续开发）：只用 `bd label remove <id> human`，不要 respond。
  - Agent 查可开工任务时显式排除：`bd ready --exclude-label human`。
- `needs-review`：实现完成后须人工确认才允许关闭。
```

建卡示例：

```bash
bd create "缓存：为会话列表增加按项目隔离的过期清理" -t task -p 1 --parent proj-1a \
  -l backend,cache \
  -d "背景：当前会话缓存未按项目隔离。目标：补充项目维度前缀与 TTL 清理。非目标：不改动持久化存储结构。" \
  --acceptance "1) 单元测试覆盖多项目隔离与过期淘汰；2) 测试套件全量通过。" \
  --deps proj-1a.2 --validate
```

### 6.2 配置 `SessionStart` Hook 自动注入规范与记忆

在 `~/.gemini/config/hooks.json` 中注册 `SessionStart` hook，使 Agent 每次进入含 `.beads/` 的工作区时自动获得规范与 `bd remember` 持久记忆：

```json
{
  "beads-conventions": {
    "SessionStart": [
      {
        "type": "command",
        "command": "./hooks/session-start-beads.sh",
        "timeout": 15
      }
    ]
  }
}
```

通用 `session-start-beads.sh` 参考脚本（依赖 `jq` 与 `bd`）：

```bash
#!/usr/bin/env bash
set -euo pipefail

INPUT="$(cat)"
HAS_BEADS=0
BEADS_REPOS=()
BD_BIN="$(command -v bd || true)"

while IFS= read -r dir; do
  [ -n "$dir" ] && [ -d "$dir/.beads" ] || continue
  HAS_BEADS=1
  canon_dir="$(cd -P "$dir" 2>/dev/null && pwd || printf '%s' "$dir")"
  BEADS_REPOS+=("$canon_dir")
done < <(printf '%s' "$INPUT" | jq -r '(.cwd // empty), ((.workspacePaths // [])[])' 2>/dev/null || true)

if [ "$HAS_BEADS" -eq 1 ] && [ -n "$BD_BIN" ]; then
  COMBINED=""
  for repo in "${BEADS_REPOS[@]}"; do
    if [ -f "$repo/.beads/PRIME.md" ]; then
      OUT="$( (cd "$repo" && BEADS_DIR="$repo/.beads" "$BD_BIN" prime 2>/dev/null) || true )"
    else
      OUT="$( (cd "$repo" && BEADS_DIR="$repo/.beads" "$BD_BIN" prime --memories-only 2>/dev/null) || true )"
      case "$OUT" in
        *"## Persistent Memories"*) ;;
        *) OUT="" ;;
      esac
    fi
    [ -n "$OUT" ] && COMBINED+="${COMBINED:+$'\n\n---\n\n'}$OUT"
  done
  if [ -n "$COMBINED" ]; then
    printf '%s' "$COMBINED" | jq -Rs '{injectSteps: [{systemMessage: {systemMessage: .}}]}'
    exit 0
  fi
fi

printf '{}\n'
```

日常沉淀跨会话经验时，可使用 `bd remember "[all] <经验内容>" --key <key>`，避免重复踩坑。

### 6.3 Agent 权限分层与收尾纪律

| 档位 | 操作范围 | 建议策略 |
| --- | --- | --- |
| 默认放行 | `ready`/`list`/`show`/`search`、建卡、更新状态/标签/优先级、`--append-notes`、`--claim`、凭证据 `close`、`remember` | Agent 直接执行 |
| 需授权 | 远端同步、`delete` / `purge` / `prune` / `flatten` / `init` / `migrate` / `sql` | 用户确认后执行 |
| 禁止 | `bd edit`、`bd create-form` | 会拉起交互界面卡死 Agent |

收尾纪律：
- **只凭实测证据关单**：在 `bd close <id> --reason "..."` 中写明验证命令结果或提交 SHA。
- **关单不等于自动提交**：不要因为关闭 bead 而擅自 `git commit` 或 `git push`。

### 6.4 跨仓库防 `BEADS_DIR` 串库

Agent 的 shell 工具通常是非交互 shell，不会触发 `mise` 的目录切换钩子。若启动目录导出了 `BEADS_DIR`，直接 `cd` 到另一个仓库后执行 `bd` 仍可能读写旧仓库的库。跨仓库操作时应在同一条命令里刷新环境，并核对输出的 issue 前缀：

```bash
cd /path/to/other-repo && eval "$(mise hook-env -s zsh)" && bd list
```

---

## 7. 常见问题排查（Troubleshooting）

| 现象 | 常见原因 | 排查与解决 |
| --- | --- | --- |
| 提示「未检测到 `bd` 命令」 | 插件子进程 `PATH` 中找不到 `bd` | 确认 `bd` 在 `~/.local/bin/bd`、`~/.local/share/mise/shims/bd` 或 `/opt/homebrew/bin/bd`；否则显式配置 `BD_BIN` |
| `server` 模式连接被拒 | 本地 Dolt 服务未启动或端口不一致 | 检查端口监听（如 `lsof -i :3307`），确认 `.beads/config.yaml` 中 `dolt.port` 与服务端口一致 |
| `embedded` 仓库报 `database "<name>" not found on Dolt server` | 终端环境残留 `BEADS_DOLT_SERVER_MODE=1` | 插件侧会自动剥离；终端直跑时可执行 `unset BEADS_DOLT_SERVER_MODE` 并确认 `.beads/metadata.json` |
| 侧栏点击「发到当前对话」失败 | 未在 Antigravity 宿主环境运行，或找不到 `agentapi` | 确认从 Antigravity 侧栏打开；自定义路径可配置 `AGENTAPI_BIN` 或 `ANTIGRAVITY_AGENTAPI_EXE` |
| `bd close` 提示 assignee 不一致 | 当前 actor 与认领人不同 | 使用原认领人关闭，或追加 `--force` |
| 聊天中 `sidecar://` 链接过多影响阅读 | 默认开启了侧栏链接 | 打开侧栏/看板右上角齿轮，关闭「输出时携带 Sidecar 链接」，下一轮生效 |
| 自定义状态未解除下游阻塞 | Beads 仅原生 `closed` 状态解锁 `blocks` 依赖 | 需要解锁下游任务时正常 `bd close`，待审状态改用标签（如 `needs-review`）标记 |
