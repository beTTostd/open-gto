import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { className, classOf } from '../engine/cards.ts'
import type { Spec } from '../engine/game.ts'
import { totals } from '../engine/totals.ts'
import type { Step, View } from '../engine/walker.ts'
import { ActionTotals, Strip, type StripStep } from './Actions.tsx'
import { Card, Deck } from './Cards.tsx'
import { FlopReport, type ReportSetup } from './FlopReport.tsx'
import { type Cell, Matrix } from './Matrix.tsx'
import type { FlopSetup } from './Preflop.tsx'
import { DEFAULT_SETUP, SpotForm } from './SpotForm.tsx'
import { actionColor, actionLabel, bb, count, ev, pct } from './format.ts'
import { Session } from './session.ts'

type Show = 'freq' | 'ev' | 'equity'

export function Postflop({ setup, session, onSession }: {
  setup: FlopSetup | null; session: Session | null; onSession: (s: Session | null) => void
}) {
  const [report, setReport] = useState<ReportSetup | null>(null)
  // A flop opens at the top; closing it returns to the same place in the report.
  const reportTop = useRef(0)
  useLayoutEffect(() => { scrollTo(0, session ? 0 : reportTop.current) }, [!session])
  const solve = (spec: Spec, names: [string, string], target: number) => {
    reportTop.current = report ? scrollY : 0
    const s = new Session(spec, names, target)
    onSession(s)
    void s.run()
  }
  // The form stays mounted so "Montar outro spot" returns to what was typed.
  return (
    <>
      <main hidden={!!(session || report)}><SpotForm initial={setup ?? DEFAULT_SETUP} onSolve={solve} onCompare={(r) => { setReport(r); scrollTo(0, 0) }} /></main>
      {report && (
        <div hidden={!!session}>
          <FlopReport setup={report} onEdit={() => setReport(null)} onOpen={(board) => solve({ ...report.spec, board }, report.names, 0.01)} />
        </div>
      )}
      {session && <Browser session={session} editLabel={report ? 'Voltar ao relatório' : 'Montar outro spot'} onEdit={() => onSession(null)} />}
    </>
  )
}

function useView(session: Session, path: Step[], version: number) {
  const [state, set] = useState<{ path: Step[]; view: View } | null>(null)
  useEffect(() => {
    if (!version) return // Nothing worth showing before the first accuracy check.
    let live = true
    session.view(path).then((view) => live && set({ path, view }), () => {})
    return () => { live = false }
  }, [session, path, version])
  // A view of another node has a different shape, so it must not be drawn against this one.
  return state?.path === path ? state.view : null
}

function Browser({ session, editLabel, onEdit }: { session: Session; editLabel: string; onEdit: () => void }) {
  const state = useSyncExternalStore(session.subscribe, session.snapshot)
  const [path, setPath] = useState<Step[]>([])
  const [side, setSide] = useState<number | null>(null)
  const [show, setShow] = useState<Show>('freq')
  const [selected, setSelected] = useState<number | null>(null)
  const { solver, spec, names } = session
  const node = solver.nodeAt(path)
  const view = useView(session, path, state.version)
  const player = side ?? node.player
  const board = [...spec.board, ...path.flatMap((s) => ('card' in s ? [s.card] : []))]
  const go = (p: Step[]) => {
    setPath(p)
    setSide(null)
  }

  const hands = solver.game.hands[player]
  const acting = node.kind === 'action' && player === node.player
  const byClass = useMemo(() => {
    const list: number[][] = Array.from({ length: 169 }, () => [])
    for (let h = 0; h < hands.n; h++) list[classOf(hands.c1[h], hands.c2[h])].push(h)
    return list
  }, [hands])

  const summary = useMemo(() => {
    if (!view) return null
    const sum = (list: Iterable<number>) => totals(view, player, list, acting ? node.actions.length : 0)
    const classes = byClass.map(sum)
    const fullest = Math.max(1e-9, ...classes.map((c, i) => c.mass / (byClass[i].length || 1)))
    return { all: sum(Array(hands.n).keys()), classes, fullest }
  }, [view, player, acting, node, hands, byClass])

  const hand = summary && selected !== null && summary.classes[selected].mass > 0.001 ? summary.classes[selected] : null

  const cells = useMemo((): Cell[] => {
    if (!summary) return Array.from({ length: 169 }, () => ({ weight: 0, parts: [] }))
    const order = node.actions.map((_, i) => i).reverse()
    const top = Math.max(1e-9, ...summary.classes.map((c) => c.ev))
    return summary.classes.map((c, i) => {
      const weight = byClass[i].length ? c.mass / byClass[i].length / summary.fullest : 0
      const heat = show === 'equity' ? c.equity : Math.max(0, c.ev / top)
      return {
        weight: weight < 0.005 ? 0 : weight,
        parts: show === 'freq' && acting
          ? order.map((a) => ({ color: actionColor(node.actions, a), share: c.freq[a] }))
          : [{ color: show === 'freq' ? 'var(--call)' : `color-mix(in oklab, var(--heat) ${Math.round(heat * 100)}%, var(--fold))`, share: 1 }],
        note: weight < 0.005 || show === 'freq' ? undefined : show === 'ev' ? ev(c.ev) : pct(c.equity),
      }
    })
  }, [summary, show, acting, node, byClass])

  const steps: StripStep[] = []
  path.forEach((s, i) => {
    const n = solver.nodeAt(path.slice(0, i))
    if ('card' in s) steps.push({ key: `${i}`, title: n.cards === 3 ? 'Turn' : 'River', detail: '', actions: [], chosen: 0, onChoose: () => {} })
    else steps.push({
      key: `${i}`, title: names[n.player], detail: bb(spec.stack - n.put[n.player]), actions: n.actions, chosen: s.action,
      onChoose: (a) => go([...path.slice(0, i), { action: a }]),
    })
  })
  if (node.kind === 'action') steps.push({
    key: 'now', title: names[node.player], detail: bb(spec.stack - node.put[node.player]), actions: node.actions, chosen: null,
    shares: summary && acting ? summary.all.freq : undefined, onChoose: (a) => go([...path, { action: a }]),
  })

  const pot = spec.pot + node.put[0] + node.put[1]
  const back = path.length > 0 && <button type="button" className="link" onClick={() => go(path.slice(0, -1))}>Voltar um passo</button>

  return (
    <>
      <section className="felt">
        <div className="table-line">
          <div className="board">{board.map((c) => <Card key={c} card={c} large />)}</div>
          <p className="pot">Pote <b>{bb(pot)}</b></p>
          <Progress session={session} />
          <button type="button" className="ghost" onClick={onEdit}>{editLabel}</button>
        </div>
        <Strip steps={steps} />
      </section>
      <main className="study">
        {node.kind === 'chance' && (
          <div className="notice">
            <h1>Escolha a carta do {node.cards === 3 ? 'turn' : 'river'}</h1>
            <Deck dead={board} onPick={(card) => go([...path, { card }])} />
            <p>{back}</p>
          </div>
        )}
        {node.kind === 'fold' && <p className="notice">{names[node.player]} desiste e {names[1 - node.player]} leva {bb(pot - Math.abs(node.put[0] - node.put[1]))}. {back}</p>}
        {node.kind === 'showdown' && <p className="notice">Showdown com pote de {bb(pot)}. {back}</p>}
        {node.kind === 'action' && (
          <>
            <div className="chart" aria-busy={!view}>
              <div className="chart-head">
                <div className="toggle" role="group" aria-label="Jogador">
                  {[0, 1].map((p) => (
                    <button key={p} type="button" aria-pressed={player === p} onClick={() => setSide(p)}>{names[p]}{p === node.player ? ' (age)' : ''}</button>
                  ))}
                </div>
                <div className="toggle" role="group" aria-label="O que mostrar">
                  {(['freq', 'ev', 'equity'] as const).map((k) => (
                    <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)}>{{ freq: 'Estratégia', ev: 'EV', equity: 'Equity' }[k]}</button>
                  ))}
                </div>
              </div>
              <Matrix cells={cells} label={`Range de ${names[player]}`} selected={selected} onSelect={setSelected} />
            </div>
            <section className="pick" aria-live="polite">
              {!summary && <p className="hint">{state.version ? 'Calculando este ponto…' : 'Os primeiros números aparecem depois de 10 iterações.'}</p>}
              {summary && !hand && <p className="hint">{selected === null ? 'Escolha uma mão na tabela para abrir os combos.' : `${className(selected)} não está no range neste ponto.`}</p>}
              {hand && (
                <>
                  <h2>{className(selected!)}, {count(hand.mass)} combos</h2>
                  <p>EV {ev(hand.ev)} bb. Equity {pct(hand.equity)}.</p>
                  {acting && <ActionTotals actions={node.actions} shares={hand.freq} evs={hand.evs} />}
                </>
              )}
            </section>
            {hand && view && <Combos {...{ view, player, node, hands, acting }} cls={selected!} list={byClass[selected!]} />}
            {summary && (
              <section className="whole">
                <h2>{names[player]}, range inteiro</h2>
                <p>EV {ev(summary.all.ev)} bb. Equity {pct(summary.all.equity)}. {count(summary.all.mass)} combos.</p>
                {acting && <ActionTotals actions={node.actions} shares={summary.all.freq} evs={summary.all.evs} />}
              </section>
            )}
          </>
        )}
      </main>
    </>
  )
}

function Combos({ view, player, node, hands, acting, cls, list }: {
  view: View; player: number; node: ReturnType<Session['solver']['nodeAt']>; hands: Session['solver']['game']['hands'][0]
  acting: boolean; cls: number; list: number[]
}) {
  const live = list.filter((h) => view.reach[player][h] > 0.001)
  const order = node.actions.map((_, a) => a).reverse()
  return (
    <section className="by-combo">
      <h2>{className(cls)} por combo</h2>
      <div className="scroll">
        <table className="combos">
          <thead>
            <tr>
              <th scope="col">Mão</th>
              {acting && order.map((a) => <th key={a} scope="col">{actionLabel(node.actions[a])}</th>)}
              <th scope="col">EV</th><th scope="col">Equity</th>
            </tr>
          </thead>
          <tbody>
            {live.map((h) => (
              <tr key={h}>
                <th scope="row"><Card card={hands.c1[h]} /><Card card={hands.c2[h]} /></th>
                {acting && order.map((a) => {
                  const f = view.freq[a * hands.n + h]
                  return (
                    <td key={a} style={{ background: `color-mix(in oklab, ${actionColor(node.actions, a)} ${Math.round(f * 100)}%, transparent)` }}>
                      {pct(f)}<small>{ev(view.actionEv[a * hands.n + h])}</small>
                    </td>
                  )
                })}
                <td>{ev(view.ev[player][h])}</td><td>{pct(view.equity[player][h])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function Progress({ session }: { session: Session }) {
  const s = useSyncExternalStore(session.subscribe, session.snapshot)
  const gap = s.gap === null ? 'medindo a precisão' : `erro de ${(s.gap * 100).toFixed(2).replace('.', ',')}% do pote`
  return (
    <div className="progress" role="status">
      {s.status === 'failed' ? <span className="error">{s.error}</span> : (
        <span>{{ running: 'Resolvendo', paused: 'Pausado', done: 'Resolvido' }[s.status]}: {gap}, {s.iteration} iterações, {count(s.seconds)}&nbsp;s</span>
      )}
      {s.status === 'running' && <button type="button" className="ghost" onClick={() => session.pause()}>Pausar</button>}
      {s.status === 'paused' && <button type="button" className="ghost" onClick={() => void session.run()}>Continuar</button>}
      {s.status === 'done' && <button type="button" className="ghost" onClick={() => { session.target /= 2; void session.run() }}>Refinar mais</button>}
    </div>
  )
}
