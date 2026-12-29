import { RANKS, className } from './cards.ts'

/** Weight 0..1 for each of the 169 starting-hand classes. */
export type Range = Float32Array

const CLASS_BY_NAME = new Map(Array.from({ length: 169 }, (_, i) => [className(i), i]))

function classIndex(name: string): number {
  const i = CLASS_BY_NAME.get(name)
  if (i === undefined) throw new Error(`Mão inválida: "${name}"`)
  return i
}

const normalize = (h: string) => h.slice(0, 2).toUpperCase() + h.slice(2).toLowerCase()
const rankOf = (ch: string) => RANKS.indexOf(ch)

/** Expands "77", "AKs", "AK", "22+", "A2s+", "99-66", "A5s-A2s". */
function expand(token: string): number[] {
  const m = /^([2-9TJQKA]{2}[so]?)(\+|-([2-9TJQKA]{2}[so]?))?$/i.exec(token)
  if (!m) throw new Error(`Não entendi "${token}" no range`)
  const from = normalize(m[1])
  const [r1, r2, kind] = [rankOf(from[0]), rankOf(from[1]), from[2] ?? '']
  if (r1 < r2) throw new Error(`Escreva a carta maior primeiro: "${token}"`)
  const kinds = r1 === r2 ? [''] : kind ? [kind] : ['s', 'o']
  let lo = r2
  let hi = r2
  if (m[2] === '+') hi = r1 === r2 ? 12 : r1 - 1
  else if (m[3]) {
    const to = normalize(m[3])
    const pair = r1 === r2
    if ((to[0] === to[1]) !== pair || (!pair && to[0] !== from[0]) || (to[2] ?? '') !== kind)
      throw new Error(`Intervalo inválido: "${token}"`)
    lo = Math.min(r2, rankOf(to[1]))
    hi = Math.max(r2, rankOf(to[1]))
  }
  const out: number[] = []
  for (let r = lo; r <= hi; r++)
    for (const k of kinds) out.push(classIndex((r1 === r2 ? RANKS[r] : RANKS[r1]) + RANKS[r] + k))
  return out
}

export function parseRange(text: string): Range {
  const range = new Float32Array(169)
  for (const part of text.split(/[\s,;]+/).filter(Boolean)) {
    const [token, w] = part.split(':')
    const weight = w === undefined ? 1 : Number(w)
    if (!(weight >= 0 && weight <= 1)) throw new Error(`Peso deve ficar entre 0 e 1: "${part}"`)
    for (const cls of expand(token)) range[cls] = weight
  }
  return range
}

export function formatRange(range: Range): string {
  const out: string[] = []
  for (let i = 0; i < 169; i++) {
    const w = Math.round(range[i] * 1000) / 1000
    if (w > 0) out.push(w === 1 ? className(i) : `${className(i)}:${w}`)
  }
  return out.join(',')
}
