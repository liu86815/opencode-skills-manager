import { Rpc } from "@opencode/plugin/rpc"

const modeSchema = {
  type: "string",
  enum: ["enabled", "hidden", "disabled"],
}

const skillSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    description: { type: "string" },
    path: { type: "string" },
    mode: modeSchema,
  },
  required: ["id", "name", "description", "path", "mode"],
  additionalProperties: false,
}

const stateSchema = {
  type: "object",
  properties: {
    skills: { type: "array", items: skillSchema },
    configPath: { type: "string" },
    enabledCount: { type: "number" },
    hiddenCount: { type: "number" },
    disabledCount: { type: "number" },
    total: { type: "number" },
  },
  required: ["skills", "configPath", "enabledCount", "hiddenCount", "disabledCount", "total"],
  additionalProperties: false,
}

const operationErrorSchema = {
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
        operation_error: operationErrorSchema,
      },
    },
    setMode: {
      input: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1 },
          mode: modeSchema,
        },
        required: ["id", "mode"],
        additionalProperties: false,
      },
      output: stateSchema,
      errors: {
        operation_error: operationErrorSchema,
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
