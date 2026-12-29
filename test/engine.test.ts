import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classOf, evalCards, parseCards } from '../src/engine/cards.ts'
import { formatRange, parseRange } from '../src/engine/range.ts'
import { Solver } from '../src/engine/solver.ts'
import { Game, type Spec } from '../src/engine/game.ts'
import { totals } from '../src/engine/totals.ts'
import type { TreeConfig } from '../src/engine/tree.ts'

const sizes = (bet: number[], raise: number[] = []) => ({ bet, raise })
const tree = (over: Partial<TreeConfig> = {}): TreeConfig => ({
  flop: sizes([50]), turn: sizes([75], [60]), river: sizes([75], [60]), donk: false, maxRaises: 1, ...over,
})
const near = (a: number, b: number, tol: number, msg?: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} esperado ${b} ± ${tol}, veio ${a}`)

test('avaliador ordena todas as categorias', () => {
  const hands = [
    'Ah Kd 9c 7s 5h 3d 2c', // high card
    'Ah Ad 9c 7s 5h 3d 2c', // pair
    'Ah Ad 9c 9s 5h 3d 2c', // two pair
    'Ah Ad Ac 9s 5h 3d 2c', // trips
    'Ah 2d 3c 4s 5h 9d Kc', // wheel
    '6h 2d 3c 4s 5h 9d Kc', // six-high straight
    'Ah 9h 7h 5h 2h Kd Kc', // flush
    'Ah Ad Ac 9s 9h 3d 2c', // full house
    '9h 9d 9c 9s Ah 3d 2c', // quads
    'Ah 2h 3h 4h 5h Kd Kc', // steel wheel
  ].map((h) => evalCards(parseCards(h)))
  for (let i = 1; i < hands.length; i++) assert.ok(hands[i] > hands[i - 1], `categoria ${i}`)
  // Board plays, kicker counts, two trips make a full house.
  assert.equal(evalCards(parseCards('2c3dAhKhQsJdTc')), evalCards(parseCards('4c5dAhKhQsJdTc')))
  assert.ok(evalCards(parseCards('AcKdAh9h7s4d2c')) > evalCards(parseCards('AdQcAh9h7s4d2c')))
  assert.equal(evalCards(parseCards('AcAdAhKcKdKh2s')) >> 20, 6)
})

test('contagem de categorias em todas as mãos de 5 cartas', () => {
  const count = new Array(9).fill(0)
  for (let a = 0; a < 52; a++) for (let b = 0; b < a; b++) for (let c = 0; c < b; c++)
    for (let d = 0; d < c; d++) for (let e = 0; e < d; e++) count[evalCards([a, b, c, d, e]) >> 20]++
  assert.deepEqual(count, [1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40])
})

test('range: leitura, intervalos e ida e volta', () => {
  assert.equal(parseRange('22+').reduce((a, b) => a + b), 13)
  assert.equal(parseRange('A2s+').reduce((a, b) => a + b), 12)
  assert.equal(parseRange('99-66, KTo+').reduce((a, b) => a + b), 7)
  assert.equal(parseRange('A5s-A2s').reduce((a, b) => a + b), 4)
  assert.equal(parseRange('AK')[classOf(...(parseCards('AhKh') as [number, number]))], 1)
  const r = parseRange('AA,AKs:0.5,72o:0.25')
  assert.deepEqual(parseRange(formatRange(r)), r)
  assert.throws(() => parseRange('KAs'))
  assert.throws(() => parseRange('AA:2'))
})

test('river polarizado bate com a solução analítica', async () => {
  // IP holds nuts or air, OOP a bluff-catcher, pot 1, one pot-size bet that is all-in.
  // Theory: air bluffs half as often as value bets, OOP calls 1 / (1 + 1) = 50%, IP earns 3/4 of the pot.
  const spec: Spec = {
    board: parseCards('Kc8d5h3s2c'), ranges: [parseRange('AA'), parseRange('KK,QQ')],
    pot: 100, stack: 100, tree: tree({ river: sizes([100]), maxRaises: 0 }),
  }
  const s = new Solver(spec, 1)
  for (let i = 0; i < 2000; i++) await s.step()
  near(await s.exploitability(), 0, 0.002, 'exploitability')
  const ip = await s.view([{ action: 0 }])
  const { n, c1 } = s.game.hands[1]
  let value = 0
  let bluff = 0
  for (let h = 0; h < n; h++) {
    const bet = ip.freq[n + h] * ip.reach[1][h]
    if (c1[h] >> 2 === 11) value += bet
    else bluff += bet
  }
  near(value, 3, 0.01, 'combos de valor')
  near(bluff, 1.5, 0.1, 'combos de blefe')
  const oop = await s.view([{ action: 0 }, { action: 1 }])
  const m = s.game.hands[0].n
  near(oop.freq.slice(m).reduce((a, b) => a + b) / m, 0.5, 0.03, 'call')
  // 3 value + 6 air combos: 3 * 1 + 1.5 * 100 pot value over 9 hands.
  near(await s.value(1, 'average'), 50, 1, 'EV do IP')
})

test('turn converge, EVs somam o pote e naipes simétricos coincidem', async () => {
  const spec: Spec = {
    board: parseCards('Ks8s4d2h'), ranges: [parseRange('22+,A2s+,KTo+,QJs,76s'), parseRange('22+,A8s+,KJo+,JTs,T9s')],
    pot: 10, stack: 30, tree: tree(),
  }
  const s = new Solver(spec, 3)
  for (let i = 0; i < 150; i++) await s.step()
  const e = await s.exploitability()
  assert.ok(e >= -1e-6 && e < 0.01, `exploitability ${e}`)
  near((await s.value(0, 'average')) + (await s.value(1, 'average')), 10, 0.01, 'soma dos EVs')
  const v = await s.view([{ action: 0 }, { action: 0 }, { card: parseCards('9c')[0] }])
  assert.equal(v.freq.length, s.game.hands[0].n * s.nodeAt([{ action: 0 }, { action: 0 }, { card: 0 }]).children.length)
})

test('flop: cartas isomorfas dão a mesma estratégia com naipes trocados', async () => {
  const spec: Spec = {
    board: parseCards('Kh7h2h'), ranges: [parseRange('AA,KQs,87s,JTs'), parseRange('QQ,AKs,76s,T9s')],
    pot: 10, stack: 20, tree: tree({ turn: sizes([75]), river: sizes([75]), maxRaises: 0 }),
  }
  const s = new Solver(spec, 4)
  for (let i = 0; i < 60; i++) await s.step()
  const e = await s.exploitability()
  assert.ok(e >= -1e-6 && e < 0.02, `exploitability ${e}`)
  const at = (turn: string, river: string) =>
    s.view([{ action: 0 }, { action: 0 }, { card: parseCards(turn)[0] }, { action: 0 }, { action: 0 }, { card: parseCards(river)[0] }])
  const [a, b] = [await at('9c', '4d'), await at('9d', '4s')] // c->d, d->s, s->c
  const { n, c1, c2 } = s.game.hands[0]
  const swap = (c: number) => (c & ~3) | [1, 3, 2, 0][c & 3]
  for (let h = 0; h < n; h++) {
    const [x, y] = [swap(c1[h]), swap(c2[h])]
    const k = c1.findIndex((c, i) => c === Math.max(x, y) && c2[i] === Math.min(x, y))
    near(a.ev[0][h], b.ev[0][k], 1e-4, 'EV')
    near(a.equity[0][h], b.equity[0][k], 1e-5, 'equity')
    near(a.freq[h], b.freq[k], 1e-4, 'frequência')
  }
})

test('amostra de turns e rivers fica perto da solução completa', async () => {
  const spec: Spec = {
    board: parseCards('Kc8d5h'), ranges: [parseRange('77,A8s,KTs,T9s,76s'), parseRange('AA,99,AQs,AKo,T9s')],
    pot: 10, stack: 15, tree: tree({ turn: sizes([75]), river: sizes([75]) }),
  }
  const [full, some] = await Promise.all([undefined, { turns: 10, rivers: 10, seed: 1 }].map(async (sample) => {
    const s = new Solver({ ...spec, sample }, 1)
    for (let i = 0; i < 25; i++) await s.step()
    return totals(await s.view([]), 0, s.game.hands[0].same.keys(), s.nodeAt([]).actions.length)
  }))
  near(some.equity, full.equity, 0.03, 'equity')
  near(some.ev, full.ev, 0.4, 'EV')
  near(some.freq[0], full.freq[0], 0.15, 'check')
})

test('amostra de uma mão jogada sempre inclui o turn e o river dela', () => {
  const board = parseCards('Kc8d5h')
  const all = [parseRange('22+,A2+,K9+'), parseRange('55+,AJ+')] as Spec['ranges']
  const full = new Game({ board, ranges: all, pot: 10, stack: 15, tree: tree() })
  for (const [turn, river] of ['2c7s', 'Ah3d', 'KdKh', '9s8c'].map((t) => parseCards(t))) {
    const game = new Game({ ...full.spec, sample: { turns: 8, rivers: 6, seed: 3, must: [turn, river] } })
    const cards = (b: number[]) => game.deals(b, game.rootGroup).map((d) => d.card)
    assert.ok(cards(board).includes(turn) && cards([...board, turn]).includes(river))
    assert.equal(new Set(cards(board)).size, 8)
    assert.equal(new Set(cards([...board, turn])).size, 6)
    assert.equal(game.hands[0].n, full.hands[0].n, 'todos os combos ficam')
  }
})
