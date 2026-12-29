import { type ReactNode, useEffect, useRef } from 'react'
import type { PreAction } from '../engine/preflop.ts'
import type { Action } from '../engine/tree.ts'
import { actionColor, actionLabel, count, ev, pct } from './format.ts'

type AnyAction = PreAction | Action

/** Stacked bar plus one line per action: how often, and optionally how many combos or what it earns. */
export function ActionTotals({ actions, shares, combos, evs, unit = ' bb' }: {
  actions: AnyAction[]; shares: number[]; combos?: number[]; evs?: number[]; unit?: string
}) {
  const order = actions.map((_, i) => i).reverse()
  const best = evs ? Math.max(...evs) : 0
  return (
    <div className="totals">
      <div className="bar" aria-hidden="true">
        {order.map((i) => <i key={i} style={{ background: actionColor(actions, i), flexGrow: shares[i] }} />)}
      </div>
      <table>
        <tbody>
          {order.map((i) => (
            <tr key={i}>
              <th scope="row"><i style={{ background: actionColor(actions, i) }} />{actionLabel(actions[i])}</th>
              <td className="big">{pct(shares[i])}</td>
              {combos && <td>{count(combos[i])} combos</td>}
              {evs && <td className={evs[i] === best ? 'best' : undefined}>{ev(evs[i])}{unit}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export type StripStep = {
  key: string
  title: string
  detail: string
  actions: AnyAction[]
  shares?: number[]
  chosen: number | null
  onChoose: (a: number) => void
}

/** Attributes and label for the button that the space bar presses; see `foldOnSpace`. */
export const foldKey = { 'aria-keyshortcuts': 'Space' }
export const FoldHint = () => <kbd aria-hidden="true">espaço</kbd>

/** Shortcuts to the seats still to act, folding everyone in between. */
export function FoldTo({ seats }: { seats: { name: string; onGo: () => void }[] }) {
  return seats.length > 0 && (
    <li className="ahead" role="group" aria-label="Todos dão fold até">
      <div className="who"><span aria-hidden="true">Todos dão fold até</span></div>
      <div className="jumps">{seats.map((s) => <button key={s.name} type="button" onClick={s.onGo}>{s.name}</button>)}</div>
    </li>
  )
}

/** The hand so far on the felt: one column per decision, the last one open. */
export function Strip({ steps, children }: { steps: StripStep[]; children?: ReactNode }) {
  const list = useRef<HTMLOListElement>(null)
  // Long hands run off a narrow screen, so keep the open decision in view, with a hint of the one before.
  useEffect(() => {
    const now = list.current?.querySelector<HTMLElement>('.now')
    if (now) list.current!.scrollLeft = now.offsetLeft - 48
  }, [steps.length])
  return (
    <ol className="strip" ref={list}>
      {steps.map((s) => (
        <li key={s.key} className={s.chosen === null ? 'now' : undefined}>
          <div className="who"><b>{s.title}</b> <span>{s.detail}</span></div>
          {s.actions.map((a, i) => {
            const folds = s.chosen === null && a.type === 'fold'
            return (
              <button key={i} type="button" aria-pressed={s.chosen === i} onClick={() => s.onChoose(i)} {...(folds && foldKey)}>
                <i style={{ background: actionColor(s.actions, i) }} />
                {actionLabel(a)}
                {folds && <FoldHint />}
                {s.shares && <span>{pct(s.shares[i])}</span>}
              </button>
            )
          })}
        </li>
      ))}
      {children}
    </ol>
  )
}
