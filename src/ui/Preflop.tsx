import { useMemo, useState } from 'react'
import { classCombos, className } from '../engine/cards.ts'
import { DEPTHS, type PreNode, SEATS, postflopOrder } from '../engine/preflop.ts'
import type { Range } from '../engine/range.ts'
import { ActionTotals, Strip, type StripStep } from './Actions.tsx'
import { type Cell, Matrix } from './Matrix.tsx'
import { PreflopTable } from './Table.tsx'
import { actionColor, bb, count, ev } from './format.ts'
import { actionCombos, preflopReach, usePreflop } from './preflopData.ts'

export type FlopSetup = { ranges: [Range, Range]; names: [string, string]; pot: number; stack: number }

const BTN = 5
const foldChild = (n: PreNode) => n.children[n.actions.findIndex((a) => a.type === 'fold')]

export function Preflop({ onFlop }: { onFlop: (setup: FlopSetup) => void }) {
  const [depth, setDepth] = useState(100)
  const [path, setPath] = useState<number[]>([])
  const [selected, setSelected] = useState<number | null>(null)
  const [show, setShow] = useState<'freq' | 'ev'>('freq')
  const { solution, error } = usePreflop(depth)

  const line = useMemo(() => {
    if (!solution) return []
    const nodes = [solution.root]
    for (const a of path) nodes.push(nodes.at(-1)!.children[a])
    return nodes
  }, [solution, path])
  const node = line.at(-1)

  const spot = useMemo(() => {
    if (!solution || !node || node.seat < 0) return null
    const freq = solution.freq(node)
    const evs = solution.ev(node)
    if (!freq || !evs) return null
    const reach = preflopReach(solution, node, node.seat)
    return { freq, evs, reach, combos: actionCombos(freq, reach) }
  }, [solution, node])

  const pickDepth = (d: number) => {
    setDepth(d)
    setPath([]) // Trees differ by depth, so a line cannot be carried over.
  }

  const cells = useMemo((): Cell[] => {
    if (!node || !spot) return Array.from({ length: 169 }, () => ({ weight: 0, parts: [] }))
    const order = node.actions.map((_, i) => i).reverse()
    return Array.from({ length: 169 }, (_, h) => {
      const best = Math.max(...node.actions.map((_, a) => spot.evs[a * 169 + h]))
      return {
        weight: spot.reach[h] < 0.005 ? 0 : spot.reach[h],
        parts: order.map((a) => ({ color: actionColor(node.actions, a), share: spot.freq[a * 169 + h] })),
        note: show === 'ev' && spot.reach[h] >= 0.005 ? ev(best) : undefined,
      }
    })
  }, [node, spot, show])

  const steps: StripStep[] = line.filter((n) => n.seat >= 0).map((n, i) => {
    const current = i === path.length
    const total = current && spot ? spot.combos.reduce((a, b) => a + b, 0) : 0
    return {
      key: `${i}`, title: SEATS[n.seat], detail: bb(depth - n.put[n.seat]), actions: n.actions,
      shares: current && spot && total > 0 ? spot.combos.map((c) => c / total) : undefined,
      chosen: current ? null : path[i], onChoose: (a) => setPath([...path.slice(0, i), a]),
    }
  })

  // Seats still to act if everyone folds from here; clicking one folds the action round to it.
  const ahead: { seat: number; path: number[] }[] = []
  if (node && node.seat >= 0) {
    let at = node
    const to = [...path]
    for (;;) {
      const next = foldChild(at)
      if (!next || next.seat < 0) break
      to.push(at.children.indexOf(next))
      ahead.push({ seat: next.seat, path: [...to] })
      at = next
    }
  }

  const total = spot?.combos.reduce((a, b) => a + b, 0) ?? 0
  const h = selected

  return (
    <>
      <section className="felt">
        <fieldset className="depths">
          <legend>Stack em bb</legend>
          {DEPTHS.map((d) => (
            <button key={d} type="button" aria-pressed={d === depth} aria-label={`${d} bb`} onClick={() => pickDepth(d)}>{d}</button>
          ))}
        </fieldset>
        <Strip steps={steps}>
          {ahead.length > 0 && (
            <li className="ahead" role="group" aria-labelledby="fold-to">
              <div className="who"><span id="fold-to">Todos dão fold até</span></div>
              <div className="jumps">
                {ahead.map((s) => <button key={s.seat} type="button" onClick={() => setPath(s.path)}>{SEATS[s.seat]}</button>)}
              </div>
            </li>
          )}
        </Strip>
      </section>
      <main className="study">
        {error && <p className="notice" role="alert">{error}</p>}
        {!solution && !error && (
          <div className="chart" aria-busy="true">
            <div className="chart-head"><p role="status">Carregando soluções…</p></div>
            <Matrix cells={cells} label="Range ainda carregando" />
          </div>
        )}
        {node && node.seat < 0 && solution && <Terminal {...{ node, depth, onFlop }} reachOf={(s) => preflopReach(solution, node, s)} onBack={() => setPath(path.slice(0, -1))} />}
        {node && node.seat >= 0 && !spot && (
          <p className="notice">
            Esta linha quase nunca acontece com jogo equilibrado, então não há amostra confiável para ela.{' '}
            <button type="button" className="link" onClick={() => setPath(path.slice(0, -1))}>Voltar uma ação</button>
          </p>
        )}
        {node && spot && (
          <>
            <div className="chart">
              <div className="chart-head">
                <h1>{title(node)}</h1>
                <div className="toggle" role="group" aria-label="O que mostrar">
                  <button type="button" aria-pressed={show === 'freq'} onClick={() => setShow('freq')}>Estratégia</button>
                  <button type="button" aria-pressed={show === 'ev'} onClick={() => setShow('ev')}>Com EV</button>
                </div>
              </div>
              <Matrix cells={cells} label={`Range de ${SEATS[node.seat]}`} selected={selected} onSelect={setSelected} />
            </div>
            <section className="pick" aria-live="polite">
              {h !== null && spot.reach[h] >= 0.005 && (
                <>
                  <h2>{className(h)}, {count(classCombos(h) * spot.reach[h])} de {classCombos(h)} combos</h2>
                  <ActionTotals
                    actions={node.actions} shares={node.actions.map((_, a) => spot.freq[a * 169 + h])}
                    evs={node.actions.map((_, a) => spot.evs[a * 169 + h])}
                  />
                </>
              )}
              {h !== null && spot.reach[h] < 0.005 && <p className="hint">{className(h)} já não está no range de {SEATS[node.seat]} nesta linha.</p>}
              {h === null && <p className="hint">Escolha uma mão na tabela para ver a frequência e o EV de cada ação.</p>}
            </section>
            <section className="whole">
              <h2>{SEATS[node.seat]}, range inteiro</h2>
              <ActionTotals actions={node.actions} combos={spot.combos} shares={spot.combos.map((c) => (total ? c / total : 0))} />
            </section>
            <PreflopTable node={node} depth={depth} bottom={BTN} />
            <div className="notes">
              <p className="hint">EV em relação ao fold, em fichas, sem ICM. Ante de 1 bb no total.</p>
              {depth >= 30 && (
                <p className="hint">
                  Neste stack o valor do pós-flop é estimado. Diferenças de EV abaixo de 0,3 bb são incertas, e os ranges de BTN e BB provavelmente saem largos demais.
                </p>
              )}
            </div>
          </>
        )}
      </main>
    </>
  )
}

function title(node: PreNode) {
  const seat = SEATS[node.seat]
  if (node.raises === 0) return node.put[node.seat] === 1 ? `${seat} depois do limp` : `${seat} abre o pote`
  const raiser = SEATS[node.live.reduce((x, s) => (node.put[s] > node.put[x] ? s : x))]
  const what = ['', 'o raise', 'a 3-bet', 'a 4-bet', 'a 5-bet'][node.raises] ?? 'o raise'
  return `${seat} contra ${what} de ${raiser}`
}

function Terminal({ node, depth, reachOf, onFlop, onBack }: {
  node: PreNode; depth: number; reachOf: (seat: number) => Range; onFlop: (s: FlopSetup) => void; onBack: () => void
}) {
  const names = node.live.map((s) => SEATS[s]).join(' x ')
  const stack = depth - node.put[node.live[0]]
  const back = <button type="button" className="link" onClick={onBack}>Voltar uma ação</button>
  if (node.live.length === 1) return <p className="notice">{names} leva o pote de {bb(node.pot)} sem disputa. {back}</p>
  if (stack <= 0) return <p className="notice">All-in: {names}, pote de {bb(node.pot)}. Não há mais decisões. {back}</p>
  if (node.live.length > 2)
    return <p className="notice">{names} veem o flop com {bb(node.pot)} no pote. O solver pós-flop resolve só potes de dois jogadores. {back}</p>
  const [oop, ip] = [...node.live].sort((a, b) => postflopOrder(a) - postflopOrder(b))
  return (
    <div className="notice">
      <h1>{SEATS[oop]} x {SEATS[ip]} no flop</h1>
      <p>Pote de {bb(node.pot)}, {bb(stack)} para trás. Os dois ranges desta linha vão junto para o solver.</p>
      <p>
        <button type="button" className="primary" onClick={() => onFlop({
          ranges: [reachOf(oop), reachOf(ip)], names: [SEATS[oop], SEATS[ip]], pot: node.pot, stack,
        })}>Levar para o pós-flop</button>{' '}{back}
      </p>
    </div>
  )
}
