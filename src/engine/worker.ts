import { Bank, type BankClient, type BankTask } from './solver.ts'
import type { Spec } from './game.ts'

type Request = { spec: Spec; cards: number[] } | { id: number; task: BankTask }

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let bank: Bank
  self.onmessage = ({ data }: MessageEvent<Request>) => {
    if ('spec' in data) {
      bank = new Bank(data.spec, data.cards)
      return
    }
    const out = bank.run(data.task)
    self.postMessage({ id: data.id, out }, { transfer: out instanceof Float32Array ? [out.buffer] : [] })
  }
}

export function workerBank(spec: Spec, cards: number[]): BankClient {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  const pending = new Map<number, { done: (v: never) => void; fail: (e: Error) => void }>()
  let failure: Error | null = null
  let next = 0
  worker.onmessage = ({ data }) => {
    pending.get(data.id)?.done(data.out as never)
    pending.delete(data.id)
  }
  // An out-of-memory build surfaces here; every waiting and later call must fail, not hang.
  worker.onerror = (e) => {
    e.preventDefault()
    failure = new Error('O navegador ficou sem memória para este cálculo. Use menos tamanhos de aposta ou ranges menores.')
    for (const p of pending.values()) p.fail(failure)
    pending.clear()
  }
  worker.postMessage({ spec, cards })
  return {
    cards,
    run: (task) => new Promise((done, fail) => {
      if (failure) return fail(failure)
      pending.set(++next, { done, fail })
      worker.postMessage({ id: next, task })
    }),
    close: () => worker.terminate(),
  }
}
