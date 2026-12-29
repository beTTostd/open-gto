import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { classCombos, className, classOf, parseCards } from '../src/engine/cards.ts'
import { ways } from '../scripts/realize.ts'
import { FLOPS } from '../src/engine/flops.ts'
import { DEPTHS, type PreNode, type PreSolution, SEATS, buildPreflop, decodeSolution } from '../src/engine/preflop.ts'

const read = (path: string) => {
  const b = readFileSync(new URL(path, import.meta.url))
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}
const equity = Float64Array.from(new Uint16Array(read('../public/equity169.bin')), (v) => v / 65535)
const load = (depth: number) => decodeSolution(depth, read(`../public/preflop/${depth}.bin`))

const take = (n: PreNode, type: string) => {
  const i = n.actions.findIndex((a) => a.type === type)
  assert.ok(i >= 0, `${SEATS[n.seat]} sem ${type}`)
  return n.children[i]
}
const foldTo = (s: PreSolution, seat: number) => {
  let n = s.root
  while (n.seat !== seat) n = take(n, 'fold')
  return n
}
const share = (s: PreSolution, n: PreNode, types: string[]) => {
  const f = s.freq(n)!
  let sum = 0
  n.actions.forEach((a, i) => {
    if (types.includes(a.type)) for (let h = 0; h < 169; h++) sum += (f[i * 169 + h] * classCombos(h)) / 1326
  })
  return sum
}

test('árvore pré-flop: potes, stacks e fichas batem', () => {
  for (const depth of DEPTHS) for (const n of buildPreflop(depth).nodes) {
    assert.ok(n.put.every((p) => p >= 0 && p <= depth))
    assert.ok(Math.abs(n.pot - 1 - n.put.reduce((a, b) => a + b)) < 1e-9)
    if (n.seat < 0 && n.live.length > 1) assert.equal(new Set(n.live.map((s) => n.put[s])).size, 1, 'vivos pagaram o mesmo')
    if (n.seat < 0) continue
    assert.ok(n.live.includes(n.seat) && n.actions.length >= 1)
    const blind = n.seat === 7 ? 1 : n.seat === 6 ? 0.5 : 0
    if (n.put[n.seat] > blind && Math.max(...n.put) === depth)
      assert.ok(n.actions.some((a) => a.type === 'call'), 'quem entrou no pote pode pagar o all-in')
  }
})

for (const depth of DEPTHS) {
  test(`${depth} bb: abre mais perto do botão e joga as mãos óbvias`, () => {
    const s = load(depth)
    const opens = [0, 1, 2, 3, 4, 5].map((seat) => share(s, foldTo(s, seat), ['raise', 'allin']))
    for (let i = 1; i < 6; i++) assert.ok(opens[i] > opens[i - 1] - 0.01, `aberturas ${opens.map((x) => x.toFixed(3))}`)
    assert.ok(opens[0] > 0.08 && opens[0] < 0.3, `UTG ${opens[0]}`)
    assert.ok(opens[5] > 0.3 && opens[5] < 0.7, `BTN ${opens[5]}`)
    const f = s.freq(s.root)!
    const fold = (name: number) => f[name]
    assert.ok(fold(0) < 0.01, 'UTG não folda AA')
    assert.ok(fold(classOf(4 * 5, 1)) > 0.99, 'UTG folda 72o')
  })
}

for (const depth of DEPTHS.filter((d) => d >= 30)) {
  test(`${depth} bb: BB defende muito contra o BTN, mas folda as piores mãos`, () => {
    const s = load(depth)
    const bb = take(take(foldTo(s, 5), 'raise'), 'fold')
    assert.equal(bb.seat, 7)
    const folds = share(s, bb, ['fold'])
    assert.ok(folds > 0.03 && folds < 0.3, `BB folda ${folds}`)
    const f = s.freq(bb)!.subarray(bb.actions.findIndex((a) => a.type === 'fold') * 169)
    assert.ok(f[classOf(...(parseCards('7c2d') as [number, number]))] > 0.9, 'BB folda 72o')
    assert.ok(f[classOf(...(parseCards('7c6c') as [number, number]))] < 0.05, 'BB defende 76s')
  })

  test(`${depth} bb: BTN não paga o raise do CO com lixo`, () => {
    const s = load(depth)
    const btn = take(foldTo(s, 4), 'raise')
    assert.equal(btn.seat, 5)
    const f = s.freq(btn)!.subarray(btn.actions.findIndex((a) => a.type === 'fold') * 169)
    for (const hand of ['3c2c', '5c2c', '6c3c', '7c2d', '9c5d'])
      assert.ok(f[classOf(...(parseCards(hand) as [number, number]))] > 0.9, `BTN folda ${hand}`)
  })
}

test('AA vale quase o mesmo em cadeiras vizinhas e nunca perde ao aumentar', () => {
  for (const depth of DEPTHS) {
    const s = load(depth)
    let before = NaN
    for (let seat = 0; seat < 6; seat++) {
      const n = foldTo(s, seat)
      const evs = s.ev(n)!
      const values = n.actions.map((_, a) => evs[a * 169])
      assert.ok(Math.min(...values.slice(1)) > 2, `${depth} bb ${SEATS[seat]}: ${values}`)
      const best = Math.max(...values)
      assert.ok(!(Math.abs(best / before - 1) > 0.2), `${depth} bb ${SEATS[seat]}: ${before} -> ${best}`)
      before = best
    }
  }
})

// All-in pots have no postflop model in them, so equilibrium can be checked against independent values.
// Deals are weighted by how often the other seats fold: six folds leave more high cards in the deck.
function callValues(s: PreSolution, depth: number): Float64Array {
  const sb = foldTo(s, 6)
  const folds = [0, 1, 2, 3, 4, 5].map((seat) => {
    const n = foldTo(s, seat)
    return s.freq(n)!.subarray(n.actions.findIndex((a) => a.type === 'fold') * 169)
  })
  const jam = s.freq(sb)!.subarray(sb.actions.findIndex((a) => a.type === 'allin') * 169)
  const combos: [number, number, number][] = []
  for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) combos.push([a, b, classOf(a, b)])
  const deck = Uint8Array.from({ length: 52 }, (_, i) => i)
  const mass = new Float64Array(169)
  const won = new Float64Array(169)
  for (let i = 0; i < 700_000; i++) {
    // The SB goes first and the folders stop at the first impossible fold, so most deals end early.
    let w = 1
    let v = 0
    for (let k = 0; k < 7 && w > 0; k++) {
      for (const at of [2 * k, 2 * k + 1]) {
        const j = at + Math.floor(Math.random() * (52 - at))
        ;[deck[at], deck[j]] = [deck[j], deck[at]]
      }
      const cls = classOf(deck[2 * k], deck[2 * k + 1])
      if (k === 0) v = cls
      w *= k === 0 ? jam[cls] : folds[k - 1][cls]
    }
    if (w <= 0) continue
    const dead = new Uint8Array(52)
    for (let k = 0; k < 14; k++) dead[deck[k]] = 1
    for (const [a, b, h] of combos) if (!dead[a] && !dead[b]) {
      mass[h] += w
      won[h] += w * equity[h * 169 + v]
    }
  }
  // Win the 2 * depth pot plus the ante for depth - 1 more.
  return won.map((x, h) => (x / mass[h]) * (2 * depth + 1) - (depth - 1))
}

for (const depth of [10, 15, 20]) {
  test(`${depth} bb: BB paga o all-in do SB quando compensa`, () => {
    const s = load(depth)
    const bb = take(foldTo(s, 6), 'allin')
    const [freq, evs] = [s.freq(bb)!, s.ev(bb)!]
    const call = bb.actions.findIndex((a) => a.type === 'call') * 169
    const exact = callValues(s, depth)
    let lost = 0
    let off = 0
    for (let h = 0; h < 169; h++) {
      const f = freq[call + h]
      lost += (classCombos(h) / 1326) * Math.abs(exact[h]) * (exact[h] > 0 ? 1 - f : f)
      off += (classCombos(h) / 1326) * Math.abs(exact[h] - evs[call + h])
      if (Math.abs(exact[h]) > 0.5) assert.ok(exact[h] > 0 ? f > 0.9 : f < 0.1, `${className(h)} EV ${exact[h].toFixed(2)} paga ${f.toFixed(2)}`)
    }
    console.log(`${depth} bb: BB perde ${lost.toFixed(4)} bb por mão contra a resposta ótima; EV salvo erra ${off.toFixed(3)} bb em média`)
    assert.ok(lost < 0.02, `perde ${lost} bb`)
    assert.ok(off < 0.06, `EV salvo erra ${off} bb`)
  })
}

test('flops da medição: cada par flopa trinca na proporção certa', () => {
  // A pair blocks half the flops that help it, so flops must be weighed by the ways the hand can still be held.
  for (let rank = 0; rank < 13; rank++) {
    const pair = classOf(rank * 4 + 1, rank * 4)
    let sets = 0
    let all = 0
    for (const board of FLOPS) {
      const w = ways(board, pair)
      all += w
      if (board.some((c) => c >> 2 === rank)) sets += w
    }
    assert.ok(Math.abs(sets / all - 0.1176) < 0.025, `${className(pair)}: trinca em ${((sets / all) * 100).toFixed(1)}%`)
  }
})
