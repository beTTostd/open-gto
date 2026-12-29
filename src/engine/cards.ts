export const RANKS = '23456789TJQKA'
export const SUITS = 'cdhs'

/** A card is rank * 4 + suit, 0..51. */
export const cardName = (c: number) => RANKS[c >> 2] + SUITS[c & 3]

export function parseCards(text: string): number[] {
  const clean = text.replace(/[\s,]/g, '')
  if (clean.length % 2) throw new Error(`Carta incompleta em "${text}"`)
  const cards: number[] = []
  for (let i = 0; i < clean.length; i += 2) {
    const r = RANKS.indexOf(clean[i].toUpperCase())
    const s = SUITS.indexOf(clean[i + 1].toLowerCase())
    if (r < 0 || s < 0) throw new Error(`Carta inválida: "${clean.slice(i, i + 2)}"`)
    cards.push(r * 4 + s)
  }
  if (new Set(cards).size !== cards.length) throw new Error('Carta repetida')
  return cards
}

/** 13x13 matrix index: row/col 0 is the ace, suited above the diagonal, offsuit below. */
export function classOf(c1: number, c2: number): number {
  const a = 12 - (c1 >> 2)
  const b = 12 - (c2 >> 2)
  const hi = Math.min(a, b)
  const lo = Math.max(a, b)
  return (c1 & 3) === (c2 & 3) ? hi * 13 + lo : lo * 13 + hi
}

export function className(cls: number): string {
  const row = Math.floor(cls / 13)
  const col = cls % 13
  const hi = RANKS[12 - Math.min(row, col)]
  const lo = RANKS[12 - Math.max(row, col)]
  return row === col ? hi + lo : hi + lo + (col > row ? 's' : 'o')
}

export const classCombos = (cls: number) => {
  const row = Math.floor(cls / 13)
  const col = cls % 13
  return row === col ? 6 : col > row ? 4 : 12
}

const POP = new Uint8Array(8192)
/** Highest rank + 1 of the best straight in a rank mask, 0 when there is none. */
const STRAIGHT = new Uint8Array(8192)
for (let m = 1; m < 8192; m++) {
  POP[m] = POP[m >> 1] + (m & 1)
  for (let hi = 12; hi >= 3; hi--) {
    const need = hi === 3 ? 0b1000000001111 : 0b11111 << (hi - 4)
    if ((m & need) === need) {
      STRAIGHT[m] = hi + 1
      break
    }
  }
}

const top = (m: number) => 31 - Math.clz32(m)

function topN(m: number, n: number): number {
  let v = 0
  for (let i = 0; i < n; i++) {
    const t = m ? top(m) : 0
    v = (v << 4) | t
    m &= ~(1 << t)
  }
  return v
}

/** Best five-card value from per-suit rank masks; higher wins, equal ties. */
export function evalMasks(a: number, b: number, c: number, d: number): number {
  const flush = POP[a] > 4 ? a : POP[b] > 4 ? b : POP[c] > 4 ? c : POP[d] > 4 ? d : 0
  if (flush && STRAIGHT[flush]) return (8 << 20) | STRAIGHT[flush]
  const all = a | b | c | d
  const quads = a & b & c & d
  if (quads) return (7 << 20) | (top(quads) << 4) | top(all & ~(1 << top(quads)))
  const pairs = (a & b) | (c & d) | ((a | b) & (c | d))
  const trips = (a & b & (c | d)) | (c & d & (a | b))
  const t = trips ? top(trips) : -1
  if (trips) {
    const rest = pairs & ~(1 << t)
    if (rest) return (6 << 20) | (t << 4) | top(rest)
  }
  if (flush) return (5 << 20) | topN(flush, 5)
  if (STRAIGHT[all]) return (4 << 20) | STRAIGHT[all]
  if (trips) return (3 << 20) | (t << 8) | topN(all & ~(1 << t), 2)
  if (pairs) {
    const p = top(pairs)
    const rest = pairs & ~(1 << p)
    if (rest) {
      const q = top(rest)
      return (2 << 20) | (p << 8) | (q << 4) | top(all & ~(1 << p) & ~(1 << q))
    }
    return (1 << 20) | (p << 12) | topN(all & ~(1 << p), 3)
  }
  return topN(all, 5)
}

const suitMasks = new Int32Array(4)
export function evalCards(cards: ArrayLike<number>): number {
  suitMasks.fill(0)
  for (let i = 0; i < cards.length; i++) suitMasks[cards[i] & 3] |= 1 << (cards[i] >> 2)
  return evalMasks(suitMasks[0], suitMasks[1], suitMasks[2], suitMasks[3])
}
