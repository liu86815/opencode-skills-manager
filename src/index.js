import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Plugin } from "@opencode/plugin"
import { SkillsManagerRpc } from "./rpc.js"

const CONFIG_PATH = path.join(os.homedir(), ".config", "opencode", "opencode.json")
const STATE_PATH = path.join(os.homedir(), ".config", "opencode", "skills-manager-state.json")
const RECONCILE_DELAY_MS = 80

function detectIndent(raw) {
  const match = raw.match(/\n([ \t]+)"/)
  return match ? match[1] : 2
}

function readConfig() {
  let raw
  try {
    raw = fs.readFileSync(CONFIG_PATH, "utf8")
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return { config: {}, indent: 2, existed: false }
    }
    throw error
  }
  if (!raw.trim()) {
    return { config: {}, indent: 2, existed: true }
  }
  let config
  try {
    config = JSON.parse(raw)
  } catch (error) {
    throw new Error(`无法解析 ${CONFIG_PATH}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`${CONFIG_PATH} 的根节点必须是 JSON 对象`)
  }
  return { config, indent: detectIndent(raw), existed: true }
}

function atomicWrite(target, text, mode) {
  const dir = path.dirname(target)
  fs.mkdirSync(dir, { recursive: true })
  const temp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    fs.writeFileSync(temp, text, { encoding: "utf8", mode })
    fs.chmodSync(temp, mode)
    fs.renameSync(temp, target)
  } catch (error) {
    try {
      fs.unlinkSync(temp)
    } catch {
      // Best effort cleanup.
    }
    throw error
  }
}

function writeConfig(config, indent) {
  let mode = 0o600
  try {
    mode = fs.statSync(CONFIG_PATH).mode & 0o777
  } catch {
    // A new file uses the default private mode.
  }
  atomicWrite(CONFIG_PATH, JSON.stringify(config, null, indent) + "\n", mode)
}

function permissionsOf(config) {
  const permissions = config.permissions
  if (permissions === undefined) return []
  if (!Array.isArray(permissions)) {
    throw new Error(`${CONFIG_PATH} 的 permissions 字段不是数组，未做修改`)
  }
  return permissions
}

function wildcardMatch(pattern, value) {
  const escaped = String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".")
  return new RegExp(`^${escaped}$`).test(value)
}

function isPermissionAllowed(id, permissions) {
  let effect = "allow"
  for (const rule of permissions) {
    if (!rule || rule.action !== "skill" || typeof rule.resource !== "string") continue
    if (wildcardMatch(rule.resource, id)) effect = rule.effect
  }
  return effect !== "deny"
}

let operationQueue = Promise.resolve()

function enqueue(task) {
  const run = operationQueue.then(task, task)
  operationQueue = run.catch(() => {})
  return run
}

function normalizeOverrides(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out = {}
  for (const [id, value] of Object.entries(raw)) {
    if (typeof value === "boolean") out[id] = value
  }
  return out
}

function readOverridesRaw() {
  try {
    return fs.readFileSync(STATE_PATH, "utf8")
  } catch (error) {
    if (error && error.code === "ENOENT") return ""
    throw error
  }
}

function parseOverrides(raw) {
  if (!raw || !raw.trim()) return {}
  try {
    return normalizeOverrides(JSON.parse(raw))
  } catch (error) {
    console.error("[skills-manager] failed to parse state file:", messageOf(error))
    return {}
  }
}

function writeOverrides(overrides) {
  let mode = 0o600
  try {
    mode = fs.statSync(STATE_PATH).mode & 0o777
  } catch {
    // A new file uses the default private mode.
  }
  atomicWrite(STATE_PATH, JSON.stringify(overrides, null, 2) + "\n", mode)
}

function setPermissionDeny(id, disabled) {
  const { config, indent } = readConfig()
  const permissions = permissionsOf(config)
  const before = JSON.stringify(config.permissions ?? null)
  const next = permissions.filter((rule) => {
    if (!rule || rule.action !== "skill" || rule.resource !== id) return true
    return rule.effect !== "deny"
  })
  if (disabled) {
    next.push({ action: "skill", resource: id, effect: "deny" })
  }
  if (next.length === 0) {
    delete config.permissions
  } else {
    config.permissions = next
  }
  const after = JSON.stringify(config.permissions ?? null)
  if (before !== after) {
    writeConfig(config, indent)
  }
}

function permissionSnapshot() {
  try {
    const { config } = readConfig()
    return JSON.stringify(permissionsOf(config))
  } catch {
    return "ERR"
  }
}

async function buildState(ctx, catalog) {
  const listed = await ctx.skill.list()
  const rawSkills = Array.isArray(listed) ? listed : Array.isArray(listed?.data) ? listed.data : []
  const { config } = readConfig()
  const permissions = permissionsOf(config)
  const entries =
    catalog && catalog.size > 0
      ? Array.from(catalog.values())
      : rawSkills.map((skill) => {
          const id = String(skill.id)
          return {
            id,
            name: String(skill.name ?? id),
            description: String(skill.description ?? ""),
            path: String(skill.path ?? ""),
            hidden: skill.autoinvoke === false,
          }
        })

  const skills = entries
    .map((entry) => {
      let mode = "enabled"
      if (!isPermissionAllowed(entry.id, permissions)) {
        mode = "disabled"
      } else if (entry.hidden) {
        mode = "hidden"
      }
      return {
        id: entry.id,
        name: entry.name,
        description: entry.description,
        path: entry.path,
        mode,
      }
    })
    .sort((a, b) => a.id.localeCompare(b.id))

  const count = (mode) => skills.filter((skill) => skill.mode === mode).length
  return {
    skills,
    configPath: CONFIG_PATH,
    enabledCount: count("enabled"),
    hiddenCount: count("hidden"),
    disabledCount: count("disabled"),
    total: skills.length,
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

export default Plugin.define({
  id: "skills-manager",
  async setup(ctx) {
    let disposed = false
    let transform
    let catalog = new Map()
    let lastRaw = ""
    let lastPermSig = ""
    let lastSeenCount = -1
    let reconcileTimer = null
    let reconciling = false
    let reconcileQueued = false
    const controller = new AbortController()

    const applyTransform = (editor) => {
      let raw = ""
      try {
        raw = readOverridesRaw()
      } catch {
        raw = ""
      }
      let permissions = []
      let permSig = "ERR"
      try {
        const { config } = readConfig()
        permissions = permissionsOf(config)
        permSig = JSON.stringify(permissions)
      } catch {
        permissions = []
        permSig = "ERR"
      }
      lastRaw = raw
      lastPermSig = permSig
      const overrides = parseOverrides(raw)
      const skills = editor.list()
      lastSeenCount = skills.length
      const nextCatalog = new Map()
      const snapshot = skills.map((skill) => ({
        id: String(skill.id),
        skill,
        override: overrides[String(skill.id)],
      }))
      for (const entry of snapshot) {
        let autoinvoke = entry.skill.autoinvoke
        if (entry.override === true) {
          editor.update(entry.id, (draft) => {
            draft.autoinvoke = true
          })
          autoinvoke = true
        } else if (entry.override === false) {
          editor.update(entry.id, (draft) => {
            draft.autoinvoke = false
          })
          autoinvoke = false
        }
        nextCatalog.set(entry.id, {
          id: entry.id,
          name: String(entry.skill.name ?? entry.id),
          description: String(entry.skill.description ?? ""),
          path: String(entry.skill.path ?? ""),
          hidden: autoinvoke === false,
        })
        if (!isPermissionAllowed(entry.id, permissions)) {
          editor.remove(entry.id)
        }
      }
      catalog = nextCatalog
    }

    transform = await ctx.skill.transform(applyTransform)

    // Config skill plugins register their own transforms after async source scans.
    // Move ours to the end once they have contributed their skills so directory
    // skills are visible to the transform too.
    async function ensureTransformLast() {
      const listed = await ctx.skill.list()
      const rawSkills = Array.isArray(listed) ? listed : Array.isArray(listed?.data) ? listed.data : []
      if (rawSkills.length <= lastSeenCount) return false
      const old = transform
      await old.dispose()
      transform = await ctx.skill.transform(applyTransform)
      return true
    }

    async function reconcile() {
      if (disposed) return
      if (reconciling) {
        reconcileQueued = true
        return
      }
      reconciling = true
      try {
        let raw = ""
        try {
          raw = readOverridesRaw()
        } catch {
          raw = ""
        }
        const permSig = permissionSnapshot()
        const reordered = await ensureTransformLast()
        if (reordered || raw !== lastRaw || permSig !== lastPermSig) {
          await ctx.skill.reload()
          await ctx.skill.list()
        }
      } catch (error) {
        console.error("[skills-manager] reconcile failed:", messageOf(error))
      } finally {
        reconciling = false
        if (reconcileQueued) {
          reconcileQueued = false
          scheduleReconcile()
        }
      }
    }

    function scheduleReconcile() {
      if (disposed || reconcileTimer !== null) return
      reconcileTimer = setTimeout(() => {
        reconcileTimer = null
        void reconcile()
      }, RECONCILE_DELAY_MS)
    }

    const registration = await ctx.rpc.register(SkillsManagerRpc, {
      list: async (_input, context) => {
        try {
          await ensureTransformLast()
          return await buildState(ctx, catalog)
        } catch (error) {
          const message = messageOf(error)
          console.error("[skills-manager] list failed:", message)
          return context.error("operation_error", message, { message })
        }
      },
      setMode: async (input, context) => {
        const id = String(input?.id ?? "").trim()
        const mode = input?.mode
        if (!["enabled", "hidden", "disabled"].includes(mode)) {
          return context.error("operation_error", `未知技能状态：${String(mode)}`, {
            message: `未知技能状态：${String(mode)}`,
          })
        }
        try {
          await ensureTransformLast()
          const listed = await ctx.skill.list()
          const rawSkills = Array.isArray(listed) ? listed : Array.isArray(listed?.data) ? listed.data : []
          if (!catalog.has(id) && !rawSkills.some((skill) => String(skill.id) === id)) {
            return context.error("not_found", `未找到技能 ${id}`, { id })
          }
          await enqueue(async () => {
            setPermissionDeny(id, mode === "disabled")
            const nextOverrides = { ...parseOverrides(readOverridesRaw()) }
            if (mode === "enabled") {
              nextOverrides[id] = true
            } else if (mode === "hidden") {
              nextOverrides[id] = false
            } else {
              delete nextOverrides[id]
            }
            writeOverrides(nextOverrides)
            await ensureTransformLast()
            await ctx.skill.reload()
            await ctx.skill.list()
          })
          return await buildState(ctx, catalog)
        } catch (error) {
          const message = messageOf(error)
          console.error("[skills-manager] setMode failed:", message)
          return context.error("operation_error", message, { message })
        }
      },
    })

    void (async () => {
      try {
        for await (const _event of ctx.event.subscribe({
          types: ["skill.updated", "config.updated"],
          signal: controller.signal,
        })) {
          scheduleReconcile()
        }
      } catch (error) {
        if (!disposed) console.error("[skills-manager] event subscription failed:", messageOf(error))
      }
    })()

    scheduleReconcile()

    return async () => {
      disposed = true
      controller.abort()
      if (reconcileTimer !== null) {
        clearTimeout(reconcileTimer)
        reconcileTimer = null
      }
      await registration.dispose()
      if (transform) await transform.dispose()
    }
  },
})
