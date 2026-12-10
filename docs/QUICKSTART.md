# Beads Tasks（Antigravity 插件）5 分钟上手

在 Antigravity 中用 **内联卡片 + 全页看板（列表 / 泳道 / Epics）+ 右侧审核侧栏** 直接管理 Beads（`bd`）任务。完全通过本机 `bd` CLI 读写，**零配置即用**。

- 插件仓库：[beads-tasks-antigravity](https://github.com/korosystems/beads-tasks-antigravity)
- 在线演示：[Live Demo](https://korosystems.github.io/beads-tasks-antigravity/)
- 完整 Runbook：[docs/RUNBOOK.md](RUNBOOK.md)

---

## 1. 环境准备（1 分钟）

确保本机已安装：
- **Antigravity** + **Node.js >= 18**
- **Beads CLI（`bd`）**（推荐用 `mise` 锁版本，或装在 `~/.local/bin/bd` / `/opt/homebrew/bin/bd`）

```bash
# 检查 bd 是否可用
bd --version
```

---

## 2. 安装与初始化（2 分钟）

```bash
# ① 安装插件
agy plugin install https://github.com/korosystems/beads-tasks-antigravity

# ② 在你的项目根目录初始化 Beads（已有 .beads/ 可跳过）
cd /path/to/your-repo
bd init
```

> 默认 `embedded` 模式开箱即用，无需额外起数据库服务。

---

## 3. 首次体验（1 分钟）

用 Antigravity 打开你的仓库，直接对助手说：

> 「列出当前仓库的 Beads 任务，帮我建一条测试任务并打开看板」

你会看到三种交互方式：
1. **聊天内联卡片**：助手自动用 `show_task_card` / `show_task_batch` 渲染单卡或批量卡片。
2. **全页看板**：左侧 Plugins 栏打开（或让助手调 `open_tasks_board`），支持 **列表 / 泳道（含依赖波次）/ Epics 父子视图**、吸顶筛选与搜索。
3. **右侧 Sidecar 侧栏**：聊天里的任务 ID 自动带胶囊 —— `[⧉]` 仅复制 ID 不切视图，`[↗]` 打开详情；2+ 条任务文末附一键批量审核入口。

在侧栏/看板里可直接：**改状态（可填原因）/ 改 P0–P4 / 增删标签 / 追加备注 / 「发到当前对话」或「带说明发送」**。

---

## 4. 高频快捷键与设置（30 秒）

| 快捷键 | 作用 |
| --- | --- |
| `⌘F` / `Ctrl+F` 或 `/` | 页内搜索（`Enter` / `Shift+Enter` 跳转，`Esc` 关闭） |
| `←` / `→`（或 `k` / `j`） | 批量审核队列上一条 / 下一条 |
| `c` | 详情页复制当前任务 ID |
| 右上角齿轮 ⚙ | 切换中英文；可一键关闭「聊天输出 Sidecar 链接」（下一轮生效） |

---

## 5. 三个最值钱的实战习惯（30 秒）

1. **多项目切换（可选）**：需要跨仓库查任务时建 `~/.config/beads-tasks/projects.json`：
   ```json
   {
     "activeProject": "my-app",
     "projects": [{ "id": "my-app", "name": "My App", "repo": "/path/to/my-app" }]
   }
   ```
2. **让 Agent 管卡不乱**：
   - 追加进度一律用 `bd update <id> --append-notes "..."`（别用 `--notes` 会覆盖）。
   - 需要人拍板/执行的任务打 `human` 标签，让 Agent 查活时用 `bd ready --exclude-label human`。
   - 禁止让 Agent 跑 `bd edit` / `bd create-form`（交互式编辑会卡住）。
3. **常见踩坑**：
   - 提示找不到 `bd` → 确认 `bd` 在 `~/.local/bin` / `~/.local/share/mise/shims` / `/opt/homebrew/bin`，或设置环境变量 `BD_BIN`。
   - 多 worktree / 多 Agent 并发卡锁 → 参考完整 Runbook 切到 `dolt_mode: "server"`，并用 `bd export --all` 定时导 JSONL 备份。
