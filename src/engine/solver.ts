import { type Ctx, Game, type Spec } from './game.ts'
import type { Node } from './tree.ts'
import { type Mode, type Step, type View, Walker, canonicalPath, relabel } from './walker.ts'

type Pair = [Float32Array, Float32Array]

export type BankTask =
  | { type: 'walk'; p: number; mode: Mode; iteration: number; reach: Float32Array }
  | { type: 'equity'; p: number; reach: Float32Array }
  | { type: 'view'; line: number; card: number; reach: Pair; path: Step[] }

/** Owns every board below a share of the next street's cards. */
export class Bank {
  game: Game
  walker: Walker
  ctxs: Ctx['deals']

  constructor(spec: Spec, cards: number[]) {
    this.game = new Game(spec)
    this.walker = new Walker(this.game)
    this.ctxs = this.game.deals(spec.board, this.game.rootGroup)
      .filter((deal) => cards.includes(deal.card))
      .map((deal) => ({ deal, ctx: this.game.makeCtx([...spec.board, deal.card], deal.group) }))
  }

  run(task: BankTask): Float32Array | View {
    const { game, walker } = this
    const boardCards = game.spec.board.length
    if (task.type === 'view') {
      const { ctx } = this.ctxs.find((c) => c.deal.card === task.card)!
      return walker.view(game.lines[task.line].children[0], ctx, walker.blocked(task.card, task.reach), task.path)
    }
    const { p, reach } = task
    const n = game.hands[p].n
    const m = game.hands[1 - p].n
    if (task.type === 'equity') {
      const out = new Float32Array(n)
      for (const d of this.ctxs) walker.equityInto(d, boardCards, p, reach, out)
      return out
    }
    walker.iteration = task.iteration
    const out = new Float32Array(game.lines.length * n)
    game.lines.forEach((line, i) => {
      const r = reach.subarray(i * m, (i + 1) * m)
      if (!r.some((x) => x > 0)) return
      const o = out.subarray(i * n, (i + 1) * n)
      for (const d of this.ctxs) walker.dealInto(line, d, boardCards, p, r, o, task.mode)
    })
    return out
  }
}

export type BankClient = {
  cards: number[]
  run(task: BankTask): Promise<Float32Array | View>
  close?(): void
}

export const localBank = (spec: Spec, cards: number[]): BankClient => {
  const bank = new Bank(spec, cards)
  return { cards, run: async (task) => bank.run(task) }
}

/** Solves the root street here and hands every later street to the banks. */
export class Solver {
  game: Game
  iteration = 0
  #walker: Walker
  #ctx: Ctx
  #banks: BankClient[]

  constructor(spec: Spec, bankCount: number, connect: (spec: Spec, cards: number[]) => BankClient = localBank) {
    this.game = new Game(spec)
    this.#walker = new Walker(this.game)
    this.#ctx = this.game.makeCtx(spec.board, this.game.rootGroup, spec.board.length)
    const cards = spec.board.length < 5 ? this.game.deals(spec.board, this.game.rootGroup).map((d) => d.card) : []
    const count = Math.min(Math.max(1, bankCount), cards.length)
    this.#banks = Array.from({ length: count }, (_, i) => connect(spec, cards.filter((_, k) => k % count === i)))
  }

  async #sum(task: BankTask, size: number): Promise<Float32Array> {
    const parts = (await Promise.all(this.#banks.map((b) => b.run(task)))) as Float32Array[]
    const total = new Float32Array(size)
    for (const part of parts) for (let i = 0; i < size; i++) total[i] += part[i]
    return total
  }

  /** Fetches the values of every later street reachable from `node`. */
  async #loadRemote(node: Node, p: number, reach: Float32Array, mode: Mode) {
    const { lines, hands } = this.game
    if (!lines.length) return
    const m = hands[1 - p].n
    const reaches = new Float32Array(lines.length * m)
    const visit = (at: Node, r: Float32Array) => {
      if (at.kind === 'chance') reaches.set(r, at.line * m)
      if (at.kind !== 'action') return
      if (at.player === p) return at.children.forEach((c) => visit(c, r))
      const sigma = at.children.map(() => new Float32Array(m))
      this.#walker.strategy(at, this.#ctx, mode, sigma)
      at.children.forEach((c, a) => visit(c, sigma[a].map((s, h) => s * r[h])))
    }
    visit(node, reach)
    this.#walker.remote = await this.#sum(
      { type: 'walk', p, mode, iteration: this.iteration, reach: reaches }, lines.length * hands[p].n)
  }

  async #values(node: Node, p: number, reach: Float32Array, mode: Mode): Promise<Float32Array> {
    await this.#loadRemote(node, p, reach, mode)
    const out = new Float32Array(this.game.hands[p].n)
    this.#walker.walk(node, this.#ctx, p, reach, out, mode)
    return out
  }

  async step() {
    this.#walker.iteration = this.iteration
    for (const p of [0, 1]) await this.#values(this.game.root, p, this.game.hands[1 - p].weight, 'train')
    this.iteration++
  }

  /** Average value of the whole range of `p`, in chips. */
  async value(p: number, mode: Mode): Promise<number> {
    const { hands, root } = this.game
    const opp = hands[1 - p].weight
    const values = await this.#values(root, p, opp, mode)
    const faced = new Float32Array(hands[p].n)
    this.#walker.compatible(p, opp, faced)
    let sum = 0
    let mass = 0
    for (let h = 0; h < values.length; h++) {
      sum += hands[p].weight[h] * values[h]
      mass += hands[p].weight[h] * faced[h]
    }
    return mass > 0 ? sum / mass : 0
  }

  /** How much a perfect opponent gains per hand against this solution, as a share of the pot. */
  async exploitability(): Promise<number> {
    const { pot } = this.game.spec
    return ((await this.value(0, 'best')) + (await this.value(1, 'best')) - pot) / 2 / pot
  }

  close() {
    for (const bank of this.#banks) bank.close?.()
  }

  nodeAt(path: Step[]): Node {
    return path.reduce((n, s) => ('action' in s ? n.children[s.action] : n.children[0]), this.game.root)
  }

  async view(path: Step[]): Promise<View> {
    const { game } = this
    let node = game.root
    let reach: Pair = [game.hands[0].weight, game.hands[1].weight]
    for (const [i, step] of path.entries()) {
      if ('action' in step) {
        reach = this.#walker.follow(node, this.#ctx, step.action, reach)
        node = node.children[step.action]
        continue
      }
      for (const deal of game.deals(game.spec.board, game.rootGroup)) {
        const twin = deal.orbit.find((o) => o.card === step.card)
        if (!twin) continue
        const bank = this.#banks.find((b) => b.cards.includes(deal.card))!
        const view = await bank.run({
          type: 'view', line: node.line, card: deal.card, reach, path: canonicalPath(twin, path.slice(i + 1)),
        })
        return relabel(view as View, twin)
      }
      throw new Error('Carta indisponível')
    }
    return this.#describe(node, reach)
  }

  async #describe(node: Node, reach: Pair): Promise<View> {
    const walker = this.#walker
    if (this.game.spec.board.length === 5) return walker.describe(node, this.#ctx, reach)
    const view: View = {
      actor: node.player, reach,
      ev: [new Float32Array(0), new Float32Array(0)],
      equity: [new Float32Array(0), new Float32Array(0)],
      freq: new Float32Array(0), actionEv: new Float32Array(0),
    }
    // The acting player goes last so its remote values stay loaded for the per-action breakdown.
    for (const p of [1 - node.player, node.player]) {
      const opp = reach[1 - p]
      const equity = await this.#sum({ type: 'equity', p, reach: opp }, this.game.hands[p].n)
      view.equity[p] = walker.perHand(p, opp, equity)
      view.ev[p] = walker.perHand(p, opp, await this.#values(node, p, opp, 'average'))
    }
    if (node.kind === 'action') walker.describeActions(node, this.#ctx, reach[1 - node.player], view)
    return view
  }
}
