/** Tournament prizes: what stacks are worth, and who should go all-in or call when prizes matter. */
import { classCombos, classOf, evalCards } from './cards.ts'

export type Payout = {
  /** Prizes still to be paid, first place first. Any unit. */
  prizes: number[]
  /** Players still in at other tables, and the average stack among them. */
  others: number
  otherStack: number
}

/**
 * Share of the prize pool each stack is worth (Malmuth-Harville): the chance of finishing next is the
 * share of the chips still in play. Players without chips are out and take the places right below the
 * survivors; whoever started the hand with more (`before`) finishes higher.
 */
export function prizeShares(stacks: number[], { prizes, others, otherStack }: Payout, before = stacks): number[] {
  const n = stacks.length
  const won = new Array<number>(n).fill(0)
  const chips = new Float64Array(1 << n)
  const placed = new Uint8Array(1 << n)
  for (let s = 1; s < 1 << n; s++) {
    const i = 31 - Math.clz32(s)
    chips[s] = chips[s ^ (1 << i)] + stacks[i]
    placed[s] = placed[s ^ (1 << i)] + 1
  }
  const total = stacks.reduce((a, b) => a + b, 0) + others * otherStack
  const alive = stacks.filter((x) => x > 0).length
  // now[s] is the chance that exactly the players in `s`, plus some from other tables, took the places so far.
  let now = new Float64Array(1 << n)
  now[0] = 1
  for (let place = 0; place < Math.min(prizes.length, alive + others); place++) {
    const next = new Float64Array(1 << n)
    for (let s = 0; s < 1 << n; s++) {
      if (!now[s]) continue
      const elsewhere = others - (place - placed[s])
      const left = total - chips[s] - (place - placed[s]) * otherStack
      for (let i = 0; i < n; i++) {
        if (s & (1 << i) || !stacks[i]) continue
        const p = (now[s] * stacks[i]) / left
        won[i] += p * prizes[place]
        next[s | (1 << i)] += p
      }
      if (elsewhere > 0) next[s] += (now[s] * elsewhere * otherStack) / left
    }
    now = next
  }
  const out = stacks.map((_, i) => i).filter((i) => !stacks[i]).sort((a, b) => before[b] - before[a])
  for (let from = 0; from < out.length;) {
    let to = from
    while (to < out.length && before[out[to]] === before[out[from]]) to++
    let sum = 0
    for (let i = from; i < to; i++) sum += prizes[alive + others + i] ?? 0
    for (const i of out.slice(from, to)) won[i] = sum / (to - from)
    from = to
  }
  const pool = prizes.reduce((a, b) => a + b, 0)
  return won.map((x) => x / pool)
}

/** Equity a player needs beyond a fair coin flip to risk the shorter of two stacks against a rival. */
export function riskPremium(stacks: number[], payout: Payout, me: number, rival: number): number {
  const risk = Math.min(stacks[me], stacks[rival])
  const after = (sign: number) =>
    prizeShares(stacks.map((x, i) => (i === me ? x + sign * risk : i === rival ? x - sign * risk : x)), payout, stacks)[me]
  const now = prizeShares(stacks, payout)[me]
  const [win, lose] = [after(1), after(-1)]
  return (now - lose) / (win - lose) - 0.5
}

/** Names for a table of 2 to 9, first to act first. */
export const seatNames = (n: number) => [
  ...['UTG', 'UTG+1', 'UTG+2'].slice(0, Math.max(0, n - 6)), ...['LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'].slice(Math.max(0, 6 - n)),
]

export type JamSpot = {
  /** Before antes and blinds, in big blinds; the last two seats are SB and BB. */
  stacks: number[]
  /** All antes together. */
  ante: number
  /** Without prizes, every chip is worth the same. */
  payout: Payout | null
}
export type JamNode = {
  id: number
  parent: JamNode | null
  /** Seat to decide, -1 when the hand is over. */
  seat: number
  /** Fold, then all-in or call. */
  children: JamNode[]
  /** Chips each seat has in, antes included. */
  put: number[]
  /** Seats that will show down, or the one that takes the pot. */
  live: number[]
  /** First player to go all-in, -1 before that. */
  jammer: number
}

/** More callers than this are too rare to matter. */
const MAX_CALLERS = 2

export function buildJam({ stacks, ante }: JamSpot): { root: JamNode; nodes: JamNode[] } {
  const n = stacks.length
  const nodes: JamNode[] = []
  const posted = stacks.map((s, i) => Math.min(s, ante / n + (i === n - 1 ? 1 : i === n - 2 ? 0.5 : 0)))
  const build = (parent: JamNode | null, seat: number, put: number[], live: number[], jammer: number): JamNode => {
    const bet = Math.max(...put)
    const full = live.filter((s) => s !== jammer && put[s] > posted[s]).length >= MAX_CALLERS
    for (; seat < n; seat++) {
      // Nobody folds when there is nothing left to pay.
      if (put[seat] >= Math.min(stacks[seat], bet)) live = [...live, seat]
      else if (!full) break
    }
    const node: JamNode = { id: nodes.length, parent, seat: seat < n ? seat : -1, children: [], put, live, jammer }
    nodes.push(node)
    if (seat === n) return node
    node.children.push(build(node, seat + 1, put, live, jammer))
    const to = jammer < 0 ? stacks[seat] : Math.min(stacks[seat], bet)
    node.children.push(build(node, seat + 1, put.map((x, i) => (i === seat ? to : x)), [...live, seat], jammer < 0 ? seat : jammer))
    return node
  }
  return { root: build(null, 0, posted, [], -1), nodes }
}

/** Stacks after a showdown between the players in `order`, best hand first. Hands in `tie` split. */
export function settle(stacks: number[], put: number[], order: number[], tie = false): number[] {
  const after = stacks.map((s, i) => s - put[i])
  let paid = 0
  // Each winner matches everyone up to what they put in themselves; the next one plays for the rest.
  const claim = (level: number, winners: number[]) => {
    if (level <= paid) return
    const pot = put.reduce((s, x) => s + Math.max(0, Math.min(x, level) - paid), 0)
    for (const w of winners) after[w] += pot / winners.length
    paid = level
  }
  if (tie) for (const w of order.toSorted((a, b) => put[a] - put[b])) claim(put[w], order.filter((x) => put[x] >= put[w]))
  else for (const w of order) claim(put[w], [w])
  return after.map((x) => (x < 1e-9 ? 0 : x))
}

const PRIOR = Float64Array.from({ length: 169 }, (_, c) => classCombos(c) / 1326)
const ITERATIONS = 120
/** Boards drawn to rank three or more hands against each other. */
const BOARDS = 60

/** From scripts/equity169.ts: the pot share of each hand against each other, then how often they tie. */
export type Matchups = { equity: Float32Array; tie: Float32Array }
export const readMatchups = (data: ArrayBuffer): Matchups => {
  const all = Float32Array.from(new Uint16Array(data), (v) => v / 65535)
  return { equity: all.subarray(0, 169 * 169), tie: all.subarray(169 * 169) }
}

export type JamSolution = {
  /** By decision: how often each hand goes all-in or calls. */
  jam: Record<number, Float32Array>
  /** By decision: what that earns over folding, in big blinds or as a share of the prize pool. */
  gain: Record<number, Float32Array>
  /** Most that any seat could still gain by playing perfectly, same unit. */
  gap: number
}

type Mine = { seat: number; node: JamNode | null }
type End = {
  /** Who folded and who went in, with the decision where they did. */
  folded: Mine[]
  live: Mine[]
  /** What each seat ends up with, per result: [first wins, tie, second wins], or one per order of finish. */
  results: { order: number[]; worth: number[] }[]
}

const permutations = (xs: number[]): number[][] =>
  xs.length < 2 ? [xs] : xs.flatMap((x, i) => permutations(xs.toSpliced(i, 1)).map((p) => [x, ...p]))

/** Finds all-in-or-fold play that no seat can improve on. Seats' hands only block each other in pairs. */
export function solveJam(spot: JamSpot, { equity, tie }: Matchups): JamSolution {
  const { stacks, payout } = spot
  const { nodes } = buildJam(spot)
  const worth = (after: number[]) => (payout ? prizeShares(after, payout, stacks) : after)

  // Chance of facing hand `v`, and of facing it and winning or tying, given that `h` blocks some of it.
  const hands: [number, number][][] = Array.from({ length: 169 }, () => [])
  for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) hands[classOf(a, b)].push([a, b])
  const facing = new Float32Array(169 * 169)
  for (let h = 0; h < 169; h++) {
    const [a, b] = hands[h][0]
    for (let v = 0; v < 169; v++) facing[h * 169 + v] = hands[v].filter((x) => !x.includes(a) && !x.includes(b)).length / 1225
  }
  const winning = facing.map((f, i) => f * (equity[i] - tie[i] / 2))
  const tying = facing.map((f, i) => f * tie[i])
  type Seen = { met: Float32Array; won: Float32Array; tied: Float32Array }
  const held = new Uint8Array(169)
  const see = (range: Float32Array, out: Seen) => {
    let count = 0
    for (let v = 0; v < 169; v++) if (range[v] > 1e-5) held[count++] = v
    for (let h = 0; h < 169; h++) {
      let m = 0
      let w = 0
      let t = 0
      for (let k = 0; k < count; k++) {
        const r = range[held[k]]
        const i = h * 169 + held[k]
        m += facing[i] * r
        w += winning[i] * r
        t += tying[i] * r
      }
      out.met[h] = m
      out.won[h] = w
      out.tied[h] = t
    }
    return out
  }
  const blank = (): Seen => ({ met: new Float32Array(169), won: new Float32Array(169), tied: new Float32Array(169) })
  const ones = new Float32Array(169).fill(1)
  const anyHand = see(ones, blank())

  const plays = nodes.filter((n) => n.seat >= 0)
  const jam = new Map(plays.map((n) => [n, new Float32Array(169).fill(0.5)]))
  const regret = new Map(plays.map((n) => [n, new Float32Array(338)]))
  const total = new Map(plays.map((n) => [n, new Float32Array(169)]))
  const seen = new Map(plays.map((n) => [n, blank()]))
  const of = (m: Mine) => (m.node ? seen.get(m.node)! : anyHand)
  const rangeOf = (m: Mine) => (m.node ? jam.get(m.node)! : ones)

  const ends = new Map<JamNode, End>()
  for (const n of nodes) if (n.seat < 0) {
    const acted = new Map<number, JamNode>()
    const folded: Mine[] = []
    for (let c = n; c.parent; c = c.parent) {
      acted.set(c.parent.seat, c.parent)
      if (c === c.parent.children[0]) folded.push({ seat: c.parent.seat, node: c.parent })
    }
    const live = n.live.map((seat) => ({ seat, node: acted.get(seat) ?? null }))
    const orders = n.live.length === 2 ? [n.live, n.live.toReversed()] : permutations(n.live)
    const results = orders.map((order) => ({ order, worth: worth(settle(stacks, n.put, order)) }))
    if (n.live.length === 2) results.splice(1, 0, { order: n.live, worth: worth(settle(stacks, n.put, n.live, true)) })
    ends.set(n, { folded, live, results })
  }

  // Hands in order of strength on some random boards, for pots with three or more players.
  const crowds = [...ends].filter(([, e]) => e.live.length > 2)
  const ladders = Array.from({ length: crowds.length ? BOARDS : 0 }, () => {
    const board: number[] = []
    while (board.length < 5) {
      const c = Math.floor(Math.random() * 52)
      if (!board.includes(c)) board.push(c)
    }
    const power = hands.map((list) => {
      const free = list.filter((x) => !board.includes(x[0]) && !board.includes(x[1]))
      return free.length ? evalCards([...board, ...free[Math.floor(Math.random() * free.length)]]) + Math.random() : 0
    })
    return Uint8Array.from(power.keys()).sort((a, b) => power[a] - power[b])
  })
  /** Average worth for each seat of a crowded pot: by own hand for those in it, one number for the rest. */
  const crowdWorth = new Map<JamNode, Float64Array[]>()
  function rankCrowd({ live, results }: End) {
    const ranges = new Map(live.map((m) => {
      const r = Float64Array.from(rangeOf(m), (x, h) => x * PRIOR[h])
      const sum = r.reduce((a, b) => a + b, 0) || 1
      return [m.seat, r.map((x) => x / sum)]
    }))
    const out = stacks.map(() => new Float64Array(169))
    const chance = new Float64Array(results.length)
    for (const ladder of ladders) {
      const known = new Map<string, Float64Array>()
      /** For each hand, the chance that `seats` finish in this order and all beat it, or all lose to it. */
      const chain = (seats: number[], better: boolean): Float64Array => {
        const key = `${better}${seats}`
        let f = known.get(key)
        if (f) return f
        f = new Float64Array(169).fill(1)
        if (seats.length) {
          const before = chain(seats.slice(0, -1), better)
          const range = ranges.get(seats.at(-1)!)!
          let sum = 0
          for (let k = 0; k < 169; k++) {
            const h = ladder[better ? 168 - k : k]
            const x = before[h] * range[h]
            f[h] = sum + x / 2
            sum += x
          }
        }
        known.set(key, f)
        return f
      }
      for (const { seat } of live) {
        const mine = ranges.get(seat)!
        const total = out[seat]
        for (let i = 0; i < results.length; i++) {
          const { order, worth } = results[i]
          const at = order.indexOf(seat)
          const above = chain(order.slice(0, at), true)
          const below = chain(order.slice(at + 1).reverse(), false)
          const w = worth[seat] / BOARDS
          let p = 0
          for (let h = 0; h < 169; h++) {
            const x = above[h] * below[h]
            total[h] += x * w
            p += x * mine[h]
          }
          if (seat === live[0].seat) chance[i] += p / BOARDS
        }
      }
    }
    stacks.forEach((_, s) => {
      if (!ranges.has(s)) out[s].fill(results.reduce((sum, r, i) => sum + chance[i] * r.worth[s], 0))
    })
    return out
  }

  /** Value of every hand of `p` at the end of the hand, times the chance that the others play that way. */
  function endValue(n: JamNode, p: number): Float32Array {
    const { folded, live, results } = ends.get(n)!
    const out = new Float32Array(169)
    const mine = live.findIndex((m) => m.seat === p)
    if (live.length === 1) out.fill(results[0].worth[p])
    else if (live.length > 2) out.set(crowdWorth.get(n)![p])
    else if (mine >= 0) {
      const { met, won, tied } = of(live[1 - mine])
      const [win, split, lose] = [results[mine * 2].worth[p], results[1].worth[p], results[2 - mine * 2].worth[p]]
      for (let h = 0; h < 169; h++) out[h] = lose * met[h] + (win - lose) * won[h] + (split - lose) * tied[h]
    } else {
      const [a, b] = live
      const { met, won, tied } = of(b)
      const range = rangeOf(a)
      let [m, w, t] = [0, 0, 0]
      for (let h = 0; h < 169; h++) {
        const r = range[h] * PRIOR[h]
        m += r * met[h]
        w += r * won[h]
        t += r * tied[h]
      }
      out.fill(m > 0 ? (results[0].worth[p] * w + results[1].worth[p] * t + results[2].worth[p] * (m - w - t)) / m : 0)
    }
    // The two-player formula above already counts the chance of the other hand being in.
    for (const other of live) if (other.seat !== p && !(live.length === 2 && mine >= 0)) {
      const { met } = of(other)
      for (let h = 0; h < 169; h++) out[h] *= met[h]
    }
    for (const { seat, node } of folded) if (seat !== p) {
      const { met } = seen.get(node!)!
      for (let h = 0; h < 169; h++) out[h] *= 1 - met[h]
    }
    return out
  }

  function values(n: JamNode, p: number, onMine: (n: JamNode, fold: Float32Array, go: Float32Array) => Float32Array): Float32Array {
    if (n.seat < 0) return endValue(n, p)
    const fold = values(n.children[0], p, onMine)
    const go = values(n.children[1], p, onMine)
    if (n.seat === p) return onMine(n, fold, go)
    for (let h = 0; h < 169; h++) fold[h] += go[h]
    return fold
  }

  const refresh = () => { for (const [n, e] of crowds) crowdWorth.set(n, rankCrowd(e)) }
  const watch = () => { for (const n of plays) see(jam.get(n)!, seen.get(n)!) }
  let nextRefresh = 0
  for (let i = 0; i < ITERATIONS; i++) {
    watch()
    if (i === nextRefresh) {
      refresh()
      nextRefresh = (i + 1) * 3
    }
    const keep = i ** 1.5 / (i ** 1.5 + 1)
    for (let p = 0; p < stacks.length; p++) values(nodes[0], p, (n, fold, go) => {
      const r = regret.get(n)!
      const j = jam.get(n)!
      for (let h = 0; h < 169; h++) {
        const v = fold[h] + j[h] * (go[h] - fold[h])
        r[h] = r[h] * (r[h] > 0 ? keep : 0.5) + fold[h] - v
        r[169 + h] = r[169 + h] * (r[169 + h] > 0 ? keep : 0.5) + go[h] - v
        fold[h] = v
      }
      return fold
    })
    for (const n of plays) {
      const [r, j, t] = [regret.get(n)!, jam.get(n)!, total.get(n)!]
      for (let h = 0; h < 169; h++) {
        t[h] += (i + 1) ** 2 * j[h]
        const [f, g] = [Math.max(0, r[h]), Math.max(0, r[169 + h])]
        j[h] = f + g > 0 ? g / (f + g) : 0.5
      }
    }
  }

  const weight = (ITERATIONS * (ITERATIONS + 1) * (2 * ITERATIONS + 1)) / 6
  for (const n of plays) jam.set(n, total.get(n)!.map((x) => (x / weight < 0.01 ? 0 : x / weight > 0.99 ? 1 : x / weight)))
  watch()
  refresh()
  const solution: JamSolution = { jam: {}, gain: {}, gap: 0 }
  for (let p = 0; p < stacks.length; p++) {
    const played = values(nodes[0], p, (n, fold, go) => {
      const mass = new Float32Array(169).fill(1)
      for (let c = n; c.parent; c = c.parent) {
        const { met } = seen.get(c.parent)!
        const folds = c === c.parent.children[0]
        for (let h = 0; h < 169; h++) mass[h] *= folds ? 1 - met[h] : met[h]
      }
      const j = jam.get(n)!
      solution.jam[n.id] = j
      solution.gain[n.id] = go.map((g, h) => (mass[h] > 0 ? (g - fold[h]) / mass[h] : 0))
      return fold.map((f, h) => f + j[h] * (go[h] - f))
    })
    const best = values(nodes[0], p, (_, fold, go) => fold.map((f, h) => Math.max(f, go[h])))
    solution.gap = Math.max(solution.gap, best.reduce((s, b, h) => s + PRIOR[h] * (b - played[h]), 0))
  }
  return solution
}
