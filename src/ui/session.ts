import type { Spec } from '../engine/game.ts'
import { Solver } from '../engine/solver.ts'
import type { Step, View } from '../engine/walker.ts'
import { workerBank } from '../engine/worker.ts'

const MAX_ITERATIONS = 400
const FIRST_CHECK = 10

export type SessionState = {
  status: 'running' | 'paused' | 'done' | 'failed'
  iteration: number
  /** Share of the pot a perfect opponent could still win; null before the first check. */
  gap: number | null
  seconds: number
  error?: string
  /** Bumps when earlier views are out of date. */
  version: number
}

/** One postflop solve: runs in the background and answers views of any spot meanwhile. */
export class Session {
  spec: Spec
  names: [string, string]
  /** Stop once the gap is below this share of the pot. */
  target: number
  solver: Solver
  state: SessionState = { status: 'paused', iteration: 0, gap: null, seconds: 0, version: 0 }
  #listeners = new Set<() => void>()
  #views = new Map<string, Promise<View>>()
  #lock: Promise<unknown> = Promise.resolve()
  #nextCheck = FIRST_CHECK

  constructor(spec: Spec, names: [string, string], target: number) {
    this.spec = spec
    this.names = names
    this.target = target
    const cores = navigator.hardwareConcurrency || 4
    this.solver = new Solver(spec, Math.max(1, cores - 2), workerBank)
  }

  subscribe = (fn: () => void) => {
    this.#listeners.add(fn)
    return () => void this.#listeners.delete(fn)
  }
  snapshot = () => this.state

  #set(patch: Partial<SessionState>) {
    this.state = { ...this.state, ...patch }
    for (const fn of this.#listeners) fn()
  }

  /** The solver keeps per-pass scratch state, so solving and viewing take turns. */
  #exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#lock.then(fn)
    this.#lock = run.catch(() => {})
    return run
  }

  #refresh() {
    this.#views.clear()
    this.#set({ version: this.state.version + 1 })
  }

  #running = () => this.state.status === 'running'

  async run() {
    if (this.#running()) return
    this.#set({ status: 'running' })
    try {
      while (this.#running()) {
        const t = performance.now()
        await this.#exclusive(() => this.solver.step())
        const { iteration } = this.solver
        let { gap } = this.state
        const check = iteration >= this.#nextCheck
        if (check) gap = Math.max(0, await this.#exclusive(() => this.solver.exploitability()))
        this.#set({ iteration, gap, seconds: this.state.seconds + (performance.now() - t) / 1000 })
        if (check) {
          // Checking costs about two iterations, so checks spread out as progress slows.
          this.#nextCheck = iteration + Math.max(FIRST_CHECK, Math.round(iteration / 3))
          this.#refresh()
          if (gap! <= this.target || iteration >= MAX_ITERATIONS) this.#set({ status: 'done' })
        }
      }
    } catch (e) {
      this.#set({ status: 'failed', error: (e as Error).message })
    }
  }

  pause() {
    if (!this.#running()) return
    this.#set({ status: 'paused' })
    this.#refresh()
  }

  view(path: Step[]): Promise<View> {
    const key = JSON.stringify(path)
    let hit = this.#views.get(key)
    if (!hit) {
      hit = this.#exclusive(() => this.solver.view(path))
      this.#views.set(key, hit)
    }
    return hit
  }

  close() {
    this.state = { ...this.state, status: 'paused' }
    this.solver.close()
  }
}
