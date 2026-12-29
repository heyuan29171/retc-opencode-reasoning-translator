// The host shares side-pane dimensions across the current conversation's tabs.
// Size on entry or on request, never on every streamed token or divider drag.
export default function createWidth(ctx: WindowContext, get: () => { narrow: boolean; width: number },
  set: (narrow: boolean) => void) {
  const layout = ctx.GetService("Layout")
  const sessions = ctx.GetService("Sessions")
  let active = ""
  let pending = ""
  let original = 0
  let applied = 0
  let ticket = 0

  function eligible(p: PanelProps) {
    return p.active && p.placement === "side" && p.pane === "side" && !p.compact
  }

  function canSize(id: string) {
    if (!id || sessions.Routed()?.id !== id || layout.Narrow()) return false
    const state = layout.PanelState("main", id)
    return state === "visible" || state === "selected"
  }

  function resize(id: string, automatic = false) {
    if (!canSize(id)) return
    const current = layout.SideWidth()
    if (current <= 0) return
    const { narrow, width } = get()
    if (narrow) {
      if (automatic && current <= width + 2) return
      if (!original && current > width + 2) original = current
      applied = width
      layout.ResizeSide(width)
    } else {
      layout.ResizeSide(original || Math.max(620, width + 120))
      original = applied = 0
    }
  }

  function focus(id: string) {
    pending = id
    ticket++
  }

  function enter(p: PanelProps) {
    if (!eligible(p) || !p.sessionId) return
    const id = p.sessionId
    if (active === id && pending !== id) return
    if (active !== id) original = applied = 0
    active = id
    pending = ""
    const serial = ++ticket
    if (get().narrow) task.defer(() => {
      if (serial === ticket && get().narrow) resize(id, true)
    })
  }

  function close(id: string) {
    if (active !== id) return
    ticket++
    if (original && applied && sessions.Routed()?.id === id && !layout.Narrow() &&
      Math.abs(layout.SideWidth() - applied) <= 3) layout.ResizeSide(original)
    active = pending = ""
    original = applied = 0
  }

  function action(p: PanelProps) {
    if (!eligible(p)) return
    const { narrow, width } = get()
    const shrink = !narrow || p.width > width + 3
    return {
      icon: shrink ? "narrow" : "widen",
      label: shrink ? "收窄到 " + width + " 点" : "展开译文栏",
      press: () => {
        if (!canSize(p.sessionId)) return
        ticket++
        set(shrink)
        resize(p.sessionId)
      },
    }
  }

  return { focus, enter, close, action, eligible, resize }
}
