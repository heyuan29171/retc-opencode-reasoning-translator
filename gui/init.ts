import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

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
  let sending = false
  let note = ""
  let snapshot: Snapshot | undefined
  let page: "translate" | "settings" | "history" = "translate"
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
    sending = saving = false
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
    page = "settings"
    note = ""
    changed.Fire()
    const turn = generation
    task.spawn(async () => {
      try {
        const result = await call("models")
        if (turn !== generation) return
        const choices: UiSelectOption[] = []
        for (const m of result.models) {
          const value = m.providerID + "/" + m.id
          choices.push({ value, label: value })
        }
        if (!choices.some(o => o.value === model)) choices.unshift({ label: model, value: model })
        options = choices
      } catch {
        if (turn === generation) note = "模型列表加载失败，请检查 OpenCode 的模型设置。"
      }
      if (turn === generation) changed.Fire()
    })
  }

  function save(auto: boolean) {
    if (saving || !settings || !model) return
    const turn = generation
    const value = { model, auto, fallback: fallback.Text().trim(), glossary: glossary.Text().trim() }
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
        settings = value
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
        if (turn === generation) history = result.entries
      } catch {
        if (turn === generation) note = "读取本次会话的译文记录失败。"
      }
      if (turn === generation) changed.Fire()
    })
  }

  function send(method: "translate" | "stop") {
    if (!settings || !session || (method === "translate" && sending)) return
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

  const hint = (text: string) => ui.text(text, { size: 12, wrap: true, color: "text-weak" })
  const back = () => { page = "translate"; note = ""; changed.Fire() }
  function renderSettings() {
    return ui.frame({ grow: 1, scrollY: true, gap: 10 }, [
      ui.text("翻译模型", { weight: "medium" }),
      ui.select({ options, value: model, disabled: saving, onChange: e => {
        if (e.value && options.some(o => o.value === e.value)) model = e.value
        changed.Fire()
      } }),
      model.startsWith("zhipuai/") && hint("智谱备用模型，逗号分隔。清空后不再回退。"),
      model.startsWith("zhipuai/") && ui.field({ editor: fallback, disabled: saving, label: "智谱备用模型" }),
      ui.text("术语表", { weight: "medium" }),
      ui.field({ editor: glossary, disabled: saving, multiline: true, h: 96, placeholder: "例如  workspace = 工作区" }),
      hint("术语会随原文一起发给翻译模型。请勿填写隐私信息。"),
      ui.button({ text: "保存", variant: "primary", disabled: saving, onPress: () => save(!!settings?.auto) }),
      hint("自动模式会持续发送此插件服务收到的各会话思考段，关闭侧栏后仍生效。服务商可能计费。"),
      ui.button({ text: settings?.auto ? "保存并关闭自动翻译" : "保存并开启自动翻译", disabled: saving,
        onPress: () => save(!settings?.auto) }),
    ])
  }

  function renderTranslation() {
    const busy = sending || snapshot?.status === "live"
    return ui.col({ grow: 1, gap: 9 }, [
      ui.row({ gap: 6, wrap: true }, [
        ui.button({ text: busy ? "停止" : "译最新", variant: busy ? "outline" : "primary",
          disabled: !settings || (!busy && !!settings.auto), onPress: () => send(busy ? "stop" : "translate") }),
        ui.button({ text: "记录", disabled: !settings, onPress: openHistory }),
        ui.button({ text: "设置", disabled: !settings, onPress: openSettings }),
        ui.button({ text: "刷新", onPress: () => connect(session) }),
      ]),
      settings && hint((settings.auto ? "自动翻译已开启" : "点击翻译会发送最新一段，服务商可能计费") + " · " + settings.model),
      snapshot?.status === "error" && hint("翻译失败，请核对模型、权限与额度。"),
      snapshot?.info && hint(snapshot.model + " · " + snapshot.info),
      ui.frame({ key: "body-" + session, grow: 1, scrollY: true, stickBottom: true, pad: 10, radius: 8, fill: "surface-1" }, [
        ui.text(snapshot?.text || (busy ? "正在翻译…" : "等待当前会话提供可见的思考文本。"),
          { wrap: true, selectable: true, size: 14, lineHeight: 22 }),
      ]),
    ])
  }

  ctx.AddCommand({ id: "toggle", title: "RETC · 思考译文", slash: { name: "retc" },
    run: () => layout.TogglePanel("main") })
  ctx.AddPanel({
    id: "main", title: "思考译文", launcher: true, width: 360,
    mobile: { title: "思考译文", order: 50, kind: "menu" },
    render: (view, props) => view.Memo("retc-" + props.sessionId, changed.Version(), () => {
      if (!props.sessionId) return hint("请先打开会话。")
      if (props.sessionId !== session) {
        const id = props.sessionId
        return ui.button({ text: "连接当前会话", onPress: () => connect(id) })
      }
      return ui.col({ w: "full", h: "full", pad: 12, gap: 10 }, [
        page !== "translate" && ui.button({ text: "返回译文", disabled: saving, onPress: back }),
        note && hint(note),
        page === "settings" ? renderSettings() : page === "history" ?
          ui.frame({ grow: 1, scrollY: true, gap: 12 }, history?.length ? history.map(entry =>
            ui.col({ gap: 5 }, [hint(entry.model), ui.text(entry.text, { wrap: true, selectable: true })])) :
            [hint(history ? "本次会话还没有译文记录。" : "正在读取记录…")]) : renderTranslation(),
      ])
    }),
  })
})
