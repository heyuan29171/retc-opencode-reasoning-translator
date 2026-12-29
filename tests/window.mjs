import test from "node:test"
import fs from "node:fs"
import assert from "node:assert/strict"
import { stripTypeScriptTypes } from "node:module"
import vm from "node:vm"

const path = name => new URL("../" + name, import.meta.url)
const flush = () => new Promise(resolve => setImmediate(resolve))
test("Rune manifest, package export and capability set agree", () => {
  const pkg = JSON.parse(fs.readFileSync(path("package.json")))
  const manifest = fs.readFileSync(path(pkg.exports["./gui-experimental"]), "utf8")
  assert.match(manifest, /^id = "retc"$/m)
  assert.match(manifest, /^capabilities = \["server-rpc"\]$/m)
  assert.ok(manifest.includes('version = "' + pkg.version + '"'))
  assert.deepEqual(pkg.files.filter(name => name.startsWith("dist")), [])
  assert.match(manifest, /\[\[stores\]\]\s+name = "style"/)
  for (const file of ["init.ts","reader.ts","width.ts","wheel.ts","icons/translate.svg","icons/widen.svg","icons/narrow.svg"]) {
    assert.ok(fs.existsSync(path("gui/" + file)), file)
  }
})

function signal() {
  const callbacks = []
  return { Connect: fn => callbacks.push(fn), emit: value => callbacks.forEach(fn => fn(value)) }
}

function editor() {
  let text = "", active = false
  const Changed = signal(), FocusChanged = signal()
  return {
    Changed, FocusChanged, Focused: () => active, Text: () => text,
    SetText(t) { text = t; Changed.emit(t) },
    Focus() { active = true; FocusChanged.emit(true) },
    Blur() { active = false; FocusChanged.emit(false) },
  }
}

function start({ saved, hold = false, online = true, auto = false, side = 880, refuseWrite = false } = {}) {
  const ui = {}
  for (const tag of ["frame","row","col","iconButton","select","field","switch","slider","spacer","divider","canvas","segmented","button"]) {
    ui[tag] = (props = {}, children = []) => ({ tag, props, children: children.filter(Boolean) })
  }
  ui.settingsRow = (props, control) => ({ tag: "settingsRow", props, children: [control] })
  ui.icon = (icon, props) => ({ tag: "icon", icon, props, children: [] })
  ui.text = (text, props) => ({ tag: "text", text, props, children: [] })
  const runtime = vm.createContext({ plugin: { defineWindow: x => x }, ui, task: { spawn: f => f(), defer: queueMicrotask } })
  for (const [file, name] of [["width","createWidth"],["wheel","colorWheel"],["reader","createReader"],["init","setup"]]) {
    const source = fs.readFileSync(path("gui/" + file + ".ts"), "utf8")
      .replace(/^import .*$/gm, "").replace("export default ", "globalThis." + name + " = ")
    vm.runInContext("(() => {\n" + stripTypeScriptTypes(source) + "\n})()", runtime)
  }
  let route = "a", panel, command, late, version = 0, narrow = false
  const calls = [], writes = [], widths = [], mode = signal()
  const settings = { model: "demo/local", auto, glossary: "demo", fallback: "backup" }
  const change = signal(), routed = signal(), message = signal()
  const services = {
    Theme: { Changed: signal(), Font: name => name, Resolve: token => ({ "bg-base": "#171717ff", "text-strong": "#ddddddff", "border-base": "#ffffff1a" })[token] },
    Layout: {
      TogglePanel(id) { assert.equal(id, "main") },
      SideWidth: () => side, ResizeSide(n) { side = n; widths.push(n) },
      Narrow: () => narrow, PanelState: () => "visible",
    },
    Sessions: { Routed: () => ({ id: route }), RoutedChanged: routed },
    Store: { Value(key, defaults) {
      assert.equal(key, "style")
      saved ??= defaults
      return { Get: () => saved, Changed: change, Set(s) { saved = s; change.emit(saved) } }
    }},
    Server: {
      IsLocal: () => online, Connected: signal(),
      OnEvent(type) { if (type === "rpc.retc.mode") return mode; assert.equal(type, "rpc.retc.reasoning"); return message },
      async RpcAsync(id, method, input) {
        assert.equal(id, "retc")
        calls.push(method)
        const response = output => ({ ok: true, json: { output } })
        if (method === "getSettings") return { ok: true, json: settings }
        if (method === "setSettings") {
          if (refuseWrite) throw Error("write refused")
          writes.push(input)
          Object.assign(settings, input)
          return response({ ok: true })
        }
        if (method === "snapshot" && hold && input.sessionID === "a") {
          return new Promise(resolve => late = () => resolve(response({ text: "old" })))
        }
        if (method === "models") return response({ models: [] })
        if (method === "history") return response({ entries: [{ text: "past", model: "demo/local" }] })
        if (method === "translate" || method === "stop") return response({ ok: true, text: "output" })
        return response({ text: "session " + input.sessionID, status: "raw", model: settings.model })
      },
    },
  }
  runtime.setup({
    GetService: name => services[name],
    CreateSignal: () => ({ Fire() { version++ }, Version: () => version }),
    CreateEditor: editor,
    AddPanel(props) { panel = props },
    AddCommand(props) { command = props },
  })
  const view = { Memo: (_id, _version, make) => make() }
  const render = (more = {}) => panel.render(view, {
    sessionId: route, placement: "side", active: true, pane: "side", width: side, ...more,
  })
  const flat = node => [node, ...node.children.flatMap(flat)]
  const nodes = () => flat(render())
  const get = k => {
    const node = nodes().find(n => n.props.key === "retc-" + k)
    assert.ok(node, k)
    return node.props
  }
  const click = k => { const props = get(k); assert.ok(!props.disabled, k); props.onPress() }
  return {
    panel, command, calls, writes, widths, render, nodes, get, click,
    modeChanged: auto => mode.emit({ type: "rpc.retc.mode", data: { auto, model: "demo/local" } }),
    style: () => saved, late: () => late(), offline: () => online = false,
    mobile: () => narrow = true, drag: n => side = n,
    switchTo(id) { route = id; routed.emit({ id }) },
    update(data) { message.emit({ type: "rpc.retc.reasoning", data }) },
  }
}

test("window drops stale snapshots and sends only on command", async () => {
  const h = start({ hold: true })
  await flush()
  h.command.run()
  assert.equal(h.command.slash.name, "retc")
  h.switchTo("b")
  await flush()
  h.late()
  h.update({ sessionID: "a", text: "old", status: "live" })
  await flush()
  assert.ok(h.nodes().some(n => n.text === "session b"))
  assert.ok(!h.nodes().some(n => n.text === "old"))
  h.update({ sessionID: "b", text: "live text", status: "raw" })
  assert.ok(h.nodes().some(n => n.text === "live text"))
  assert.equal(h.calls.includes("translate"), false)
  h.click("translate")
  await flush()
  assert.equal(h.calls.filter(k => k === "translate").length, 1)
  h.offline()
  const before = h.calls.length
  h.switchTo("remote")
  await flush()
  assert.equal(h.calls.length, before)
  assert.ok(!h.nodes().some(n => n.text === "session b"))
})

test("icon-only actions have discoverable labels, including stop and history", async () => {
  const h = start()
  await flush()
  const icons = h.nodes().filter(n => n.tag === "iconButton")
  assert.equal(icons.length, 6)
  for (const { props } of icons) {
    assert.ok(props.label && props.help && props.icon)
    assert.equal(props.variant, "ghost")
    assert.equal(props.text, undefined)
  }
  h.update({ sessionID: "a", text: "new", status: "live" })
  h.click("stop")
  await flush()
  assert.ok(h.calls.includes("stop"))
  h.click("history")
  await flush()
  assert.ok(h.nodes().some(n => n.text === "past"))
  h.click("back")
  h.click("refresh")
  await flush()
  assert.equal(h.calls.filter(m => m === "getSettings").length, 2)
})

test("narrow only on entry, respect drag, restore the previous width, skip other panes", async () => {
  const h = start()
  await flush()
  h.render({ active: false })
  h.render({ pane: "split" })
  h.render({ pane: "bottom" })
  h.render({ placement: "mobile" })
  h.render({ compact: true })
  await flush()
  assert.deepEqual(h.widths, [])
  h.render()
  await flush()
  assert.deepEqual(h.widths, [360])
  h.drag(440)
  h.update({ sessionID: "a", text: "more", status: "live" })
  h.render()
  await flush()
  assert.deepEqual(h.widths, [360])
  h.click("width")
  h.click("width")
  assert.deepEqual(h.widths, [360, 360, 880])
  h.click("width")
  h.panel.onClose({ sessionId: "a" })
  assert.deepEqual(h.widths.slice(-2), [360, 880])
  const late = start()
  late.render()
  late.switchTo("b")
  await flush()
  assert.deepEqual(late.widths, [])
  late.mobile()
  late.render()
  await flush()
  assert.deepEqual(late.widths, [])
})

test("reader settings survive reopening, without changing model or mode", async () => {
  const h = start({ auto: true })
  await flush()
  const baseline = [...h.calls]
  h.click("appearance")
  h.get("frame").onChange({ checked: true })
  h.get("mono").onChange({ checked: true })
  h.get("bold").onChange({ checked: true })
  for (const [key, value] of [["width",410],["size",17],["line",1.8]]) {
    h.get("range-" + key).onChange({ numberValue: value, committed: true })
  }
  assert.equal(h.widths.at(-1), 410)
  h.click("pick-bg")
  h.click("channel-border")
  assert.equal(h.get("edit-border").editor.Text(), "#2f2f2f")
  h.click("channel-bg")
  const edit = h.get("edit-bg").editor
  edit.SetText("#abc")
  edit.SetText("bad input")
  assert.ok(h.get("edit-bg").invalid && h.get("done-color").disabled)
  edit.SetText("#abc")
  h.click("channel-fg")
  h.get("edit-fg").editor.SetText("#234567")
  h.click("channel-border")
  h.get("edit-border").editor.SetText("789")
  assert.equal(h.style().scheme, "theme")
  h.click("done-color")
  assert.equal(h.style().scheme, "custom")
  h.click("back")
  assert.ok(h.get("auto").checked)
  assert.deepEqual(h.calls, baseline)
  const reopened = start({ saved: h.style() })
  await flush()
  const props = reopened.nodes().find(n => n.text === "session a").props
  assert.equal(props.color, "#234567")
  assert.ok(props.mono && props.selectable)
  assert.equal(props.weight, "semibold")
  assert.equal(props.lineHeight, 30.6)
  const paper = reopened.nodes().find(n => n.props.key === "body-a").props
  assert.equal(paper.fill, "#aabbcc")
  assert.equal(paper.border, "#778899")
  reopened.click("history")
  await flush()
  assert.equal(reopened.nodes().find(n => n.text === "past").props.size, 17)
  reopened.click("back")
  reopened.click("appearance")
  reopened.click("reset")
  assert.equal(reopened.style().scheme, "theme")
  assert.equal(reopened.style().width, 360)
  assert.deepEqual(reopened.writes, [])
})

test("custom edits are reversible, and selecting a preset never destroys personal colors", async () => {
  const h = start()
  await flush()
  h.click("appearance")
  const scheme = value => h.get("scheme").onChange({ value })
  scheme("preset")
  h.click("palette-2")
  h.click("pick-bg")
  assert.equal(h.get("edit-bg").editor.Text(), "#faf6ec")
  h.get("edit-bg").editor.SetText("#def")
  h.click("back")
  assert.equal(h.style().scheme, "preset")
  h.click("pick-bg")
  assert.equal(h.get("edit-bg").editor.Text(), "#faf6ec")
  h.get("edit-bg").editor.SetText("#123")
  h.click("done-color")
  assert.equal(h.style().bg, "#112233")
  assert.equal(h.style().fg, "#38332b")
  scheme("theme")
  scheme("preset")
  h.click("palette-0")
  scheme("custom")
  assert.equal(h.style().bg, "#112233")
  h.click("pick-fg")
  assert.equal(h.get("edit-fg").editor.Text(), "#38332b")
  assert.deepEqual(h.writes, [])
})

test("all three wheels handle hue, value, drag, black, reset and exact hex", async () => {
  const h = start()
  await flush()
  h.click("appearance")
  h.get("frame").onChange({ checked: true })
  for (const key of ["bg", "fg", "border"]) {
    h.click("pick-" + key)
    const canvas = h.get("wheel"), edit = h.get("edit-" + key).editor
    const old = edit.Text()
    const press = (x,y) => {
      canvas.onPointerDown({ nx: x/224, ny: y/224, button: "left" })
      canvas.onPointerUp({ nx: x/224, ny: y/224 })
    }
    assert.ok(canvas.shapes.some(s => s.kind === "arc"))
    press(0,0)
    assert.equal(edit.Text(), old)
    press(112,13)
    assert.notEqual(edit.Text(), old)
    press(172,52)
    assert.equal(edit.Text(), "#ff0000")
    canvas.onPointerDown({ nx: 0.5, ny: 13/224 })
    canvas.onPointerMove({ buttons: 1, nx: 0.5, ny: 211/224 })
    assert.equal(edit.Text(), "#00ffff")
    canvas.onPointerUp({ nx: 0.5, ny: 211/224 })
    canvas.onPointerMove({ nx: 0.5, ny: 0.5, buttons: 0 })
    assert.equal(edit.Text(), "#00ffff")
    press(112,112)
    assert.equal(edit.Text(), "#408080")
    press(52,52)
    assert.equal(edit.Text(), "#ffffff")
    press(172,172)
    assert.equal(edit.Text(), "#000000")
    h.click("undo-color")
    assert.equal(edit.Text(), old)
    edit.SetText("ab59e7")
    h.click("done-color")
    assert.equal(h.style()[key], "#ab59e7")
  }
  assert.equal(h.calls.includes("setSettings"), false)
})

test("invalid preferences are bounded and the reader works offline", async () => {
  const h = start({ online: false, saved: { width: -1, line: 0, size: Infinity, fg: "url(bad)", scheme: "custom" } })
  await flush()
  h.click("appearance")
  assert.equal(h.get("range-width").value, 320)
  assert.equal(h.get("range-line").value, 1.2)
  assert.equal(h.get("range-size").value, 14)
  h.click("pick-fg")
  assert.equal(h.get("edit-fg").editor.Text(), "#e6e6e6")
  assert.deepEqual(h.calls, [])
})

test("mode has one control, requires opt-in, and changing model settings never enables auto", async () => {
  const h = start()
  await flush()
  const change = checked => h.get("auto").onChange({ checked })
  change(true)
  await flush()
  assert.ok(h.nodes().some(n => n.text === "demo/local"))
  assert.ok(h.nodes().some(n => n.text?.includes("所有会话")))
  h.click("decline")
  assert.equal(h.writes.length, 0)
  assert.equal(h.get("auto").checked, false)
  change(true)
  h.click("approve")
  await flush()
  assert.ok(h.get("auto").checked)
  assert.ok(!h.nodes().some(n => n.props.key === "retc-translate"))
  assert.equal(h.calls.includes("translate"), false)
  assert.deepEqual({ ...h.writes[0] }, { auto: true })
  change(false)
  await flush()
  assert.equal(h.get("auto").checked, false)
  assert.deepEqual({ ...h.writes[1] }, { auto: false })
  h.click("settings")
  assert.ok(!h.nodes().some(n => n.props.key === "retc-auto"))
  h.get("glossary").editor.SetText("discarded")
  h.click("back")
  h.click("settings")
  assert.equal(h.get("glossary").editor.Text(), "demo")
  h.modeChanged(true)
  h.click("save")
  await flush()
  assert.deepEqual({ ...h.writes[2] }, { model: "demo/local", glossary: "demo", fallback: "backup" })
  assert.ok(h.get("auto").checked)
  h.modeChanged(false)
  assert.equal(h.get("auto").checked,false)
})

test("session change cancels pending opt-in and failed mode saves stay manual", async () => {
  const h = start()
  await flush()
  h.get("auto").onChange({ checked: true })
  const stale = h.get("approve").onPress
  h.switchTo("different")
  stale()
  await flush()
  assert.deepEqual(h.writes, [])
  const failed = start({ refuseWrite: true })
  await flush()
  failed.get("auto").onChange({ checked: true })
  failed.click("approve")
  await flush()
  assert.equal(failed.get("auto").checked,false)
})
