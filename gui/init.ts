import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import createReader from "./reader"

type Settings = { model: string; auto: boolean; fallback: string; glossary: string }
type Snapshot = { text: string; status: string; model: string; info?: string }
type Entry = { text: string; model: string; at: number }
type Methods = {
  getSettings: Settings
  setSettings: { ok: boolean }
  snapshot: Snapshot
  translate: { ok: boolean; text: string }
  stop: { ok: boolean }
  history: { entries: Entry[] }
  models: { models: { providerID: string; id: string; name: string }[] }
}

export default plugin.defineWindow((ctx) => {
  const server = ctx.GetService("Server")
  const sessions = ctx.GetService("Sessions")
  const layout = ctx.GetService("Layout")
  const changed = ctx.CreateSignal()
  const reader = createReader(ctx, () => changed.Fire())
  const glossary = ctx.CreateEditor()
  const fallback = ctx.CreateEditor()
  let model = ""
  let options: UiSelectOption[] = []
  let settings: Settings | undefined
  let session = ""
  let generation = 0
  let revision = 0
  let request = 0
  let saving = false
  let switching = false
  let sending = false
  let note = ""
  let snapshot: Snapshot | undefined
  let page: "translate" | "settings" | "history" | "appearance" | "confirm" = "translate"
  let history: Entry[] | undefined

  async function call<K extends keyof Methods>(method: K, input: Record<string, unknown> = {}): Promise<Methods[K]> {
    if (!server.IsLocal()) throw new Error("Local plugin server required")
    const response = await server.RpcAsync<Methods[K] | { output: Methods[K] }>("retc", method, input)
    const data = response.json
    if (!response.ok || !data || typeof data !== "object") throw new Error("RETC unavailable")
    return "output" in data ? data.output : data
  }

  function connect(id: string) {
    const turn = ++generation
    session = id
    sending = saving = switching = false
    if (reader.selected()) reader.finish(false)
    note = ""
    page = "translate"
    settings = snapshot = history = undefined
    options = []
    model = ""
    fallback.SetText("")
    glossary.SetText("")
    changed.Fire()
    if (!id) return
    const start = revision
    task.spawn(async () => {
      try {
        const result = await call("getSettings")
        if (turn !== generation) return
        settings = result
        model = result.model
        fallback.SetText(result.fallback || "")
        glossary.SetText(result.glossary || "")
        options = [{ label: model, value: model }]
        changed.Fire()
        const previous = await call("snapshot", { sessionID: id })
        if (turn === generation && start === revision) snapshot = previous
      } catch {
        if (turn === generation) note = "连接失败，请检查本地 RETC 服务和插件权限。"
      }
      if (turn === generation) changed.Fire()
    })
  }

  function openSettings() {
    if (!settings || switching) return
    page = "settings"
    model = settings.model
    fallback.SetText(settings.fallback)
    glossary.SetText(settings.glossary)
    note = ""
    changed.Fire()
    const turn = generation
    task.spawn(async () => {
      try {
        const result = await call("models")
        if (turn !== generation || page !== "settings") return
        const choices: UiSelectOption[] = []
        for (const m of result.models) {
          const value = m.providerID + "/" + m.id
          choices.push({ value, label: value })
        }
        if (!choices.some(o => o.value === model)) choices.unshift({ label: model, value: model })
        options = choices
      } catch {
        if (turn === generation && page === "settings") note = "模型列表加载失败，请检查 OpenCode 的模型设置。"
      }
      if (turn === generation) changed.Fire()
    })
  }

  function save() {
    if (saving || !settings || !model) return
    const turn = generation
    const value = { model, fallback: fallback.Text().trim(), glossary: glossary.Text().trim() }
    if (value.glossary.length > 1500 || value.fallback.length > 300) {
      note = "术语表最多 1500 字符，备用列表最多 300 字符。"
      changed.Fire()
      return
    }
    saving = true
    note = ""
    changed.Fire()
    task.spawn(async () => {
      try {
        const saved = await call("setSettings", value)
        if (turn !== generation) return
        if (!saved.ok) throw new Error("Not saved")
        settings = { ...value, auto: !!settings?.auto }
        page = "translate"
        note = "设置已保存。"
      } catch {
        if (turn === generation) note = "未能保存，请重试。"
      }
      if (turn !== generation) return
      saving = false
      changed.Fire()
    })
  }

  function openHistory() {
    page = "history"
    const turn = generation
    history = undefined
    note = ""
    changed.Fire()
    task.spawn(async () => {
      try {
        const result = await call("history", { sessionID: session })
        if (turn === generation && page === "history") history = result.entries
      } catch {
        if (turn === generation && page === "history") note = "读取本次会话的译文记录失败。"
      }
      if (turn === generation) changed.Fire()
    })
  }

  function send(method: "translate" | "stop") {
    if (!settings || switching || !session || (method === "translate" && (sending || settings.auto))) return
    const turn = generation
    const ticket = ++request
    const id = session
    sending = method === "translate"
    note = ""
    changed.Fire()
    task.spawn(async () => {
      try {
        const result = await call(method, { sessionID: id })
        if (turn !== generation || ticket !== request) return
        if (!result.ok) note = "暂无可翻译的段落，或请求失败。请检查模型和额度。"
        else if (method === "stop") note = "已停止当前段落的翻译。已发送的内容无法撤回。"
        const start = revision
        const fresh = await call("snapshot", { sessionID: id })
        if (turn === generation && ticket === request && start === revision) snapshot = fresh
      } catch {
        if (turn === generation && ticket === request) note = "请求未完成，请检查本地服务。"
      }
      if (turn !== generation || ticket !== request) return
      sending = false
      changed.Fire()
    })
  }

  // Mode is a server-wide preference. Model edits must never overwrite it.
  function requestMode(auto: boolean) {
    if (!settings || switching || saving || auto === settings.auto) return
    if (!auto) return switchMode(false)
    note = ""
    page = "confirm"
    changed.Fire()
  }

  function switchMode(auto: boolean) {
    if (!settings || switching || saving || auto === settings.auto) return
    const turn = generation
    if (auto && page !== "confirm") return
    page = "translate"
    switching = true
    note = ""
    changed.Fire()
    task.spawn(async () => {
      try {
        const saved = await call("setSettings", { auto })
        if (turn !== generation || !settings) return
        if (!saved.ok) throw new Error("Mode not saved")
        settings = { ...settings, auto }
        request++
        sending = false
        const start = revision
        const latest = await call("snapshot", { sessionID: session })
        if (turn === generation && start === revision) snapshot = latest
      } catch {
        if (turn === generation) {
          try {
            const actual = await call("getSettings")
            if (turn === generation) settings = actual
          } catch {
            if (turn === generation) settings = undefined
          }
          if (turn === generation) note = "未能确认切换结果，请刷新查看当前模式。"
        }
      } finally {
        if (turn === generation) {
          switching = false
          changed.Fire()
        }
      }
    })
  }

  server.OnEvent<{ auto: boolean; model: string }>("rpc.retc.mode").Connect(event => {
    if (event.type !== "rpc.retc.mode" || !settings || !server.IsLocal()) return
    const data = event.data
    if (!data || typeof data.auto !== "boolean" || !data.model) return
    if (page === "confirm") page = "translate"
    settings = { ...settings, auto: data.auto, model: data.model }
    request++
    sending = false
    changed.Fire()
  })

  server.OnEvent<Snapshot & { sessionID: string }>("rpc.retc.reasoning").Connect(event => {
    if (event.type !== "rpc.retc.reasoning" || !event.data || event.data.sessionID !== session) return
    revision++
    snapshot = event.data
    changed.Fire()
  })
  sessions.RoutedChanged.Connect(value => {
    if (session !== (value?.id || "")) connect(value?.id || "")
  })
  server.Connected.Connect(online => connect(online ? sessions.Routed()?.id || "" : ""))
  connect(sessions.Routed()?.id || "")

  const hint = (text: string) => ui.text(text, { size: 12, lineHeight: 18, wrap: true, color: "text-muted" })
  function back() {
    if (saving) return
    if (page === "appearance" && reader.selected()) {
      reader.finish(false)
      return
    }
    page = "translate"
    note = ""
    changed.Fire()
  }
  function icon(key: string, name: IconName, label: string, press: () => void, disabled = false) {
    return ui.iconButton({ key: "retc-" + key, icon: name, variant: "ghost", size: "normal",
      label, help: label, onPress: press, disabled })
  }
  function toolbar(p: PanelProps) {
    const picking = page === "appearance" && !!reader.selected()
    if (page !== "translate") return ui.row({ align: "center", px: 8, py: 9, gap: 6 }, [
      icon("back", "arrow-left", picking ? "取消调色，返回阅读外观" : "返回译文", back, saving),
      ui.text(page === "confirm" ? "开启自动翻译？" : page === "history" ? "译文记录" : page === "settings" ? "翻译设置" : picking ? ({ bg: "调整背景色", fg: "调整文字色", border: "调整边框色" })[reader.selected()!] : "阅读外观", { weight: "medium" }),
      ui.spacer({ grow: 1 }),
      page === "settings" && icon("save", "check", "保存翻译设置", save, saving || !model),
      picking && icon("done-color", "check", "保存为自定义配色", () => reader.finish(true), !reader.valid()),
      page === "appearance" && !picking && icon("reset", "outline-reset", "恢复默认外观", () => reader.reset(p)),
    ])
    const busy = sending || snapshot?.status === "live"
    const width = reader.width.action(p)
    return ui.row({ align: "center", gap: 4, px: 8, py: 9, wrap: true }, [
      busy ? icon("stop", "stop", settings?.auto ? "只停止这一段，下一段继续自动翻译" : "停止当前翻译", () => send("stop"), !settings || switching)
        : !settings?.auto && icon("translate", "translate", "翻译本会话最新一段，服务商可能计费",
          () => send("translate"), !settings || switching),
      icon("history", "clock", "本次会话的译文记录", openHistory, !settings || switching),
      icon("refresh", "refresh", "重新连接并刷新译文", () => connect(session), switching),
      ui.spacer({ grow: 1 }),
      width && icon("width", width.icon, width.label, width.press),
      icon("appearance", "outline-text", "阅读外观", () => { page = "appearance"; note = ""; changed.Fire() }, switching),
      icon("settings", "settings-gear", "翻译设置", openSettings, !settings || switching),
    ])
  }
  function renderSettings() {
    return ui.frame({ grow: 1, scrollY: true, px: 14, pt: 8, pb: 16, gap: 10 }, [
      ui.text("翻译模型", { size: 13, weight: "medium" }),
      ui.select({ key: "retc-model", label: "翻译模型", options, value: model, disabled: saving, onChange: e => {
        if (e.value && options.some(o => o.value === e.value)) model = e.value
        changed.Fire()
      } }),
      model.startsWith("zhipuai/") && hint("智谱备用模型，逗号分隔。清空后不再回退。"),
      model.startsWith("zhipuai/") && ui.field({ editor: fallback, disabled: saving, label: "智谱备用模型" }),
      ui.text("术语表", { size: 13, weight: "medium" }),
      ui.field({ key: "retc-glossary", editor: glossary, disabled: saving, multiline: true, h: 96, placeholder: "例如  workspace = 工作区" }),
      hint("术语会随原文一起发给翻译模型。请勿填写隐私信息。"),
      ui.divider(),
      hint("点对勾保存，返回则取消。手动和自动模式在译文页切换。"),
    ])
  }

  function renderConfirmation() {
    const turn = generation
    const modelAtPrompt = settings?.model
    return ui.frame({ grow: 1, scrollY: true, px: 14, pt: 8, pb: 12, gap: 12 }, [
      ui.text("当前仍是手动模式", { size: 13, weight: "medium" }),
      ui.text("开启后，本地服务会把所有会话的新思考内容和术语表自动发送给以下模型。", { wrap: true, lineHeight: 20 }),
      ui.text(modelAtPrompt || "", { weight: "semibold", wrap: true }),
      ui.text("不会补发旧内容。关闭侧栏后仍会继续，服务商可能计费。", { wrap: true, lineHeight: 20 }),
      ui.row({ justify: "end", wrap: true, gap: 8 }, [
        ui.button({ key: "retc-decline", text: "保持手动", variant: "ghost-muted", onPress: back }),
        ui.button({ key: "retc-approve", text: "开启自动翻译", variant: "ghost", icon: "check",
          onPress: () => {
            if (turn === generation && settings?.model === modelAtPrompt) switchMode(true)
          },
        }),
      ]),
    ])
  }

  function renderHistory() {
    return ui.frame({ key: "history-" + session, grow: 1, scrollY: true, gap: 16, pad: 14 },
      history?.length ? history.map(entry => ui.col({ gap: 5 }, [
        hint(entry.model), ui.frame({ ...reader.paper(), pad: 8 }, [reader.body(entry.text)]),
      ])) : [hint(history ? "本次会话还没有译文记录。" : "正在读取记录…")])
  }

  function renderTranslation() {
    const busy = sending || snapshot?.status === "live"
    const auto = settings?.auto === true
    const current = settings?.model || ""
    const instruction = !auto ? "点左上角的翻译图标，只发送当前会话最新一段。"
      : snapshot?.status === "stopped" ? "本段已停止。下一段仍会自动翻译。"
      : "所有会话的新思考段都会发送，关闭侧栏后仍继续。"
    const modeLabel = (text: string, selected: boolean) => ui.text(text, {
      size: 12, weight: selected ? "semibold" : "regular", color: selected ? "text-strong" : "text-weak",
    })
    return ui.col({ grow: 1 }, [
      settings && ui.row({ align: "center", px: 14, pt: 8, pb: 4, gap: 7 }, [
        modeLabel("手动", !auto),
        ui.switch({ key: "retc-auto", label: "自动翻译", checked: auto, disabled: switching,
          help: auto ? "关闭自动翻译，切回手动" : "切换到自动翻译，开启前会询问",
          onChange: e => { if (typeof e.checked === "boolean") requestMode(e.checked) } }),
        modeLabel("自动", auto),
        ui.text(current, { grow: 1, shrink: true, textAlign: "end", truncate: true, size: 12, color: "text-weak", help: current }),
      ]),
      settings && ui.row({ px: 14, pb: 6 }, [hint(switching ? "正在确认翻译模式…" : instruction)]),
      !!snapshot?.info && ui.row({ px: 14, pb: 6 }, [
        hint(snapshot.model === current ? snapshot.info : snapshot.model + " · " + snapshot.info),
      ]),
      snapshot?.status === "error" && ui.row({ px: 14, pb: 6 }, [hint("翻译失败，请核对模型、权限与额度。")]),
      ui.frame({ ...reader.paper(), key: "body-" + session, grow: 1, scrollY: true, stickBottom: true,
        px: 14, pt: 10, pb: 16 }, [
        reader.body(snapshot?.text || (busy ? "正在翻译…" : "等待当前会话提供可见的思考文本。")),
      ]),
    ])
  }

  ctx.AddCommand({ id: "toggle", title: "RETC · 思考译文", slash: { name: "retc" },
    run: () => layout.TogglePanel("main") })
  ctx.AddPanel({
    id: "main", title: "思考译文", icon: "translate", launcher: true, width: 360,
    mobile: { title: "思考译文", icon: "translate", order: 50, kind: "menu" },
    onFocus: p => reader.width.focus(p.sessionId),
    onClose: p => reader.width.close(p.sessionId),
    render: (view, p) => {
      reader.width.enter(p)
      const version = [changed.Version(), p.width, p.active, p.placement, p.pane, p.compact].join("/")
      return view.Memo("retc-" + p.sessionId, version, () => {
        if (!p.sessionId) return hint("请先打开会话。")
        if (p.sessionId !== session) {
          return icon("connect", "refresh", "连接当前会话", () => connect(p.sessionId))
        }
        return ui.col({ w: "full", h: "full" }, [
          toolbar(p),
          ui.divider({ color: "border-weak" }),
          !!note && ui.row({ px: 14, py: 5 }, [hint(note)]),
          page === "confirm" ? renderConfirmation() : page === "appearance" ? reader.controls(p) : page === "settings" ? renderSettings()
            : page === "history" ? renderHistory() : renderTranslation(),
        ])
      })
    },
  })
})
