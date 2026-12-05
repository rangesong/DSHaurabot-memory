// Owner-recipient evidence follows actual SDK admission, never a last-query cache.
export const OWNER_INPUT_CONTEXT_PROTOCOL = 'aurabot-input-context/v1'
export const OWNER_INPUT_CONTEXT_PREFIX = 'aurabot-input-context:'
const token = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const privateMessage = (message, speakerRole) => message?.role === 'user' && message.source?.kind === 'aurabot'
  && message.source.speaker?.role === speakerRole && message.source.speaker?.chat === 'private'
const key = value => String(value || '').replace(/^session-/, '')

export function createOwnerInputContextChannel({ identity, current, maxPending = 128 } = {}) {
  const states = new Map()
  let closed = false
  const valid = record => { try { return !closed && record.state.live && identity() === record.identity && current(record) === true } catch { return false } }
  const usable = packet => {
    if (packet.invalidated) return false
    try { if (!packet.isCurrent || packet.isCurrent() === true) return true } catch {}
    packet.invalidated = true
    return false
  }
  function forget(record) {
    if (record.state.records.get(record.inputId) === record) record.state.records.delete(record.inputId)
    record.state.active.delete(record.inputId)
    for (const packet of record.packets.values()) { try { packet.off?.() } catch {} }
    record.packets.clear()
  }
  function clearActive(state) {
    for (const id of [...state.active]) { const record = state.records.get(id); if (record) forget(record) }
    state.active.clear()
    state.batchOpen = false
  }
  function detach(agent) {
    const state = states.get(agent)
    if (!state) return
    state.live = false
    for (const record of [...state.records.values()]) forget(record)
    for (const off of state.offs.splice(0).reverse()) { try { off?.() } catch {} }
    states.delete(agent)
  }
  function bind(agent) {
    if (states.has(agent)) return states.get(agent)
    try { if (typeof agent?.ctx?.on !== 'function' || typeof agent.ctx.systemPrompt?.context !== 'function') return null } catch { return null }
    const state = { agent, live: true, turn: null, batchOpen: false, records: new Map(), active: new Set(), offs: [] }
    states.set(agent, state)
    try {
      state.offs.push(agent.ctx.on('agent/inbox/claimed', payload => {
        if (payload?.agent !== agent || !Number.isSafeInteger(payload.turn) || payload.turn < 0) return
        if (state.turn !== payload.turn) { clearActive(state); state.turn = payload.turn }
        if (!state.batchOpen) { clearActive(state); state.batchOpen = true }
        const record = state.records.get(payload.message?.id)
        if (!record) return
        if (!privateMessage(payload.message, record.speakerRole) || !valid(record) || JSON.stringify(payload.message.content) !== record.content) { forget(record); return }
        state.active.add(record.inputId)
      }))
      state.offs.push(agent.ctx.on('agent/inbox/discarded', payload => {
        if (payload?.agent !== agent) return
        const record = state.records.get(payload.message?.id)
        if (record) forget(record)
      }))
      // The SDK's scope disposal also releases retained drafts, not just listeners.
      if (typeof agent.ctx.effect === 'function') agent.ctx.effect(() => () => detach(agent))
      return state
    } catch { detach(agent); return null }
  }
  function prepare({ agent, chat, owner, speakers, inputId }) {
    if (closed || !token(inputId) || chat?.kind !== 'private' || !owner || chat.chatId !== 'private:' + owner
      || String(chat.userId) !== String(owner) || !Array.isArray(speakers) || !speakers.every(id => String(id) === String(owner))) return null
    // Only the host's senderless reminder path joins real owner input here.
    // Its native source stays guest; a named foreign or mixed speaker never qualifies.
    const speakerRole = speakers.length ? 'owner' : 'guest'
    const state = bind(agent)
    if (!state || state.records.has(inputId) || state.records.size >= maxPending) return {
      capability: Object.freeze({ protocol: OWNER_INPUT_CONTEXT_PROTOCOL, inputId, contribute: () => false }),
      seal() {}, cancel() {}, sourceTexts: () => [], commit: () => false,
    }
    const record = { state, agent, chatId: chat.chatId, sessionId: key(agent.session?.id), inputId, speakerRole, identity: identity(), packets: new Map(), content: '' }
    let open = true, committed = false
    const capability = Object.freeze({
      protocol: OWNER_INPUT_CONTEXT_PROTOCOL, inputId,
      contribute({ packetId, text, isCurrent } = {}) {
        if (!open || !valid(record) || !token(packetId) || typeof text !== 'string' || !text.trim() || text.length > 65536
          || (isCurrent !== undefined && typeof isCurrent !== 'function')) return false
        const prior = record.packets.get(packetId)
        if (prior) return prior.text === text
        if (record.packets.size >= 8 || [...record.packets.values()].reduce((sum, packet) => sum + packet.text.length, text.length) > 65536) return false
        record.packets.set(packetId, { text, isCurrent, invalidated: false, off: null })
        return true
      },
    })
    return {
      capability,
      seal() { open = false },
      cancel() { open = false; forget(record) },
      sourceTexts() { return [...record.packets.values()].filter(usable).map(packet => packet.text) },
      commit(message) {
        open = false
        if (committed || !record.packets.size || !privateMessage(message, speakerRole) || message.id !== inputId || !valid(record)) return false
        record.content = JSON.stringify(message.content)
        state.records.set(inputId, record)
        try {
          for (const [packetId, packet] of record.packets) packet.off = agent.ctx.systemPrompt.context({
            name: OWNER_INPUT_CONTEXT_PREFIX + inputId + ':' + packetId,
            order: 906,
            interpolate: false,
            text: context => context?.agent === agent && state.active.has(inputId) && valid(record) && usable(packet) ? packet.text : '',
          })
          committed = true
          return true
        } catch { forget(record); return false }
      },
    }
  }
  function observe(session, event) {
    for (const state of states.values()) {
      if (state.agent.session !== session) continue
      if (event.type === 'turn/start') { clearActive(state); state.turn = event.data.turn }
      if (event.type === 'step/start') state.batchOpen = false
      if (event.type === 'turn/end' && state.turn === event.data.turn) { clearActive(state); state.turn = null }
    }
  }
  return { prepare, observe, detach, dispose() { if (closed) return; closed = true; for (const agent of [...states.keys()]) detach(agent) } }
}
