import { useMemo, useState } from 'react'
import { classCombos } from '../engine/cards.ts'
import { Game, type Spec } from '../engine/game.ts'
import { type Range, formatRange, parseRange } from '../engine/range.ts'
import { Card, Deck } from './Cards.tsx'
import { Matrix } from './Matrix.tsx'
import type { ReportSetup } from './FlopReport.tsx'
import type { FlopSetup } from './Preflop.tsx'
import { count } from './format.ts'

const PRESETS = {
  rapida: { label: 'Rápida', flop: '50', turn: '66', river: '75', raise: '60', riverRaise: '' },
  detalhada: { label: 'Detalhada', flop: '33, 75', turn: '66, 125', river: '50, 100', raise: '60', riverRaise: '60' },
}
const ACCURACY = [
  { label: 'Rascunho, 2% do pote', value: 0.02 },
  { label: 'Boa, 1% do pote', value: 0.01 },
  { label: 'Fina, 0,5% do pote', value: 0.005 },
]
/** Past this the browser tab is likely to be killed. */
export const MAX_BYTES = 6e9

export const DEFAULT_SETUP: FlopSetup = {
  names: ['BB', 'BTN'], pot: 6.1, stack: 97.7,
  ranges: [
    parseRange('22-99,A2s-A9s,K4s-KTs,Q6s-QTs,J7s+,T7s+,96s+,85s+,75s+,64s+,54s,A2o-A9o,K9o-KJo,Q9o+,J9o+,T9o'),
    parseRange('22+,A2s+,K5s+,Q7s+,J7s+,T7s+,97s+,86s+,76s,65s,A4o+,K9o+,QTo+,JTo'),
  ],
}

const parseSizes = (text: string) => text.split(/[,;\s]+/).filter(Boolean).map((t) => {
  const v = Number(t.replace('%', ''))
  if (!(v >= 5 && v <= 500)) throw new Error(`Tamanho de aposta inválido: "${t}". Use de 5 a 500, em % do pote.`)
  return v
})
const parseChips = (text: string, what: string) => {
  const v = Number(text.replace(',', '.'))
  if (!(v > 0 && v <= 2000)) throw new Error(`${what} precisa ser um número maior que zero.`)
  return v
}
const combosOf = (r: Range) => r.reduce((s, w, c) => s + w * classCombos(c), 0)

function RangeField({ name, range, onChange }: { name: string; range: Range; onChange: (r: Range) => void }) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [weight, setWeight] = useState(1)
  const [erasing, setErasing] = useState(false)
  const commit = () => {
    if (text === null) return
    try {
      onChange(parseRange(text))
      setText(null)
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <fieldset className="range-field">
      <legend>{name}, {count(combosOf(range))} combos</legend>
      <Matrix
        label={`Editar range de ${name}`}
        cells={Array.from(range, (w) => ({ weight: w, parts: [{ color: 'var(--raise-1)', share: 1 }] }))}
        onPaint={(cls, first) => {
          const erase = first ? Math.abs(range[cls] - weight) < 1e-3 : erasing
          if (first) setErasing(erase)
          const next = range.slice()
          next[cls] = erase ? 0 : weight
          onChange(next)
        }}
      />
      <label>Peso ao pintar: {Math.round(weight * 100)}%
        <input type="range" min={5} max={100} step={5} value={weight * 100} onChange={(e) => setWeight(Number(e.target.value) / 100)} />
      </label>
      <label>Em texto
        <textarea
          rows={3} spellCheck={false} value={text ?? formatRange(range)} aria-invalid={!!error}
          onChange={(e) => setText(e.target.value)} onBlur={commit}
        />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
    </fieldset>
  )
}

export function SpotForm({ initial, onSolve, onCompare }: {
  initial: FlopSetup; onSolve: (spec: Spec, names: [string, string], target: number) => void; onCompare: (r: ReportSetup) => void
}) {
  const [board, setBoard] = useState<number[]>([])
  const [ranges, setRanges] = useState(initial.ranges)
  const [pot, setPot] = useState(String(Math.round(initial.pot * 100) / 100).replace('.', ','))
  const [stack, setStack] = useState(String(Math.round(initial.stack * 100) / 100).replace('.', ','))
  const [sizes, setSizes] = useState(PRESETS.rapida)
  const [donk, setDonk] = useState(false)
  const [target, setTarget] = useState(0.01)

  const [size, setSize] = useState(24)

  const { base, spec, error, bytes } = useMemo(() => {
    try {
      const street = (bet: string, raise: string) => ({ bet: parseSizes(bet), raise: parseSizes(raise) })
      const base = {
        ranges, pot: parseChips(pot, 'O pote'), stack: parseChips(stack, 'O stack'),
        tree: {
          flop: street(sizes.flop, sizes.raise), turn: street(sizes.turn, sizes.raise),
          river: street(sizes.river, sizes.riverRaise), donk, maxRaises: 1,
        },
      }
      if (board.length < 3) return { base, error: '', bytes: 0 }
      const spec: Spec = { ...base, board }
      return { base, spec, error: '', bytes: new Game(spec).memory() }
    } catch (e) {
      return { error: (e as Error).message, bytes: 0 }
    }
  }, [board, ranges, pot, stack, sizes, donk])

  const tooBig = bytes > MAX_BYTES
  const pick = (c: number) => setBoard((b) => (b.includes(c) ? b.filter((x) => x !== c) : b.length < 5 ? [...b, c] : b))
  const random = () => {
    const out: number[] = []
    while (out.length < 3) {
      const c = Math.floor(Math.random() * 52)
      if (!out.includes(c)) out.push(c)
    }
    setBoard(out)
  }

  return (
    <form className="spot" onSubmit={(e) => { e.preventDefault(); if (spec && !tooBig) onSolve(spec, initial.names, target) }}>
      <fieldset className="board-field">
        <legend>Board</legend>
        <div className="board">
          {board.length ? board.map((c) => <Card key={c} card={c} large />) : <p className="hint">Escolha 3 cartas para o flop, 4 para o turn ou 5 para o river.</p>}
        </div>
        <Deck picked={board} onPick={pick} />
        <p>
          <button type="button" className="link" onClick={random}>Sortear flop</button>{' '}
          {board.length > 0 && <button type="button" className="link" onClick={() => setBoard([])}>Limpar</button>}
        </p>
      </fieldset>

      <fieldset className="numbers">
        <legend>Pote e apostas</legend>
        <div className="pair">
          <label>Pote (bb)<input inputMode="decimal" value={pot} onChange={(e) => setPot(e.target.value)} /></label>
          <label>Stack para trás (bb)<input inputMode="decimal" value={stack} onChange={(e) => setStack(e.target.value)} /></label>
        </div>
        <div className="toggle" role="group" aria-label="Conjunto de tamanhos">
          {Object.values(PRESETS).map((p) => (
            <button key={p.label} type="button" aria-pressed={sizes === p} onClick={() => setSizes(p)}>{p.label}</button>
          ))}
        </div>
        <div className="sizes">
          {(['flop', 'turn', 'river', 'raise', 'riverRaise'] as const).map((k) => (
            <label key={k}>{{ flop: 'Bet no flop (%)', turn: 'Bet no turn (%)', river: 'Bet no river (%)', raise: 'Raise no flop e turn (%)', riverRaise: 'Raise no river (%)' }[k]}
              <input inputMode="decimal" value={sizes[k]} placeholder="nenhum" onChange={(e) => setSizes({ ...sizes, label: '', [k]: e.target.value })} />
            </label>
          ))}
        </div>
        <label className="check"><input type="checkbox" checked={donk} onChange={(e) => setDonk(e.target.checked)} /> Permitir donk bet no turn e river</label>
        <label>Precisão
          <select value={target} onChange={(e) => setTarget(Number(e.target.value))}>
            {ACCURACY.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
          </select>
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        {tooBig && <p className="error" role="alert">Este cálculo pede {count(bytes / 1e9)} GB de memória, mais do que uma aba aguenta. Tire tamanhos de aposta ou estreite os ranges.</p>}
        <button type="submit" className="primary" disabled={!spec || tooBig}>Resolver</button>
        <p className="hint">
          {board.length < 3 ? 'Falta escolher o board.' : spec && !tooBig ? `Vai usar cerca de ${bytes < 1e9 ? `${count(Math.max(1, bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1).replace('.', ',')} GB`} de memória. O cálculo roda no seu computador.` : ''}
        </p>
        <div className="compare">
          <label>Ou compare vários flops de uma vez
            <select value={size} onChange={(e) => setSize(Number(e.target.value))}>{[12, 24, 48, 96].map((n) => <option key={n} value={n}>{n} flops</option>)}</select>
          </label>
          <button type="button" className="primary" disabled={!base} onClick={() => base && onCompare({ spec: base, names: initial.names, size })}>Comparar</button>
        </div>
      </fieldset>

      <div className="ranges">
        {[0, 1].map((p) => (
          <RangeField
            key={p} name={`${initial.names[p]} (${p ? 'em posição' : 'fora de posição'})`} range={ranges[p]}
            onChange={(r) => setRanges((old) => (p ? [old[0], r] : [r, old[1]]))}
          />
        ))}
      </div>
    </form>
  )
}
