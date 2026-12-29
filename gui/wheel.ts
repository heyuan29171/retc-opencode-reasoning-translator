import ui from "@opencode/ui"

type Channel = "bg" | "fg" | "border"
type HSV = { h: number; s: number; v: number }
type Point = [number, number]
const size = 224, center = size / 2, radius = 99, bar = 18, edge = 52, span = size - 2 * edge
const tau = Math.PI * 2
const unit = (n: number) => Math.min(1, Math.max(0, n))

function fromHex(hex: HexColor, lastHue = 0): HSV {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
  const v = Math.max(r, g, b)
  const d = v - Math.min(r, g, b)
  if (d === 0) return { h: lastHue, s: 0, v }
  const sector = v === r ? (g - b) / d : v === g ? 2 + (b - r) / d : 4 + (r - g) / d
  return { h: ((sector + 6) % 6) / 6, s: d / v, v }
}

function toHex({ h, s, v }: HSV): HexColor {
  function channel(n: number) {
    const k = (n + h * 6) % 6
    const value = v * (1 - s * unit(Math.min(k, 4 - k)))
    return Math.round(255 * unit(value)).toString(16).padStart(2, "0")
  }
  return `#${channel(5)}${channel(3)}${channel(1)}`
}

function ring(): CanvasOp[] {
  const count = 270
  const ops: CanvasOp[] = []
  for (let i = 0; i < count; i++) {
    const start = (i / count - 0.25) * tau
    ops.push({
      kind: "arc", center: [center, center], radius, startAngle: start, endAngle: start + tau / count + 0.012,
      cap: "butt", strokeWidth: bar, stroke: toHex({ h: i / count, s: 1, v: 1 }),
    })
  }
  return ops
}

function marker(point: Point, fill: HexColor): CanvasOp[] {
  return [
    { kind: "circle", center: point, radius: 6.2, stroke: "#000000bf", strokeWidth: 3 },
    { kind: "circle", center: point, radius: 6.2, fill, stroke: "#ffffff", strokeWidth: 1.8 },
  ]
}

function draw(base: CanvasOp[], hsv: HSV): CanvasOp[] {
  const a = (hsv.h - 0.25) * tau
  const pure = toHex({ h: hsv.h, s: 1, v: 1 })
  const rect = [edge, edge, span, span]
  return [
    ...base,
    { kind: "rect", rect, radius: 2, gradient: {
      kind: "linear", from: [edge, edge], to: [edge + span, edge],
      stops: [{ offset: 0, color: "#ffffff" }, { offset: 1, color: pure }],
    } },
    { kind: "rect", rect, radius: 2, gradient: {
      kind: "linear", from: [edge, edge], to: [edge, edge + span],
      stops: [{ offset: 0, color: "#00000000" }, { offset: 1, color: "#000000" }],
    } },
    ...marker([center + Math.cos(a) * radius, center + Math.sin(a) * radius], pure),
    ...marker([edge + span * hsv.s, edge + span * (1 - hsv.v)], toHex(hsv)),
  ]
}

export default function colorWheel(redraw: () => void, change: (key: Channel, hex: HexColor) => void) {
  let opened = false
  const lastHue = { bg: 0, fg: 0, border: 0 }
  let base: CanvasOp[] | undefined
  let target: Channel = "bg"
  let hsv = fromHex("#000000")
  let drag: "hue" | "sv" | undefined

  function apply(next: HSV) {
    const was = toHex(hsv)
    hsv = next
    lastHue[target] = next.h
    if (toHex(hsv) !== was) change(target, toHex(hsv))
    redraw()
  }

  function point(e: UiEvent): Point | undefined {
    const x = e.nx ?? (e.x === undefined ? undefined : e.x / (e.width || size))
    const y = e.ny ?? (e.y === undefined ? undefined : e.y / (e.height || size))
    if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return
    return [x * size, y * size]
  }

  function pick([x, y]: Point) {
    if (drag === "hue") {
      const dx = x - center, dy = y - center
      if (dx * dx + dy * dy < 4) return
      const h = (Math.atan2(dy, dx) / tau + 1.25) % 1
      // All three default swatches are gray. A hue press should still produce a color.
      apply({ h, s: hsv.s || 0.65, v: hsv.v || 0.75 })
    } else if (drag === "sv") {
      apply({ h: hsv.h, s: unit((x - edge) / span), v: 1 - unit((y - edge) / span) })
    }
  }
  function down(e: UiEvent) {
    drag = undefined
    if (e.button && e.button !== "left" && e.button !== "none") return
    const p = point(e)
    if (!p) return
    const x = Math.abs(p[0] - center), y = Math.abs(p[1] - center)
    if (x <= span / 2 + 2 && y <= span / 2 + 2) drag = "sv"
    else if (Math.abs(Math.hypot(x, y) - radius) <= bar / 2 + 4) drag = "hue"
    if (drag) pick(p)
  }
  function move(e: UiEvent) {
    if (!drag) return
    if (e.buttons === 0) { drag = undefined; return }
    const p = point(e)
    if (p) pick(p)
  }
  function up(e: UiEvent) {
    const p = point(e)
    if (drag && p) pick(p)
    drag = undefined
  }

  function open(key: Channel, value: HexColor) {
    drag = undefined
    hsv = fromHex(value, lastHue[key])
    target = key
    opened = true
    redraw()
  }

  function close() {
    drag = undefined
    opened = false
    redraw()
  }

  function render() {
    base ??= ring()
    return ui.canvas({
      key: "retc-wheel", w: size, h: size, viewBox: [size, size], shapes: draw(base, hsv),
      label: "外圈选色相，中间调饱和度和明暗", cursor: "pointer",
      onPointerDown: down, onPointerMove: move, onPointerUp: up,
    })
  }

  return {
    open, close, render,
    selected: () => opened ? target : undefined,
    angle: () => Math.round(hsv.h * 360) % 360,
    sync: (key: Channel, value: HexColor) => {
      if (key === target && value !== toHex(hsv)) hsv = fromHex(value, hsv.h)
    },
  }
}
