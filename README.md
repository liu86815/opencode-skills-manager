# opencode-skills-manager

一个 OpenCode V2 本地插件：在 OpenCode Desktop (Rune) 的设置页中查看每个技能的作用，并逐项选择 **启用 / 仅隐藏 / 停用**。

> 仅支持 OpenCode V2 插件 API 与 OpenCode Desktop 2.6.6+（GUI contract 1.22）。不使用 V1 插件 API，也不依赖 Electron。

## 功能

- 列出 OpenCode 发现的全部技能：名称、ID 与完整 `description`
- 搜索技能名称 / 作用，按「全部 / 启用 / 仅隐藏 / 停用」筛选
- 每个技能右侧提供三态选择：
  - **启用**：模型可发现并调用
  - **仅隐藏**：设置 `autoinvoke = false`，不进入模型可用列表；仍保留在技能注册表中，可在输入框用 `@` 或按 ID 显式加载
  - **停用**：写入 `permissions` 的 `skill` deny 规则并从技能注册表移除，隐藏、拒绝加载，也不会出现在 `@` 技能列表里
- 不修改任何 `SKILL.md`
- 状态持久化保存，重启后保持

> 「仅隐藏」对应 OpenCode 的 `autoinvoke: false` 语义（也等价于 frontmatter 的 `disable-model-invocation: true`），区别是不会改动技能文件。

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
  - `list`：返回技能列表、描述、路径以及当前三态状态
  - `setMode`：切换单个技能为 `enabled` / `hidden` / `disabled`
- 三种状态的实现：
  - `disabled`：向 `~/.config/opencode/opencode.json` 的 `permissions` 追加精确规则：

    ```json
    { "action": "skill", "resource": "<skill-id>", "effect": "deny" }
    ```

    同时 service 端 transform 会把该技能从技能注册表移除，所以 `@` 补全（读取 `/api/skill`）也不会再显示停用技能。切换为其他状态时移除该技能对应的精确 `deny` 规则。
  - `hidden`：通过 `ctx.skill.transform` 动态把该技能的 `autoinvoke` 设为 `false`，不改 `SKILL.md`；覆盖状态保存在 `~/.config/opencode/skills-manager-state.json`。技能仍留在注册表和 `@` 补全中，可以手工调用。
  - `enabled`：移除 `deny` 规则，并把覆盖状态设为 `autoinvoke = true`。
- 配置与状态写入采用临时文件 + rename 的原子方式，保留其它字段和原文件权限；`permissions` 清空时为保持整洁会移除该字段。
- 状态判定按 `permissions` 的最后匹配规则计算，支持 `*`、`?` 通配符；未被 deny 时根据 `autoinvoke === false` 判断为仅隐藏。
- 服务端插件会在实际技能源加载完成后重新排序自己的 transform，并通过 `skill.updated` / `config.updated` 同步多个 location 实例的权限与隐藏状态；设置页自己维护完整技能目录，因此即使停用技能已从注册表移除，仍能在设置页看到并重新启用。
- GUI 插件 (`gui/`) 只声明 `server-rpc` capability，通过 `Server.RpcAsync("skills-manager", ...)` 调用服务端 RPC。

> 注意：本插件只读写全局 `~/.config/opencode/opencode.json`。如果 `opencode.jsonc`、项目级配置或 agent 配置里还有其它 `skill` 规则，OpenCode 会按顺序合并，最终效果可能受其影响。

## 目录结构

```text
.
├── package.json
├── src
│   ├── index.js        # 服务端插件：读写 opencode.json 的 permissions
│   └── rpc.js          # RPC schema：list / setMode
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

- 「仅隐藏」只从模型可用列表移除，技能仍然注册、可按 ID 显式加载；需要彻底阻止加载请使用「停用」。
- 禁用状态只管理全局 `~/.config/opencode/opencode.json` 的 `permissions`，不提供按项目或按 agent 的权限编辑。
- 「仅隐藏」依赖插件自身的 transform 与状态文件；移除插件后该覆盖不再生效（文件不会被修改）。
- GUI API 仍是 OpenCode Desktop 的 experimental 接口，升级 Desktop 后可能需要跟随调整 contract 版本。

## License

[MIT](LICENSE)
