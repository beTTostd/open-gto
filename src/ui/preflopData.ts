import { useEffect, useState } from 'react'
import { classCombos } from '../engine/cards.ts'
import { type PreNode, type PreSolution, decodeSolution } from '../engine/preflop.ts'

const cache = new Map<number, Promise<PreSolution>>()

export function loadPreflop(depth: number): Promise<PreSolution> {
  let hit = cache.get(depth)
  if (!hit) {
    hit = fetch(`${import.meta.env.BASE_URL}preflop/${depth}.bin`).then(async (r) => {
      if (!r.ok) throw new Error(`Não deu para carregar as soluções de ${depth} bb. Recarregue a página.`)
      return decodeSolution(depth, await r.arrayBuffer())
    })
    hit.catch(() => cache.delete(depth))
    cache.set(depth, hit)
  }
  return hit
}

export function usePreflop(depth: number) {
  const [state, set] = useState<{ depth: number; solution?: PreSolution; error?: string }>({ depth })
  useEffect(() => {
    let live = true
    loadPreflop(depth).then(
      (solution) => live && set({ depth, solution }),
      (e: Error) => live && set({ depth, error: e.message }),
    )
    return () => { live = false }
  }, [depth])
  return state.depth === depth ? state : { depth }
}

const FULL = new Float32Array(169).fill(1)

/** Share of each hand that `seat` still holds when play reaches `node`. */
export function preflopReach(solution: PreSolution, node: PreNode, seat: number): Float32Array {
  const reach = FULL.slice()
  for (let n = node; n.parent; n = n.parent) {
    if (n.parent.seat !== seat) continue
    const freq = solution.freq(n.parent)
    if (!freq) return reach.fill(0)
    const a = n.parent.children.indexOf(n)
    for (let h = 0; h < 169; h++) reach[h] *= freq[a * 169 + h]
  }
  return reach
}

/** Combos taking each action, given the acting seat's reach. */
export function actionCombos(freq: Float32Array, reach: Float32Array): number[] {
  return Array.from({ length: freq.length / 169 }, (_, a) => {
    let sum = 0
    for (let h = 0; h < 169; h++) sum += freq[a * 169 + h] * reach[h] * classCombos(h)
    return sum
  })
}
