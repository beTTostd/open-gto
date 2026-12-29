import type { PreAction } from '../engine/preflop.ts'
import type { Action } from '../engine/tree.ts'

const number = (digits: number) => new Intl.NumberFormat('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })
const [n0, n1, n2] = [number(0), number(1), number(2)]
const trim = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })

export const pct = (x: number) => (x > 0 && x < 0.0995 ? n1 : n0).format(x * 100) + '%'
export const bb = (x: number) => trim.format(x) + ' bb'
export const ev = (x: number) => (Object.is(x, -0) || Math.abs(x) < 0.005 ? n2.format(0) : n2.format(x))
export const count = (x: number) => n0.format(x)

type AnyAction = PreAction | Action

export function actionLabel(a: AnyAction): string {
  switch (a.type) {
    case 'fold': return 'Fold'
    case 'check': return 'Check'
    case 'call': return `Call ${trim.format(a.to)}`
    case 'bet': return `Bet ${trim.format(a.to)}`
    case 'raise': return `Raise ${trim.format(a.to)}`
    case 'allin': return `All-in ${trim.format(a.to)}`
  }
}

/** Folds fade into the paper, passive play is green, aggression warms up with size. */
export function actionColor(actions: AnyAction[], i: number): string {
  const { type } = actions[i]
  if (type === 'fold') return 'var(--fold)'
  if (type === 'check' || type === 'call') return 'var(--call)'
  if (type === 'allin') return 'var(--allin)'
  const size = actions.slice(0, i).filter((a) => a.type === 'bet' || a.type === 'raise').length
  return `var(--raise-${Math.min(size, 2) + 1})`
}
