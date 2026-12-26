import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import vm from "node:vm"

const flush = () => new Promise(resolve => setImmediate(resolve))
const input = { sessionID: "test" }
const source = fs.readFileSync(new URL("../src/index.ts", import.meta.url), "utf8")
  .replace(/^import .*$/gm, "").replace("export default Plugin.define", "globalThis.plugin = Plugin.define")
  .replace(/^export /gm, "")

async function setup(fetch) {
  const queue = []
  let wake, methods
  const store = { "history.test": [{ id: "prior", text: "saved", model: "other", at: 1 }] }
  const events = []
  const context = {
    Retc: {}, Plugin: { define: x => x }, path: { join: () => "" }, os: { homedir: () => "" },
    process: { env: { ZHIPUAI_API_KEY: "mock" } }, AbortController, AbortSignal, TextDecoder,
    setTimeout, clearTimeout, fetch,
  }
  vm.runInNewContext(stripTypeScriptTypes(source), context)
  const stop = await context.plugin.setup({
    storage: {
      async get(key) { return store[key] },
      async set(key, data) { store[key] = data },
      async remove(key) { delete store[key] },
    },
    rpc: { async register(_, m) {
      methods = m
      return { events: { async emit(_, value) { events.push(value) } }, dispose() {} }
    }},
    event: { async *subscribe({ signal }) {
      signal.addEventListener("abort", () => wake?.())
      while (!signal.aborted) {
        if (!queue.length) await new Promise(resolve => wake = resolve)
        if (queue.length) yield queue.shift()
      }
    }},
  })
  async function emit(text, ordinal = 1, type = "session.reasoning.ended") {
    queue.push({ type, data: { sessionID: "test", assistantMessageID: "a", ordinal, text, delta: text } })
    wake?.()
    await flush()
  }
  return { emit, methods, stop, events, store }
}

function stream(content) {
  const bytes = new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }))
  return new Response(new ReadableStream({ start(ctrl) {
    for (const b of bytes) ctrl.enqueue(Uint8Array.of(b))
    ctrl.close()
  }}))
}

test("final UTF8 frame, visible paragraphs, idempotent manual replay and prior history", async () => {
  let calls = 0
  const { emit, methods, stop, store } = await setup(() => { calls++; return stream("\u4f60\u597d") })
  const paragraph = "sentence ".repeat(18) + "\n\n"
  await emit(paragraph)
  assert.equal((await methods.snapshot(input)).text, paragraph)
  assert.equal(calls, 0)
  assert.ok((await methods.translate(input)).ok)
  assert.ok((await methods.translate(input)).ok)
  assert.equal(calls, 1)
  assert.equal((await methods.snapshot(input)).text, "\u4f60\u597d")
  assert.match((await methods.snapshot(input)).info, /0 /)
  await flush()
  assert.equal(store["history.test"].length, 2)
  await emit("", 1, "session.deleted")
  assert.equal(store["history.test"], undefined)
  assert.equal((await methods.snapshot(input)).text, "")
  stop()
})

test("stop, replacement and shutdown cancel requests without triggering fallback or late writes", async () => {
  const calls = []
  const { emit, methods, stop, events } = await setup(async (_, options) => {
    calls.push(options.signal)
    await new Promise(resolve => options.signal.addEventListener("abort", resolve))
    return stream("late")
  })
  await emit("sample")
  const first = methods.translate(input)
  await methods.stop(input)
  assert.equal((await first).ok, false)
  assert.equal((await methods.snapshot(input)).status, "stopped")
  const second = methods.translate(input)
  await emit("new text", 2)
  assert.equal((await second).ok, false)
  assert.equal((await methods.snapshot(input)).text, "new text")
  const third = methods.translate(input)
  stop()
  assert.equal((await third).ok, false)
  assert.equal(calls.length, 3)
  assert.ok(calls.every(sig => sig.aborted))
  assert.ok(events.every(e => !e.text.includes("late")))
})

test("enabling automatic mode does not transmit an existing session", async () => {
  const calls = []
  const { emit, methods, stop } = await setup((_, options) => {
    calls.push(JSON.parse(options.body).messages[1].content)
    return stream("ok")
  })
  await emit("old private draft")
  await methods.setSettings({ auto: true })
  assert.equal(calls.length, 0)
  await emit("new visible paragraph", 2)
  await flush()
  assert.deepEqual(calls, ["new visible paragraph"])
  await methods.setSettings({ auto: false })
  await emit("manual mode", 3)
  assert.equal(calls.length, 1)
  stop()
})
