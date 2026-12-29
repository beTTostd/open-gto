// Times a realistic BTN vs BB flop with one in-process bank: node scripts/bench.ts [cards share]
import { parseCards } from '../src/engine/cards.ts'
import { Game } from '../src/engine/game.ts'
import { parseRange } from '../src/engine/range.ts'
import { Bank } from '../src/engine/solver.ts'

const btn = parseRange('22+,A2s+,K2s+,Q5s+,J7s+,T7s+,97s+,86s+,75s+,64s+,54s,A2o+,K8o+,Q9o+,J9o+,T9o')
const bb = parseRange('22-99,A2s-ATs,K2s-KTs,Q2s-QTs,J5s+,T6s+,96s+,85s+,74s+,63s+,53s+,43s,A2o-A9o,K7o-KJo,Q8o+,J8o+,T8o+,98o,87o')
for (const [name, bet, raise] of [['1 size', [50], [60]], ['2 sizes', [33, 75], [60]]] as const) {
  const spec = {
    board: parseCards('Ks8d3c'), ranges: [bb, btn] as [Float32Array, Float32Array], pot: 6, stack: 97.5,
    tree: { flop: { bet: [...bet], raise: [...raise] }, turn: { bet: [75], raise: [60] }, river: { bet: [75], raise: [60] }, donk: false, maxRaises: 1 },
  }
  const g = new Game(spec)
  const deals = g.deals(spec.board, g.rootGroup)
  console.log(name, g.hands.map((h) => h.n), 'lines', g.lines.length, 'turns', deals.length, 'MB', Math.round(g.memory() / 1e6))
  let t = performance.now()
  const bank = new Bank(spec, deals.slice(0, 2).map((d) => d.card))
  console.log('  build 2 turns ms', Math.round(performance.now() - t))
  for (let i = 0; i < 3; i++) {
    t = performance.now()
    for (const p of [0, 1]) {
      const m = g.hands[1 - p].n
      const reach = new Float32Array(g.lines.length * m)
      for (let l = 0; l < g.lines.length; l++) reach.set(g.hands[1 - p].weight.map((w) => w / 3), l * m)
      bank.run({ type: 'walk', p, mode: 'train', iteration: i, reach })
    }
    console.log('  iteration, 1 turn ms', ((performance.now() - t) / 2).toFixed(1), '-> full on 12 workers', ((performance.now() - t) / 2 * deals.length / 12).toFixed(0), 'ms')
  }
}
