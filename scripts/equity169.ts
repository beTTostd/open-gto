// Preflop all-in equity of every starting hand against every other. Writes public/equity169.bin as Uint16
// (value * 65535), row = hero class, column = villain class: first the share of the pot, then how often they tie.
import { writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { classOf, evalMasks } from '../src/engine/cards.ts'

const SAMPLES = 60_000

if (!isMainThread) {
  const { index, count, shared } = workerData as { index: number; count: number; shared: SharedArrayBuffer }
  const out = new Float32Array(shared)
  const combos: [number, number][][] = Array.from({ length: 169 }, () => [])
  for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) combos[classOf(a, b)].push([a, b])
  const m = new Int32Array(4)
  const dead = new Uint8Array(52)
  let pair = 0
  for (let x = 0; x < 169; x++) for (let y = 0; y <= x; y++) {
    if (pair++ % count !== index) continue
    let score = 0
    let ties = 0
    for (let s = 0; s < SAMPLES;) {
      const [a, b] = combos[x][(Math.random() * combos[x].length) | 0]
      const [c, d] = combos[y][(Math.random() * combos[y].length) | 0]
      if (a === c || a === d || b === c || b === d) continue
      m.fill(0)
      dead[a] = dead[b] = dead[c] = dead[d] = 1
      const board: number[] = []
      while (board.length < 5) {
        const k = (Math.random() * 52) | 0
        if (dead[k]) continue
        dead[k] = 1
        board.push(k)
        m[k & 3] |= 1 << (k >> 2)
      }
      for (const k of board) dead[k] = 0
      dead[a] = dead[b] = dead[c] = dead[d] = 0
      const rank = (p: number, q: number) => {
        const t = [m[0], m[1], m[2], m[3]]
        t[p & 3] |= 1 << (p >> 2)
        t[q & 3] |= 1 << (q >> 2)
        return evalMasks(t[0], t[1], t[2], t[3])
      }
      const [u, v] = [rank(a, b), rank(c, d)]
      score += u > v ? 1 : u === v ? 0.5 : 0
      if (u === v) ties++
      s++
    }
    out[x * 169 + y] = x === y ? 0.5 : score / SAMPLES
    out[y * 169 + x] = 1 - out[x * 169 + y]
    out[(169 + x) * 169 + y] = out[(169 + y) * 169 + x] = ties / SAMPLES
  }
  parentPort!.postMessage('done')
} else {
  const shared = new SharedArrayBuffer(2 * 169 * 169 * 4)
  const count = Math.max(1, availableParallelism() - 3)
  await Promise.all(Array.from({ length: count }, (_, index) => new Promise((done, fail) =>
    new Worker(new URL(import.meta.url), { workerData: { index, count, shared } }).on('exit', done).on('error', fail))))
  writeFileSync(new URL('../public/equity169.bin', import.meta.url),
    new Uint8Array(Uint16Array.from(new Float32Array(shared), (e) => Math.round(e * 65535)).buffer))
  const eq = new Float32Array(shared)
  console.log('AA x KK', eq[14].toFixed(4), '(0.8195)  AKs x QQ', eq[1 * 169 + 28].toFixed(4), '(0.4621)  AKo x 22', eq[13 * 169 + 168].toFixed(4), '(0.4735)')
}
