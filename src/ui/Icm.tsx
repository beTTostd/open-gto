import { useEffect, useMemo, useState } from 'react'
import { classCombos, className } from '../engine/cards.ts'
import { startJam } from '../engine/icm-worker.ts'
import { type JamSolution, type JamSpot, type Payout, buildJam, prizeShares, riskPremium, seatNames } from '../engine/icm.ts'
import type { PreAction } from '../engine/preflop.ts'
import { ActionTotals, FoldTo, Strip, type StripStep } from './Actions.tsx'
import { type Cell, Matrix } from './Matrix.tsx'
import { type Seat, Table } from './Table.tsx'
import { actionColor, bb, count, ev, pct } from './format.ts'

/** Stacks in big blinds in preflop order; the last two are SB and BB. */
export type IcmSetup = { stacks: number[]; ante: number }

const SCENARIOS = [
  { label: 'Mesa final', stacks: [18, 32, 9, 25, 14, 40, 12, 20], prizes: '30 21 15 11 8,5 6,5 4,5 3,5', others: 0, otherStack: 0 },
  { label: 'Bolha', stacks: [22, 35, 11, 16, 48, 27, 8, 19], prizes: '22 15 11 8,5 7 6 5 4,5 4 3,5 2x3 3x2,5', others: 8, otherStack: 25 },
  { label: 'Satélite', stacks: [14, 30, 7, 22, 18, 12, 9, 16], prizes: '10x1', others: 4, otherStack: 16 },
  { label: 'Sit & Go', stacks: [14, 20, 9, 17], prizes: '50 30 20', others: 0, otherStack: 0 },
]
const MAX_PLACES = 300

const text = (x: number) => String(Math.round(x * 10) / 10).replace('.', ',')
const number = (t: string, what: string, min: number, max: number) => {
  const v = Number(t.trim().replace(',', '.') || NaN)
  if (!(v >= min && v <= max)) throw new Error(`${what}: use um número de ${text(min)} a ${text(max)}.`)
  return v
}
/** "50 30 20", or "3x2,5" for three equal prizes in a row. */
function parsePrizes(t: string): number[] {
  const out = t.split(/[\s;/]+/).filter(Boolean).flatMap((p) => {
    const m = /^(?:(\d+)x)?\$?([\d.,]+)%?$/i.exec(p)
    if (!m) throw new Error(`Prêmio inválido: "${p}". Separe com espaço e use vírgula nos decimais.`)
    const v = number(m[2], `Prêmio "${p}"`, 0.001, 1e9)
    return new Array<number>(Math.min(MAX_PLACES + 1, Number(m[1] ?? 1))).fill(v)
  })
  if (!out.length) throw new Error('Informe pelo menos um prêmio.')
  if (out.length > MAX_PLACES) throw new Error(`Use até ${MAX_PLACES} prêmios.`)
  return out
}

let matchups: Promise<ArrayBuffer> | null = null
const loadMatchups = () => matchups ??= fetch(`${import.meta.env.BASE_URL}equity169.bin`).then((r) => {
  if (!r.ok) throw new Error('Não deu para carregar a tabela de equity. Recarregue a página.')
  return r.arrayBuffer()
}).catch((e) => { matchups = null; throw e })

type Solved = { stacks: number[]; ante: number; payout: Payout }

export function Icm({ setup }: { setup: IcmSetup | null }) {
  const [solved, setSolved] = useState<Solved | null>(null)
  return (
    <>
      <main hidden={!!solved}><IcmForm setup={setup} onSolve={(s) => { setSolved(s); scrollTo(0, 0) }} /></main>
      {solved && <IcmBrowser {...solved} onEdit={() => setSolved(null)} />}
    </>
  )
}

function IcmForm({ setup, onSolve }: { setup: IcmSetup | null; onSolve: (s: Solved) => void }) {
  const first = SCENARIOS[0]
  const [scenario, setScenario] = useState(setup ? '' : first.label)
  const [stacks, setStacks] = useState((setup?.stacks ?? first.stacks).map(text))
  const [ante, setAnte] = useState(text(setup?.ante ?? 1))
  const [prizes, setPrizes] = useState(first.prizes)
  const [others, setOthers] = useState(String(first.others))
  const [otherStack, setOtherStack] = useState(String(first.otherStack))
  const names = seatNames(stacks.length)

  const load = (s: typeof first) => {
    setScenario(s.label)
    // Stacks that came from a real hand stay; the scenario then only sets the prizes.
    if (!setup) setStacks(s.stacks.map(text))
    setPrizes(s.prizes)
    setOthers(String(s.others))
    setOtherStack(String(s.otherStack))
  }
  const resize = (n: number) => setStacks((old) => (n < old.length ? old.slice(-n) : [...new Array(n - old.length).fill('20'), ...old]))

  const { value, error } = useMemo(() => {
    try {
      const away = Math.round(number(others, 'Jogadores em outras mesas', 0, 5000))
      const value: Solved = {
        stacks: stacks.map((s, i) => number(s, `Stack de ${names[i]}`, 0.1, 1000)), ante: number(ante, 'Ante', 0, 5),
        payout: { prizes: parsePrizes(prizes), others: away, otherStack: away ? number(otherStack, 'Stack médio das outras mesas', 0.1, 1000) : 0 },
      }
      return { value, error: '' }
    } catch (e) {
      return { value: null, error: (e as Error).message }
    }
  }, [stacks, ante, prizes, others, otherStack])

  return (
    <form className="spot icm-form" onSubmit={(e) => { e.preventDefault(); if (value) onSolve(value) }}>
      <fieldset>
        <legend>Sua mesa, em bb</legend>
        <label>Jogadores
          <select value={stacks.length} onChange={(e) => resize(Number(e.target.value))}>
            {[2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n}>{n}</option>)}
          </select>
        </label>
        <div className="stacks">
          {stacks.map((s, i) => (
            <label key={names[i]}>{names[i]}
              <input inputMode="decimal" value={s} onChange={(e) => setStacks(stacks.map((x, k) => (k === i ? e.target.value : x)))} />
            </label>
          ))}
          <label>Ante total<input inputMode="decimal" value={ante} onChange={(e) => setAnte(e.target.value)} /></label>
        </div>
      </fieldset>
      <fieldset>
        <legend>Prêmios que faltam pagar</legend>
        <div className="toggle" role="group" aria-label="Exemplos">
          {SCENARIOS.map((s) => <button key={s.label} type="button" aria-pressed={scenario === s.label} onClick={() => load(s)}>{s.label}</button>)}
        </div>
        <label>Do 1º lugar ao último
          <textarea rows={2} value={prizes} aria-invalid={!value && error.startsWith('Prêmio')} onChange={(e) => { setPrizes(e.target.value); setScenario('') }} />
        </label>
        <p className="hint">Em qualquer unidade, separados por espaço. 3x2,5 são três prêmios de 2,5. Os exemplos são inventados: copie os prêmios do seu torneio.</p>
        <div className="pair">
          <label>Jogadores em outras mesas<input inputMode="numeric" value={others} onChange={(e) => setOthers(e.target.value)} /></label>
          <label>Stack médio deles (bb)<input inputMode="decimal" value={otherStack} disabled={!Number(others)} onChange={(e) => setOtherStack(e.target.value)} /></label>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" className="primary" disabled={!value}>Calcular</button>
        <p className="hint">Só all-in ou fold: é o jogo certo até uns 15 bb. Acima disso, use como guia do quanto apertar.</p>
      </fieldset>
    </form>
  )
}

function useJam(spot: JamSpot) {
  const [state, set] = useState<{ spot: JamSpot; solution?: JamSolution; error?: string }>({ spot })
  useEffect(() => {
    let stop = () => {}
    let live = true
    loadMatchups().then((data) => {
      if (!live) return
      const job = startJam(spot, data)
      stop = job.stop
      return job.result.then((solution) => { if (live) set({ spot, solution }) })
    }).catch((e: Error) => { if (live) set({ spot, error: e.message }) })
    return () => { live = false; stop() }
  }, [spot])
  return state.spot === spot ? state : { spot }
}

function IcmBrowser({ stacks, ante, payout, onEdit }: Solved & { onEdit: () => void }) {
  const [path, setPath] = useState<number[]>([])
  const [show, setShow] = useState<'icm' | 'chips'>('icm')
  const [selected, setSelected] = useState<number | null>(null)
  const spots = useMemo(() => ({ icm: { stacks, ante, payout }, chips: { stacks, ante, payout: null } }), [stacks, ante, payout])
  const solved = { icm: useJam(spots.icm), chips: useJam(spots.chips) }
  const { root } = useMemo(() => buildJam(spots.icm), [spots])
  const names = seatNames(stacks.length)
  const error = solved.icm.error ?? solved.chips.error

  const line = [root]
  for (const a of path) line.push(line.at(-1)!.children[a])
  const node = line.at(-1)!
  const actionsAt = (n: typeof node): PreAction[] => [
    { type: 'fold', to: n.put[n.seat] },
    n.jammer < 0 ? { type: 'allin', to: stacks[n.seat] } : { type: 'call', to: Math.min(stacks[n.seat], Math.max(...n.put)) },
  ]
  const actions = node.seat < 0 ? [] : actionsAt(node)
  const views = (['icm', 'chips'] as const).map((k) => {
    const s = solved[k].solution
    if (!s || node.seat < 0) return null
    const jam = s.jam[node.id]
    const share = jam.reduce((sum, f, h) => sum + (f * classCombos(h)) / 1326, 0)
    return { jam, gain: s.gain[node.id], share }
  })
  const [icm, chips] = views
  const view = show === 'icm' ? icm : chips

  const cells = useMemo((): Cell[] => Array.from({ length: 169 }, (_, h) => (view
    ? { weight: 1, parts: [1, 0].map((a) => ({ color: actionColor(actions, a), share: a ? view.jam[h] : 1 - view.jam[h] })) }
    : { weight: 0, parts: [] })), [view?.jam, node])

  const steps: StripStep[] = line.filter((n) => n.seat >= 0).map((n, i) => ({
    key: `${i}`, title: names[n.seat], detail: bb(stacks[n.seat]), actions: actionsAt(n),
    shares: i === path.length && view ? [1 - view.share, view.share] : undefined,
    chosen: i === path.length ? null : path[i], onChoose: (a) => setPath([...path.slice(0, i), a]),
  }))
  const ahead: { name: string; onGo: () => void }[] = []
  for (let n = node, to = [...path]; n.seat >= 0;) {
    n = n.children[0]
    to = [...to, 0]
    if (n.seat < 0) break
    const go = to
    ahead.push({ name: names[n.seat], onGo: () => setPath(go) })
  }

  const worth = useMemo(() => prizeShares(stacks, payout), [stacks, payout])
  const risk = useMemo(() => stacks.map((_, i) => (node.seat < 0 || i === node.seat ? null : riskPremium(stacks, payout, node.seat, i))), [stacks, payout, node.seat])
  const total = stacks.reduce((a, b) => a + b, 0) + payout.others * payout.otherStack
  const pot = node.put.reduce((a, b) => a + b, 0)
  const seats = names.map((name, i): Seat => {
    const paid = node.put[i] - ante / stacks.length
    const out = node.seat >= 0 && i < node.seat && !node.live.includes(i)
    return { name, detail: out ? 'fold' : bb(stacks[i]), bet: paid > 0.005 ? bb(paid).replace(' bb', '') : undefined, state: i === node.seat ? 'acting' : out ? 'out' : undefined, dealer: name === 'BTN' && paid < 0.005 }
  })
  const back = <button type="button" className="link" onClick={() => setPath(path.slice(0, -1))}>Voltar uma ação</button>
  const what = node.seat < 0 ? '' : node.jammer < 0 ? `${names[node.seat]} abre all-in` : `${names[node.seat]} contra o all-in de ${names[node.jammer]}`

  return (
    <>
      <section className="felt">
        <div className="table-line">
          <div className="toggle" role="group" aria-label="Valor das fichas">
            <button type="button" aria-pressed={show === 'icm'} onClick={() => setShow('icm')}>Com prêmios</button>
            <button type="button" aria-pressed={show === 'chips'} onClick={() => setShow('chips')}>Só fichas</button>
          </div>
          <button type="button" className="ghost" onClick={onEdit}>Mudar a mesa</button>
        </div>
        <Strip steps={steps}><FoldTo seats={ahead} /></Strip>
      </section>
      <main className="study">
        {error && <p className="notice" role="alert">{error}</p>}
        {!error && node.seat < 0 && (
          <p className="notice">
            {node.live.length === 1 ? `${names[node.live[0]]} leva o pote de ${bb(pot)} sem disputa. ` : `All-in: ${node.live.map((i) => names[i]).join(' x ')}, pote de ${bb(pot)}. `}{back}
          </p>
        )}
        {!error && node.seat >= 0 && (
          <>
            <div className="chart" aria-busy={!view}>
              <div className="chart-head"><h1>{view ? what : 'Calculando…'}</h1></div>
              <Matrix cells={cells} label={`Range de ${names[node.seat]}`} selected={selected} onSelect={setSelected} />
            </div>
            <section className="pick" aria-live="polite">
              {selected === null || !view ? <p className="hint">Escolha uma mão na tabela para ver quanto vale o all-in com ela.</p> : (
                <>
                  <h2>{className(selected)}</h2>
                  <ActionTotals
                    actions={actions} shares={[1 - view.jam[selected], view.jam[selected]]}
                    evs={[0, view.gain[selected] * (show === 'icm' ? 100 : 1)]} unit={show === 'icm' ? '% dos prêmios' : ' bb'}
                  />
                </>
              )}
            </section>
            <section className="whole">
              <h2>{names[node.seat]}, range inteiro</h2>
              {view && <ActionTotals actions={actions} shares={[1 - view.share, view.share]} combos={[(1 - view.share) * 1326, view.share * 1326]} />}
              {icm && chips && <p>{node.jammer < 0 ? 'Abre' : 'Paga'} com {pct(icm.share)} das mãos com prêmios e {pct(chips.share)} só por fichas.</p>}
            </section>
            <Table seats={[...seats.slice(-3), ...seats.slice(0, -3)]} label={`Mesa com pote de ${bb(pot)}. Vez de ${names[node.seat]}.`}>
              <span>Pote</span><b>{bb(pot)}</b>
            </Table>
            <section className="by-combo">
              <h2>Quanto vale cada stack</h2>
              <div className="scroll">
                <table className="combos">
                  <thead><tr><th scope="col">Jogador</th><th scope="col">Stack</th><th scope="col">Fichas</th><th scope="col">Prêmios</th><th scope="col">Risco</th></tr></thead>
                  <tbody>
                    {names.map((name, i) => (
                      <tr key={name}>
                        <th scope="row">{name}</th><td>{bb(stacks[i])}</td><td>{pct(stacks[i] / total)}</td><td>{pct(worth[i])}</td>
                        <td>{risk[i] === null ? '–' : `+${count(risk[i]! * 100)}%`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="hint">Risco: equity acima de 50% que {names[node.seat]} precisa para disputar o stack inteiro contra cada um, sem contar o pote.</p>
            </section>
            <div className="notes">
              <p className="hint">
                Prêmios divididos pelo modelo de Malmuth-Harville, que não conta posição na mesa nem subida de blinds. Quem paga, paga só o all-in, e no máximo dois jogadores pagam.
              </p>
            </div>
          </>
        )}
      </main>
    </>
  )
}
