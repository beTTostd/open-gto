/** Reads PokerStars hand histories (No Limit Hold'em tournaments, English text). Amounts become big blinds. */
import { parseCards } from './cards.ts'

export type HandAction = {
  /** Index into `players`. */
  who: number
  /** 0 preflop, 1 flop, 2 turn, 3 river. */
  street: number
  type: 'fold' | 'check' | 'call' | 'bet' | 'raise'
  /** The player's total in on this street. */
  to: number
  allin: boolean
}
export type Player = { name: string; stack: number; cards?: [number, number] }
export type Hand = {
  id: string
  tournament: string
  date: string
  /** Big blind in chips. */
  bigBlind: number
  /** All antes together. */
  ante: number
  /** In preflop order; the big blind is last. */
  players: Player[]
  /** False when nobody posted the small blind. */
  smallBlind: boolean
  hero: number
  cards: [number, number]
  actions: HandAction[]
  board: number[]
  /** What the hero won or lost. */
  net: number
}
export type Import = { hands: Hand[]; skipped: Map<string, number> }

const START = /^PokerStars (?:Zoom )?(?:Hand|Game) #/
const chips = (text: string) => Number(text.replace(/,/g, ''))
const pair = (text: string) => parseCards(text).sort((a, b) => b - a) as [number, number]

function parseHand(text: string): Hand | string {
  const lines = text.split(/\r?\n/).map((l) => l.trim())
  const header = lines[0]
  const id = /#(\d+)/.exec(header)?.[1]
  const tournament = /Tournament #(\d+)/.exec(header)?.[1]
  const blinds = /\(([\d.,]+)\/([\d.,]+)\)/.exec(header)
  if (!tournament) return 'não são de torneio'
  if (!/Hold'em No Limit/.test(header)) return "não são de No Limit Hold'em"
  if (!id || !blinds) return 'incompletas'
  const bigBlind = chips(blinds[2])

  const seats: { seat: number; player: Player }[] = []
  let at = 1
  let button = 0
  for (; at < lines.length && !lines[at].startsWith('*** '); at++) {
    button = Number(/^Table .*Seat #(\d+) is the button/.exec(lines[at])?.[1] ?? button)
    const m = /^Seat (\d+): (.+) \(([\d.,]+) in chips(?:, [^)]*)?\)(.*)$/.exec(lines[at])
    if (m && !/out of hand/.test(m[4])) seats.push({ seat: Number(m[1]), player: { name: m[2], stack: chips(m[3]) / bigBlind } })
  }
  // Longest name first, so that "ana: b" is not read as "ana".
  const byName = seats.map((s) => s.player).sort((a, b) => b.name.length - a.name.length)
  const speaker = (line: string) => byName.find((p) => line.startsWith(`${p.name}: `))

  const paid = new Map(byName.map((p) => [p, 0]))
  /** Street totals so far; blinds count, antes do not. */
  let put = new Map(paid)
  let [small, big]: (Player | undefined)[] = []
  let ante = 0
  for (const line of lines.slice(1, at)) {
    const p = speaker(line)
    const m = p && /^posts (the ante|small blind|big blind) ([\d.,]+)/.exec(line.slice(p.name.length + 2))
    if (!m) continue
    const amount = chips(m[2]) / bigBlind
    paid.set(p, paid.get(p)! + amount)
    if (m[1] === 'the ante') {
      ante += amount
      continue
    }
    put.set(p, amount)
    if (m[1] === 'small blind') small = p
    else big = p
  }
  if (!big || seats.length < 2) return 'incompletas'
  seats.sort((a, b) => a.seat - b.seat)
  const last = seats.findIndex((s) => s.player === big)
  const players = [...seats.slice(last + 1), ...seats.slice(0, last + 1)].map((s) => s.player)
  if (small && players.at(-2) !== small) return 'incompletas'

  let hero: Player | undefined
  let cards: [number, number] | undefined
  const actions: HandAction[] = []
  let board: number[] = []
  let street = 0
  let won = 0
  for (const line of lines.slice(at)) {
    if (line.startsWith('*** SUMMARY')) break
    const next = /^\*\*\* (FLOP|TURN|RIVER) \*\*\* (.*)$/.exec(line)
    if (next) {
      street++
      put = new Map(byName.map((p) => [p, 0]))
      board = parseCards(next[2].replace(/[[\]]/g, ' '))
      continue
    }
    const dealt = /^Dealt to (.+) \[(.. ..)\]$/.exec(line)
    if (dealt) {
      hero = byName.find((p) => p.name === dealt[1])
      cards = pair(dealt[2])
      continue
    }
    const back = /^Uncalled bet \(([\d.,]+)\) returned to (.+)$/.exec(line)
    if (back && back[2] === hero?.name) won += chips(back[1]) / bigBlind
    const take = /^(.+) collected ([\d.,]+) from /.exec(line)
    if (take && take[1] === hero?.name) won += chips(take[2]) / bigBlind
    const p = speaker(line)
    if (!p) continue
    const said = line.slice(p.name.length + 2)
    const shown = /^shows \[(.. ..)\]/.exec(said)
    if (shown) p.cards = pair(shown[1])
    const act = /^(folds|checks|calls|bets|raises)(?: ([\d.,]+))?(?: to ([\d.,]+))?/.exec(said)
    if (!act) continue
    const before = put.get(p)!
    const to = act[1] === 'raises' ? chips(act[3]) / bigBlind : before + (act[2] ? chips(act[2]) / bigBlind : 0)
    put.set(p, to)
    paid.set(p, paid.get(p)! + to - before)
    actions.push({
      who: players.indexOf(p), street, type: act[1].slice(0, -1) as HandAction['type'], to,
      allin: /and is all-in/.test(said),
    })
  }
  if (!hero || !cards) return 'sem as suas cartas'
  return {
    id, tournament, date: / - (\d{4}\/\d\d\/\d\d \d+:\d\d)/.exec(header)?.[1] ?? '', bigBlind, ante, players,
    smallBlind: !!small, hero: players.indexOf(hero), cards, actions, board, net: won - paid.get(hero)!,
  }
}

/** Reads every hand it can and counts the others by reason. Repeated hands are read once. */
export function parseHands(text: string): Import {
  const hands = new Map<string, Hand>()
  const skipped = new Map<string, number>()
  const parts = text.replace(/\uFEFF/g, '').split(/^(?=PokerStars (?:Zoom )?(?:Hand|Game) #)/m).filter((p) => START.test(p))
  if (!parts.length) {
    throw new Error(/PokerStars/.test(text)
      ? 'Este histórico não está em inglês. No PokerStars, marque "Save in English" nas opções de histórico; vale para as próximas mãos.'
      : 'Não encontrei mãos do PokerStars neste texto.')
  }
  for (const part of parts) {
    let hand: Hand | string
    try {
      hand = parseHand(part)
    } catch {
      hand = 'que não consegui ler'
    }
    if (typeof hand === 'string') skipped.set(hand, (skipped.get(hand) ?? 0) + 1)
    else hands.set(hand.id, hand)
  }
  return { hands: [...hands.values()], skipped }
}
