/** Lines up a hand that was played with the solutions, to price the hero's decisions. */
import { classOf } from '../engine/cards.ts'
import type { Spec } from '../engine/game.ts'
import type { Hand, HandAction } from '../engine/hands.ts'
import { seatNames } from '../engine/icm.ts'
import { DEPTHS, type PreAction, type PreNode, type PreSolution, SEAT_COUNT } from '../engine/preflop.ts'
import { type Action, type Node, buildTree } from '../engine/tree.ts'
import type { Step } from '../engine/walker.ts'
import { preflopReach } from './preflopData.ts'

export type Decision = {
  /** Index into the hand's actions. */
  at: number
  actions: (PreAction | Action)[]
  freq: number[]
  evs: number[]
  /** What the hero did, -1 when the solution never considers it. */
  choice: number
  /** Costs below this, in bb, are within the error of the solution. */
  noise: number
}

const PREFLOP_NOISE = 0.05

/** Position names in the hand's own order. */
export const handSeats = ({ players, smallBlind }: Hand) =>
  smallBlind ? seatNames(players.length) : seatNames(players.length + 1).toSpliced(-2, 1)

/** The stack that matters when the hero first acts: the shorter of the hero's and the biggest one against it. */
export function effectiveStack({ actions, players, hero }: Hand): number {
  const first = actions.findIndex((a) => a.who === hero)
  const before = first < 0 ? [] : actions.slice(0, first)
  const entered = before.filter((a) => a.type !== 'fold').map((a) => a.who)
  const folded = before.filter((a) => a.type === 'fold').map((a) => a.who)
  const rivals = players.filter((_, i) => i !== hero && (entered.length ? entered.includes(i) : !folded.includes(i)))
  return Math.min(players[hero].stack, Math.max(...rivals.map((p) => p.stack)))
}

/** The solved stack closest to the one played, or null below what the solutions cover. */
export function nearestDepth(stack: number): number | null {
  if (stack < 7.5) return null
  const far = (d: number) => Math.abs(Math.log(d / stack))
  return DEPTHS.reduce((a, b) => (far(b) < far(a) ? b : a))
}

/** Seat of each player in the 8-handed solutions, counted back from the big blind; -1 for one left out. */
function solutionSeats({ players, smallBlind, hero, actions }: Hand): number[] | null {
  const last = players.length - 1
  const seats = players.map((_, i) => (i === last ? 7 : 7 - (last - i) - (smallBlind ? 0 : 1)))
  if (seats[0] >= 0) return seats
  // Nine players: someone who only folded goes, and the seats before that one move up.
  const out = players.findIndex((_, i) => i !== hero && i < last - 1 && actions.find((a) => a.who === i)?.type === 'fold')
  return out < 0 ? null : seats.map((s, i) => (i === out ? -1 : i < out ? s + 1 : s))
}

/** Real sizes are matched to the solution's when they are within this factor. */
const SIZE_FACTOR = 1.8

function matchPreflop(node: PreNode, a: HandAction, depth: number): number {
  if (a.type !== 'raise' && a.type !== 'bet') return node.actions.findIndex((x) => x.type === a.type)
  const off = node.actions.map((x) =>
    (x.type === 'raise' || x.type === 'allin' ? Math.abs(Math.log(Math.min(a.to, depth) / x.to)) : Infinity))
  const best = off.indexOf(Math.min(...off))
  return off[best] <= Math.log(SIZE_FACTOR) ? best : -1
}

export type PreflopReview = {
  decisions: Decision[]
  /** Why the rest of the preflop play could not be followed, if it could not. */
  stop: string
  /** Where the solution's line ended up. */
  node: PreNode
  seats: number[]
}

export function reviewPreflop(hand: Hand, solution: PreSolution, depth: number): PreflopReview {
  const seats = solutionSeats(hand) ?? []
  const out: PreflopReview = { decisions: [], stop: '', node: solution.root, seats }
  if (hand.players.length === 2) return { ...out, stop: 'As soluções não cobrem mesa de dois jogadores.' }
  if (!seats.length) return { ...out, stop: 'As soluções são para 8 jogadores e ninguém saiu desta mesa de 9.' }
  const names = handSeats(hand)
  const cls = classOf(...hand.cards)
  let { node } = out
  /** Folds the seats that this table did not have. */
  const skip = () => {
    while (node.seat >= 0 && !seats.includes(node.seat)) node = node.children[node.actions.findIndex((x) => x.type === 'fold')]
  }
  for (const [at, a] of hand.actions.entries()) {
    if (a.street > 0) break
    if (seats[a.who] < 0) continue
    skip()
    if (node.seat !== seats[a.who]) return { ...out, node, stop: 'As soluções não preveem tantos jogadores no pote.' }
    const choice = matchPreflop(node, a, depth)
    if (a.who === hand.hero) {
      const [freq, evs] = [solution.freq(node), solution.ev(node)]
      if (!freq || !evs) return { ...out, node, stop: 'Linha rara demais para ter solução confiável.' }
      out.decisions.push({
        at, choice, noise: PREFLOP_NOISE, actions: node.actions,
        freq: node.actions.map((_, i) => freq[i * 169 + cls]), evs: node.actions.map((_, i) => evs[i * 169 + cls]),
      })
    }
    if (choice < 0) {
      const what = a.type === 'call' ? (node.raises ? 'esse call' : 'limp') : a.type === 'fold' ? 'fold de graça' : 'esse tamanho'
      return { ...out, node, stop: `As soluções não têm ${what} de ${names[a.who]}.` }
    }
    node = node.children[choice]
  }
  skip()
  return { ...out, node }
}

export type FlopReview = {
  spec: Spec
  names: [string, string]
  /** 0 when the hero is out of position. */
  hero: number
  /** Where each of the hero's decisions sits in the solved tree. */
  marks: { at: number; path: Step[]; choice: number }[]
}

/** The two-player pot on the flop with the real pot, stacks and bet sizes, or why it cannot be solved. */
export function flopReview(hand: Hand, { node, stop, seats }: PreflopReview, solution: PreSolution): FlopReview | string {
  const later = hand.actions.map((a, at) => ({ ...a, at })).filter((a) => a.street > 0)
  if (!later.some((a) => a.who === hand.hero)) return ''
  if (stop) return stop
  const n = hand.players.length
  if (node.seat >= 0 || node.live.length !== 2) return 'O pós-flop só é resolvido com dois jogadores.'
  // The small blind acts first after the flop, then the big blind, then the rest.
  const turn = (i: number) => (i + (hand.smallBlind ? 2 : 1)) % n
  const both = node.live.map((s) => seats.indexOf(s)).sort((a, b) => turn(a) - turn(b))
  if (later.some((a) => !both.includes(a.who))) return 'O pós-flop só é resolvido com dois jogadores.'
  const put = hand.players.map((_, i) => hand.actions.findLast((a) => a.who === i && a.street === 0)?.to ?? 0)
  const spent = hand.ante / n
  const stack = Math.min(...both.map((i) => hand.players[i].stack - spent - put[i]))
  const pot = hand.ante + put.reduce((a, b) => a + b, 0)
  if (stack <= 0) return ''
  const hero = both.indexOf(hand.hero)

  // Sizes really used, as shares of the pot, next to a usual one so there is something to compare them with.
  const used = [1, 2, 3].map(() => ({ bet: [] as number[], raise: [] as number[] }))
  let total = pot
  let street = [0, 0]
  let on = 1
  let most = 1
  let count = 0
  let [aggressor, before] = [-1, -1]
  let donk = false
  for (const a of later) {
    if (a.street !== on) {
      before = aggressor
      ;[on, street, count, aggressor] = [a.street, [0, 0], 0, -1]
    }
    const p = both.indexOf(a.who)
    const owed = street[1 - p] - street[p]
    const paid = a.to - street[p]
    if (a.type === 'bet' || a.type === 'raise') {
      const sizes = used[on - 1][owed > 0 ? 'raise' : 'bet']
      sizes.push(Math.round(((paid - owed) / (total + owed)) * 1000) / 10)
      donk ||= a.type === 'bet' && p === 0 && before === 1
      aggressor = p
      most = Math.max(most, count++)
    }
    total += paid
    street[p] = a.to
  }
  const usual = [{ bet: [50], raise: [60] }, { bet: [66], raise: [60] }, { bet: [75], raise: [] }]
  const [flop, turnSizes, river] = usual.map((u, i) => {
    const merge = (real: number[], base: number[]) => [...new Set([...real, ...base.filter((b) => !real.some((r) => Math.abs(Math.log(r / b)) < 0.25))])]
    return { bet: merge(used[i].bet, u.bet), raise: merge(used[i].raise, u.raise) }
  })
  const range = (i: number) => {
    const r = preflopReach(solution, node, seats[i])
    // The hero holds these cards even when the solution would not have brought them here.
    if (i === hand.hero) r[classOf(...hand.cards)] = Math.max(r[classOf(...hand.cards)], 0.05)
    return r
  }
  const spec: Spec = {
    board: hand.board.slice(0, 3), ranges: [range(both[0]), range(both[1])], pot, stack,
    tree: { flop, turn: turnSizes, river, donk, maxRaises: most },
  }

  const marks: FlopReview['marks'] = []
  const path: Step[] = []
  let at: Node = buildTree(3, pot, stack, spec.tree)
  for (const a of later) {
    while (at.kind === 'chance') {
      path.push({ card: hand.board[at.cards] })
      at = at.children[0]
    }
    if (at.kind !== 'action' || both[at.player] !== a.who) break
    const off = at.actions.map((x) =>
      a.type === 'bet' || a.type === 'raise'
        ? 'to' in x && x.type !== 'call' ? Math.abs(x.to - a.to) : Infinity
        : x.type === a.type ? 0 : Infinity)
    const choice = off.indexOf(Math.min(...off))
    if (off[choice] === Infinity) break
    if (a.who === hand.hero) marks.push({ at: a.at, path: [...path], choice })
    path.push({ action: choice })
    at = at.children[choice]
  }
  const names = handSeats(hand)
  return { spec, names: [names[both[0]], names[both[1]]], hero, marks }
}
