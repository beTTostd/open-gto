import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Game } from '../engine/game.ts'
import { type Hand, type HandAction, type Import, parseHands } from '../engine/hands.ts'
import { ActionTotals } from './Actions.tsx'
import { Card } from './Cards.tsx'
import type { IcmSetup } from './Icm.tsx'
import { grade } from './drill.ts'
import { bb, count, ev, pct } from './format.ts'
import { loadPreflop } from './preflopData.ts'
import { type Decision, type FlopReview, effectiveStack, flopReview, handSeats, nearestDepth, reviewPreflop } from './review.ts'
import { Session } from './session.ts'
import { MAX_BYTES } from './SpotForm.tsx'

type Row = {
  hand: Hand
  seat: string
  stack: number
  /** Null when the stack is too short for the solutions. */
  depth: number | null
  /** What each of the hero's preflop decisions was about: 0 unopened, 1 facing a raise, 2 facing more. */
  faced: number[]
  pre: Decision[]
  stop: string
  flop: FlopReview | string
}
/** Postflop decisions once solved, or why they could not be. */
type Post = Decision[] | string

const FACED = ['abrir o pote', 'contra um raise', 'contra 3-bet ou mais']
const PAGE = 40
/** Share of the pot the solver may still be off by. */
const TARGET = 0.01
/** A hand is solved on part of the turns and rivers, its own among them: seconds instead of minutes. */
const SAMPLE = { turns: 16, rivers: 12, seed: 1 }
/** Costs below this share of the pot at the time are within the error of that sample. */
const NOISE = 0.05

const verdict = (d: Decision) => {
  if (d.choice < 0) return null
  const v = grade(d.freq, d.evs, d.choice)
  return v.good || v.lost >= d.noise ? v : { good: true, lost: 0, text: 'Certo, por margem mínima' }
}
const lost = (list: Decision[]) => list.reduce((s, d) => s + (verdict(d)?.lost ?? 0), 0)
const signed = (x: number) => (x > 0 ? '+' : '') + ev(x)

async function reviewAll(hands: Hand[]): Promise<Row[]> {
  return Promise.all(hands.map(async (hand): Promise<Row> => {
    const stack = effectiveStack(hand)
    const depth = nearestDepth(stack)
    const row: Row = { hand, seat: handSeats(hand)[hand.hero], stack, depth, faced: [], pre: [], stop: '', flop: '' }
    const plays = hand.actions.some((a) => a.who === hand.hero && a.street === 0)
    if (!plays) return row
    if (!depth) return { ...row, stop: 'Com menos de 7,5 bb, compare na aba ICM.' }
    const solution = await loadPreflop(depth)
    const pre = reviewPreflop(hand, solution, depth)
    const faced = pre.decisions.map((d) => Math.min(2, hand.actions.slice(0, d.at).filter((a) => a.type === 'raise').length))
    return { ...row, faced, pre: pre.decisions, stop: pre.stop, flop: flopReview(hand, pre, solution) }
  }))
}

/** Solves the flop the hand was played on and prices each of the hero's decisions. */
async function solveFlop({ names, hero, marks, ...flop }: FlopReview, { cards, board }: Hand, onSession: (s: Session) => void): Promise<Post> {
  const spec = { ...flop.spec, sample: { ...SAMPLE, must: board.slice(3) } }
  if (new Game(spec).memory() > MAX_BYTES) return 'Esta mão tem tamanhos de aposta demais para a memória do navegador.'
  const session = new Session(spec, names, TARGET)
  onSession(session)
  await session.run()
  try {
    if (session.state.status !== 'done') return session.state.error ?? ''
    const { n, c1, c2 } = session.solver.game.hands[hero]
    const [hi, lo] = [Math.max(...cards), Math.min(...cards)]
    const h = c1.findIndex((c, i) => c === hi && c2[i] === lo)
    const out: Decision[] = []
    for (const { at, path, choice } of marks) {
      const { actions, put } = session.solver.nodeAt(path)
      if (actions.length < 2) continue
      const view = await session.view(path)
      out.push({ at, choice, noise: NOISE * (spec.pot + put[0] + put[1]), actions, freq: actions.map((_, a) => view.freq[a * n + h]), evs: actions.map((_, a) => view.actionEv[a * n + h]) })
    }
    return out
  } finally {
    session.close()
  }
}

export function Hands({ onFlop, onIcm }: { onFlop: (f: FlopReview) => void; onIcm: (s: IcmSetup) => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<{ rows: Row[]; skipped: Import['skipped'] } | null>(null)
  const read = async (source: string | FileList) => {
    setBusy(true)
    setError('')
    try {
      const all = typeof source === 'string' ? source : (await Promise.all([...source].map((f) => f.text()))).join('\n\n')
      const { hands, skipped } = parseHands(all)
      if (!hands.length) throw new Error(`Nenhuma mão serve: ${[...skipped].map(([why, n]) => `${count(n)} ${why}`).join(', ')}.`)
      setData({ rows: await reviewAll(hands), skipped })
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }
  if (data) return <Report {...data} {...{ onFlop, onIcm }} onClose={() => setData(null)} />
  return (
    <main className="import">
      <form className="spot" onSubmit={(e) => { e.preventDefault(); void read(text) }}>
        <fieldset>
          <legend>Importar mãos do PokerStars</legend>
          <label>Arquivos de histórico (.txt)
            <input type="file" accept=".txt,text/plain" multiple onChange={(e) => { if (e.target.files?.length) void read(e.target.files) }} />
          </label>
          <label>Ou cole o texto aqui
            <textarea rows={6} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} placeholder="PokerStars Hand #..." />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button type="submit" className="primary" disabled={busy || !text.trim()}>{busy ? 'Lendo…' : 'Analisar'}</button>
          <p className="hint">Torneios de No Limit Hold'em. As mãos ficam no seu navegador: nada é enviado, e fechar a página apaga tudo.</p>
        </fieldset>
        <fieldset>
          <legend>Onde achar o histórico</legend>
          <ol className="steps">
            <li>No PokerStars para computador, abra Settings, Playing History, Hand History.</li>
            <li>Marque “Save My Hand History” e “Save in English”. Vale para as próximas mãos.</li>
            <li>A mesma tela mostra a pasta. No Windows costuma ser AppData\Local\PokerStars\HandHistory.</li>
          </ol>
        </fieldset>
      </form>
    </main>
  )
}

function Report({ rows, skipped, onClose, onFlop, onIcm }: {
  rows: Row[]; skipped: Import['skipped']; onClose: () => void; onFlop: (f: FlopReview) => void; onIcm: (s: IcmSetup) => void
}) {
  const [post, setPost] = useState(new Map<string, Post>())
  /** Hand being solved after the flop, and how many are waiting. */
  const [solving, setSolving] = useState<{ id: string; left: number; session?: Session } | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [filter, setFilter] = useState<'errors' | 'all'>('errors')
  const [limit, setLimit] = useState(PAGE)
  const active = useRef<{ stop: boolean; session?: Session }>({ stop: true })
  // Each hand opens at the top; going back returns to the same place in the list.
  const listTop = useRef(0)
  const go = (id: string | null) => {
    if (!open) listTop.current = scrollY
    setOpen(id)
  }
  useLayoutEffect(() => { scrollTo(0, open ? 0 : listTop.current) }, [open])

  const stop = () => {
    active.current.stop = true
    active.current.session?.pause()
  }
  useEffect(() => stop, [])
  const solve = async (queue: Row[]) => {
    const job: typeof active.current = { stop: false }
    active.current = job
    for (const [i, { hand, flop }] of queue.entries()) {
      if (job.stop || typeof flop === 'string') break
      const left = queue.length - i
      const out = await solveFlop(flop, hand, (session) => {
        job.session = session
        setSolving({ id: hand.id, left, session })
      }).catch((e: Error) => e.message)
      if (!job.stop) setPost((old) => new Map(old).set(hand.id, out))
    }
    if (active.current === job) setSolving(null)
  }

  const costOf = (r: Row) => {
    const p = post.get(r.hand.id)
    return lost(r.pre) + (Array.isArray(p) ? lost(p) : 0)
  }
  const stats = useMemo(() => {
    const graded = rows.flatMap((r) => r.pre.map((d, i) => ({ v: verdict(d), name: `${r.seat}, ${FACED[r.faced[i]]}` })))
    const leaks = new Map<string, { hands: number; bad: number; lost: number }>()
    for (const { v, name } of graded) if (v) {
      const l = leaks.get(name) ?? { hands: 0, bad: 0, lost: 0 }
      leaks.set(name, { hands: l.hands + 1, bad: l.bad + (v.good ? 0 : 1), lost: l.lost + v.lost })
    }
    return {
      total: graded.filter((g) => g.v).length, good: graded.filter((g) => g.v?.good).length, lost: graded.reduce((s, g) => s + (g.v?.lost ?? 0), 0),
      leaks: [...leaks].filter(([, l]) => l.bad).sort((a, b) => b[1].lost - a[1].lost).slice(0, 5),
    }
  }, [rows])

  const wrong = (r: Row) => {
    const p = post.get(r.hand.id)
    return [...r.pre, ...(Array.isArray(p) ? p : [])].some((d) => verdict(d)?.good === false)
  }
  const list = rows.filter((r) => filter === 'all' || wrong(r))
  if (filter === 'errors') list.sort((a, b) => costOf(b) - costOf(a))
  const waiting = rows.filter((r) => typeof r.flop === 'object' && !post.has(r.hand.id))
  const postLost = [...post.values()].reduce((s, p) => s + (Array.isArray(p) ? lost(p) : 0), 0)
  const at = list.findIndex((r) => r.hand.id === open)
  const row = rows.find((r) => r.hand.id === open)

  return (
    <>
      <section className="felt">
        <div className="table-line">
          <p className="score">
            {count(rows.length)} {rows.length === 1 ? 'mão' : 'mãos'}. Pré-flop: {count(stats.total)} {stats.total === 1 ? 'decisão' : 'decisões'}
            {stats.total > 0 && `, ${pct(stats.good / stats.total)} de acerto, ${ev(stats.lost)} bb perdidos`}.
            {post.size > 0 && ` Pós-flop: ${count(post.size)} ${post.size === 1 ? 'mão' : 'mãos'}, ${ev(postLost)} bb perdidos.`}
          </p>
          {solving?.session && <Working session={solving.session} left={solving.left} />}
          {solving && <button type="button" className="ghost" onClick={stop}>Parar cálculo</button>}
          {!solving && waiting.length > 0 && <button type="button" className="ghost" onClick={() => void solve(waiting)}>Analisar pós-flop de {count(waiting.length)}</button>}
          <button type="button" className="ghost" onClick={onClose}>Importar outras</button>
        </div>
      </section>
      {row ? (
        <HandDetail
          key={row.hand.id} row={row} post={post.get(row.hand.id)} solving={solving?.id === row.hand.id} busy={!!solving}
          onSolve={() => void solve([row])} onBack={() => go(null)} onNext={at >= 0 && at < list.length - 1 ? () => go(list[at + 1].hand.id) : undefined}
          onFlop={onFlop} onIcm={onIcm}
        />
      ) : (
        <main className="hands">
          {stats.leaks.length > 0 && (
            <section className="leaks">
              <h2>Onde você mais perde no pré-flop</h2>
              <table className="combos">
                <thead><tr><th scope="col">Situação</th><th scope="col">Erros</th><th scope="col">bb perdidos</th></tr></thead>
                <tbody>{stats.leaks.map(([name, l]) => <tr key={name}><th scope="row">{name}</th><td>{count(l.bad)} de {count(l.hands)}</td><td>{ev(l.lost)}</td></tr>)}</tbody>
              </table>
            </section>
          )}
          <section>
            <div className="chart-head">
              <h2>{filter === 'errors' ? 'Mãos com erro, da mais cara para a mais barata' : 'Todas as mãos'}</h2>
              <div className="toggle" role="group" aria-label="Quais mãos mostrar">
                <button type="button" aria-pressed={filter === 'errors'} onClick={() => setFilter('errors')}>Com erro</button>
                <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>Todas</button>
              </div>
            </div>
            {!list.length && <p className="hint">Nenhum erro nas decisões que deu para comparar.</p>}
            <ul className="hand-list">
              {list.slice(0, limit).map((r) => (
                <li key={r.hand.id}>
                  <button type="button" onClick={() => go(r.hand.id)}>
                    <span className="cards"><Card card={r.hand.cards[0]} /><Card card={r.hand.cards[1]} /></span>
                    <b>{r.seat}</b>
                    <span>{bb(Math.round(r.stack))}</span>
                    <span className="why">{r.pre.length || !r.stop ? summary(r, post.get(r.hand.id)) : r.stop}</span>
                    <span className={wrong(r) ? 'bad' : undefined}>{wrong(r) ? `−${ev(costOf(r))} bb` : ''}</span>
                  </button>
                </li>
              ))}
            </ul>
            {list.length > limit && <button type="button" className="link" onClick={() => setLimit(limit + PAGE)}>Mostrar mais {count(Math.min(PAGE, list.length - limit))}</button>}
            {skipped.size > 0 && <p className="hint">Ficaram de fora: {[...skipped].map(([why, n]) => `${count(n)} ${why}`).join(', ')}.</p>}
          </section>
        </main>
      )}
    </>
  )
}

function Working({ session, left }: { session: Session; left: number }) {
  const { gap } = useSyncExternalStore(session.subscribe, session.snapshot)
  return (
    <span role="status">
      {left > 1 ? `Faltam ${count(left)} mãos. ` : ''}Resolvendo{gap === null ? '…' : `: erro de ${pct(gap)} do pote, para em ${pct(TARGET)}`}
    </span>
  )
}

const STREETS = ['Pré-flop', 'Flop', 'Turn', 'River']
const verb = (a: HandAction) => ({
  fold: 'fold', check: 'check', call: `call ${bb(a.to)}`, bet: `bet ${bb(a.to)}`, raise: `raise ${bb(a.to)}`,
}[a.type] + (a.allin ? ', all-in' : ''))

/** The costliest thing the hero did, or what happened when nothing went wrong. */
function summary(r: Row, post: Post | undefined): string {
  const worst = [...r.pre, ...(Array.isArray(post) ? post : [])].map((d) => ({ d, v: verdict(d) })).filter((x) => x.v?.good === false)
    .sort((a, b) => b.v!.lost - a.v!.lost)[0]
  const a = r.hand.actions[worst?.d.at ?? r.hand.actions.findIndex((x) => x.who === r.hand.hero)]
  return a ? `${worst ? `${STREETS[a.street]}: ` : ''}${verb(a)}` : 'todos deram fold'
}

function HandDetail({ row, post, solving, busy, onSolve, onBack, onNext, onFlop, onIcm }: {
  row: Row; post: Post | undefined; solving: boolean; busy: boolean; onSolve: () => void; onBack: () => void; onNext?: () => void
  onFlop: (f: FlopReview) => void; onIcm: (s: IcmSetup) => void
}) {
  const { hand, flop, depth } = row
  const names = handSeats(hand)
  const decisions = new Map([...row.pre, ...(Array.isArray(post) ? post : [])].map((d) => [d.at, d]))
  const streets = STREETS.map((name, s) => ({ name, board: hand.board.slice(s === 1 ? 0 : s + 1, s ? s + 2 : 0), actions: hand.actions.map((a, at) => ({ a, at })).filter((x) => x.a.street === s) }))
    .filter((s, i) => i === 0 || s.board.length > 0)
  const shown = hand.players.map((p, i) => ({ ...p, i })).filter((p) => p.cards && p.i !== hand.hero)
  return (
    <main className="hand-detail">
      <p><button type="button" className="link" onClick={onBack}>Voltar à lista</button>{onNext && <button type="button" className="link" onClick={onNext}>Próxima mão</button>}</p>
      <header>
        <div className="hand"><Card card={hand.cards[0]} large /><Card card={hand.cards[1]} large /></div>
        <div>
          <h1>Você no {row.seat}, {bb(Math.round(hand.players[hand.hero].stack))}</h1>
          <p className="hint">Mão {hand.id}, torneio {hand.tournament}, {hand.date}. Resultado: {signed(hand.net)} bb.</p>
          {depth && <p className="hint">Comparada com a solução de {depth} bb; o stack em jogo era de {bb(Math.round(row.stack))}.</p>}
        </div>
      </header>
      {streets.map(({ name, board, actions }) => (
        <section key={name}>
          <h2>{name}{board.map((c) => <Card key={c} card={c} />)}</h2>
          <ol className="line">
            {actions.filter(({ a }) => a.type !== 'fold' || a.who === hand.hero || a.street > 0 || a.to > 1).map(({ a, at }) => {
              const d = decisions.get(at)
              const v = d && verdict(d)
              return (
                <li key={at} className={a.who === hand.hero ? 'mine' : undefined}>
                  <p><b>{a.who === hand.hero ? 'Você' : names[a.who]}</b> {verb(a)}{v && <strong className={v.good ? 'good' : 'bad'}>{v.text}</strong>}</p>
                  {d && <ActionTotals actions={d.actions} shares={d.freq} evs={d.evs} />}
                </li>
              )
            })}
          </ol>
        </section>
      ))}
      {shown.length > 0 && <p>{shown.map((p) => <span key={p.i}>{names[p.i]} mostrou <Card card={p.cards![0]} /><Card card={p.cards![1]} /> </span>)}</p>}
      {row.stop && <p className="hint">{row.stop} A comparação do pré-flop para aí.</p>}
      {typeof flop === 'string' && flop && flop !== row.stop && <p className="hint">{flop}</p>}
      {typeof post === 'string' && <p className="error" role="alert">{post || 'Cálculo interrompido.'}</p>}
      <div className="table-line">
        {typeof flop === 'object' && !Array.isArray(post) && (
          <button type="button" className="primary" disabled={busy} onClick={onSolve}>{solving ? 'Resolvendo o pós-flop…' : 'Analisar pós-flop'}</button>
        )}
        {typeof flop === 'object' && <button type="button" className="link" onClick={() => onFlop(flop)}>Abrir no Pós-flop</button>}
        <button type="button" className="link" onClick={() => onIcm({ stacks: hand.players.map((p) => p.stack), ante: hand.ante })}>Abrir no ICM</button>
      </div>
      {typeof flop === 'object' && <p className="hint">O pós-flop usa os ranges da solução para esta linha, os tamanhos que vocês apostaram e uma parte dos turns e rivers. Erros abaixo de {pct(NOISE)} do pote não contam. Para a solução completa, abra no Pós-flop.</p>}
    </main>
  )
}
