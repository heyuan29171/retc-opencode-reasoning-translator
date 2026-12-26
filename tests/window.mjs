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
  assert.ok(fs.existsSync(path("gui/init.ts")))
})

test("window ignores stale snapshots, renders the active session and sends only on command", async () => {
  const source = fs.readFileSync(path("gui/init.ts"), "utf8")
    .replace(/^import .*$/gm, "").replace("export default plugin.defineWindow", "globalThis.setup = plugin.defineWindow")
  const ui = {}
  for (const tag of ["frame","row","col","text","button","select","field"]) {
    ui[tag] = (props, children) => ({ tag, props, children })
  }
  const runtime = { plugin: { defineWindow: x => x }, ui, task: { spawn: f => f() } }
  vm.runInNewContext(stripTypeScriptTypes(source), runtime)
  let switched, update, panel, command, late, local = true
  const calls = []
  const settings = { model: "demo/local", auto: false, glossary: "", fallback: "" }
  const services = {
    Layout: { TogglePanel(id) { assert.equal(id,"main") } },
    Sessions: { Routed: () => ({ id: "a" }), RoutedChanged: { Connect(fn) { switched = fn } } },
    Server: {
      IsLocal: () => local, Connected: { Connect() {} },
      OnEvent(type) {
        assert.equal(type,"rpc.retc.reasoning")
        return { Connect(fn) { update = data => fn({ type, data }) } }
      },
      async RpcAsync(id, method, input) {
        assert.equal(id, "retc")
        calls.push(method)
        if (method === "getSettings") return { ok: true, json: settings }
        if (method === "snapshot" && input.sessionID === "a") {
          return new Promise(resolve => late = () => resolve({ ok: true, json: { text: "old" } }))
        }
        if (method === "translate") return { ok: true, json: { output: { ok: true, text: "output" } } }
        return { ok: true, json: { output: { text: "session " + input.sessionID, status: "raw", model: settings.model } } }
      },
    },
  }
  runtime.setup({
    GetService: name => services[name],
    CreateSignal: () => ({ Fire() {}, Version() { return 1 } }),
    CreateEditor: () => ({ SetText() {}, Text() { return "" } }),
    AddPanel(props) { panel = props },
    AddCommand(props) { command = props },
  })
  const render = sessionId => panel.render({ Memo: (_, __, make) => make() }, { sessionId })
  await flush()
  command.run()
  assert.equal(command.slash.name, "retc")
  switched({ id: "b" })
  await flush()
  late()
  update({ sessionID: "a", text: "old", status: "live" })
  await flush()
  assert.match(JSON.stringify(render("b")),/session b/)
  assert.doesNotMatch(JSON.stringify(render("b")),/old/)
  update({ sessionID: "b", text: "live text", status: "raw" })
  assert.match(JSON.stringify(render("b")),/live text/)
  assert.equal(calls.includes("translate"),false)
  const go = render("b").children.at(-1).children[0].children[0].props
  go.onPress()
  await flush()
  assert.equal(calls.filter(k => k === "translate").length,1)
  local = false
  const before = calls.length
  switched({ id: "remote" })
  await flush()
  assert.equal(calls.length,before)
  assert.doesNotMatch(JSON.stringify(render("remote")),/session b/)
})
