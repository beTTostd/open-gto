/** Compares many flops: each one is solved on a sample of turns and rivers, one flop per worker. */
import type { Spec } from './game.ts'
import { Solver } from './solver.ts'
import { type Totals, totals } from './totals.ts'
import type { Action } from './tree.ts'

const ITERATIONS = 60
const SAMPLE = { turns: 10, rivers: 10, seed: 1 }

/** What each player does with the whole range: out of position to act first, in position after a check. */
export type FlopResult = { board: number[]; sides: { actions: Action[]; totals: Totals }[] }

export async function solveFlop(spec: Spec): Promise<FlopResult> {
  const solver = new Solver({ ...spec, sample: SAMPLE }, 1)
  for (let i = 0; i < ITERATIONS; i++) await solver.step()
  const sides: FlopResult['sides'] = []
  for (const [p, path] of [[], [{ action: 0 }]].entries()) {
    const { actions } = solver.nodeAt(path)
    sides.push({ actions, totals: totals(await solver.view(path), p, solver.game.hands[p].same.keys(), actions.length) })
  }
  return { board: spec.board, sides }
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope)
  self.onmessage = async ({ data }: MessageEvent<Spec>) => self.postMessage(await solveFlop(data))

/** Solves `boards` in the background, calling back as each one is ready. Returns a function that stops the work. */
export function startReport(spec: Omit<Spec, 'board'>, boards: number[][], onResult: (r: FlopResult) => void, onError: (e: Error) => void): () => void {
  const queue = [...boards]
  const count = Math.min(boards.length, Math.max(1, (navigator.hardwareConcurrency || 4) - 2))
  const workers = Array.from({ length: count }, () => new Worker(new URL('./report.ts', import.meta.url), { type: 'module' }))
  const stop = () => workers.forEach((w) => w.terminate())
  for (const w of workers) {
    const next = () => {
      const board = queue.shift()
      if (board) w.postMessage({ ...spec, board } satisfies Spec)
      else w.terminate()
    }
    w.onmessage = ({ data }) => { onResult(data); next() }
    w.onerror = (e) => {
      e.preventDefault()
      stop()
      onError(new Error('O navegador ficou sem memória para este relatório. Use menos tamanhos de aposta.'))
    }
    next()
  }
  return stop
}
