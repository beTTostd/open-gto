/** Preflop game for 8 equal stacks with a 1 bb total ante. Shared by the generator and the UI. */
export const SEATS = ['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'] as const
export const SEAT_COUNT = SEATS.length
export const ANTE = 1 / SEAT_COUNT
export const DEPTHS = [10, 15, 20, 30, 40, 60, 100] as const
const SB = 6
const BB = 7

/** `to` is the player's total chips in, without the ante. */
export type PreAction = { type: 'fold' | 'check' | 'call' | 'raise' | 'allin'; to: number }

export type PreNode = {
  id: number
  parent: PreNode | null
  /** Seat to act, -1 at a terminal. */
  seat: number
  actions: PreAction[]
  children: PreNode[]
  /** Chips each seat has in, without the ante. */
  put: number[]
  /** Seats still holding cards. */
  live: number[]
  pot: number
  /** Raises so far; the big blind is not one. */
  raises: number
}

/** Postflop order: SB acts first, BTN last. */
export const postflopOrder = (seat: number) => (seat + 2) % SEAT_COUNT

const round = (x: number) => Math.round(x * 10) / 10

function openSize(stack: number, seat: number) {
  if (seat === SB) return stack >= 60 ? 3.5 : stack >= 30 ? 3 : 2.5
  return stack >= 60 ? 2.3 : stack >= 30 ? 2.1 : 2
}

function reraiseSize(level: number, last: number, callers: number, seat: number, raiser: number) {
  const outOfPosition = postflopOrder(seat) < postflopOrder(raiser)
  const times = level === 1 ? (outOfPosition ? 4 : 3.2) : outOfPosition ? 2.5 : 2.3
  return round(last * (times + callers))
}

type State = {
  put: number[]
  live: number[]
  queue: number[]
  bet: number
  raises: number
  raiser: number
  callers: number
  limped: boolean
}

export function buildPreflop(stack: number): { root: PreNode; nodes: PreNode[] } {
  const nodes: PreNode[] = []
  const put = new Array(SEAT_COUNT).fill(0)
  put[SB] = 0.5
  put[BB] = 1

  function build(s: State, parent: PreNode | null): PreNode {
    const node: PreNode = {
      id: nodes.length, parent, seat: -1, actions: [], children: [], put: s.put, live: s.live,
      pot: s.put.reduce((a, b) => a + b, 0) + ANTE * SEAT_COUNT, raises: s.raises,
    }
    nodes.push(node)
    if (s.live.length === 1 || !s.queue.length) return node

    const [seat, ...queue] = s.queue
    const mine = s.put[seat]
    const allin = s.bet === stack
    const voluntary = mine > (seat === BB ? 1 : seat === SB ? 0.5 : 0)
    node.seat = seat

    const pay = (to: number) => s.put.map((v, i) => (i === seat ? to : v))
    const add = (action: PreAction, next: Partial<State>) => {
      node.actions.push(action)
      node.children.push(build({ ...s, queue, ...next }, node))
    }
    const raise = (to: number) => {
      const at = s.live.indexOf(seat)
      const order = [...s.live.slice(at + 1), ...s.live.slice(0, at)]
      add({ type: to === stack ? 'allin' : 'raise', to }, {
        put: pay(to), queue: order, bet: to, raises: s.raises + 1, raiser: seat, callers: 0,
      })
    }

    if (mine === s.bet) add({ type: 'check', to: mine }, {})
    else {
      add({ type: 'fold', to: mine }, { live: s.live.filter((x) => x !== seat) })
      // Cold calls stay narrow so the tree fits: one flat of an open (plus the blinds), two cold calls
      // of an all-in, and only players already in the pot may flat a 3-bet or 4-bet. Whoever already
      // chose to enter the pot can always call an all-in, however many got there first.
      const canCall = s.raises === 0 ? seat === SB && s.live.length === 2
        : allin ? s.callers < 2 || voluntary
        : s.raises === 1 ? s.callers < (seat === BB ? 2 : 1)
        : voluntary && s.callers < 1
      if (canCall) add({ type: 'call', to: s.bet }, { put: pay(s.bet), callers: s.callers + 1, limped: s.raises === 0 })
    }

    if (allin) return node
    let size = 0
    if (s.raises === 0) size = s.limped ? 3.5 : openSize(stack, seat)
    else if (s.raises <= 2) size = reraiseSize(s.raises, s.bet, s.callers, seat, s.raiser)
    if (size && size < stack * 0.4) raise(size)
    // A jam is offered when it is a normal play: short stacks, or facing a 3-bet or more.
    const jamDepth = s.raises === 0 ? 20 : s.raises === 1 ? 40 : 100
    if (stack <= jamDepth || !(size && size < stack * 0.4)) raise(stack)
    return node
  }

  const all = [0, 1, 2, 3, 4, 5, 6, 7]
  const root = build({ put, live: all, queue: all, bet: 1, raises: 0, raiser: BB, callers: 0, limped: false }, null)
  return { root, nodes }
}

/** Decisions reached less often than this are left out of the shipped file. */
export const MIN_REACH = 3e-4

export type PreSolution = {
  root: PreNode
  nodes: PreNode[]
  /** Frequency of action `a` for hand class `h` is freq[a * 169 + h]; null when the spot is too rare. */
  freq(node: PreNode): Float32Array | null
  /** Value in bb over folding now, same layout. */
  ev(node: PreNode): Float32Array | null
}

/** Layout: one presence byte per decision (padded to even), all frequencies as bytes, all values as Int16 centi-bb. */
export function encodeSolution(
  nodes: PreNode[], off: Int32Array, strat: Float32Array, ev: Float32Array, reach: Float64Array,
): Uint8Array {
  const decisions = nodes.filter((n) => n.seat >= 0)
  const kept = decisions.filter((n) => reach[n.id] >= MIN_REACH)
  const cells = kept.reduce((s, n) => s + n.actions.length * 169, 0)
  const head = decisions.length + ((decisions.length + cells) % 2)
  const file = new Uint8Array(head + cells * 3)
  const values = new Int16Array(file.buffer, head + cells, cells)
  decisions.forEach((n, i) => (file[i] = reach[n.id] >= MIN_REACH ? 1 : 0))
  let at = 0
  for (const n of kept)
    for (let i = 0; i < n.actions.length * 169; i++, at++) {
      file[head + at] = Math.round(strat[off[n.id] + i] * 255)
      values[at] = Math.max(-32768, Math.min(32767, Math.round(ev[off[n.id] + i] * 100)))
    }
  return file
}

export function decodeSolution(depth: number, data: ArrayBuffer): PreSolution {
  const { root, nodes } = buildPreflop(depth)
  const decisions = nodes.filter((n) => n.seat >= 0)
  const bytes = new Uint8Array(data)
  const start = new Map<number, number>()
  let cells = 0
  decisions.forEach((n, i) => {
    if (!bytes[i]) return
    start.set(n.id, cells)
    cells += n.actions.length * 169
  })
  const head = decisions.length + ((decisions.length + cells) % 2)
  if (bytes.length !== head + cells * 3) throw new Error('Arquivo de solução não confere com a árvore')
  const values = new Int16Array(data, head + cells, cells)
  return {
    root, nodes,
    freq(node) {
      const at = start.get(node.id)
      if (at === undefined) return null
      const out = Float32Array.from(bytes.subarray(head + at, head + at + node.actions.length * 169))
      for (let h = 0; h < 169; h++) {
        let sum = 0
        for (let a = 0; a < node.actions.length; a++) sum += out[a * 169 + h]
        for (let a = 0; a < node.actions.length; a++) out[a * 169 + h] /= sum || 1
      }
      return out
    },
    ev(node) {
      const at = start.get(node.id)
      return at === undefined ? null : Float32Array.from(values.subarray(at, at + node.actions.length * 169), (v) => v / 100)
    },
  }
}
