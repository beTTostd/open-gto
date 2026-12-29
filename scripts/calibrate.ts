// Measures how much each starting hand over- or under-realizes its equity postflop, by solving a
// rank-balanced sample of flops for typical single-raised and 3-bet pots. Takes about 6 minutes.
// Usage: node scripts/calibrate.ts [seed | fit] [kind]. Each seed adds 26 flops per pot (of one kind,
// if given) to realization-samples.json; "fit" only redoes the smoothing. The result is
// scripts/realization.json: { single, reraised, late }, each { sprs, table[spr][0 = OOP, 1 = IP][hand] }.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { Worker, isMainThread, parentPort } from 'node:worker_threads'
import { classCombos, classOf } from '../src/engine/cards.ts'
import { parseRange } from '../src/engine/range.ts'
import { type BankClient, Solver, localBank } from '../src/engine/solver.ts'
import { Game, type Spec } from '../src/engine/game.ts'

const FLOPS = 26
const TURNS = 2
const ITERATIONS = 18
const POT = 10

/** Every class stays in range with a trace weight so it gets a value without distorting play. */
const padded = (text: string) => parseRange(text).map((w) => Math.max(w, 0.02))
const SINGLE = [
  padded('22-88,A2s-A9s,K2s-KTs,Q2s-QTs,J3s-JTs,T5s+,95s+,84s+,74s+,63s+,53s+,43s,A2o-ATo,K5o-KJo,Q7o-QJo,J7o+,T7o+,97o+,87o,76o,65o'),
  padded('22+,A2s+,K2s+,Q3s+,J5s+,T6s+,96s+,85s+,75s+,64s+,54s,A2o+,K7o+,Q9o+,J9o+,T8o+,98o'),
]
/** 3-bet pots. */
const RERAISED = [
  padded('99+,ATs+,KTs+,QTs+,A5s-A2s,AJo+,KQo,K9s:0.5,J9s:0.5,T8s:0.5,76s:0.5,A5o:0.3'),
  padded('44-JJ,A8s-AQs,A5s,A4s,K9s+,QTs+,J9s+,T9s,98s,87s,76s,AJo,AQo,KJo+'),
]
// Button and blind battles get much wider. The extra hands enter at half weight, between the ranges
// above and what the preflop solution then plays, so weak hands do not free-ride on a strong range.
const widen = (base: Float32Array, wide: string) => {
  const extra = parseRange(wide)
  return base.map((w, c) => (w < 1 && extra[c] ? 0.5 : w))
}
const LATE = [
  widen(SINGLE[0], 'A2s-ATs,K2s-KJs,Q2s+,J2s+,T2s+,92s+,82s+,72s+,62s+,52s+,42s+,32s,A2o-AJo,K2o+,Q2o+,J2o+,T2o+,92o+,82o+,72o+,62o+,52o+,42o+,32o'),
  widen(SINGLE[1], 'Q2s+,J2s+,T2s+,92s+,82s+,72s+,62s+,52s+,42s+,32s,K2o+,Q5o+,J8o+,T7o+,97o+,87o,76o,65o,54o'),
]
const POTS = [
  { kind: 'single', spr: 1.5, ranges: SINGLE }, { kind: 'single', spr: 3.5, ranges: SINGLE }, { kind: 'single', spr: 7, ranges: SINGLE },
  { kind: 'reraised', spr: 1.5, ranges: RERAISED }, { kind: 'reraised', spr: 4.5, ranges: RERAISED },
  { kind: 'late', spr: 1.5, ranges: LATE }, { kind: 'late', spr: 3.5, ranges: LATE }, { kind: 'late', spr: 7, ranges: LATE },
] as const

/** `turns` is a random preference order; the first few that survive suit symmetry are solved. */
type Task = { pot: number; board: number[]; turns: number[] }
/** Average (EV share - equity) of each hand on one flop, null when the board blocks it. */
type Result = { pot: number; delta: (number | null)[][] }

/** Least squares by normal equations; the small ridge keeps rarely used features tame. */
function fit(rows: number[][], y: number[], w: number[]): number[] {
  const n = rows[0].length
  const m = Array.from({ length: n }, (_, i) => Array.from({ length: n + 1 }, (_, j) =>
    rows.reduce((s, r, k) => s + w[k] * r[i] * (j < n ? r[j] : y[k]), i === j ? 1e-4 : 0)))
  for (let i = 0; i < n; i++) {
    const p = m.slice(i).reduce((best, r, k) => (Math.abs(r[i]) > Math.abs(m[best][i]) ? k + i : best), i)
    ;[m[i], m[p]] = [m[p], m[i]]
    for (let k = 0; k < n; k++) if (k !== i) {
      const f = m[k][i] / m[i][i]
      for (let j = i; j <= n; j++) m[k][j] -= f * m[i][j]
    }
  }
  return m.map((r, i) => r[n] / r[i])
}

/** Equity against a random hand sets the overall shape; the rest is what makes hands play well. */
const equity = new Uint16Array(new Uint8Array(readFileSync(new URL('./equity169.bin', import.meta.url))).buffer)
const features = Array.from({ length: 169 }, (_, c) => {
  let e = 0
  for (let v = 0; v < 169; v++) e += ((equity[c * 169 + v] / 65535) * classCombos(v)) / 1326
  const row = Math.floor(c / 13)
  const col = c % 13
  const gap = Math.abs(row - col)
  const pair = gap === 0 ? 1 : 0
  const suited = col > row ? 1 : 0
  const ace = Math.min(row, col) === 0 && !pair ? 1 : 0
  const big = Math.max(row, col) <= 2 && !pair ? 1 : 0 // AK, AQ, KQ
  return [
    1, e, e ** 2, pair, pair * e, pair * e ** 2, suited, suited * e, ace, ace * e, big, big * ace,
    gap === 1 ? 1 : 0, gap === 2 ? 1 : 0, gap === 3 ? 1 : 0,
  ]
})

/**
 * Hands that look alike play alike, so each noisy average is pulled towards a smooth curve over
 * similar hands, by as much as its own standard error calls for.
 */
function smooth(samples: number[][]): number[] {
  const mean = samples.map((s) => s.reduce((a, b) => a + b, 0) / s.length)
  const noise = samples.map((s, c) => s.reduce((a, x) => a + (x - mean[c]) ** 2, 0) / (s.length - 1) / s.length)
  const beta = fit(features, mean, mean.map((_, c) => classCombos(c)))
  const curve = features.map((f) => f.reduce((s, x, i) => s + x * beta[i], 0))
  const real = Math.max(0, mean.reduce((s, m, c) => s + (m - curve[c]) ** 2 - noise[c], 0) / 169)
  return mean.map((m, c) => curve[c] + (m - curve[c]) * (real / (real + noise[c])))
}

/** Shifts values so range averages cancel: a pot share gain is my edge minus your edge. */
function center(raw: number[], range: Float32Array) {
  let sum = 0
  let mass = 0
  raw.forEach((d, c) => {
    sum += d * range[c] * classCombos(c)
    mass += range[c] * classCombos(c)
  })
  return raw.map((d) => +(d - sum / mass / 2).toFixed(4))
}

if (!isMainThread) {
  parentPort!.on('message', async ({ pot, board, turns }: Task) => {
    const { spr, ranges } = POTS[pot]
    const spec: Spec = {
      board, ranges: [ranges[0], ranges[1]], pot: POT, stack: POT * spr, tree: {
        flop: { bet: [50], raise: [60] }, turn: { bet: [75], raise: [60] }, river: { bet: [75, 150], raise: [] },
        donk: false, maxRaises: 1,
      },
    }
    // Solving a couple of turns and scaling them up is enough for average values.
    const connect = (s: Spec, cards: number[]): BankClient => {
      const kept = cards.toSorted((a, b) => turns.indexOf(a) - turns.indexOf(b)).slice(0, TURNS)
      const bank = localBank(s, kept)
      const game = new Game(s)
      const covered = game.deals(board, game.rootGroup)
        .reduce((sum, d) => sum + (kept.includes(d.card) ? d.orbit.length : 0), 0)
      const scale = (52 - board.length) / covered
      return {
        cards, run: async (task) => {
          const out = await bank.run(task)
          if (out instanceof Float32Array) for (let i = 0; i < out.length; i++) out[i] *= scale
          return out
        },
      }
    }
    const solver = new Solver(spec, 1, connect)
    for (let i = 0; i < ITERATIONS; i++) await solver.step()
    const view = await solver.view([])
    const delta = [0, 1].map((p) => {
      const sum = new Array(169).fill(0)
      const seen = new Array(169).fill(0)
      const { n, c1, c2 } = solver.game.hands[p]
      for (let h = 0; h < n; h++) {
        const cls = classOf(c1[h], c2[h])
        sum[cls] += view.ev[p][h] / POT - view.equity[p][h]
        seen[cls]++
      }
      return sum.map((x, c) => (seen[c] ? x / seen[c] : null))
    })
    parentPort!.postMessage({ pot, delta } satisfies Result)
  })
} else {
  const samplesFile = new URL('./realization-samples.json', import.meta.url)
  const samples: number[][][][] = existsSync(samplesFile)
    ? JSON.parse(readFileSync(samplesFile, 'utf8'))
    : []
  while (samples.length < POTS.length) samples.push([0, 1].map(() => Array.from({ length: 169 }, () => [])))
  const save = () => {
    const out: Record<string, { sprs: number[]; table: number[][][] }> = {}
    POTS.forEach(({ kind, spr, ranges }, i) => {
      out[kind] ??= { sprs: [], table: [] }
      out[kind].sprs.push(spr)
      out[kind].table.push(samples[i].map((s, p) => center(smooth(s), ranges[p])))
    })
    writeFileSync(samplesFile, JSON.stringify(samples))
    writeFileSync(new URL('./realization.json', import.meta.url), JSON.stringify(out))
  }
  if (process.argv[2] === 'fit') {
    save()
    process.exit()
  }

  // Draw flops where every rank shows up equally often, so no pair flops more sets than another.
  let seed = Number(process.argv[2] ?? 7)
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n))
  const shuffle = (a: number[]) => {
    for (let i = a.length - 1; i > 0; i--) {
      const j = rnd(i + 1)
      ;[a[i], a[j]] = [a[j], a[i]]
    }
    return a
  }
  const ranks = shuffle(Array.from({ length: FLOPS * 3 }, (_, i) => i % 13))
  const tasks: Task[] = []
  for (let f = 0; f < FLOPS; f++) {
    const board: number[] = []
    for (const r of ranks.slice(f * 3, f * 3 + 3)) {
      let c = r * 4 + rnd(4)
      while (board.includes(c)) c = r * 4 + rnd(4)
      board.push(c)
    }
    const turns = shuffle(Array.from({ length: 52 }, (_, i) => i).filter((c) => !board.includes(c)))
    POTS.forEach(({ kind }, pot) => { if (!process.argv[3] || kind === process.argv[3]) tasks.push({ pot, board, turns }) })
  }
  let left = tasks.length
  const started = Date.now()
  for (let i = 0; i < Math.min(availableParallelism() - 3, 13); i++) {
    const w = new Worker(new URL(import.meta.url))
    const next = () => (tasks.length ? w.postMessage(tasks.shift()) : w.terminate())
    w.on('message', ({ pot, delta }: Result) => {
      delta.forEach((ds, p) => ds.forEach((d, c) => { if (d !== null) samples[pot][p][c].push(+d.toFixed(4)) }))
      left--
      // Saved along the way so an interrupted run still leaves usable numbers.
      if (left % 13 === 0) {
        if (samples.every((ps) => ps.every((s) => s.every((x) => x.length > 2)))) save()
        console.log(`${left} tasks left, ${Math.round((Date.now() - started) / 1000)} s`)
      }
      next()
    })
    w.on('error', (e) => { throw e })
    next()
  }
}
