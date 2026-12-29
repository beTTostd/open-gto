import { type JamSolution, type JamSpot, readMatchups, solveJam } from './icm.ts'

type Request = { spot: JamSpot; matchups: ArrayBuffer }

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope)
  self.onmessage = ({ data }: MessageEvent<Request>) => self.postMessage(solveJam(data.spot, readMatchups(data.matchups)))

/** Solves in the background; `stop` drops the work. */
export function startJam(spot: JamSpot, matchups: ArrayBuffer): { result: Promise<JamSolution>; stop: () => void } {
  const worker = new Worker(new URL('./icm-worker.ts', import.meta.url), { type: 'module' })
  const result = new Promise<JamSolution>((done, fail) => {
    worker.onmessage = ({ data }) => { done(data); worker.terminate() }
    worker.onerror = (e) => { e.preventDefault(); fail(new Error('O cálculo falhou. Tente com menos prêmios ou jogadores.')) }
  })
  worker.postMessage({ spot, matchups })
  return { result, stop: () => worker.terminate() }
}
