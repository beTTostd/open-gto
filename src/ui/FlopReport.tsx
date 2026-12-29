import { useEffect, useMemo, useState } from 'react'
import { FLOPS } from '../engine/flops.ts'
import type { Spec } from '../engine/game.ts'
import { type FlopResult, startReport } from '../engine/report.ts'
import { ActionTotals } from './Actions.tsx'
import { Card } from './Cards.tsx'
import { actionColor, count, ev, pct } from './format.ts'

export type ReportSetup = { spec: Omit<Spec, 'board'>; names: [string, string]; size: number }

const COLUMNS = { bet: 'Aposta', ev: 'EV', equity: 'Equity' }
type Column = keyof typeof COLUMNS

/** How often the player puts money in instead of checking. */
const betting = (r: FlopResult, p: number) => 1 - r.sides[p].totals.freq[0]
const figure = { bet: betting, ev: (r: FlopResult, p: number) => r.sides[p].totals.ev, equity: (r: FlopResult, p: number) => r.sides[p].totals.equity }
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

const suits = (b: number[]) => new Set(b.map((c) => c & 3)).size
const ranks = (b: number[]) => new Set(b.map((c) => c >> 2)).size
const top = (b: number[]) => Math.max(...b) >> 2
const KINDS: [string, (b: number[]) => boolean][] = [
  ['Ás alto', (b) => top(b) === 12],
  ['K ou Q alto', (b) => top(b) === 11 || top(b) === 10],
  ['J ou T alto', (b) => top(b) === 9 || top(b) === 8],
  ['9 ou menor', (b) => top(b) < 8],
  ['Com par', (b) => ranks(b) < 3],
  ['Três naipes', (b) => suits(b) === 3],
  ['Dois naipes', (b) => suits(b) === 2],
  ['Um naipe só', (b) => suits(b) === 1],
]

export function FlopReport({ setup, onOpen, onEdit }: { setup: ReportSetup; onOpen: (board: number[]) => void; onEdit: () => void }) {
  const { spec, names, size } = setup
  const [results, setResults] = useState<FlopResult[]>([])
  const [error, setError] = useState('')
  const [player, setPlayer] = useState(1)
  const [sort, setSort] = useState<Column>('bet')
  useEffect(() => {
    setResults([])
    return startReport(spec, FLOPS.slice(0, size), (r) => setResults((old) => [...old, r]), (e) => setError(e.message))
  }, [spec, size])

  const list = useMemo(() => results.toSorted((a, b) => figure[sort](b, player) - figure[sort](a, player)), [results, sort, player])
  const actions = results[0]?.sides[player].actions
  const kinds = KINDS.map(([name, test]) => ({ name, list: results.filter((r) => test(r.board)) })).filter((k) => k.list.length)
  const done = results.length === size

  return (
    <>
      <section className="felt">
        <div className="table-line">
          <div className="toggle" role="group" aria-label="Jogador">
            {[0, 1].map((p) => <button key={p} type="button" aria-pressed={player === p} onClick={() => setPlayer(p)}>{names[p]}</button>)}
          </div>
          <p className="score" role="status">{error || (done ? `${count(size)} flops comparados` : `${count(results.length)} de ${count(size)} flops`)}</p>
          <button type="button" className="ghost" onClick={onEdit}>Mudar o spot</button>
        </div>
      </section>
      <main className="report">
        {!results.length && !error && <p className="notice">Resolvendo os primeiros flops…</p>}
        {actions && (
          <>
            <section className="whole">
              <h2>{names[player]} {player ? `depois do check de ${names[0]}` : 'age primeiro'}, média dos flops</h2>
              <ActionTotals actions={actions} shares={actions.map((_, a) => mean(results.map((r) => r.sides[player].totals.freq[a])))} />
              <div className="scroll">
                <table className="combos">
                  <thead><tr><th scope="col">Tipo de flop</th><th scope="col">Flops</th>{Object.values(COLUMNS).map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
                  <tbody>
                    {kinds.map(({ name, list }) => (
                      <tr key={name}>
                        <th scope="row">{name}</th><td>{count(list.length)}</td><td>{pct(mean(list.map((r) => betting(r, player))))}</td>
                        <td>{ev(mean(list.map((r) => figure.ev(r, player))))}</td><td>{pct(mean(list.map((r) => figure.equity(r, player))))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="hint">Os flops foram escolhidos para representar todos os 22.100. Cada um é resolvido com uma amostra de turns e rivers, e a aposta tende a sair uns 5 pontos acima do certo: use para comparar flops, e abra um deles para a solução completa.</p>
            </section>
            <section className="flops">
              <div className="chart-head">
                <h2>Flop a flop</h2>
                <div className="toggle" role="group" aria-label="Ordenar por">
                  {(Object.keys(COLUMNS) as Column[]).map((c) => <button key={c} type="button" aria-pressed={sort === c} onClick={() => setSort(c)}>{COLUMNS[c]}</button>)}
                </div>
              </div>
              <ul className="flop-list">
                {list.map((r) => {
                  const { actions, totals } = r.sides[player]
                  return (
                    <li key={r.board.join()}>
                      <button type="button" onClick={() => onOpen(r.board)}>
                        <span className="cards">{r.board.map((c) => <Card key={c} card={c} />)}</span>
                        <span className="bar" aria-hidden="true">
                          {actions.map((_, a) => a).reverse().map((a) => <i key={a} style={{ background: actionColor(actions, a), flexGrow: totals.freq[a] }} />)}
                        </span>
                        <b>{pct(betting(r, player))}</b><span>{ev(totals.ev)} bb</span><span>{pct(totals.equity)}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          </>
        )}
      </main>
    </>
  )
}
