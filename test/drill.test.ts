import assert from 'node:assert/strict'
import { test } from 'node:test'
import { draw, grade } from '../src/ui/drill.ts'

test('sorteio respeita os pesos e nunca devolve peso zero', () => {
  assert.equal(draw([0, 0, 0]), -1)
  assert.equal(draw([0, 1, 0], 0), 1)
  assert.equal(draw([0, 1, 0], 0.999999), 1)
  assert.equal(draw([1, 3], 0.2), 0)
  assert.equal(draw([1, 3], 0.3), 1)
})

test('nota: ação da estratégia vale, ação fora dela custa EV', () => {
  assert.equal(grade([0.6, 0.4], [1, 1.02], 0).good, true)
  assert.equal(grade([0.9, 0.1], [2, 1.5], 1).text, 'Jogada rara, mas faz parte da estratégia')
  const bad = grade([1, 0], [0, -1.5], 1)
  assert.deepEqual([bad.good, bad.lost], [false, 1.5])
})
