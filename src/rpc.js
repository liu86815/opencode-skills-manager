import { Rpc } from "@opencode/plugin/rpc"

const skillSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    description: { type: "string" },
    path: { type: "string" },
    enabled: { type: "boolean" },
  },
  required: ["id", "name", "description", "path", "enabled"],
  additionalProperties: false,
}

const stateSchema = {
  type: "object",
  properties: {
    skills: { type: "array", items: skillSchema },
    configPath: { type: "string" },
    enabledCount: { type: "number" },
    total: { type: "number" },
  },
  required: ["skills", "configPath", "enabledCount", "total"],
  additionalProperties: false,
}

const configErrorSchema = {
  type: "object",
  properties: { message: { type: "string" } },
  required: ["message"],
  additionalProperties: false,
}

export const SkillsManagerRpc = Rpc.define({
  id: "skills-manager",
  methods: {
    list: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: stateSchema,
      errors: {
        config_error: configErrorSchema,
      },
    },
    toggle: {
      input: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1 },
          enabled: { type: "boolean" },
        },
        required: ["id", "enabled"],
        additionalProperties: false,
      },
      output: stateSchema,
      errors: {
        config_error: configErrorSchema,
        not_found: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
      },
    },
  },
  events: {},
})
