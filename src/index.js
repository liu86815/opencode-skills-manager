import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Plugin } from "@opencode/plugin"
import { SkillsManagerRpc } from "./rpc.js"

const CONFIG_PATH = path.join(os.homedir(), ".config", "opencode", "opencode.json")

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

function writeConfig(config, indent) {
  const dir = path.dirname(CONFIG_PATH)
  fs.mkdirSync(dir, { recursive: true })
  let mode = 0o600
  try {
    mode = fs.statSync(CONFIG_PATH).mode & 0o777
  } catch {
    // A new file uses the default private mode.
  }
  const text = JSON.stringify(config, null, indent) + "\n"
  const temp = `${CONFIG_PATH}.tmp-${process.pid}-${Date.now()}`
  try {
    fs.writeFileSync(temp, text, { encoding: "utf8", mode })
    fs.chmodSync(temp, mode)
    fs.renameSync(temp, CONFIG_PATH)
  } catch (error) {
    try {
      fs.unlinkSync(temp)
    } catch {
      // Best effort cleanup.
    }
    throw error
  }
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

function isEnabled(id, permissions) {
  let effect = "allow"
  for (const rule of permissions) {
    if (!rule || rule.action !== "skill" || typeof rule.resource !== "string") continue
    if (wildcardMatch(rule.resource, id)) effect = rule.effect
  }
  return effect !== "deny"
}

let writeQueue = Promise.resolve()

function enqueueWrite(task) {
  const run = writeQueue.then(task, task)
  writeQueue = run.catch(() => {})
  return run
}

function setEnabled(id, enabled) {
  return enqueueWrite(() => {
    const { config, indent } = readConfig()
    const permissions = permissionsOf(config)
    const next = permissions.filter((rule) => {
      if (!rule || rule.action !== "skill" || rule.resource !== id) return true
      return rule.effect !== "deny"
    })
    if (!enabled) {
      next.push({ action: "skill", resource: id, effect: "deny" })
    }
    if (next.length === 0) {
      delete config.permissions
    } else {
      config.permissions = next
    }
    writeConfig(config, indent)
  })
}

async function buildState(ctx) {
  const listed = await ctx.skill.list()
  const rawSkills = Array.isArray(listed) ? listed : Array.isArray(listed?.data) ? listed.data : []
  const { config } = readConfig()
  const permissions = permissionsOf(config)
  const skills = rawSkills
    .map((skill) => {
      const id = String(skill.id)
      return {
        id,
        name: String(skill.name ?? id),
        description: String(skill.description ?? ""),
        path: String(skill.path ?? ""),
        enabled: isEnabled(id, permissions),
      }
    })
    .sort((a, b) => a.id.localeCompare(b.id))

  return {
    skills,
    configPath: CONFIG_PATH,
    enabledCount: skills.filter((skill) => skill.enabled).length,
    total: skills.length,
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

export default Plugin.define({
  id: "skills-manager",
  async setup(ctx) {
    const registration = await ctx.rpc.register(SkillsManagerRpc, {
      list: async (_input, context) => {
        try {
          return await buildState(ctx)
        } catch (error) {
          const message = messageOf(error)
          console.error("[skills-manager] list failed:", message)
          return context.error("config_error", message, { message })
        }
      },
      toggle: async (input, context) => {
        const id = String(input?.id ?? "").trim()
        const enabled = input?.enabled === true
        try {
          const listed = await ctx.skill.list()
          const rawSkills = Array.isArray(listed) ? listed : Array.isArray(listed?.data) ? listed.data : []
          if (!rawSkills.some((skill) => String(skill.id) === id)) {
            return context.error("not_found", `未找到技能 ${id}`, { id })
          }
          setEnabled(id, enabled)
          return await buildState(ctx)
        } catch (error) {
          const message = messageOf(error)
          console.error("[skills-manager] toggle failed:", message)
          return context.error("config_error", message, { message })
        }
      },
    })

    return async () => {
      await registration.dispose()
    }
  },
})
