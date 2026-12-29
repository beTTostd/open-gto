import type { Ctx, Game, Orbit } from './game.ts'
import type { Node } from './tree.ts'

export type Mode = 'train' | 'average' | 'best'

/** What the UI shows for one decision or street end. Arrays are indexed by hand. */
export type View = {
  /** Player to act, or 0 when nobody is. */
  actor: number
  /** Reach of each player's hands when both follow the solution. */
  reach: [Float32Array, Float32Array]
  /** Chips won on average from here on, per hand, net of chips put in after the root. */
  ev: [Float32Array, Float32Array]
  equity: [Float32Array, Float32Array]
  /** Acting player's action frequencies, one block of hands per action. */
  freq: Float32Array
  /** Acting player's value of each action, same layout. */
  actionEv: Float32Array
}

/** A step along the tree: take an action by index or deal a card. */
export type Step = { action: number } | { card: number }

/** Vector-form Discounted CFR over one board context. */
export class Walker {
  game: Game
  iteration = 0
  /** Values of the root street's chance nodes when they were computed elsewhere. */
  remote: Float32Array | null = null
  #pool: Float32Array[] = []
  #sp = 0
  #below = new Float64Array(52)
  #above = new Float64Array(52)

  constructor(game: Game) {
    this.game = game
  }

  #alloc(): Float32Array {
    if (this.#sp === this.#pool.length)
      this.#pool.push(new Float32Array(Math.max(this.game.hands[0].n, this.game.hands[1].n)))
    return this.#pool[this.#sp++]
  }

  /** Writes the node's current (`train`) or average strategy, one block of n hands per action. */
  strategy(node: Node, ctx: Ctx, mode: Mode, out: Float32Array[]) {
    const n = this.game.hands[node.player].n
    const actions = node.children.length
    const src = mode === 'train' ? ctx.regret : ctx.strat
    const sum = this.#alloc().fill(0)
    for (let a = 0; a < actions; a++) {
      const o = out[a]
      const base = node.off + a * n
      for (let h = 0; h < n; h++) {
        const v = src[base + h]
        const pos = v > 0 ? v : 0
        o[h] = pos
        sum[h] += pos
      }
    }
    const uniform = 1 / actions
    for (let h = 0; h < n; h++) sum[h] = sum[h] > 1e-20 ? 1 / sum[h] : 0
    for (let a = 0; a < actions; a++) {
      const o = out[a]
      for (let h = 0; h < n; h++) o[h] = sum[h] > 0 ? o[h] * sum[h] : uniform
    }
    this.#sp--
  }

  /** Counterfactual value of every hand of `p` at `node`, given the opponent's reach. */
  walk(node: Node, ctx: Ctx, p: number, reach: Float32Array, out: Float32Array, mode: Mode) {
    const { pot } = this.game.spec
    const mark = this.#sp
    if (node.kind === 'fold') {
      this.#fold(p, reach, out, node.player === p ? -node.put[p] : pot + node.put[1 - p])
    } else if (node.kind === 'showdown') {
      this.#showdown(ctx, p, reach, out, pot / 2, pot / 2 + node.put[p])
    } else if (node.kind === 'chance') {
      if (this.remote && node.line >= 0) {
        const n = this.game.hands[p].n
        out.set(this.remote.subarray(node.line * n, (node.line + 1) * n))
      } else {
        out.fill(0)
        for (const d of ctx.deals) this.dealInto(node, d, ctx.board.length, p, reach, out, mode)
      }
    } else if (node.player === p) this.#own(node, ctx, p, reach, out, mode)
    else this.#opponent(node, ctx, p, reach, out, mode)
    this.#sp = mark
  }

  #own(node: Node, ctx: Ctx, p: number, reach: Float32Array, out: Float32Array, mode: Mode) {
    const n = this.game.hands[p].n
    const actions = node.children.length
    const values: Float32Array[] = []
    for (let a = 0; a < actions; a++) {
      values.push(this.#alloc())
      this.walk(node.children[a], ctx, p, reach, values[a], mode)
    }
    if (mode === 'best') {
      out.set(values[0].subarray(0, n))
      for (let a = 1; a < actions; a++) {
        const v = values[a]
        for (let h = 0; h < n; h++) if (v[h] > out[h]) out[h] = v[h]
      }
      return
    }
    const sigma: Float32Array[] = []
    for (let a = 0; a < actions; a++) sigma.push(this.#alloc())
    this.strategy(node, ctx, mode, sigma)
    out.fill(0)
    for (let a = 0; a < actions; a++) {
      const v = values[a]
      const s = sigma[a]
      for (let h = 0; h < n; h++) out[h] += s[h] * v[h]
    }
    if (mode !== 'train') return
    // DCFR discounts (alpha 1.5, beta 0): old positive regret fades slowly, negative halves.
    const t = this.iteration ** 1.5
    const keep = t / (t + 1)
    const regret = ctx.regret
    for (let a = 0; a < actions; a++) {
      const v = values[a]
      const base = node.off + a * n
      for (let h = 0; h < n; h++) {
        const r = regret[base + h]
        regret[base + h] = r * (r > 0 ? keep : 0.5) + v[h] - out[h]
      }
    }
  }

  #opponent(node: Node, ctx: Ctx, p: number, reach: Float32Array, out: Float32Array, mode: Mode) {
    const n = this.game.hands[p].n
    const m = this.game.hands[1 - p].n
    const actions = node.children.length
    const sigma: Float32Array[] = []
    for (let a = 0; a < actions; a++) sigma.push(this.#alloc())
    this.strategy(node, ctx, mode, sigma)
    const value = this.#alloc()
    // Weighting iteration t by t^2 is DCFR's gamma = 2 average.
    const weight = (this.iteration + 1) ** 2
    out.fill(0)
    for (let a = 0; a < actions; a++) {
      const s = sigma[a]
      let live = 0
      for (let h = 0; h < m; h++) {
        s[h] *= reach[h]
        live += s[h]
      }
      if (live <= 1e-12) continue
      if (mode === 'train') {
        const base = node.off + a * m
        const strat = ctx.strat
        for (let h = 0; h < m; h++) strat[base + h] += weight * s[h]
      }
      this.walk(node.children[a], ctx, p, s, value, mode)
      for (let h = 0; h < n; h++) out[h] += value[h]
    }
  }

  /** Adds one dealt card (and its suit-symmetric twins) to a chance node's value. */
  dealInto(
    node: Node, { deal, ctx }: Ctx['deals'][number], boardCards: number,
    p: number, reach: Float32Array, out: Float32Array, mode: Mode,
  ) {
    const mark = this.#sp
    const next = this.#alloc()
    const value = this.#alloc()
    this.#block(1 - p, deal.card, reach, next)
    this.walk(node.children[0], ctx, p, next, value, mode)
    this.#spread(deal, boardCards, p, value, out)
    this.#sp = mark
  }

  #block(q: number, card: number, reach: Float32Array, next: Float32Array) {
    next.set(reach.length > next.length ? reach.subarray(0, next.length) : reach)
    for (const h of this.game.hands[q].withCard[card]) next[h] = 0
  }

  #spread(deal: Ctx['deals'][number]['deal'], boardCards: number, p: number, value: Float32Array, out: Float32Array) {
    const n = this.game.hands[p].n
    const scale = 1 / (48 - boardCards)
    for (const h of this.game.hands[p].withCard[deal.card]) value[h] = 0
    for (const { maps } of deal.orbit) {
      if (maps) {
        const map = maps[p]
        for (let h = 0; h < n; h++) out[h] += value[map[h]] * scale
      } else for (let h = 0; h < n; h++) out[h] += value[h] * scale
    }
  }

  #fold(p: number, reach: Float32Array, out: Float32Array, payoff: number) {
    this.compatible(p, reach, out)
    const n = this.game.hands[p].n
    for (let h = 0; h < n; h++) out[h] *= payoff
  }

  /** Opponent reach left once each hand of `p` removes its own cards. */
  compatible(p: number, reach: Float32Array, out: Float32Array) {
    const mine = this.game.hands[p]
    const theirs = this.game.hands[1 - p]
    const by = this.#below.fill(0)
    let total = 0
    for (let k = 0; k < theirs.n; k++) {
      const r = reach[k]
      total += r
      by[theirs.c1[k]] += r
      by[theirs.c2[k]] += r
    }
    for (let h = 0; h < mine.n; h++) {
      const s = mine.same[h]
      out[h] = total - by[mine.c1[h]] - by[mine.c2[h]] + (s >= 0 ? reach[s] : 0)
    }
  }

  /** value = base * (hands faced) + win * (hands beaten - hands lost to). */
  #showdown(ctx: Ctx, p: number, reach: Float32Array, out: Float32Array, base: number, win: number) {
    const { same } = this.game.hands[p]
    const { hand, c1, c2, beats, atLeast } = ctx.ranking[p]
    const theirs = ctx.ranking[1 - p]
    const { c1: d1, c2: d2 } = theirs
    const n = hand.length
    const m = theirs.hand.length
    const sorted = this.#alloc()
    const lo = this.#below.fill(0)
    const hi = this.#above.fill(0)
    out.fill(0)
    for (let j = 0; j < m; j++) sorted[j] = reach[theirs.hand[j]]
    let sum = 0
    let j = 0
    for (let i = 0; i < n; i++) {
      for (const end = beats[i]; j < end; j++) {
        const r = sorted[j]
        sum += r
        lo[d1[j]] += r
        lo[d2[j]] += r
      }
      out[hand[i]] = win * (sum - lo[c1[i]] - lo[c2[i]])
    }
    for (; j < m; j++) {
      const r = sorted[j]
      sum += r
      lo[d1[j]] += r
      lo[d2[j]] += r
    }
    const total = sum
    sum = 0
    j = m - 1
    for (let i = n - 1; i >= 0; i--) {
      for (const end = atLeast[i]; j >= end; j--) {
        const r = sorted[j]
        sum += r
        hi[d1[j]] += r
        hi[d2[j]] += r
      }
      const h = hand[i]
      const a = c1[i]
      const b = c2[i]
      const t = same[h]
      out[h] += base * (total - lo[a] - lo[b] + (t >= 0 ? reach[t] : 0)) - win * (sum - hi[a] - hi[b])
    }
    this.#sp--
  }

  /** Showdown share if the rest of the board ran out with no more betting. */
  equity(ctx: Ctx, p: number, reach: Float32Array, out: Float32Array) {
    if (ctx.board.length === 5) return this.#showdown(ctx, p, reach, out, 0.5, 0.5)
    out.fill(0)
    for (const d of ctx.deals) this.equityInto(d, ctx.board.length, p, reach, out)
  }

  equityInto({ deal, ctx }: Ctx['deals'][number], boardCards: number, p: number, reach: Float32Array, out: Float32Array) {
    const mark = this.#sp
    const next = this.#alloc()
    const value = this.#alloc()
    this.#block(1 - p, deal.card, reach, next)
    this.equity(ctx, p, next, value)
    this.#spread(deal, boardCards, p, value, out)
    this.#sp = mark
  }

  /** Turns summed values into per-hand averages; hands facing nothing become 0. */
  perHand(p: number, reach: Float32Array, value: Float32Array): Float32Array {
    const n = this.game.hands[p].n
    const faced = new Float32Array(n)
    this.compatible(p, reach, faced)
    return Float32Array.from({ length: n }, (_, h) => (faced[h] > 1e-9 ? value[h] / faced[h] : 0))
  }

  /** Reach after the acting player takes action `a` under the average strategy. */
  follow(node: Node, ctx: Ctx, a: number, reach: [Float32Array, Float32Array]): [Float32Array, Float32Array] {
    const n = this.game.hands[node.player].n
    const sigma = node.children.map(() => new Float32Array(n))
    this.strategy(node, ctx, 'average', sigma)
    const next: [Float32Array, Float32Array] = [reach[0], reach[1]]
    next[node.player] = sigma[a].map((s, h) => s * reach[node.player][h])
    return next
  }

  blocked(card: number, reach: [Float32Array, Float32Array]): [Float32Array, Float32Array] {
    return reach.map((r, p) => {
      const next = r.slice()
      for (const h of this.game.hands[p].withCard[card]) next[h] = 0
      return next
    }) as [Float32Array, Float32Array]
  }

  /** Follows `path` inside locally stored boards and describes where it ends. */
  view(node: Node, ctx: Ctx, reach: [Float32Array, Float32Array], path: Step[]): View {
    if (!path.length) return this.describe(node, ctx, reach)
    const [step, ...rest] = path
    if ('action' in step)
      return this.view(node.children[step.action], ctx, this.follow(node, ctx, step.action, reach), rest)
    for (const d of ctx.deals)
      for (const twin of d.deal.orbit)
        if (twin.card === step.card)
          return relabel(
            this.view(node.children[0], d.ctx, this.blocked(d.deal.card, reach), canonicalPath(twin, rest)),
            twin,
          )
    throw new Error('Carta indisponível')
  }

  describe(node: Node, ctx: Ctx, reach: [Float32Array, Float32Array]): View {
    const { hands } = this.game
    const both = (fn: (p: number, out: Float32Array) => void) =>
      [0, 1].map((p) => {
        const out = new Float32Array(hands[p].n)
        fn(p, out)
        return this.perHand(p, reach[1 - p], out)
      }) as [Float32Array, Float32Array]
    const view: View = {
      actor: node.player,
      reach,
      ev: both((p, out) => this.walk(node, ctx, p, reach[1 - p], out, 'average')),
      equity: both((p, out) => this.equity(ctx, p, reach[1 - p], out)),
      freq: new Float32Array(0),
      actionEv: new Float32Array(0),
    }
    if (node.kind === 'action') this.describeActions(node, ctx, reach[1 - node.player], view)
    return view
  }

  describeActions(node: Node, ctx: Ctx, oppReach: Float32Array, view: View) {
    const n = this.game.hands[node.player].n
    const sigma = node.children.map(() => new Float32Array(n))
    this.strategy(node, ctx, 'average', sigma)
    view.freq = new Float32Array(n * sigma.length)
    view.actionEv = new Float32Array(n * sigma.length)
    node.children.forEach((child, a) => {
      const out = new Float32Array(n)
      this.walk(child, ctx, node.player, oppReach, out, 'average')
      view.freq.set(sigma[a], a * n)
      view.actionEv.set(this.perHand(node.player, oppReach, out), a * n)
    })
  }
}

/** Rewrites later cards of a path into the suits of the board that was actually solved. */
export function canonicalPath(twin: Orbit, path: Step[]): Step[] {
  return path.map((s) => ('card' in s ? { card: (s.card & ~3) | twin.perm.indexOf(s.card & 3) } : s))
}

/** Moves a view from the solved suits back to the suits the user asked for. */
export function relabel(view: View, twin: Orbit): View {
  if (!twin.maps) return view
  const [m0, m1] = twin.maps
  const pick = (v: Float32Array, m: Uint16Array) => {
    const out = new Float32Array(v.length)
    for (let base = 0; base < v.length; base += m.length)
      for (let h = 0; h < m.length; h++) out[base + h] = v[base + m[h]]
    return out
  }
  const both = (v: [Float32Array, Float32Array]): [Float32Array, Float32Array] => [pick(v[0], m0), pick(v[1], m1)]
  const actor = view.actor === 0 ? m0 : m1
  return {
    ...view,
    reach: both(view.reach),
    ev: both(view.ev),
    equity: both(view.equity),
    freq: pick(view.freq, actor),
    actionEv: pick(view.actionEv, actor),
  }
}
