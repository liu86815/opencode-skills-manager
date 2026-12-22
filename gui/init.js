const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

module.exports = plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Layout = ctx.GetService("Layout")
  const changed = ctx.CreateSignal()
  const search = ctx.CreateEditor("")

  let skills = []
  let configPath = ""
  let enabledCount = 0
  let loading = false
  let loaded = false
  let error = ""
  let filter = "all"
  let busy = new Set()
  let requestToken = 0
  let refreshTimer = null

  search.Changed.Connect(() => {
    changed.Fire()
  })

  function unwrap(json) {
    if (json && typeof json === "object" && json.output && typeof json.output === "object") {
      return json.output
    }
    return json
  }

  function applyState(json) {
    json = unwrap(json)
    if (!json || !Array.isArray(json.skills)) {
      error = "服务器返回了无法识别的技能列表"
      return
    }
    skills = json.skills
    configPath = typeof json.configPath === "string" ? json.configPath : ""
    enabledCount = typeof json.enabledCount === "number" ? json.enabledCount : skills.filter((s) => s.enabled).length
    error = ""
    loaded = true
  }

  function responseError(res) {
    if (!res) return "没有收到服务器响应"
    const body = unwrap(res.json)
    if (body && typeof body === "object") {
      if (typeof body.message === "string" && body.message) return body.message
      if (typeof body.error === "string" && body.error) return body.error
      if (body.data && typeof body.data.message === "string" && body.data.message) return body.data.message
    }
    if (typeof res.error === "string" && res.error) return res.error
    if (typeof res.text === "string" && res.text && res.text.length < 300) return res.text
    return `请求失败${res.status ? `（${res.status}）` : ""}`
  }

  async function load(force) {
    if (!Server.IsLive()) {
      loading = false
      error = "OpenCode 服务器尚未连接"
      changed.Fire()
      return
    }
    if (loading && !force) return
    const token = ++requestToken
    loading = true
    changed.Fire()
    try {
      const res = await Server.RpcAsync("skills-manager", "list", {})
      if (token !== requestToken) return
      if (res && res.ok) {
        applyState(res.json)
      } else {
        error = responseError(res)
      }
    } catch (err) {
      if (token !== requestToken) return
      error = err && err.message ? err.message : String(err)
    } finally {
      if (token === requestToken) {
        loading = false
        changed.Fire()
      }
    }
  }

  function scheduleRefresh() {
    if (refreshTimer !== null) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      task.spawn(async () => {
        await load(true)
      })
    }, 200)
  }

  async function setEnabled(skill, enabled) {
    if (!Server.IsLive()) {
      error = "OpenCode 服务器尚未连接"
      changed.Fire()
      return
    }
    if (busy.has(skill.id)) return
    busy.add(skill.id)
    changed.Fire()
    try {
      const res = await Server.RpcAsync("skills-manager", "toggle", { id: skill.id, enabled })
      if (res && res.ok) {
        applyState(res.json)
      } else {
        error = responseError(res)
      }
    } catch (err) {
      error = err && err.message ? err.message : String(err)
    } finally {
      busy.delete(skill.id)
      changed.Fire()
    }
  }

  function visibleSkills() {
    const query = search.Text().trim().toLowerCase()
    return skills.filter((skill) => {
      if (filter === "enabled" && !skill.enabled) return false
      if (filter === "disabled" && skill.enabled) return false
      if (!query) return true
      const haystack = `${skill.id}\n${skill.name}\n${skill.description}\n${skill.path}`.toLowerCase()
      return haystack.includes(query)
    })
  }

  function skillRow(view, skill) {
    const title = skill.name || skill.id
    const content = [
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.text(title, {
          size: 13,
          weight: "semibold",
          color: "text-strong",
          grow: 1,
          truncate: true,
        }),
        ...(skill.name && skill.name !== skill.id
          ? [ui.text(skill.id, { size: 10, color: "text-faint", mono: true, noWrap: true })]
          : []),
      ]),
      ui.text(skill.description || "（这个技能没有提供描述）", {
        size: 12,
        color: "text-weak",
        wrap: true,
      }),
    ]

    return ui.row(
      {
        key: `skill-${skill.id}`,
        w: "full",
        align: "start",
        gap: 10,
        px: 12,
        py: 10,
        fill: skill.enabled ? "surface-1" : "bg-weak",
        border: "border-weak",
        borderWidth: 1,
        radius: 10,
        shrink: false,
      },
      [
        ui.col(
          {
            grow: 1,
            shrink: true,
            minW: 0,
            gap: 4,
            opacity: skill.enabled ? 1 : 0.55,
          },
          content,
        ),
        ui.switch({
          key: `switch-${skill.id}`,
          checked: skill.enabled === true,
          disabled: busy.has(skill.id) || loading,
          label: `${skill.enabled ? "停用" : "启用"} ${title}`,
          onChange: view.Handler(async (event) => {
            await setEnabled(skill, event.checked === true)
          }),
        }),
      ],
    )
  }

  function renderBody(view) {
    const children = []

    children.push(
      ui.row({ w: "full", align: "center", gap: 8, shrink: false }, [
        ui.icon("post-skill", { size: 16, color: "icon-weak" }),
        ui.col({ grow: 1, minW: 0, gap: 1 }, [
          ui.text("技能管理", { size: 14, weight: "semibold", color: "text-strong" }),
          ui.text(`${enabledCount} 个启用 · ${Math.max(skills.length - enabledCount, 0)} 个停用`, {
            size: 11,
            color: "text-faint",
          }),
        ]),
      ]),
    )

    children.push(
      ui.row({ w: "full", align: "center", gap: 6, shrink: false }, [
        ui.field({
          key: "skill-search",
          editor: search,
          placeholder: "搜索技能名称或作用…",
          clearable: true,
          size: "small",
          grow: 1,
          minW: 0,
        }),
        ui.button({
          text: "刷新",
          icon: "refresh",
          size: "small",
          variant: "ghost",
          loading,
          disabled: loading,
          onPress: view.Handler(async () => {
            await load(true)
          }),
        }),
      ]),
    )

    children.push(
      ui.segmented({
        key: "skill-filter",
        value: filter,
        items: [
          { id: "all", label: "全部" },
          { id: "enabled", label: "已启用" },
          { id: "disabled", label: "已停用" },
        ],
        onChange: view.Handler((event) => {
          filter = event.value || "all"
          changed.Fire()
        }),
      }),
    )

    if (error) {
      children.push(
        ui.box(
          {
            w: "full",
            px: 10,
            py: 8,
            fill: "status-danger-bg",
            border: "status-danger",
            borderWidth: 1,
            radius: 8,
            shrink: false,
          },
          [
            ui.text("操作未完成", { size: 11, weight: "semibold", color: "status-danger-strong" }),
            ui.text(error, { size: 11, color: "status-danger-strong", wrap: true }),
          ],
        ),
      )
    }

    const items = visibleSkills()
    if (!loaded && loading) {
      children.push(
        ui.row(
          { w: "full", grow: 1, align: "center", justify: "center", gap: 8 },
          [ui.loader({ size: 14 }), ui.text("正在读取技能…", { size: 12, color: "text-weak" })],
        ),
      )
    } else if (items.length === 0) {
      const message =
        skills.length === 0
          ? "当前没有发现任何技能。"
          : "没有匹配的技能，试试调整搜索内容或筛选条件。"
      children.push(
        ui.row(
          { w: "full", grow: 1, align: "center", justify: "center", px: 16 },
          [ui.text(message, { size: 12, color: "text-weak", wrap: true, textAlign: "center" })],
        ),
      )
    } else {
      children.push(
        ui.col(
          {
            w: "full",
            grow: 1,
            minH: 0,
            gap: 8,
            scrollY: true,
            pb: 6,
          },
          items.map((skill) => skillRow(view, skill)),
        ),
      )
    }

    children.push(
      ui.col({ w: "full", gap: 3, shrink: false }, [
        ui.text("停用的技能会对模型隐藏，也无法被加载。开关写入 opencode.json 的 permissions 规则，保存后立即生效。", {
          size: 10,
          color: "text-faint",
          wrap: true,
        }),
        ...(configPath
          ? [ui.text(configPath, { size: 10, color: "text-faint", mono: true, truncate: true })]
          : []),
      ]),
    )

    return ui.col(
      {
        w: "full",
        h: "full",
        grow: 1,
        minH: 0,
        pad: 12,
        gap: 10,
        fill: "bg-base",
      },
      children,
    )
  }

  ctx.AddPanel({
    id: "skills",
    title: "技能管理",
    description: "查看技能作用并启用或停用",
    icon: "post-skill",
    order: 20,
    width: 420,
    mobile: { title: "技能管理", order: 20, kind: "drawer", icon: "post-skill" },
    onFocus: () => {
      scheduleRefresh()
    },
    render: (view, props) => {
      const version = [
        "skills-panel",
        changed.Version(),
        search.Version(),
        props.active ? "1" : "0",
        loading ? "1" : "0",
        error,
        filter,
        busy.size,
        skills.length,
        enabledCount,
      ].join(":")
      return view.Memo("skills-panel", version, () => renderBody(view))
    },
  })

  ctx.AddCommand({
    id: "open",
    title: "技能管理：打开面板",
    description: "查看每个技能的作用并启用或停用",
    keywords: "skill skills 技能 开关 启用 停用 管理",
    group: "view",
    slash: { name: "skills-manage" },
    run: () => {
      Layout.OpenPanel("skills")
    },
  })

  ctx.AddTitlebarItem({
    id: "open-skills",
    alwaysInTitlebar: true,
    show: () => ({ label: "技能", title: "技能管理", icon: "post-skill" }),
    run: () => {
      Layout.TogglePanel("skills")
    },
  })

  Server.Connected.Connect((online) => {
    if (online) {
      scheduleRefresh()
    } else {
      error = "OpenCode 服务器尚未连接"
      changed.Fire()
    }
  })

  Server.OnEvent("skill.updated", { allServers: true }).Connect(() => {
    scheduleRefresh()
  })

  Server.OnEvent("config.updated", { allServers: true }).Connect(() => {
    scheduleRefresh()
  })

  task.spawn(async () => {
    await load(true)
  })
})
