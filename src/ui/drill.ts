import { ev } from './format.ts'

/** Index drawn in proportion to `weights`, or -1 when they are all zero. */
export function draw(weights: ArrayLike<number>, random = Math.random()): number {
  let total = 0
  for (let i = 0; i < weights.length; i++) total += weights[i]
  let x = random * total
  for (let i = 0; i < weights.length; i++) if (weights[i] > 0 && (x -= weights[i]) <= 0) return i
  return -1
}

/** Mixed spots have several right answers, so anything the solution really uses counts as right. */
export function grade(freq: number[], evs: number[], choice: number) {
  const lost = Math.max(0, Math.max(...evs) - evs[choice])
  if (freq[choice] >= 0.25 || (freq[choice] >= 0.03 && lost < 0.05)) return { good: true, lost: 0, text: 'Certo' }
  if (freq[choice] >= 0.03) return { good: true, lost, text: 'Jogada rara, mas faz parte da estratégia' }
  return { good: false, lost, text: `Erro: custa ${ev(lost)} bb` }
}
