# opencode-skills-manager

一个 OpenCode V2 本地插件：在 OpenCode Desktop (Rune) 中查看每个技能的作用，并用开关启用或停用技能。

> 仅支持 OpenCode V2 插件 API 与 OpenCode Desktop 2.6.6+（GUI contract 1.22）。不使用 V1 插件 API，也不依赖 Electron。

## 功能

- 列出 OpenCode 发现的全部技能：名称、ID 与完整 `description`
- 搜索技能名称 / 作用，按「全部 / 已启用 / 已停用」筛选
- 右侧开关即时启用或停用技能
- 停用后该技能从模型可用列表移除且无法被加载；启用后恢复
- 不修改任何 `SKILL.md`
- 开关保存到全局 `opencode.json` 的 `permissions` 规则，重启后保持

## 安装

环境要求：OpenCode Desktop 2.6.6+（Linux / macOS 上运行 OpenCode 服务端也可以使用 RPC 部分）。

1. 克隆仓库到本地插件目录（目录可自选，下面以默认位置为例）：

   ```sh
   git clone https://github.com/liu86815/opencode-skills-manager.git \
     ~/.config/opencode/local-plugins/skills-manager
   ```

2. 编辑 `~/.config/opencode/opencode.json`，把插件目录的**绝对路径**加入 `plugins`：

   ```json
   {
     "$schema": "https://opencode.ai/config.json",
     "plugins": [
       "/Users/you/.config/opencode/local-plugins/skills-manager"
     ]
   }
   ```

3. 重启 OpenCode Desktop。若首次加载时提示确认插件能力（`server-rpc`），允许即可。

4. 进入技能管理：

   - 打开 **设置**，点击左侧导航中的「技能管理」
   - 或在命令面板中搜索「打开技能管理」
   - 或在会话输入框中输入 `/skills-manage` 直接跳转到该设置页

## 工作原理

- 服务端插件 (`src/index.js`) 通过 `ctx.skill.list()` 读取宿主发现的技能，注册 RPC `skills-manager`：
  - `list`：返回技能列表、描述、路径以及当前启停状态
  - `toggle`：停用时向 `~/.config/opencode/opencode.json` 的 `permissions` 追加精确规则：

    ```json
    { "action": "skill", "resource": "<skill-id>", "effect": "deny" }
    ```

    启用时移除该技能对应的精确 `deny` 规则。
- 配置写入采用临时文件 + rename 的原子方式，保留其它字段和原文件权限；`permissions` 清空时为保持整洁会移除该字段。
- 状态判定按 `permissions` 的最后匹配规则计算，支持 `*`、`?` 通配符。
- GUI 插件 (`gui/`) 只声明 `server-rpc` capability，通过 `Server.RpcAsync("skills-manager", ...)` 调用服务端 RPC。

> 注意：本插件只读写全局 `~/.config/opencode/opencode.json`。如果 `opencode.jsonc`、项目级配置或 agent 配置里还有其它 `skill` 规则，OpenCode 会按顺序合并，最终效果可能受其影响。

## 目录结构

```text
.
├── package.json
├── src
│   ├── index.js        # 服务端插件：读写 opencode.json 的 permissions
│   └── rpc.js          # RPC schema：list / toggle
└── gui
    ├── plugin.toml     # Desktop GUI 插件清单（contract 1.22）
    └── init.js         # 设置页「技能管理」：搜索、筛选和开关
```

## 开发

- 保存 `gui/` 下的文件后，如果 OpenCode Desktop 以 `--plugin-hot` 启动会自动重载；也可以在 **Settings > Extensions > Plugins** 里点击 Reload，或重启应用。
- 服务端日志：`~/.local/share/opencode/log/opencode.log`
- 插件热加载后可直接调用 RPC 做快速验证（需要连接到运行中的服务）：

  ```sh
  opencode api post /api/rpc/skills-manager/list -d '{"input":{}}'
  ```

## 限制

- `deny` 会隐藏技能并阻止加载，这与 frontmatter 里的 `autoinvoke: false`（只隐藏、仍可显式加载）不同。
- 当前只管理全局 `~/.config/opencode/opencode.json` 的 `permissions`，不提供按项目或按 agent 的权限编辑。
- GUI API 仍是 OpenCode Desktop 的 experimental 接口，升级 Desktop 后可能需要跟随调整 contract 版本。

## License

[MIT](LICENSE)
