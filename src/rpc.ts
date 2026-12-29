import { Rpc } from "@opencode/plugin/rpc"

export const Retc = Rpc.define({
  id: "retc",
  methods: {
    snapshot: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          text: { type: "string" },
          status: { type: "string" },
          model: { type: "string" },
          info: { type: "string" },
        },
        required: ["text", "status", "model"],
        additionalProperties: false,
      },
    },
    models: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          models: {
            type: "array",
            items: {
              type: "object",
              properties: {
                providerID: { type: "string" },
                id: { type: "string" },
                name: { type: "string" },
              },
              required: ["providerID", "id", "name"],
              additionalProperties: false,
            },
          },
        },
        required: ["models"],
        additionalProperties: false,
      },
    },
    getSettings: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { model: { type: "string" }, auto: { type: "boolean" }, fallback: { type: "string" }, glossary: { type: "string" } },
        required: ["model", "auto"],
        additionalProperties: false,
      },
    },
    setSettings: {
      input: {
        type: "object",
        properties: { model: { type: "string" }, auto: { type: "boolean" }, fallback: { type: "string" }, glossary: { type: "string" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    translate: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, text: { type: "string" } },
        required: ["ok", "text"],
        additionalProperties: false,
      },
    },
    stop: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    history: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          entries: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                at: { type: "number" },
                text: { type: "string" },
                model: { type: "string" },
              },
              required: ["id", "at", "text", "model"],
              additionalProperties: false,
            },
          },
        },
        required: ["entries"],
        additionalProperties: false,
      },
    },
  },
  events: {
    mode: {
      schema: {
        type: "object",
        properties: { auto: { type: "boolean" }, model: { type: "string" } },
        required: ["auto", "model"],
        additionalProperties: false,
      },
    },
    reasoning: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          partID: { type: "string" },
          text: { type: "string" },
          stable: { type: "string" },
          preview: { type: "string" },
          info: { type: "string" },
          status: { type: "string" },
          model: { type: "string" },
        },
        required: ["sessionID", "partID", "text", "stable", "preview", "status", "model"],
        additionalProperties: false,
      },
    },
  },
})
