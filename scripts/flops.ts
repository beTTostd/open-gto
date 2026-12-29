// Picks 96 flops that together, and in each block of 12, look like all 22,100: every starting hand does as
// well on them, now and by the river, as it does on average. Writes src/engine/flops.ts in about a minute.
// Usage: node scripts/flops.ts
import { writeFileSync } from 'node:fs'
import { cardName, classCombos, classOf, evalCards } from '../src/engine/cards.ts'

const BLOCK = 12
const BLOCKS = 8
const RUNOUTS = 40

const combos: [number, number, number][] = []
for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) combos.push([a, b, classOf(a, b)])

/** Adds each class's average rank (0 worst, 1 best) on `board`, and its square, to `out`. */
function strengths(board: number[], out: Float64Array, at: number, weight: number) {
  const live = combos.filter(([a, b]) => !board.includes(a) && !board.includes(b))
  const power = live.map(([a, b]) => evalCards([...board, a, b]))
  const order = power.map((_, i) => i).sort((x, y) => power[x] - power[y])
  const seen = new Float64Array(169)
  const sum = new Float64Array(338)
  for (let i = 0; i < order.length;) {
    let j = i
    while (j < order.length && power[order[j]] === power[order[i]]) j++
    const rank = (i + j) / 2 / order.length
    for (; i < j; i++) {
      const c = live[order[i]][2]
      seen[c]++
      sum[c] += rank
      sum[169 + c] += rank * rank
    }
  }
  for (let c = 0; c < 169; c++) if (seen[c]) {
    out[at + c] += (weight * sum[c]) / seen[c]
    out[at + 169 + c] += (weight * sum[169 + c]) / seen[c]
  }
}

// One flop per suit pattern, with how many real flops it stands for.
const flops = new Map<string, { board: number[]; count: number }>()
for (let a = 2; a < 52; a++) for (let b = 1; b < a; b++) for (let c = 0; c < b; c++) {
  let key = ''
  for (const p of [[0, 1, 2, 3], [0, 1, 3, 2], [0, 2, 1, 3], [0, 2, 3, 1], [0, 3, 1, 2], [0, 3, 2, 1], [1, 0, 2, 3], [1, 0, 3, 2], [1, 2, 0, 3], [1, 2, 3, 0], [1, 3, 0, 2], [1, 3, 2, 0],
    [2, 0, 1, 3], [2, 0, 3, 1], [2, 1, 0, 3], [2, 1, 3, 0], [2, 3, 0, 1], [2, 3, 1, 0], [3, 0, 1, 2], [3, 0, 2, 1], [3, 1, 0, 2], [3, 1, 2, 0], [3, 2, 0, 1], [3, 2, 1, 0]]) {
    const k = [a, b, c].map((x) => (x & ~3) | p[x & 3]).sort((x, y) => y - x).map((x) => String.fromCharCode(48 + x)).join('')
    if (k > key) key = k
  }
  const hit = flops.get(key)
  if (hit) hit.count++
  else flops.set(key, { board: [a, b, c], count: 1 })
}
const all = [...flops.values()]

const NOW = 338
const SIZE = NOW * 2 + 20
const total = all.reduce((s, f) => s + f.count, 0)
const mean = new Float64Array(SIZE)
const weight = Float64Array.from({ length: SIZE }, (_, i) => (i < NOW * 2 ? classCombos(i % 169) / 1326 / (i % NOW < 169 ? 1 : 0.5) : 0.02))
const points = all.map(({ board, count }) => {
  const x = new Float64Array(SIZE)
  strengths(board, x, 0, 1)
  for (let r = 0; r < RUNOUTS; r++) {
    const full = [...board]
    while (full.length < 5) {
      const c = Math.floor(Math.random() * 52)
      if (!full.includes(c)) full.push(c)
    }
    strengths(full, x, NOW, 1 / RUNOUTS)
  }
  // Texture: ranks on board, suits, pairs and how connected it is.
  const ranks = [...new Set(board.map((c) => c >> 2))]
  for (const r of ranks) x[NOW * 2 + r] = 1
  x[NOW * 2 + 13 + new Set(board.map((c) => c & 3)).size] = 1
  x[NOW * 2 + 17] = ranks.length < 3 ? 1 : 0
  x[NOW * 2 + 18] = Math.max(...ranks) - Math.min(...ranks) < 5 ? 1 : 0
  for (let i = 0; i < SIZE; i++) mean[i] += (x[i] * count) / total
  return x
})

const picked: number[] = []
const error = (sum: Float64Array, n: number, out = -1, into = -1) => {
  let e = 0
  for (let i = 0; i < SIZE; i++) {
    const d = (sum[i] + (into < 0 ? 0 : points[into][i] - points[out][i])) / n - mean[i]
    e += weight[i] * d * d
  }
  return e
}
let before = new Float64Array(SIZE)
for (let k = 0; k < BLOCKS; k++) {
  const block: number[] = []
  while (block.length < BLOCK) {
    // Starts at random, in proportion to how common each flop is.
    let x = Math.random() * total
    const f = all.findIndex(({ count }) => (x -= count) < 0)
    if (!picked.includes(f) && !block.includes(f)) block.push(f)
  }
  const here = new Float64Array(SIZE)
  for (const f of block) for (let i = 0; i < SIZE; i++) here[i] += points[f][i]
  const both = here.map((x, i) => x + before[i])
  const n = (k + 1) * BLOCK
  for (let better = true; better;) {
    better = false
    for (let s = 0; s < BLOCK; s++) {
      let best = error(here, BLOCK) + 2 * error(both, n)
      let to = -1
      for (let f = 0; f < all.length; f++) if (!picked.includes(f) && !block.includes(f)) {
        const e = error(here, BLOCK, block[s], f) + 2 * error(both, n, block[s], f)
        if (e < best - 1e-12) { best = e; to = f }
      }
      if (to < 0) continue
      better = true
      for (let i = 0; i < SIZE; i++) {
        const d = points[to][i] - points[block[s]][i]
        here[i] += d
        both[i] += d
      }
      block[s] = to
    }
  }
  picked.push(...block)
  before = both
  // For scale: the same error for flops drawn at random would shrink with the number drawn.
  const one = all.reduce((s, f, j) => s + (f.count / total) * error(points[j], 1), 0)
  console.log(`block ${k + 1}: ${(one / BLOCK / error(here, BLOCK)).toFixed(0)}x closer than random; first ${n} flops: ${(one / n / error(both, n)).toFixed(0)}x`)
}
const text = picked.map((f) => all[f].board.map(cardName).join(''))
const lines = Array.from({ length: BLOCKS }, (_, k) => `  '${text.slice(k * BLOCK, (k + 1) * BLOCK).join(' ')}',`)
writeFileSync(new URL('../src/engine/flops.ts', import.meta.url), `import { parseCards } from './cards.ts'

/** Flops that stand for all the others, from scripts/flops.ts. Every block of 12 is balanced on its own. */
export const FLOPS = [
${lines.join('\n')}
].flatMap((block) => block.split(' ').map(parseCards))
`)
