import type { View } from './walker.ts'

export type Totals = { mass: number; ev: number; equity: number; freq: number[]; evs: number[] }

/** Averages of a player's `hands` at a spot, by how often each gets there. `actions` is 0 when the player is not to act. */
export function totals(view: View, player: number, hands: Iterable<number>, actions: number): Totals {
  const reach = view.reach[player]
  const n = reach.length
  const out: Totals = { mass: 0, ev: 0, equity: 0, freq: new Array(actions).fill(0), evs: new Array(actions).fill(0) }
  for (const h of hands) {
    const r = reach[h]
    out.mass += r
    out.ev += r * view.ev[player][h]
    out.equity += r * view.equity[player][h]
    for (let a = 0; a < actions; a++) {
      out.freq[a] += r * view.freq[a * n + h]
      out.evs[a] += r * view.actionEv[a * n + h]
    }
  }
  const by = out.mass || 1
  return { mass: out.mass, ev: out.ev / by, equity: out.equity / by, freq: out.freq.map((f) => f / by), evs: out.evs.map((e) => e / by) }
}
