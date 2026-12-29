import ui from "@opencode/ui"
import createWidth from "./width"
import colorWheel from "./wheel"

// Display preferences stay on this desktop and never enter a model request.
const palettes = [
  { name: "深灰", bg: "#2b2b2b", fg: "#e6e6e6", border: "#555555" },
  { name: "浅灰", bg: "#9a9a9a", fg: "#141414", border: "#666666" },
  { name: "纸张", bg: "#faf6ec", fg: "#38332b", border: "#d8cebb" },
  { name: "夜读", bg: "#192425", fg: "#d2e1da", border: "#3d5651" },
] as const

type Colors = { bg: HexColor; fg: HexColor; border: HexColor }
type ReaderStyle = Colors & {
  narrow: boolean; width: number; mono: boolean; bold: boolean
  size: number; line: number; frame: boolean
  scheme: "theme" | "preset" | "custom"; preset: number; hasCustom: boolean
}
const defaults: ReaderStyle = {
  narrow: true, width: 360, mono: false, bold: false, size: 14, line: 1.6,
  scheme: "theme", preset: 0, hasCustom: false, frame: false, bg: palettes[0].bg, fg: palettes[0].fg, border: palettes[0].border,
}

function color(value: unknown): HexColor | undefined {
  if (typeof value !== "string") return
  const raw = value.trim().replace(/^#/, "")
  if (!/^([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw)) return
  return `#${(raw.length === 3 ? raw.replace(/./g, "$&$&") : raw).toLowerCase()}`
}

function readStyle(saved: Partial<ReaderStyle> | null): ReaderStyle {
  const s = saved || {}
  const bounded = (n: number | undefined, base: number, low: number, high: number) =>
    typeof n === "number" && Number.isFinite(n) ? Math.max(low, Math.min(n, high)) : base
  return {
    narrow: s.narrow !== false, width: bounded(s.width, defaults.width, 320, 560),
    mono: s.mono === true, bold: s.bold === true, size: bounded(s.size, defaults.size, 11, 24),
    line: bounded(s.line, defaults.line, 1.2, 2.2), frame: s.frame === true,
    scheme: s.scheme === "preset" || s.scheme === "custom" ? s.scheme : "theme",
    preset: Math.round(bounded(s.preset, 0, 0, palettes.length - 1)), hasCustom: s.hasCustom === true,
    bg: color(s.bg) || defaults.bg, fg: color(s.fg) || defaults.fg, border: color(s.border) || defaults.border,
  }
}

export default function createReader(ctx: WindowContext, redraw: () => void) {
  const stored = ctx.GetService("Store").Value<ReaderStyle>("style", defaults)
  let style = readStyle(stored.Get())
  const width = createWidth(ctx, () => style, narrow => update({ narrow }))
  const theme = ctx.GetService("Theme")
  theme.Changed.Connect(() => redraw())
  const names = { bg: "背景色", fg: "文字色", border: "边框色" }
  const keys = Object.keys(names) as (keyof Colors)[]
  const input = ctx.CreateEditor()
  let draft: Colors | undefined
  let original: Colors | undefined
  let syncing = false

  function current(): Colors {
    if (style.scheme === "theme") {
      const bg = color(theme.Resolve("bg-base").slice(0, 7)) || defaults.bg
      // Theme borders can be translucent. Start editing the displayed color.
      function resolved(token: SemanticToken, fallback: HexColor): HexColor {
        const raw = theme.Resolve(token)
        const ink = color(raw.slice(0, 7)) || fallback
        if (!/^#[0-9a-f]{8}$/i.test(raw)) return ink
        const alpha = parseInt(raw.slice(7), 16) / 255
        const rgb = [1, 3, 5].map(i => {
          const a = parseInt(ink.slice(i, i + 2), 16)
          const b = parseInt(bg.slice(i, i + 2), 16)
          return Math.round(a * alpha + b * (1 - alpha)).toString(16).padStart(2, "0")
        })
        return `#${rgb.join("")}`
      }
      return { bg, fg: resolved("text-strong", defaults.fg), border: resolved("border-base", defaults.border) }
    }
    const c = style.scheme === "preset" ? palettes[style.preset] : style
    return { bg: c.bg, fg: c.fg, border: c.border }
  }

  function update(patch: Partial<ReaderStyle>) {
    style = readStyle({ ...style, ...patch })
    stored.Set(style)
    redraw()
  }
  stored.Changed.Connect(value => { style = readStyle(value); redraw() })

  function writeHex(hex: HexColor) {
    syncing = true
    try { input.SetText(hex) } finally { syncing = false }
  }
  const picker = colorWheel(redraw, (key, hex) => {
    if (!draft) return
    draft[key] = hex
    writeHex(hex)
    redraw()
  })
  function choose(key: keyof Colors) {
    if (!draft) {
      original = current()
      draft = { ...original }
    }
    writeHex(draft[key])
    picker.open(key, draft[key])
  }
  input.Changed.Connect(text => {
    if (syncing || !draft) return
    const key = picker.selected()
    const hex = color(text)
    if (key && hex) {
      draft[key] = hex
      picker.sync(key, hex)
    }
    redraw()
  })
  function finish(apply: boolean) {
    if (apply && !color(input.Text())) return
    const result = draft, before = original
    if (apply && result && before && keys.some(k => result[k] !== before[k])) {
      update({ ...result, scheme: "custom", hasCustom: true })
    }
    draft = original = undefined
    picker.close()
  }
  function source(value: string | undefined) {
    if (value === "custom" && !style.hasCustom) update({ ...current(), hasCustom: true, scheme: value })
    else if (value === "theme" || value === "preset" || value === "custom") update({ scheme: value })
  }
  function paper(): UiFrameProps {
    const c = draft || (style.scheme === "theme" ? undefined : current())
    return {
      fill: c?.bg,
      border: style.frame ? (c?.border || "border-base") : undefined,
      borderWidth: style.frame ? 1 : 0,
    }
  }
  function body(text: string) {
    const c = draft || (style.scheme === "theme" ? undefined : current())
    return ui.text(text, {
      w: "full", wrap: true, selectable: true, size: style.size,
      lineHeight: Math.round(style.size * style.line * 10) / 10,
      color: c?.fg || "text-strong", mono: style.mono,
      weight: style.bold ? "semibold" : "regular",
    })
  }
  const label = (text: string) => ui.text(text, { size: 13, color: "text-chrome" })
  function toggle(name: string, key: "mono" | "bold" | "frame") {
    return ui.settingsRow({
      id: "retc-" + key + "-row", title: name,
      description: key === "mono" ? "当前字体 · " + theme.Font(style.mono ? "mono" : "sans") : undefined,
    }, ui.switch({
      key: "retc-" + key, label: name, checked: style[key],
      onChange: e => { if (typeof e.checked === "boolean") update({ [key]: e.checked }) },
    }))
  }
  function range(name: string, key: "width" | "size" | "line", min: number, max: number, step: number, p: PanelProps) {
    return ui.slider({
      key: "retc-range-" + key, label: name, min, max, step, w: "full", size: "small",
      showValue: true, value: style[key],
      onChange: e => {
        if (typeof e.numberValue !== "number" || !Number.isFinite(e.numberValue)) return
        update({ [key]: Math.round(e.numberValue * 100) / 100 })
        if (key === "width" && e.committed && width.eligible(p)) {
          if (!style.narrow) update({ narrow: true })
          width.resize(p.sessionId)
        }
      },
    })
  }
  function colorRow(key: keyof Colors) {
    const hex = current()[key]
    return ui.row({
      key: "retc-pick-" + key, align: "center", gap: 9, py: 5, px: 3, radius: 4,
      role: "button", focusable: true, cursor: "pointer", hover: "surface-hover",
      label: "选择" + names[key], help: "用色相环调整" + names[key],
      onPress: () => choose(key),
    }, [
      ui.frame({ w: 21, h: 21, fill: hex, border: "border-base", radius: 4 }),
      label(names[key]), ui.spacer({ grow: 1 }),
      ui.text(hex, { size: 13, mono: true, color: "text-weak" }),
      ui.icon("chevron-right", { size: 14, color: "icon-weak" }),
    ])
  }
  function preview() {
    return ui.frame({ ...paper(), pad: 10, key: "reading-sample" }, [
      body("译文预览\n检查示例文件，保留 README.md。"),
    ])
  }

  function chooseColor(key: keyof Colors, values: Colors, initial: Colors) {
    return ui.frame({ key: "colors", grow: 1, scrollY: true, px: 14, pt: 12, pb: 16, gap: 12 }, [
      preview(),
      ui.row({ gap: 6, align: "center", wrap: true }, keys.map(k =>
        (k !== "border" || style.frame) && ui.row({
          key: "retc-channel-" + k, label: names[k], role: "button", focusable: true,
          cursor: "pointer", gap: 5, px: 6, py: 6, align: "center", grow: 1,
          hover: "surface-hover", radius: 4, fill: k === key ? "surface-selected" : undefined,
          onPress: () => { if (k !== key) choose(k) },
        }, [
          ui.frame({ w: 14, h: 14, radius: 3, fill: values[k], border: "border-base" }),
          ui.text(names[k], { size: 12, color: k === key ? "text-strong" : "text-weak" }),
        ]))),
      ui.col({ w: "full", align: "center" }, [picker.render()]),
      ui.row({ align: "center", gap: 7 }, [
        ui.frame({ key: "retc-undo-color", role: "button", focusable: true, label: "恢复原色",
          help: "恢复原色", cursor: "pointer", w: 23, h: 23, fill: initial[key], border: "border-base",
          radius: 4, onPress: () => { values[key] = initial[key]; choose(key) } }),
        ui.icon("arrow-right", { color: "icon-weak", size: 13 }),
        ui.frame({ w: 23, h: 23, radius: 4, fill: values[key], border: "border-base" }),
        ui.text(picker.angle() + "°", { size: 12, color: "text-weak", tabular: true }),
        ui.spacer({ grow: 1 }),
        ui.field({ key: "retc-edit-" + key, editor: input, label: names[key], w: 108, mono: true,
          invalid: !color(input.Text()), placeholder: "#RRGGBB" }),
      ]),
      !color(input.Text()) && ui.text("请输入三位或六位十六进制颜色。", { size: 12, color: "status-warning" }),
      values.bg === values.fg && ui.text("文字和背景同色，译文将不可见。", { wrap: true, size: 12, color: "status-warning" }),
      ui.text("外圈选色相，中间左右调饱和度、上下调明暗。点左侧色块恢复原色。", {
        size: 12, lineHeight: 18, color: "text-base", wrap: true,
      }),
      ui.text("点对勾保存为自定义配色，返回则取消本次调色。", {
        size: 12, lineHeight: 18, color: "text-weak", wrap: true,
      }),
    ])
  }

  function controls(p: PanelProps) {
    const selected = picker.selected()
    if (selected && draft && original) return chooseColor(selected, draft, original)
    const preset = style.scheme === "preset"
    const caption = preset ? "预设同时换三色。色环微调后另存为自定义。"
      : style.scheme === "theme" ? "颜色跟随 OpenCode。点下面的色块可以单独调色。"
        : "点色块调色。切换预设会保留你的自定义配色。"
    return ui.frame({ key: "appearance", grow: 1, scrollY: true, px: 14, pt: 12, pb: 16, gap: 10 }, [
      preview(),
      ui.row({ gap: 6, align: "center", wrap: true }, [
        label("配色方案"), ui.spacer({ grow: 1 }),
        ui.segmented({
          key: "retc-scheme", label: "配色方案", showLabels: true, value: style.scheme,
          items: [
            { id: "theme", key: "retc-theme", label: "跟随主题" },
            { id: "preset", key: "retc-preset", label: "整套预设" },
            { id: "custom", key: "retc-custom", label: "自定义" },
          ],
          onChange: e => source(e.value),
        }),
      ]),
      preset && ui.row({ align: "center", gap: 6, wrap: true }, palettes.map((palette, i) =>
        ui.row({
          key: "retc-palette-" + i, role: "button", label: palette.name, help: "使用" + palette.name + "配色",
          focusable: true, cursor: "pointer", grow: 1, minW: 54, gap: 3, py: 6, justify: "center", align: "center",
          fill: palette.bg, border: palette.border, radius: 4, onPress: () => update({ preset: i }),
        }, [
          i === style.preset && ui.icon("check", { color: palette.fg, size: 13 }),
          ui.text(palette.name, { color: palette.fg, size: 12 }),
        ]))),
      ui.text(caption, { size: 12, lineHeight: 18, wrap: true, color: "text-muted" }),
      colorRow("bg"), colorRow("fg"),
      toggle("显示边框", "frame"),
      style.frame && colorRow("border"),
      ui.divider({ color: "border-weak" }),
      width.eligible(p) && range("栏宽", "width", 320, 560, 10, p),
      range("字号", "size", 11, 24, 0.5, p),
      range("行距", "line", 1.2, 2.2, 0.05, p),
      toggle("等宽字体", "mono"),
      toggle("加粗", "bold"),
    ])
  }
  function reset(p: PanelProps) {
    update(defaults)
    if (width.eligible(p)) width.resize(p.sessionId)
  }

  return { width, paper, body, controls, reset, finish,
    selected: () => picker.selected(), valid: () => !!color(input.Text()) }
}
