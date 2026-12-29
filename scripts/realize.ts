// Measures what each hand really makes after the flop in one preflop pot, by solving a balanced sample of
// flops with the ranges that get there. Used by solve-preflop.ts, which feeds the values back into preflop play.
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { Worker, parentPort, workerData } from 'node:worker_threads'
import { classCombos, classOf } from '../src/engine/cards.ts'
import { Solver } from '../src/engine/solver.ts'

/** At 20 the values are still off by 0.1 of the pot; at 40, by 0.03. */
const ITERATIONS = 40
const POT = 10
/** Every hand stays in the range with a trace of weight, so it gets a value without changing play. */
const TRACE = 1e-3

/** Ranges are out of position first; `spr` is the stack behind over the pot. */
export type Pot = { ranges: [Float32Array, Float32Array]; spr: number }
type Task = Pot & { id: number; board: number[]; dense: boolean }
/**
 * Turns and rivers dealt per flop. With few of them the players all but know what is coming, which flatters
 * small suited hands and shortchanges big pairs by a few percent of the pot. A dense sample is much closer
 * to the truth but about six times slower, so it only measures that difference.
 */
const FAST = { turns: 5, rivers: 6 }
const DENSE = { turns: 12, rivers: 14 }
/** Share of the pot each hand wins beyond its equity on one flop, null when the board blocks it. */
export type Delta = { board: number[]; values: (number | null)[][] }

if (workerData === 'realize') {
  parentPort!.on('message', async ({ id, ranges, spr, board, dense }: Task) => {
    const solver = new Solver({
      board, pot: POT, stack: POT * spr, sample: { ...(dense ? DENSE : FAST), seed: id },
      ranges: ranges.map((r) => {
        const top = Math.max(...r)
        return r.map((w) => Math.max(w / top, TRACE))
      }) as [Float32Array, Float32Array],
      tree: {
        flop: { bet: [50], raise: [60] }, turn: { bet: [75], raise: [] }, river: { bet: [100], raise: [] },
        donk: false, maxRaises: 1,
      },
    }, 1)
    for (let i = 0; i < ITERATIONS; i++) await solver.step()
    const view = await solver.view([])
    const values: Delta['values'] = [0, 1].map((p) => {
      const sum = new Array<number>(169).fill(0)
      const seen = new Array<number>(169).fill(0)
      const { n, c1, c2 } = solver.game.hands[p]
      for (let h = 0; h < n; h++) {
        const c = classOf(c1[h], c2[h])
        sum[c] += view.ev[p][h] / POT - view.equity[p][h]
        seen[c]++
      }
      return sum.map((x, c) => (seen[c] ? +(x / seen[c]).toFixed(4) : null))
    })
    parentPort!.postMessage({ id, delta: { board, values } satisfies Delta })
  })
}

/** Solves every pot on every board, largest stacks first so the last workers finish together. */
export async function measure(pots: Pot[], boards: number[][], dense = false): Promise<Delta[][]> {
  const threads = Math.max(1, availableParallelism() - 6)
  const out: Delta[][] = pots.map(() => [])
  const tasks = pots.flatMap((pot, id) => boards.map((board) => ({ ...pot, id, board, dense }))).sort((a, b) => b.spr - a.spr)
  await Promise.all(Array.from({ length: Math.min(tasks.length, threads) }, async () => {
    const worker = new Worker(new URL(import.meta.url), { workerData: 'realize' })
    for (let task = tasks.shift(); task; task = tasks.shift()) {
      worker.postMessage(task)
      const [{ id, delta }] = await once(worker, 'message') // Rejects if the worker errors.
      out[id].push(delta)
    }
    await worker.terminate()
  }))
  return out
}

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
const equity = new Uint16Array(new Uint8Array(readFileSync(new URL('../public/equity169.bin', import.meta.url))).buffer)
const features = Array.from({ length: 169 }, (_, c) => {
  let e = 0
  for (let v = 0; v < 169; v++) e += ((equity[c * 169 + v] / 65535) * classCombos(v)) / 1326
  const row = Math.floor(c / 13)
  const col = c % 13
  const gap = Math.abs(row - col)
  const pair = gap === 0 ? 1 : 0
  const rank = 1 - row / 12
  const suited = col > row ? 1 : 0
  const ace = Math.min(row, col) === 0 && !pair ? 1 : 0
  const big = Math.max(row, col) <= 2 && !pair ? 1 : 0 // AK, AQ, KQ
  return [
    1, e, e ** 2, pair, pair * rank, pair * rank ** 2, pair * rank ** 3, suited, suited * e, ace, ace * e, big, big * ace,
    gap === 1 ? 1 : 0, gap === 2 ? 1 : 0, gap === 3 ? 1 : 0,
  ]
})

const COMBOS: [number, number][][] = Array.from({ length: 169 }, () => [])
for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) COMBOS[classOf(a, b)].push([a, b])
/** How many ways the hand can still be held on this flop: 22 sees a flop with a deuce half as often as others do. */
export const ways = (board: number[], c: number) => COMBOS[c].filter(([a, b]) => !board.includes(a) && !board.includes(b)).length

/**
 * Hands that look alike play alike, so each noisy average is pulled towards a smooth curve over
 * similar hands, by as much as its own standard error calls for. Samples are [value, weight].
 */
function smooth(samples: [number, number][][]): number[] {
  const mass = samples.map((s) => s.reduce((a, [, w]) => a + w, 0))
  const mean = samples.map((s, c) => s.reduce((a, [x, w]) => a + x * w, 0) / mass[c])
  const noise = samples.map((s, c) => (s.reduce((a, [x, w]) => a + (w * (x - mean[c])) ** 2, 0) / mass[c] ** 2) * (s.length / (s.length - 1)))
  const beta = fit(features, mean, mean.map((_, c) => classCombos(c)))
  const trend = features.map((f) => f.reduce((s, x, i) => s + x * beta[i], 0))
  const real = Math.max(0, mean.reduce((s, m, c) => s + (m - trend[c]) ** 2 - noise[c], 0) / 169)
  return mean.map((m, c) => trend[c] + (m - trend[c]) * (real / (real + noise[c])))
}

const curve = (deltas: Delta[], p: number) => smooth(Array.from({ length: 169 }, (_, c) =>
  deltas.flatMap(({ board, values }): [number, number][] => {
    const x = values[p][c]
    return x === null ? [] : [[x, ways(board, c)]]
  })))

/** What the fast sample gets wrong per hand, from the same pots and flops solved both ways. */
export function sampleError(fast: Delta[], dense: Delta[]): number[][] {
  const key = (d: Delta) => d.board.join()
  const diff = fast.map((f): Delta => {
    const d = dense.find((x) => key(x) === key(f))!
    return { board: f.board, values: f.values.map((v, p) => v.map((x, c) => (x === null ? null : d.values[p][c]! - x))) }
  })
  return [0, 1].map((p) => curve(diff, p))
}

/** Edge per hand, out of position first, shifted so a pot share gain is my edge minus yours on average. */
export const edges = (deltas: Delta[], ranges: Pot['ranges'], fix?: number[][]) => [0, 1].map((p) => {
  const raw = curve(deltas, p).map((x, c) => x + (fix?.[p][c] ?? 0))
  let sum = 0
  let mass = 0
  raw.forEach((d, c) => {
    sum += d * ranges[p][c] * classCombos(c)
    mass += ranges[p][c] * classCombos(c)
  })
  return raw.map((d) => d - sum / mass / 2)
})
