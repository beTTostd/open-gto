import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { classCombos, classOf, parseCards } from '../src/engine/cards.ts'
import { type Payout, buildJam, prizeShares, readMatchups, riskPremium, settle, solveJam } from '../src/engine/icm.ts'

const near = (a: number, b: number, tol: number, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} esperado ${b} ± ${tol}, veio ${a}`)
const only = (...prizes: number[]): Payout => ({ prizes, others: 0, otherStack: 0 })
const file = readFileSync(new URL('../public/equity169.bin', import.meta.url))
const matchups = readMatchups(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer)
const width = (jam: Float32Array) => jam.reduce((s, f, h) => s + (f * classCombos(h)) / 1326, 0)

/** Prize shares straight from the definition: every order of finish, one at a time. */
function bySimpleSum(stacks: number[], prizes: number[]): number[] {
  const won = stacks.map(() => 0)
  const pool = prizes.reduce((a, b) => a + b)
  const go = (left: number[], place: number, p: number) => {
    if (place === prizes.length) return
    const chips = left.reduce((s, i) => s + stacks[i], 0)
    for (const i of left) {
      const q = (p * stacks[i]) / chips
      won[i] += (q * prizes[place]) / pool
      go(left.filter((x) => x !== i), place + 1, q)
    }
  }
  go(stacks.map((_, i) => i), 0, 1)
  return won
}

test('valor dos stacks bate com a conta direta e com o exemplo clássico', () => {
  const classic = prizeShares([5000, 3000, 2000], only(50, 30, 20))
  ;[0.3839, 0.3275, 0.2886].forEach((x, i) => near(classic[i], x, 1e-4))
  const stacks = [18, 32, 9, 25, 14, 40], prizes = [40, 25, 15, 12, 8]
  prizeShares(stacks, only(...prizes)).forEach((x, i) => near(x, bySimpleSum(stacks, prizes)[i], 1e-9))
  // Players at other tables count the same as if they were sitting here.
  const away = prizeShares([18, 32, 9], { prizes, others: 3, otherStack: 20 })
  away.forEach((x, i) => near(x, bySimpleSum([18, 32, 9, 20, 20, 20], prizes)[i], 1e-9))
})

test('quem sai junto fica na ordem do stack de antes', () => {
  const [a, b, c] = prizeShares([30, 0, 0], only(50, 30, 20), [10, 12, 8])
  assert.deepEqual([a, b, c].map((x) => Math.round(x * 100)), [50, 30, 20])
  assert.deepEqual(prizeShares([30, 0, 0], only(50, 30, 20), [10, 10, 10]).map((x) => Math.round(x * 100)), [50, 25, 25])
})

test('potes paralelos: cada um ganha até onde pagou e as fichas se conservam', () => {
  const stacks = [30, 10, 20, 5], put = [20, 10, 20, 1]
  assert.deepEqual(settle(stacks, put, [1, 2, 0]), [10, 31, 20, 4])
  assert.deepEqual(settle(stacks, put, [0, 1, 2]), [61, 0, 0, 4])
  const tie = settle(stacks, put, [0, 1, 2], true)
  tie.forEach((x, i) => near(x, [30 + 1 / 3, 10 + 1 / 3, 20 + 1 / 3, 4][i], 1e-9))
})

test('dois jogadores com 10 bb: bate com as tabelas de all-in ou fold', () => {
  const spot = { stacks: [10, 10], ante: 0, payout: null }
  const { root } = buildJam(spot)
  const { jam, gap } = solveJam(spot, matchups)
  near(width(jam[root.id]), 0.583, 0.01, 'SB')
  near(width(jam[root.children[1].id]), 0.373, 0.01, 'BB')
  assert.ok(gap < 0.01, `falta ${gap} bb`)
})

test('perto do prêmio paga com menos mãos, e no vale-tudo não muda nada', () => {
  const stacks = [12, 12, 12, 12]
  const call = (payout: Payout | null) => {
    const spot = { stacks, ante: 1, payout }
    const { root } = buildJam(spot)
    // The button goes all-in, the small blind folds and the big blind decides.
    const node = root.children[0].children[1].children[0]
    const s = solveJam(spot, matchups)
    assert.equal(node.seat, 3)
    return { width: width(s.jam[node.id]), aces: s.jam[node.id][classOf(...(parseCards('AcAd') as [number, number]))] }
  }
  const chips = call(null), winner = call(only(100)), bubble = call(only(50, 30, 20))
  near(winner.width, chips.width, 0.02, 'só o campeão recebe')
  assert.ok(bubble.width < chips.width * 0.7, `bolha ${bubble.width}, fichas ${chips.width}`)
  assert.ok(bubble.aces > 0.999)
  near(riskPremium(stacks, only(100), 0, 1), 0, 1e-9)
  assert.ok(riskPremium(stacks, only(50, 30, 20), 0, 1) > 0.05)
})
