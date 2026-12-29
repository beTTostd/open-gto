export type StreetSizes = {
  /** Bet sizes, percent of pot. */
  bet: number[]
  /** Raise sizes, percent of the pot after calling. */
  raise: number[]
}

export type TreeConfig = {
  flop: StreetSizes
  turn: StreetSizes
  river: StreetSizes
  /** Lets the out-of-position player lead into the previous street's aggressor. */
  donk: boolean
  maxRaises: number
}

export type Action =
  | { type: 'fold' | 'check' }
  /** `to` is the player's total put in on this street. */
  | { type: 'call' | 'bet' | 'raise' | 'allin'; to: number }

export type Node = {
  kind: 'action' | 'chance' | 'fold' | 'showdown'
  /** Player to act, or the player who folded. 0 is out of position. */
  player: number
  /** 3, 4 or 5 board cards. */
  cards: number
  /** Chips each player has put in since the root. */
  put: [number, number]
  actions: Action[]
  children: Node[]
  /** Offset of this node's block in its street storage (action nodes). */
  off: number
  /** Position among the root street's chance nodes, -1 elsewhere. */
  line: number
}

/** A bet leaving less than this share of the stack behind becomes all-in. */
const ALLIN_SHARE = 0.75
const MIN_BET = 1
const round = (x: number) => Math.round(x * 100) / 100

export function buildTree(rootCards: number, pot: number, stack: number, cfg: TreeConfig): Node {
  const sizes = (cards: number) => (cards === 3 ? cfg.flop : cards === 4 ? cfg.turn : cfg.river)
  const node = (n: Partial<Node> & Pick<Node, 'kind' | 'cards' | 'put'>): Node => ({
    player: 0, actions: [], children: [], off: 0, line: -1, ...n,
  })

  function endStreet(cards: number, put: [number, number], aggressor: number): Node {
    if (cards === 5) return node({ kind: 'showdown', cards, put })
    const next = put[0] >= stack
      ? endStreet(cards + 1, put, aggressor)
      : act(cards + 1, 0, put, [0, 0], 0, 0, aggressor)
    return node({ kind: 'chance', cards, put, children: [next] })
  }

  function act(
    cards: number, me: number, put: [number, number], street: [number, number],
    raises: number, lastRaise: number, aggressor: number,
  ): Node {
    const opp = 1 - me
    const n = node({ kind: 'action', player: me, cards, put })
    const left = stack - put[me]
    const toCall = round(street[opp] - street[me])
    const add = (action: Action, child: Node) => {
      n.actions.push(action)
      n.children.push(child)
    }
    const pay = (amount: number): [[number, number], [number, number]] => {
      const p: [number, number] = [...put]
      const s: [number, number] = [...street]
      p[me] = round(p[me] + amount)
      s[me] = round(s[me] + amount)
      return [p, s]
    }

    if (toCall > 0) {
      add({ type: 'fold' }, node({ kind: 'fold', player: me, cards, put }))
      const [p, s] = pay(toCall)
      add({ type: 'call', to: s[me] }, endStreet(cards, p, opp))
    } else {
      add({ type: 'check' }, me === 0
        ? act(cards, 1, put, street, raises, lastRaise, aggressor)
        : endStreet(cards, put, -1))
    }

    const isDonk = me === 0 && toCall === 0 && aggressor === 1
    const canRaise = left > toCall && raises < cfg.maxRaises + 1 && (cfg.donk || !isDonk)
    if (canRaise) {
      const s = sizes(cards)
      const potNow = pot + put[0] + put[1]
      const amounts = (toCall > 0 ? s.raise : s.bet)
        .map((pct) => round(toCall + Math.max((pct / 100) * (potNow + toCall), lastRaise, MIN_BET)))
        .map((a) => (a >= left * ALLIN_SHARE ? left : a))
      for (const amount of [...new Set(amounts)].sort((a, b) => a - b)) {
        const [p, st] = pay(amount)
        const type = amount === left ? 'allin' : toCall > 0 ? 'raise' : 'bet'
        add({ type, to: st[me] }, act(cards, opp, p, st, raises + 1, round(amount - toCall), me))
      }
    }
    return n
  }

  return act(rootCards, 0, [0, 0], [0, 0], 0, 0, -1)
}
