import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Plugin } from "@opencode/plugin"
import { Retc } from "./rpc.ts"

const DEFAULT_MODEL = "zhipuai/glm-5.3-flash"
const ZHIPU_FALLBACKS = ["glm-5.3-flashx", "glm-5.3-flash"]
const RETIRED_MODELS = ["zhipuai/glm-4.6v", "zhipuai/glm-4.5-air"]
const AUTH = path.join(os.homedir(), ".local", "share", "opencode", "auth.json")
const ZHIPU = "https://open.bigmodel.cn/api/paas/v4/chat/completions"
const RETRY_MS = 800
const SYSTEM = [
  "You translate an AI coding assistant's private reasoning into Simplified Chinese.",
  "Output only the Chinese translation, with no preamble or notes.",
  "Keep code, file paths, commands, identifiers, URLs, numbers and Markdown syntax unchanged.",
  "If the input is already Chinese, return it unchanged.",
].join("\n")

type State = {
  sessionID: string
  partID: string
  text: string
  done: number
  blockStart: number
  closed: { start: number; end: number }[]
  zh: string
  preview: string
  busy: boolean
  complete: boolean
  last: number
  timer?: ReturnType<typeof setTimeout>
}

type Latest = {
  text: string
  status: string
  model: string
}

type HistoryEntry = {
  id: string
  at: number
  text: string
  model: string
}

function boundary(text: string) {
  let index = text.lastIndexOf("\n\n")
  if (index < 120) index = text.lastIndexOf("\n")
  if (index < 120) {
    const match = text.match(/[\s\S]*[。！？]/) || text.match(/[\s\S]*[.!?][\s"')\]]/)
    index = match ? match[0].length : -1
  }
  return index >= 120 ? Math.min(index + 1, 1600) : 0
}

function zhipuKey() {
  const env = process.env.ZHIPUAI_API_KEY
  if (env && env.trim()) return env.trim()
  try {
    const json = JSON.parse(fs.readFileSync(AUTH, "utf8"))
    const key = json?.zhipuai?.key
    return typeof key === "string" ? key.trim() : ""
  } catch {
    return ""
  }
}

function clean(text: string) {
  let out = text
  out = out.replace(/^(?:好的|当然|没问题|以下是|这是|我来)[^\n]{0,60}?[：:]\s*/u, "")
  out = out.replace(/^(?:好的|当然|没问题)[^\n]{0,60}?\n+/u, "")
  out = out.replace(/^-{3,}\s*\n?/, "")
  return out.trimStart()
}

class ZhipuError extends Error {
  code: string

  constructor(message: string, code = "") {
    super(message)
    this.name = "ZhipuError"
    this.code = code
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function zhipuFailure(res: Response) {
  let code = ""
  let message = ""
  try {
    const body = await res.text()
    try {
      const json = JSON.parse(body)
      const detail = json?.error ?? json
      const raw = detail?.code
      code = raw === undefined || raw === null ? "" : String(raw)
      if (typeof detail?.message === "string") message = detail.message
    } catch {
      message = body.slice(0, 200)
    }
  } catch {}
  return { code, message }
}

export async function zhipuTranslate(model: string, text: string, onDelta: (text: string) => void) {
  const key = zhipuKey()
  if (!key) throw new ZhipuError("缺少 zhipuai API key")
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(ZHIPU, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 1,
        top_p: 0.95,
        reasoning_effort: "low",
        stream: true,
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: text },
        ],
      }),
      signal: AbortSignal.timeout(45000),
    })
    if (!res.ok) {
      const info = await zhipuFailure(res)
      const detail = info.message ? `：${info.message}` : ""
      if (info.code === "1113") {
        throw new ZhipuError(`zhipuai 资源包不足（${model}，code 1113）${detail}`, info.code)
      }
      if ((res.status === 429 || info.code === "1305") && attempt === 0) {
        await sleep(RETRY_MS)
        continue
      }
      throw new ZhipuError(`zhipuai HTTP ${res.status}${info.code ? ` code ${info.code}` : ""}${detail}`, info.code)
    }
    if (!res.body) throw new ZhipuError("zhipuai 无响应体")
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    let out = ""
    let last = 0
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let index = buffer.indexOf("\n")
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line.startsWith("data:")) {
          const payload = line.slice(5).trim()
          if (payload && payload !== "[DONE]") {
            try {
              const json = JSON.parse(payload)
              const delta = json?.choices?.[0]?.delta?.content
              if (typeof delta === "string" && delta) {
                out += delta
                const now = Date.now()
                if (now - last >= 120) {
                  last = now
                  onDelta(clean(out))
                }
              }
            } catch {}
          }
        }
        index = buffer.indexOf("\n")
      }
    }
    const zh = clean(out)
    if (!zh) throw new ZhipuError(`zhipuai ${model} 只返回了思考内容，没有译文`, "empty")
    return zh
  }
}

export function zhipuChain(model: string) {
  return [model, ...ZHIPU_FALLBACKS.filter((id) => id !== model)]
}

export default Plugin.define({
  id: "retc",
  async setup(ctx) {
    let settings = { model: DEFAULT_MODEL, auto: false }
    try {
      const saved: any = await ctx.storage.get("settings")
      if (saved) {
        const model =
          typeof saved.model === "string" && saved.model.includes("/") && !RETIRED_MODELS.includes(saved.model)
            ? saved.model
            : DEFAULT_MODEL
        settings = { model, auto: saved.auto === true }
      }
    } catch {}

    const states = new Map<string, State>()
    const latest = new Map<string, Latest>()
    const histories = new Map<string, HistoryEntry[]>()

    const loadHistory = async (sessionID: string) => {
      if (histories.has(sessionID)) return histories.get(sessionID) ?? []
      try {
        const saved: any = await ctx.storage.get("history." + sessionID)
        if (Array.isArray(saved)) {
          histories.set(sessionID, saved)
          return saved
        }
      } catch {}
      histories.set(sessionID, [])
      return []
    }

    const saveEntry = (sessionID: string, entry: HistoryEntry) => {
      if (!entry.text.trim()) return
      const list = histories.get(sessionID) ?? []
      const next = [entry, ...list.filter((item) => item.id !== entry.id)].slice(0, 50)
      histories.set(sessionID, next)
      void ctx.storage.set("history." + sessionID, next).catch(() => {})
    }

    const ref = () => {
      const [providerID, ...rest] = settings.model.split("/")
      return { providerID, id: rest.join("/") }
    }

    const reg = await ctx.rpc.register(Retc as any, {
      snapshot: async (input: any) => {
        const hit = latest.get(input.sessionID)
        if (hit) return hit
        const entries = await loadHistory(input.sessionID)
        const last = entries[0]
        return last ? { text: last.text, status: "done", model: last.model } : { text: "", status: "idle", model: settings.model }
      },
      models: async () => {
        const result: any = await ctx.model.list()
        const list: any[] = Array.isArray(result) ? result : result?.data ?? []
        return {
          models: list.map((model) => ({
            providerID: model.providerID,
            id: model.id,
            name: model.name ?? model.id,
          })),
        }
      },
      getSettings: async () => ({ model: settings.model, auto: settings.auto }),
      setSettings: async (input: any) => {
        const wasAuto = settings.auto
        settings = {
          model: typeof input?.model === "string" && input.model ? input.model : settings.model,
          auto: typeof input?.auto === "boolean" ? input.auto : settings.auto,
        }
        await ctx.storage.set("settings", settings)
        if (wasAuto !== settings.auto) {
          // 切换模式时把水位对齐，免得自动翻译回头重译手动已经译过的内容。
          for (const state of states.values()) {
            if (settings.auto) state.done = state.blockStart
            else {
              state.blockStart = state.done
              state.closed = []
            }
            if (state.text.trim()) void (settings.auto ? pump(state) : emit(state, "raw"))
          }
        }
        return { ok: true }
      },
      translate: async (input: any) => {
        const state = states.get(input?.sessionID)
        if (!state) return { ok: false, text: "" }
        return await translateLatest(state)
      },
      history: async (input: any) => {
        const entries = await loadHistory(input.sessionID)
        return { entries }
      },
    })

    const emit = (state: State, status: string) => {
      // 手动模式下没人翻译，正文位置先放原文，让面板能看见思考在写什么。
      const tail = settings.auto ? "" : state.text.slice(state.blockStart)
      const preview = state.preview || tail
      const view = state.zh + (preview ? (state.zh ? "\n\n" : "") + preview : "")
      latest.set(state.sessionID, { text: view, status, model: settings.model })
      if (status === "done" && state.zh.trim()) {
        saveEntry(state.sessionID, {
          id: state.partID,
          at: Date.now(),
          text: state.zh,
          model: settings.model,
        })
      }
      void reg.events
        .emit("reasoning", {
          sessionID: state.sessionID,
          partID: state.partID,
          text: view,
          stable: state.zh,
          preview: preview,
          status,
          model: settings.model,
        })
        .catch(() => {})
    }

    const prompt = (text: string) => [SYSTEM, "", "Text:", text].join("\n")

    const ask = async (text: string, onDelta: (text: string) => void) => {
      const target = ref()
      if (target.providerID === "zhipuai") {
        const chain = zhipuChain(target.id)
        let last: unknown = new ZhipuError(`zhipuai 没有可用的翻译模型（${target.id}）`)
        for (const id of chain) {
          try {
            return await zhipuTranslate(id, text, onDelta)
          } catch (error) {
            last = error
            onDelta("")
          }
        }
        throw last
      }
      const result = await ctx.experimental.generate.text({ model: target, prompt: prompt(text) })
      const out = clean(result.text)
      onDelta(out)
      return out
    }

    const schedule = (state: State) => {
      if (state.timer) return
      state.timer = setTimeout(() => {
        state.timer = undefined
        void pump(state)
      }, 600)
    }

    const pump = async (state: State) => {
      if (state.busy) return
      const rest = state.text.slice(state.done)
      if (!rest.trim()) {
        if (state.complete) emit(state, "done")
        else schedule(state)
        return
      }
      const final = state.complete || Date.now() - state.last > 2400
      const size = final ? Math.min(rest.length, 3000) : boundary(rest)
      if (size <= 0) {
        schedule(state)
        return
      }
      const chunk = rest.slice(0, size)
      if (!/[A-Za-z\u4e00-\u9fff]{2}/.test(chunk)) {
        state.done += size
        void pump(state)
        return
      }
      state.busy = true
      state.preview = ""
      emit(state, "live")
      try {
        const zh = await ask(chunk, (partial) => {
          state.preview = partial
          emit(state, "live")
        })
        state.done += size
        if (zh.trim()) state.zh = state.zh ? state.zh + "\n\n" + zh : zh
        state.preview = ""
        state.busy = false
        emit(state, state.complete && state.done >= state.text.length ? "done" : "live")
        if (state.done < state.text.length || !state.complete) void pump(state)
      } catch {
        state.preview = ""
        state.busy = false
        emit(state, "error")
      }
    }

    // 手动模式：只记录块边界，不翻译。边界规则和自动模式一致，所以「最新一块」就是
    // 正在写的这一段（凑不到 120 字时退回上一块已完成的）。
    const trackBlocks = (state: State) => {
      for (;;) {
        const rest = state.text.slice(state.blockStart)
        const size = boundary(rest)
        if (size <= 0) return
        state.closed = [...state.closed.slice(-4), { start: state.blockStart, end: state.blockStart + size }]
        state.blockStart += size
      }
    }

    const translateLatest = async (state: State) => {
      if (state.busy) return { ok: false, text: "" }
      trackBlocks(state)
      const tail = state.text.slice(state.blockStart)
      const rich = tail.replace(/\s+/g, "").length >= 30
      const last = state.closed[state.closed.length - 1]
      const chunk = rich ? tail : last ? state.text.slice(last.start, last.end) : tail
      if (!/[A-Za-z\u4e00-\u9fff]{2}/.test(chunk)) return { ok: false, text: "" }
      const end = state.blockStart + (rich ? tail.length : 0)
      state.busy = true
      state.preview = ""
      emit(state, "live")
      try {
        const zh = await ask(chunk, (partial) => {
          state.preview = partial
          emit(state, "live")
        })
        state.busy = false
        state.preview = ""
        if (zh.trim()) state.zh = state.zh ? state.zh + "\n\n" + zh : zh
        if (rich) state.blockStart = Math.max(state.blockStart, end)
        emit(state, "raw")
        return { ok: true, text: zh }
      } catch {
        state.busy = false
        state.preview = ""
        emit(state, "error")
        return { ok: false, text: "" }
      }
    }

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.reasoning.started", "session.reasoning.delta", "session.reasoning.ended"],
          signal: controller.signal,
        })) {
          const data: any = (event as any).data
          if (!data || typeof data.sessionID !== "string") continue
          const sid: string = data.sessionID
          const partID = `${data.assistantMessageID ?? ""}:${data.ordinal ?? 0}`
          let state = states.get(sid)
          if (!state || state.partID !== partID) {
            if (state && state.zh.trim()) {
              saveEntry(sid, { id: state.partID, at: Date.now(), text: state.zh, model: settings.model })
            }
            state = {
              sessionID: sid,
              partID,
              text: "",
              done: 0,
              blockStart: 0,
              closed: [],
              zh: "",
              preview: "",
              busy: false,
              complete: false,
              last: Date.now(),
            }
            states.set(sid, state)
            emit(state, "idle")
          }
          if (event.type === "session.reasoning.started") {
            state.text = ""
          } else if (event.type === "session.reasoning.delta") {
            state.text += typeof data.delta === "string" ? data.delta : ""
          } else {
            state.text = typeof data.text === "string" ? data.text : state.text
            state.complete = true
          }
          state.last = Date.now()
          if (!state.text.trim()) continue
          if (!/[A-Za-z]{3}/.test(state.text)) {
            if (state.complete) emit(state, settings.auto ? "done" : "raw")
            continue
          }
          if (settings.auto) void pump(state)
          else {
            trackBlocks(state)
            emit(state, "raw")
          }
        }
      } catch {}
    })()

    return () => {
      for (const state of states.values()) {
        if (state.zh.trim()) {
          saveEntry(state.sessionID, { id: state.partID, at: Date.now(), text: state.zh, model: settings.model })
        }
      }
      controller.abort()
      void reg.dispose()
    }
  },
})
