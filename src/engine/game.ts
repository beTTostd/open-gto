import { classOf, evalMasks } from './cards.ts'
import type { Range } from './range.ts'
import { type Node, type TreeConfig, buildTree } from './tree.ts'

export type Spec = {
  /** 3, 4 or 5 cards. */
  board: number[]
  /** Out of position first. */
  ranges: [Range, Range]
  pot: number
  /** Effective stack behind. */
  stack: number
  tree: TreeConfig
  /**
   * Much faster, for averages over many flops: deals only some turns and rivers, spread over the ranks, and
   * keeps 4 combos of each offsuit hand and pair, with every suit equally often, to stand for all of them.
   * `must` is for replaying a hand: that turn and river are always dealt, and every combo stays.
   */
  sample?: { turns: number; rivers: number; seed: number; must?: number[] }
}

export type Hands = {
  n: number
  c1: Uint8Array
  c2: Uint8Array
  weight: Float32Array
  /** Index of the same two cards in the opponent's list, -1 when absent. */
  same: Int16Array
  /** Hand indexes that contain each card. */
  withCard: Uint16Array[]
}

/** A suit permutation: suit s becomes perm[s]. */
type Perm = number[]
/** maps[p][h] is the hand whose value h takes when suits are relabelled; null is identity. */
export type Orbit = { card: number; perm: Perm; maps: [Uint16Array, Uint16Array] | null }
/** `scale[p][h]` turns a sum over the dealt cards into the average that hand `h` sees. */
export type Deal = { card: number; orbit: Orbit[]; group: Perm[]; scale: [Float32Array, Float32Array] }

/** One concrete board: strategy storage for its street plus every next-card board. */
export type Ctx = {
  board: number[]
  regret: Float32Array
  strat: Float32Array
  deals: { deal: Deal; ctx: Ctx }[]
  /** River only, one entry per player. */
  ranking: Ranking[]
}

/** Live hands sorted from weakest to strongest, laid out for sequential showdown sweeps. */
export type Ranking = {
  hand: Uint16Array
  c1: Uint8Array
  c2: Uint8Array
  /** How many ranked opponent hands are strictly weaker, and how many are no stronger. */
  beats: Uint16Array
  atLeast: Uint16Array
}

const ALL_PERMS: Perm[] = []
for (let a = 0; a < 4; a++)
  for (let b = 0; b < 4; b++)
    for (let c = 0; c < 4; c++)
      if (a !== b && b !== c && a !== c) ALL_PERMS.push([a, b, c, 6 - a - b - c])

const permute = (card: number, p: Perm) => (card & ~3) | p[card & 3]
const invert = (p: Perm): Perm => [0, 1, 2, 3].map((s) => p.indexOf(s))

export class Game {
  spec: Spec
  root: Node
  hands: [Hands, Hands]
  /** Chance nodes closing the root street, in `line` order. */
  lines: Node[] = []
  /** Floats per board, by number of board cards. */
  streetSize: Record<number, number> = { 3: 0, 4: 0, 5: 0 }
  rootGroup: Perm[]

  constructor(spec: Spec) {
    this.spec = spec
    this.hands = this.#buildHands(spec)
    if (!this.hands[0].n || !this.hands[1].n) throw new Error('Um dos ranges ficou vazio neste board')
    this.root = buildTree(spec.board.length, spec.pot, spec.stack, spec.tree)
    this.#layout(this.root, spec.board.length)
    const key = [...spec.board].sort((a, b) => a - b).join()
    // A sample of combos does not look the same after swapping suits, so it cannot use the symmetry.
    this.rootGroup = ALL_PERMS.slice(0, spec.sample ? 1 : undefined).filter(
      (p) => spec.board.map((c) => permute(c, p)).sort((a, b) => a - b).join() === key,
    )
  }

  #buildHands(spec: Spec): [Hands, Hands] {
    const index = [0, 1].map(() => new Int16Array(52 * 52).fill(-1))
    const lists = [0, 1].map((p) => {
      const list: [number, number, number][] = []
      for (let a = 1; a < 52; a++)
        for (let b = 0; b < a; b++) {
          let w = spec.ranges[p][classOf(a, b)]
          if (w <= 0 || spec.board.includes(a) || spec.board.includes(b)) continue
          if (spec.sample && !spec.sample.must && (a & 3) !== (b & 3)) {
            const step = (a - b) & 3
            const pair = a >> 2 === b >> 2
            if (step !== 1 && !(pair && step === 3)) continue
            w *= pair ? 1.5 : 3
          }
          index[p][a * 52 + b] = list.length
          list.push([a, b, w])
        }
      return list
    })
    return [0, 1].map((p) => {
      const list = lists[p]
      const withCard = Array.from({ length: 52 }, (_, c) =>
        Uint16Array.from(list.flatMap(([a, b], i) => (a === c || b === c ? [i] : []))))
      return {
        n: list.length,
        c1: Uint8Array.from(list, (h) => h[0]),
        c2: Uint8Array.from(list, (h) => h[1]),
        weight: Float32Array.from(list, (h) => h[2]),
        same: Int16Array.from(list, (h) => index[1 - p][h[0] * 52 + h[1]]),
        withCard,
      }
    }) as [Hands, Hands]
  }

  #layout(node: Node, rootCards: number) {
    if (node.kind === 'action') {
      node.off = this.streetSize[node.cards]
      this.streetSize[node.cards] += node.children.length * this.hands[node.player].n
    } else if (node.kind === 'chance' && node.cards === rootCards) {
      node.line = this.lines.length
      this.lines.push(node)
    }
    for (const child of node.children) this.#layout(child, rootCards)
  }

  /** Next cards grouped by suit symmetry; only the first card of each orbit is solved. */
  deals(board: number[], group: Perm[]): Deal[] {
    const seen = new Set(board)
    const found: Omit<Deal, 'scale'>[] = []
    for (let card = 0; card < 52; card++) {
      if (seen.has(card)) continue
      const orbit: Orbit[] = []
      for (const perm of group) {
        const image = permute(card, perm)
        if (seen.has(image)) continue
        seen.add(image)
        orbit.push({ card: image, perm, maps: image === card ? null : this.#handMaps(invert(perm)) })
      }
      found.push({ card, orbit, group: group.filter((p) => permute(card, p) === card) })
    }
    const kept = this.#sample(found, board)
    const dealt = new Uint8Array(52)
    let total = 0
    for (const d of kept) for (const o of d.orbit) total += dealt[o.card] = 1
    const free = 52 - board.length
    const scale = this.hands.map(({ n, c1, c2 }) => Float32Array.from({ length: n }, (_, h) =>
      (free - 2) / (free - 4) / Math.max(1, total - dealt[c1[h]] - dealt[c2[h]]))) as Deal['scale']
    return kept.map((d) => ({ ...d, scale }))
  }

  #sample<T extends { card: number }>(deals: T[], board: number[]): T[] {
    const { sample } = this.spec
    const count = sample ? (board.length === 3 ? sample.turns : sample.rivers) : Infinity
    if (count >= deals.length) return deals
    let x = board.reduce((s, c) => Math.imul(s ^ c, 16777619), sample!.seed + 2166136261)
    const random = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296
    // Suits in random order within each rank, then every k-th card, so ranks and suits both stay balanced.
    const order = deals.map((d) => ({ d, key: (d.card >> 2) + random() })).sort((a, b) => a.key - b.key)
    const start = random()
    const picks = Array.from({ length: count }, (_, i) => order[Math.floor(((i + start) * deals.length) / count)].d)
    const must = sample!.must ?? []
    const at = board.slice(3).every((c, i) => c === must[i]) ? order.findIndex(({ d }) => d.card === must[board.length - 3]) : -1
    // Takes the place of the pick closest in rank.
    if (at >= 0 && !picks.includes(order[at].d)) picks[Math.floor((at * count) / deals.length)] = order[at].d
    return picks
  }

  #handMaps(perm: Perm): [Uint16Array, Uint16Array] {
    return this.hands.map((hs) => {
      const at = new Map<number, number>()
      for (let i = 0; i < hs.n; i++) at.set(hs.c1[i] * 52 + hs.c2[i], i)
      return Uint16Array.from({ length: hs.n }, (_, i) => {
        const a = permute(hs.c1[i], perm)
        const b = permute(hs.c2[i], perm)
        return at.get(Math.max(a, b) * 52 + Math.min(a, b))!
      })
    }) as [Uint16Array, Uint16Array]
  }

  /** `depth` limits how many further cards get their own storage below this board. */
  makeCtx(board: number[], group: Perm[], depth = 5): Ctx {
    const size = this.streetSize[board.length]
    const ctx: Ctx = {
      board, regret: new Float32Array(size), strat: new Float32Array(size), deals: [], ranking: [],
    }
    if (board.length === 5) this.#rankHands(ctx)
    else if (depth > board.length)
      ctx.deals = this.deals(board, group).map((deal) => ({
        deal, ctx: this.makeCtx([...board, deal.card], deal.group, depth),
      }))
    return ctx
  }

  #rankHands(ctx: Ctx) {
    const base = [0, 0, 0, 0]
    for (const c of ctx.board) base[c & 3] |= 1 << (c >> 2)
    const m = [0, 0, 0, 0]
    const ranked = this.hands.map((hs) => {
      const power = new Int32Array(hs.n)
      const live: number[] = []
      for (let i = 0; i < hs.n; i++) {
        const a = hs.c1[i]
        const b = hs.c2[i]
        if (ctx.board.includes(a) || ctx.board.includes(b)) continue
        m[0] = base[0]; m[1] = base[1]; m[2] = base[2]; m[3] = base[3]
        m[a & 3] |= 1 << (a >> 2)
        m[b & 3] |= 1 << (b >> 2)
        power[i] = evalMasks(m[0], m[1], m[2], m[3])
        live.push(i)
      }
      const hand = Uint16Array.from(live).sort((x, y) => power[x] - power[y])
      return { hand, power: Int32Array.from(hand, (i) => power[i]) }
    })
    ctx.ranking = ranked.map(({ hand, power }, p) => {
      const theirs = ranked[1 - p].power
      const beats = new Uint16Array(hand.length)
      const atLeast = new Uint16Array(hand.length)
      let lo = 0
      let hi = 0
      for (let i = 0; i < hand.length; i++) {
        while (lo < theirs.length && theirs[lo] < power[i]) lo++
        while (hi < theirs.length && theirs[hi] <= power[i]) hi++
        beats[i] = lo
        atLeast[i] = hi
      }
      const { c1, c2 } = this.hands[p]
      return { hand, c1: Uint8Array.from(hand, (h) => c1[h]), c2: Uint8Array.from(hand, (h) => c2[h]), beats, atLeast }
    })
  }

  /** Bytes the full solve will allocate for strategies. */
  memory(): number {
    const count = (board: number[], group: Perm[]): number => {
      let total = this.streetSize[board.length]
      if (board.length < 5)
        for (const d of this.deals(board, group)) total += count([...board, d.card], d.group)
      return total
    }
    return count(this.spec.board, this.rootGroup) * 8
  }
}
