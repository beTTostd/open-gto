// Solves one preflop depth with external-sampling MCCFR and writes public/preflop/<depth>.bin.
// Usage: node scripts/solve-preflop.ts <depth> [train seconds] [evaluation seconds]
// Each traversal deals the other seven hands and a board, then updates all 169 hands at once.
// Half of them start at the root. The other half start at a random spot worth shipping, with hands dealt
// from the ranges that get there: play from the root alone visits rare spots too seldom to be right.
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { classCombos, classOf, evalMasks } from '../src/engine/cards.ts'
import { type PreNode, MIN_REACH, SEAT_COUNT, buildPreflop, encodeSolution, postflopOrder } from '../src/engine/preflop.ts'

const EPOCHS = 30
/**
 * Seats sometimes try a random action, less and less as training goes on. Without it, an action nobody
 * takes early never gets sensible replies, and play can settle on a line only because the better one
 * was never explored.
 */
const tremble = (epoch: number) => 0.002 + 0.1 * (1 - epoch / EPOCHS) ** 2
/** Lets hands that stopped reaching a spot still leave a sensible plan there. */
const MIN_PLAN = 1e-4
/** Epochs before play is settled enough to deal hands from its ranges. */
const WARMUP = 5

type Shared = { regret: SharedArrayBuffer; strat: SharedArrayBuffer; ev: SharedArrayBuffer; seen: SharedArrayBuffer }
const layout = (nodes: PreNode[]) => {
  const off = new Int32Array(nodes.length)
  let size = 0
  for (const n of nodes) if (n.seat >= 0) {
    off[n.id] = size
    size += n.actions.length * 169
  }
  return { off, size }
}

/** Share of hand class `h` that takes action `a`, from unnormalized play. */
const share = (node: PreNode, base: number, strat: Float32Array, a: number, h: number) => {
  let total = 0
  for (let b = 0; b < node.actions.length; b++) total += strat[base + b * 169 + h]
  return total > 0 ? strat[base + a * 169 + h] / total : 1 / node.actions.length
}

if (!isMainThread) {
  const { depth, shared } = workerData as { depth: number; shared: Shared }
  const { root, nodes } = buildPreflop(depth)
  const { off } = layout(nodes)
  const regret = new Float32Array(shared.regret)
  const strat = new Float32Array(shared.strat)
  const evSum = new Float32Array(shared.ev)
  const seen = new Float32Array(shared.seen)
  const raw = readFileSync(new URL('./equity169.bin', import.meta.url))
  const equity = Float32Array.from(new Uint16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)), (v) => v / 65535)
  const realization = JSON.parse(readFileSync(new URL('./realization.json', import.meta.url), 'utf8')) as
    Record<'single' | 'reraised' | 'late', { sprs: number[]; table: number[][][] }>

  // Pot-share edge per hand: a hand gains its own edge minus the opponent's. See scripts/calibrate.ts.
  const edges = new Map<string, Float32Array>()
  const edge = (node: PreNode, spr: number, inPosition: boolean) => {
    const kind = node.raises > 1 ? 'reraised' : node.live.every((s) => s >= 5) ? 'late' : 'single' // Seats 5 to 7: BTN, SB, BB.
    const key = `${kind}${spr.toFixed(2)}${inPosition}`
    let e = edges.get(key)
    if (!e) {
      const { sprs, table } = realization[kind]
      const at = (i: number) => table[i][inPosition ? 1 : 0]
      if (spr <= sprs[0]) e = Float32Array.from(at(0), (v) => (v * spr) / sprs[0])
      else {
        const s = Math.min(spr, sprs.at(-1)!)
        const i = Math.min(sprs.findLastIndex((x) => x <= s), sprs.length - 2)
        const w = Math.log(s / sprs[i]) / Math.log(sprs[i + 1] / sprs[i])
        e = Float32Array.from(at(i), (v, c) => v * (1 - w) + at(i + 1)[c] * w)
      }
      edges.set(key, e)
    }
    return e
  }

  const combos: [number, number][][] = Array.from({ length: 169 }, () => [])
  for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) combos[classOf(a, b)].push([a, b])
  const deck = Uint8Array.from({ length: 52 }, (_, i) => i)
  const dead = new Uint8Array(52)
  /** Share of each hand's combos still possible after the deal. Weighing by it accounts for blockers. */
  const fit = new Float32Array(169)
  const rank = new Int32Array(169)
  const seatClass = new Int32Array(SEAT_COUNT)
  const seatRank = new Int32Array(SEAT_COUNT)
  const m = new Int32Array(4)
  const rankOf = (a: number, b: number) => {
    const t0 = m[0] | (a & 3 ? 0 : 1 << (a >> 2)) | (b & 3 ? 0 : 1 << (b >> 2))
    const t1 = m[1] | ((a & 3) === 1 ? 1 << (a >> 2) : 0) | ((b & 3) === 1 ? 1 << (b >> 2) : 0)
    const t2 = m[2] | ((a & 3) === 2 ? 1 << (a >> 2) : 0) | ((b & 3) === 2 ? 1 << (b >> 2) : 0)
    const t3 = m[3] | ((a & 3) === 3 ? 1 << (a >> 2) : 0) | ((b & 3) === 3 ? 1 << (b >> 2) : 0)
    return evalMasks(t0, t1, t2, t3)
  }

  const pool: Float32Array[] = []
  let sp = 0
  const alloc = () => (pool[sp] ??= new Float32Array(169), pool[sp++])

  const swap = (i: number) => {
    const j = i + ((Math.random() * (52 - i)) | 0)
    const c = deck[i]
    deck[i] = deck[j]
    deck[j] = c
  }

  const hands: [number, number][] = combos.flat()
  const handClass = hands.map(([a, b]) => classOf(a, b))
  /** How often each seat holds each hand at a spot, as running totals over `hands`. */
  const running = Array.from({ length: SEAT_COUNT }, () => new Float64Array(1326))
  const range = Array.from({ length: SEAT_COUNT }, () => new Float32Array(169))
  function aim(node: PreNode) {
    for (const x of range) x.fill(1)
    for (let n = node; n.parent; n = n.parent) {
      const a = n.parent.children.indexOf(n)
      for (let h = 0; h < 169; h++) range[n.parent.seat][h] *= share(n.parent, off[n.parent.id], strat, a, h)
    }
    for (let s = 0; s < SEAT_COUNT; s++) {
      let sum = 0
      for (let i = 0; i < 1326; i++) running[s][i] = sum += range[s][handClass[i]]
    }
  }

  /** Puts the hero's opponents at the front of the deck, dealt from `running`. False when no deal fits. */
  function dealRanges(hero: number) {
    search: for (let tries = 0; tries < 500; tries++) {
      dead.fill(0)
      for (let s = 0, k = 0; s < SEAT_COUNT; s++) {
        if (s === hero) continue
        const sums = running[s]
        const x = Math.random() * sums[1325]
        let lo = 0
        for (let hi = 1325; lo < hi;) {
          const mid = (lo + hi) >> 1
          if (sums[mid] > x) hi = mid
          else lo = mid + 1
        }
        const [a, b] = hands[lo]
        // Any clash restarts the whole deal; redrawing one hand would favour some deals over others.
        if (dead[a] || dead[b]) continue search
        dead[a] = dead[b] = 1
        deck[k++] = a
        deck[k++] = b
      }
      for (let c = 0, k = 14; c < 52; c++) if (!dead[c]) deck[k++] = c
      return true
    }
    return false
  }

  function deal(hero: number, fromRanges: boolean) {
    if (fromRanges) {
      if (!dealRanges(hero)) return false
      for (let i = 14; i < 19; i++) swap(i)
    } else for (let i = 0; i < 19; i++) swap(i)
    dead.fill(0)
    for (let i = 0; i < 19; i++) dead[deck[i]] = 1
    for (let s = 0, k = 0; s < SEAT_COUNT; s++) if (s !== hero) seatClass[s] = classOf(deck[k++], deck[k++])
    for (let h = 0; h < 169; h++) {
      const list = combos[h]
      let free = 0
      for (let i = 0; i < list.length; i++) free += (1 - dead[list[i][0]]) * (1 - dead[list[i][1]])
      fit[h] = free / list.length
    }
    ranked = false
    return true
  }

  /** Showdown ranks for this deal, worked out only when three or more hands get there. */
  let ranked = false
  function rankAll(hero: number) {
    ranked = true
    m.fill(0)
    for (let i = 14; i < 19; i++) m[deck[i] & 3] |= 1 << (deck[i] >> 2)
    for (let s = 0, k = 0; s < SEAT_COUNT; s++) if (s !== hero) seatRank[s] = rankOf(deck[k++], deck[k++])
    for (let h = 0; h < 169; h++) if (fit[h]) {
      const list = combos[h]
      let i = (Math.random() * list.length) | 0
      while (dead[list[i][0]] || dead[list[i][1]]) i = (i + 1) % list.length
      rank[h] = rankOf(list[i][0], list[i][1])
    }
  }

  function terminal(node: PreNode, hero: number, out: Float32Array) {
    const { live, pot } = node
    const put = node.put[hero]
    if (live.length === 1) return void out.fill(pot - put)
    const behind = depth - put
    if (live.length === 2) {
      const v = live[0] === hero ? live[1] : live[0]
      const vc = seatClass[v]
      for (let h = 0; h < 169; h++) out[h] = equity[h * 169 + vc]
      if (behind > 0) {
        const ip = postflopOrder(hero) > postflopOrder(v)
        const mine = edge(node, behind / pot, ip)
        const theirs = edge(node, behind / pot, !ip)[vc]
        for (let h = 0; h < 169; h++) out[h] = Math.max(0, out[h] + mine[h] - theirs)
      }
    } else {
      if (!ranked) rankAll(hero)
      let best = 0
      let ties = 1
      let theirs = 0
      const last = live.reduce((x, s) => (postflopOrder(s) > postflopOrder(x) ? s : x))
      for (const s of live) {
        if (s === hero) continue
        if (seatRank[s] > best) { best = seatRank[s]; ties = 1 } else if (seatRank[s] === best) ties++
        if (behind > 0) theirs += edge(node, behind / pot, s === last)[seatClass[s]] / (live.length - 1)
      }
      for (let h = 0; h < 169; h++) out[h] = rank[h] > best ? 1 : rank[h] === best ? 1 / (ties + 1) : 0
      if (behind > 0) {
        const mine = edge(node, behind / pot, hero === last)
        for (let h = 0; h < 169; h++) out[h] += mine[h] - theirs
      }
    }
    for (let h = 0; h < 169; h++) out[h] = out[h] * pot - put
  }

  let explore = 0
  function sampled(node: PreNode, src: Float32Array): number {
    const n = node.actions.length
    if (explore && Math.random() < explore) return (Math.random() * n) | 0
    const base = off[node.id] + seatClass[node.seat]
    let total = 0
    for (let a = 0; a < n; a++) total += Math.max(0, src[base + a * 169])
    if (total <= 0) return (Math.random() * n) | 0
    let x = Math.random() * total
    for (let a = 0; a < n; a++) if ((x -= Math.max(0, src[base + a * 169])) < 0) return a
    return n - 1
  }

  function walk(node: PreNode, hero: number, reach: Float32Array, out: Float32Array, train: boolean) {
    if (node.seat < 0) return terminal(node, hero, out)
    const src = train ? regret : strat
    if (node.seat !== hero) return walk(node.children[sampled(node, src)], hero, reach, out, train)
    const mark = sp
    const n = node.actions.length
    const base = off[node.id]
    const total = alloc().fill(0)
    for (let a = 0; a < n; a++) for (let h = 0; h < 169; h++) total[h] += Math.max(0, src[base + a * 169 + h])
    const values: Float32Array[] = []
    const sigma: Float32Array[] = []
    out.fill(0)
    for (let a = 0; a < n; a++) {
      const s = alloc()
      const v = alloc()
      const next = alloc()
      for (let h = 0; h < 169; h++) {
        s[h] = total[h] > 0 ? Math.max(0, src[base + a * 169 + h]) / total[h] : 1 / n
        next[h] = reach[h] * s[h]
      }
      if (node.actions[a].type === 'fold') v.fill(-node.put[hero])
      else walk(node.children[a], hero, next, v, train)
      for (let h = 0; h < 169; h++) out[h] += s[h] * v[h]
      values.push(v)
      sigma.push(s)
    }
    if (train) {
      for (let a = 0; a < n; a++) for (let h = 0; h < 169; h++) if (fit[h]) {
        regret[base + a * 169 + h] += fit[h] * (values[a][h] - out[h])
        strat[base + a * 169 + h] += fit[h] * (reach[h] + MIN_PLAN) * sigma[a][h]
      }
    } else {
      for (let h = 0; h < 169; h++) if (fit[h]) {
        seen[node.id * 169 + h] += fit[h]
        for (let a = 0; a < n; a++) evSum[base + a * 169 + h] += fit[h] * values[a][h]
      }
    }
    sp = mark
  }

  const ones = new Float32Array(169).fill(1)
  parentPort!.on('message', ({ ms, epoch, starts }: { ms: number; epoch: number | null; starts: number[] }) => {
    const train = epoch !== null
    explore = train ? tremble(epoch) : 0
    const end = performance.now() + ms
    let count = 0
    const out = new Float32Array(169)
    while (performance.now() < end) {
      const half = performance.now()
      for (let i = 0; i < 4 * SEAT_COUNT; i++, count++) {
        deal(i % SEAT_COUNT, false)
        walk(root, i % SEAT_COUNT, ones, out, train)
      }
      const stop = 2 * performance.now() - half
      while (starts.length && performance.now() < stop) {
        const node = nodes[starts[(Math.random() * starts.length) | 0]]
        aim(node)
        for (let i = 0; i < 32 && deal(node.seat, true); i++, count++) walk(node, node.seat, range[node.seat], out, train)
      }
    }
    parentPort!.postMessage(count)
  })
} else {
  const depth = Number(process.argv[2])
  const trainMs = Number(process.argv[3] ?? 25) * 1000
  const evalMs = Number(process.argv[4] ?? 10) * 1000
  const { nodes } = buildPreflop(depth)
  const { off, size } = layout(nodes)
  const buffer = (count: number) => new SharedArrayBuffer(count * 4)
  const shared: Shared = {
    regret: buffer(size), strat: buffer(size), ev: buffer(size), seen: buffer(nodes.length * 169),
  }
  const workers = Array.from({ length: Math.max(1, availableParallelism() - 3) }, () =>
    new Worker(new URL(import.meta.url), { workerData: { depth, shared }, argv: [] }))
  const run = async (ms: number, epoch: number | null, starts: number[]) => (await Promise.all(workers.map(async (w) => {
    w.postMessage({ ms, epoch, starts })
    return (await once(w, 'message'))[0] as number // Rejects if the worker errors.
  }))).reduce((a, b) => a + b)

  const regret = new Float32Array(shared.regret)
  const strat = new Float32Array(shared.strat)
  /** How often play gets to each decision, treating the seats' hands as independent. */
  const reaches = () => {
    const reach = new Float64Array(nodes.length)
    const visit = (n: PreNode, ranges: Float32Array[]) => {
      if (n.seat < 0) return
      reach[n.id] = ranges.reduce((p, x) => p * x.reduce((s, f, h) => s + (f * classCombos(h)) / 1326, 0), 1)
      if (reach[n.id] < MIN_REACH) return
      n.children.forEach((child, a) =>
        visit(child, ranges.map((x, s) => (s === n.seat ? x.map((f, h) => f * share(n, off[n.id], strat, a, h)) : x))))
    }
    visit(nodes[0], Array.from({ length: SEAT_COUNT }, () => new Float32Array(169).fill(1)))
    return reach
  }
  const worth = (reach: Float64Array) => nodes.filter((n) => reach[n.id] >= MIN_REACH).map((n) => n.id)
  let traversals = 0
  for (let e = 1; e <= EPOCHS; e++) {
    traversals += await run(trainMs / EPOCHS, e, e > WARMUP ? worth(reaches()) : [])
    // DCFR-style fading: early regret and early play count for little, so the average tracks converged play.
    const keep = e / (e + 1)
    for (let i = 0; i < size; i++) {
      regret[i] *= regret[i] > 0 ? keep ** 1.5 : 0.5
      strat[i] *= keep ** 4
    }
  }
  // Drop sub-2% noise left over from early iterations before measuring values.
  for (const n of nodes) if (n.seat >= 0) for (let h = 0; h < 169; h++) {
    const at = (a: number) => off[n.id] + a * 169 + h
    const total = n.actions.reduce((s, _, a) => s + strat[at(a)], 0)
    const kept = n.actions.map((_, a) => (total > 0 ? strat[at(a)] / total : n.actions[a].type === 'fold' ? 1 : 0)).map((f) => (f < 0.02 ? 0 : f))
    const sum = kept.reduce((a, b) => a + b)
    kept.forEach((f, a) => (strat[at(a)] = sum > 0 ? f / sum : 1 / kept.length))
  }
  const reach = reaches()
  await run(evalMs, null, worth(reach))
  await Promise.all(workers.map((w) => w.terminate()))

  const ev = new Float32Array(shared.ev)
  const seen = new Float32Array(shared.seen)
  for (const n of nodes) if (n.seat >= 0)
    for (let a = 0; a < n.actions.length; a++) for (let h = 0; h < 169; h++) {
      const i = off[n.id] + a * 169 + h
      // Values are relative to folding now, so fold is always 0.
      ev[i] = seen[n.id * 169 + h] ? ev[i] / seen[n.id * 169 + h] + n.put[n.seat] : 0
    }
  const file = encodeSolution(nodes, off, strat, ev, reach)
  writeFileSync(new URL(`../public/preflop/${depth}.bin`, import.meta.url), file)
  const raiseShare = (n: PreNode) => {
    let share = 0
    n.actions.forEach((x, a) => {
      if (x.type === 'raise' || x.type === 'allin') for (let h = 0; h < 169; h++) share += (strat[off[n.id] + a * 169 + h] * classCombos(h)) / 1326
    })
    return (share * 100).toFixed(1)
  }
  const opens: string[] = []
  for (let n = nodes[0]; n.seat >= 0 && n.seat < 7; n = n.children[0]) opens.push(raiseShare(n))
  console.log(`${depth}bb: ${traversals} traversals, ${(file.byteLength / 1e6).toFixed(1)} MB, open %: ${opens.join(' ')}`)
}
