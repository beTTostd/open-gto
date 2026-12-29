import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { classCombos, classOf, evalCards } from '../engine/cards.ts'
import { DEPTHS, type PreNode, type PreSolution, SEATS } from '../engine/preflop.ts'
import type { Step } from '../engine/walker.ts'
import { ActionTotals, FoldHint, foldKey } from './Actions.tsx'
import { Card } from './Cards.tsx'
import { draw, grade } from './drill.ts'
import { actionColor, actionLabel, bb, count, ev, pct } from './format.ts'
import { actionCombos, usePreflop } from './preflopData.ts'
import type { Session } from './session.ts'
import { PreflopTable, Table } from './Table.tsx'

type AnyAction = Parameters<typeof actionLabel>[0]
type Question = {
  title: string
  facts: string
  hand: [number, number]
  table: ReactNode
  actions: AnyAction[]
  freq: number[]
  evs: number[]
}
type Score = { hands: number; good: number; lost: number }

const SCORE_KEY = 'gto-livre:treino' // The site's first name; changing it would drop saved scores.
const EMPTY: Score = { hands: 0, good: 0, lost: 0 }
const readScore = (): Score => {
  try {
    return { ...EMPTY, ...JSON.parse(localStorage.getItem(SCORE_KEY) ?? '{}') }
  } catch {
    return EMPTY
  }
}

export function Trainer({ session, onPostflop }: { session: Session | null; onPostflop: () => void }) {
  const [mode, setMode] = useState<'pre' | 'post'>('pre')
  const [score, setScore] = useState(readScore)
  const onAnswer = useCallback((good: boolean, lost: number) => setScore((s) => {
    const next = { hands: s.hands + 1, good: s.good + (good ? 1 : 0), lost: s.lost + lost }
    localStorage.setItem(SCORE_KEY, JSON.stringify(next))
    return next
  }), [])
  return (
    <>
      <section className="felt">
        <div className="table-line">
          <div className="toggle" role="group" aria-label="Tipo de treino">
            <button type="button" aria-pressed={mode === 'pre'} onClick={() => setMode('pre')}>Pré-flop</button>
            <button type="button" aria-pressed={mode === 'post'} onClick={() => setMode('post')}>Pós-flop</button>
          </div>
          <p className="score">
            {score.hands ? `${count(score.hands)} ${score.hands === 1 ? 'decisão' : 'decisões'}, ${pct(score.good / score.hands)} de acerto, ${ev(score.lost)} bb perdidos` : 'Nenhuma decisão ainda'}
          </p>
          {score.hands > 0 && <button type="button" className="ghost" onClick={() => { localStorage.removeItem(SCORE_KEY); setScore(EMPTY) }}>Zerar placar</button>}
        </div>
      </section>
      <main className="train">
        {mode === 'pre' ? <PreflopDrill onAnswer={onAnswer} />
          : session ? <PostflopDrill key={session.names.join()} session={session} onAnswer={onAnswer} />
          : <p className="notice">O treino pós-flop usa um spot que você resolveu. <button type="button" className="link" onClick={onPostflop}>Montar um spot</button></p>}
      </main>
    </>
  )
}

/** Shows the hand, takes one answer, then reveals the solution. */
function Drill({ q, onAnswer, onNext }: { q: Question; onAnswer: (good: boolean, lost: number) => void; onNext: (choice: number) => void }) {
  const [choice, setChoice] = useState<number | null>(null)
  const next = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (choice !== null) next.current?.focus() }, [choice])
  const result = choice === null ? null : grade(q.freq, q.evs, choice)
  return (
    <div className="drill">
      <div>
        <h1>{q.title}</h1>
        <p>{q.facts}</p>
      </div>
      {q.table}
      <div className="play">
        <div className="hand"><Card card={q.hand[0]} large /><Card card={q.hand[1]} large /></div>
        <div className="answers">
          {q.actions.map((a, i) => (
            <button
              key={i} type="button" disabled={choice !== null} aria-pressed={choice === i}
              onClick={() => { setChoice(i); const g = grade(q.freq, q.evs, i); onAnswer(g.good, g.lost) }}
              {...(a.type === 'fold' && foldKey)}
            >
              <i style={{ background: actionColor(q.actions, i) }} />{actionLabel(a)}{a.type === 'fold' && <FoldHint />}
            </button>
          ))}
        </div>
      </div>
      {result && (
        <div className="verdict" role="status">
          <h2 className={result.good ? 'good' : 'bad'}>{result.text}</h2>
          <ActionTotals actions={q.actions} shares={q.freq} evs={q.evs} />
          <button ref={next} type="button" className="primary" onClick={() => onNext(choice!)}>Continuar</button>
        </div>
      )}
    </div>
  )
}

const SITUATIONS = [
  { label: 'Abrir o pote', test: (n: PreNode) => n.raises === 0 },
  { label: 'Contra um raise', test: (n: PreNode) => n.raises === 1 },
  { label: 'Contra 3-bet ou mais', test: (n: PreNode) => n.raises >= 2 },
]

/** Every shipped decision with how likely play is to get there and the actor's range on arrival. */
function listSpots(solution: PreSolution) {
  const spots: { node: PreNode; chance: number; reach: Float32Array }[] = []
  const visit = (node: PreNode, chance: number, reaches: Float32Array[]) => {
    if (node.seat < 0) return
    const freq = solution.freq(node)
    if (!freq) return
    const reach = reaches[node.seat]
    const combos = actionCombos(freq, reach)
    const total = combos.reduce((a, b) => a + b, 0)
    if (total <= 0) return
    spots.push({ node, chance, reach })
    node.children.forEach((child, a) => {
      if (combos[a] <= 0) return
      const next = [...reaches]
      next[node.seat] = reach.map((r, h) => r * freq[a * 169 + h])
      visit(child, (chance * combos[a]) / total, next)
    })
  }
  visit(solution.root, 1, SEATS.map(() => new Float32Array(169).fill(1)))
  return spots
}

function preflopQuestion(solution: PreSolution, spots: ReturnType<typeof listSpots>, depth: number): Question | null {
  const spot = spots[draw(spots.map((s) => s.chance))]
  if (!spot) return null
  const { node, reach } = spot
  const freq = solution.freq(node)!
  const evs = solution.ev(node)!
  // Trivial folds teach little; keep only a few of them.
  const cls = draw(Array.from(reach, (r, h) => r * classCombos(h) * (freq[h] > 0.99 && node.actions[0].type === 'fold' ? 0.12 : 1)))
  const combos: [number, number][] = []
  for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) if (classOf(a, b) === cls) combos.push([a, b])
  const history: string[] = []
  for (let n = node; n.parent; n = n.parent) {
    const action = n.parent.actions[n.parent.children.indexOf(n)]
    // A fold matters to the reader only from someone who had already entered the pot.
    if (action.type !== 'fold' || n.parent.put[n.parent.seat] > 1) history.unshift(`${SEATS[n.parent.seat]}: ${actionLabel(action).toLowerCase()}`)
  }
  return {
    title: `Você está no ${SEATS[node.seat]}`,
    facts: `${bb(depth)} de stack. ${history.length ? history.join(', ') + '.' : 'Todos deram fold até você.'} Pote de ${bb(node.pot)}.`,
    hand: combos[Math.floor(Math.random() * combos.length)], table: <PreflopTable node={node} depth={depth} bottom={node.seat} />, actions: node.actions,
    freq: node.actions.map((_, a) => freq[a * 169 + cls]), evs: node.actions.map((_, a) => evs[a * 169 + cls]),
  }
}

function PreflopDrill({ onAnswer }: { onAnswer: (good: boolean, lost: number) => void }) {
  const [depth, setDepth] = useState(30)
  const [seat, setSeat] = useState(-1)
  const [situation, setSituation] = useState(0)
  const [round, setRound] = useState(0)
  const { solution, error } = usePreflop(depth)
  const spots = useMemo(() => (solution ? listSpots(solution) : []), [solution])
  const question = useMemo(
    () => solution && preflopQuestion(solution, spots.filter((s) => SITUATIONS[situation].test(s.node) && (seat < 0 || s.node.seat === seat)), depth),
    // `round` asks for a fresh question with the same filters.
    [solution, spots, situation, seat, depth, round],
  )
  return (
    <>
      <form className="filters" onSubmit={(e) => e.preventDefault()}>
        <label>Stack<select value={depth} onChange={(e) => setDepth(Number(e.target.value))}>{DEPTHS.map((d) => <option key={d} value={d}>{d} bb</option>)}</select></label>
        <label>Situação<select value={situation} onChange={(e) => setSituation(Number(e.target.value))}>{SITUATIONS.map((s, i) => <option key={i} value={i}>{s.label}</option>)}</select></label>
        <label>Posição<select value={seat} onChange={(e) => setSeat(Number(e.target.value))}><option value={-1}>Todas</option>{SEATS.map((s, i) => <option key={s} value={i}>{s}</option>)}</select></label>
      </form>
      {error && <p className="notice" role="alert">{error}</p>}
      {!solution && !error && <p className="notice">Carregando soluções…</p>}
      {solution && !question && <p className="notice">Não existe decisão com esses filtros. Troque a posição ou a situação.</p>}
      {question && <Drill key={round + '.' + depth + '.' + seat + '.' + situation} q={question} onAnswer={onAnswer} onNext={() => setRound(round + 1)} />}
    </>
  )
}

type Hand = { hero: number; index: [number, number]; path: Step[] }

function PostflopDrill({ session, onAnswer }: { session: Session; onAnswer: (good: boolean, lost: number) => void }) {
  const [hero, setHero] = useState(1)
  const [state, setState] = useState<{ hand: Hand; question?: Question; board?: number[]; end?: string } | null>(null)
  const { solver, spec, names } = session
  const run = useRef(0)

  /** Plays the villain and deals cards until the hero must act or the hand ends. */
  const advance = useCallback(async (hand: Hand) => {
    const id = ++run.current
    let { path } = hand
    const { hands } = solver.game
    const cardsOf = (p: number): [number, number] => [hands[p].c1[hand.index[p]], hands[p].c2[hand.index[p]]]
    for (;;) {
      const node = solver.nodeAt(path)
      const board = [...spec.board, ...path.flatMap((s) => ('card' in s ? [s.card] : []))]
      const pot = spec.pot + node.put[0] + node.put[1]
      if (node.kind === 'chance') {
        const dead = [...board, ...cardsOf(0), ...cardsOf(1)]
        const deck = Array.from({ length: 52 }, (_, c) => c).filter((c) => !dead.includes(c))
        path = [...path, { card: deck[Math.floor(Math.random() * deck.length)] }]
        continue
      }
      if (node.kind !== 'action') {
        const [mine, theirs] = [hand.hero, 1 - hand.hero].map((p) => evalCards([...board, ...cardsOf(p)]))
        const end = node.kind === 'fold'
          ? node.player === hand.hero ? 'Você desistiu' : `${names[1 - hand.hero]} desistiu`
          : mine === theirs ? `Pote de ${bb(pot)} dividido` : `Você ${mine > theirs ? 'ganha' : 'perde'} o pote de ${bb(pot)}`
        if (id === run.current) setState({ hand: { ...hand, path }, board, end })
        return
      }
      const view = await session.view(path)
      if (id !== run.current) return
      const h = hand.index[node.player]
      const n = hands[node.player].n
      const freq = node.actions.map((_, a) => view.freq[a * n + h])
      if (node.player !== hand.hero) {
        path = [...path, { action: draw(freq) }]
        continue
      }
      const last = path.findLast((s) => 'action' in s)
      const before = last && solver.nodeAt(path.slice(0, path.lastIndexOf(last)))
      setState({
        hand: { ...hand, path },
        question: {
          title: `Você é ${names[hand.hero]}, ${hand.hero ? 'em posição' : 'fora de posição'}`,
          facts: `Pote de ${bb(pot)}, ${bb(spec.stack - node.put[hand.hero])} para trás.${before && 'action' in last && before.player !== hand.hero ? ` ${names[1 - hand.hero]}: ${actionLabel(before.actions[last.action]).toLowerCase()}.` : ''}`,
          hand: cardsOf(hand.hero), actions: node.actions, freq,
          table: (
            <Table
              label={`Mesa com ${names[0]} e ${names[1]}, pote de ${bb(pot)}`}
              seats={[hand.hero, 1 - hand.hero].map((p) => ({ name: names[p], detail: bb(spec.stack - node.put[p]), state: p === hand.hero ? 'acting' : undefined }))}
            >
              <div className="board">{board.map((c) => <Card key={c} card={c} large />)}</div>
            </Table>
          ),
          evs: node.actions.map((_, a) => view.actionEv[a * n + h]),
        },
      })
      return
    }
  }, [session, solver, spec, names])

  const deal = useCallback((side: number) => {
    const { hands } = solver.game
    for (let tries = 0; tries < 1000; tries++) {
      const index: [number, number] = [draw(hands[0].weight), draw(hands[1].weight)]
      const cards = [0, 1].flatMap((p) => [hands[p].c1[index[p]], hands[p].c2[index[p]]])
      if (new Set(cards).size === 4) return void advance({ hero: side, index, path: [] })
    }
  }, [solver, advance])

  useEffect(() => {
    deal(hero)
    return () => { run.current++ }
  }, [deal, hero])

  const { hands } = solver.game
  const villain = state && 1 - state.hand.hero
  return (
    <>
      <form className="filters" onSubmit={(e) => e.preventDefault()}>
        <label>Jogar como<select value={hero} onChange={(e) => setHero(Number(e.target.value))}>{names.map((n, i) => <option key={n} value={i}>{n}</option>)}</select></label>
      </form>
      {!state && <p className="notice">Preparando a mão…</p>}
      {state?.question && (
        <Drill
          key={JSON.stringify(state.hand)} q={state.question} onAnswer={onAnswer}
          onNext={(choice) => void advance({ ...state.hand, path: [...state.hand.path, { action: choice }] })}
        />
      )}
      {state?.end && villain !== null && (
        <div className="drill">
          <h1>{state.end}</h1>
          <div className="board">{state.board?.map((c) => <Card key={c} card={c} large />)}</div>
          <div className="reveal">
            {[state.hand.hero, villain].map((p) => (
              <figure key={p}>
                <figcaption>{p === villain ? names[p] : `Você (${names[p]})`}</figcaption>
                <div className="hand">
                  <Card large card={hands[p].c1[state.hand.index[p]]} /><Card large card={hands[p].c2[state.hand.index[p]]} />
                </div>
              </figure>
            ))}
          </div>
          <button type="button" className="primary" onClick={() => deal(hero)}>Próxima mão</button>
        </div>
      )}
    </>
  )
}
