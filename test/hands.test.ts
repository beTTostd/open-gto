import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseCards } from '../src/engine/cards.ts'
import { type Hand, parseHands } from '../src/engine/hands.ts'
import { decodeSolution } from '../src/engine/preflop.ts'
import { Solver } from '../src/engine/solver.ts'
import { effectiveStack, flopReview, handSeats, nearestDepth, reviewPreflop } from '../src/ui/review.ts'

const near = (a: number, b: number, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `esperado ${b}, veio ${a}`)
const load = (depth: number) => {
  const b = readFileSync(new URL(`../public/preflop/${depth}.bin`, import.meta.url))
  return decodeSolution(depth, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)
}

const header = (id: number, blinds = '100/200') =>
  `PokerStars Hand #${id}: Tournament #900, $2.00+$2.00+$0.40 USD Hold'em No Limit - Level V (${blinds}) - 2026/12/01 20:15:00 BRT [2026/12/01 18:15:00 ET]`
/** Eight players, seat 5 on the button, hero there with odd neighbours. */
const table = (button = 5) => `Table '900 12' 8-max Seat #${button} is the button
Seat 1: ana (6000 in chips, $2 bounty)
Seat 2: bia: (x) (6000 in chips, $2 bounty)
Seat 3: caio (6000 in chips, $2 bounty) is sitting out
Seat 4: davi (6000 in chips, $2 bounty)
Seat 5: Heroi (6100 in chips, $2 bounty)
Seat 6: elis (5000 in chips, $2 bounty)
Seat 7: fabio (6000 in chips, $2 bounty)
Seat 8: gil (6000 in chips, $2 bounty)`
const antes = ['ana', 'bia: (x)', 'caio', 'davi', 'Heroi', 'elis', 'fabio', 'gil'].map((p) => `${p}: posts the ante 25`).join('\n')
const blinds = 'elis: posts small blind 100\nfabio: posts big blind 200'

const CBET = `${header(1)}
${table()}
${antes}
${blinds}
*** HOLE CARDS ***
Dealt to Heroi [Ah Kd]
gil: folds
ana: folds
bia: (x): folds
caio: folds
caio said, "Heroi: raises 9999 to 9999"
davi: folds
Heroi: raises 220 to 420
elis: folds
fabio: calls 220
*** FLOP *** [Kc 8d 3h]
fabio: checks
Heroi: bets 400
fabio: raises 800 to 1200
Heroi: calls 800
*** TURN *** [Kc 8d 3h] [2s]
fabio: checks
Heroi: checks
*** RIVER *** [Kc 8d 3h 2s] [5c]
fabio: bets 1500
Heroi: folds
Uncalled bet (1500) returned to fabio
fabio collected 3540 from pot
fabio: doesn't show hand
*** SUMMARY ***
Total pot 3540 | Rake 0
Board [Kc 8d 3h 2s 5c]
Seat 5: Heroi (button) folded on the River`

const one = (text: string): Hand => {
  const { hands, skipped } = parseHands(text)
  assert.deepEqual([hands.length, skipped.size], [1, 0], `pulou: ${[...skipped]}`)
  return hands[0]
}

test('histórico: posições, stacks em bb, ações e resultado', () => {
  const h = one(CBET.replace(/\n/g, '\r\n'))
  assert.deepEqual(h.players.map((p) => p.name), ['gil', 'ana', 'bia: (x)', 'caio', 'davi', 'Heroi', 'elis', 'fabio'])
  assert.deepEqual(handSeats(h), ['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'])
  assert.equal(h.hero, 5)
  assert.deepEqual(h.cards, parseCards('AhKd'))
  assert.deepEqual(h.board, parseCards('Kc8d3h2s5c'))
  near(h.ante, 1)
  near(h.players[5].stack, 30.5)
  assert.equal(h.actions.length, 16)
  assert.deepEqual(h.actions[5], { who: 5, street: 0, type: 'raise', to: 2.1, allin: false })
  near(h.actions[7].to, 2.1)
  near(h.actions[10].to, 6)
  near(h.net, -(25 + 420 + 1200) / 200)
})

test('histórico: ganhos com aposta devolvida, all-in, mostra de cartas e small blind ausente', () => {
  const h = one(`${header(2)}
${table().split('\n').filter((l) => !l.includes('elis')).join('\n')}
${antes.split('\n').filter((l) => !l.startsWith('elis')).join('\n')}
fabio: posts big blind 200
*** HOLE CARDS ***
Dealt to Heroi [As Ad]
gil: folds
ana: folds
bia: (x): folds
caio: folds
davi: folds
Heroi: raises 5875 to 6075 and is all-in
fabio: calls 5775 and is all-in
Uncalled bet (100) returned to Heroi
*** FLOP *** [2c 3d 4h]
*** TURN *** [2c 3d 4h] [9s]
*** RIVER *** [2c 3d 4h 9s] [Tc]
*** SHOW DOWN ***
fabio: shows [Qs Qd] (a pair of Queens)
Heroi: shows [As Ad] (a pair of Aces)
Heroi collected 12125 from pot
fabio finished the tournament in 45th place
*** SUMMARY ***`)
  assert.deepEqual(handSeats(h), ['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN', 'BB'])
  assert.ok(h.actions[5].allin)
  assert.deepEqual(h.players.at(-1)!.cards, parseCards('QsQd'))
  near(h.net, (12125 + 100 - 6100) / 200)
})

test('histórico: conta o que ficou de fora e explica texto que não serve', () => {
  const cash = `PokerStars Hand #7:  Hold'em No Limit ($0.05/$0.10 USD) - 2026/12/01 4:59:02 ET\n${table()}`
  const omaha = header(8).replace("Hold'em No", 'Omaha Pot') + '\n' + table()
  const watched = CBET.replace('#1:', '#9:').replace('Dealt to Heroi [Ah Kd]\n', '')
  const { hands, skipped } = parseHands([CBET, cash, omaha, watched, CBET].join('\n\n\n'))
  assert.equal(hands.length, 1, 'mão repetida conta uma vez')
  assert.deepEqual([...skipped], [['não são de torneio', 1], ["não são de No Limit Hold'em", 1], ['sem as suas cartas', 1]])
  assert.throws(() => parseHands('Mão PokerStars #1: Torneio #2'), /Save in English/)
  assert.throws(() => parseHands('nada aqui'), /Não encontrei/)
})

test('pré-flop: stack efetivo, posição e nota da decisão', () => {
  const h = one(CBET)
  near(effectiveStack(h), 30)
  assert.equal(nearestDepth(effectiveStack(h)), 30)
  assert.equal(nearestDepth(5), null)
  assert.equal(nearestDepth(300), 100)
  const r = reviewPreflop(h, load(30), 30)
  assert.equal(r.stop, '')
  assert.equal(r.decisions.length, 1)
  const [d] = r.decisions
  assert.equal(d.actions[d.choice].type, 'raise')
  assert.ok(d.freq[d.choice] > 0.8, `AK abre no botão: ${d.freq}`)
  assert.deepEqual(r.node.live, [5, 7])
})

test('pré-flop: explica jogadas que as soluções não têm', () => {
  const play = (from: string, to: string) => reviewPreflop(one(CBET.replace(from, to)), load(30), 30)
  const limp = play('Heroi: raises 220 to 420', 'Heroi: calls 200')
  assert.match(limp.stop, /limp de BTN/)
  assert.equal(limp.decisions[0].choice, -1)
  assert.match(play('Heroi: raises 220 to 420', 'Heroi: raises 800 to 1000').stop, /esse tamanho de BTN/)
  assert.match(play('gil: folds', 'gil: calls 200').stop, /limp de UTG/)
})

test('pós-flop: usa pote, stacks e apostas da mão e acha cada decisão na árvore', () => {
  const h = one(CBET)
  const s = load(30)
  const f = flopReview(h, reviewPreflop(h, s, 30), s)
  assert.ok(typeof f === 'object', String(f))
  near(f.spec.pot, 1 + 0.5 + 2.1 * 2)
  near(f.spec.stack, 30 - 0.125 - 2.1)
  assert.deepEqual(f.names, ['BB', 'BTN'])
  assert.equal(f.hero, 1)
  assert.equal(f.marks.length, 4)
  // A smaller tree is enough to check that every step lands on the action that was played.
  const solver = new Solver({ ...f.spec, sample: { turns: 1, rivers: 1, seed: 1 } }, 1)
  const nodes = f.marks.map((m) => solver.nodeAt(m.path))
  assert.deepEqual(nodes.map((n) => n.player), [1, 1, 1, 1])
  assert.deepEqual(nodes.map((n, i) => n.actions[f.marks[i].choice].type), ['bet', 'call', 'check', 'fold'])
  const bet = nodes[0].actions[f.marks[0].choice]
  near('to' in bet ? bet.to : 0, 2, 0.02)
  near(nodes[3].put[0], 6 + 7.5, 0.05)
})
