import type { ReactNode } from 'react'
import { type PreNode, SEATS, SEAT_COUNT } from '../engine/preflop.ts'
import { bb, count } from './format.ts'

export type Seat = { name: string; detail: string; bet?: string; state?: 'acting' | 'out'; dealer?: boolean }

/** The table seen from above. The first seat sits at the bottom and the rest follow clockwise. */
export function Table({ seats, label, children }: { seats: Seat[]; label: string; children: ReactNode }) {
  return (
    <div className="table" role="group" aria-label={label}>
      <div className="table-centre">{children}</div>
      {seats.map((s, i) => {
        const angle = (Math.PI * 2 * i) / seats.length + Math.PI / 2
        const at = (scale: number) => ({ left: `${50 + 50 * scale * Math.cos(angle)}%`, top: `${50 + 50 * scale * Math.sin(angle)}%` })
        return (
          <div key={s.name}>
            <div className={`seat ${s.state ?? ''}`} style={at(1)}><b>{s.name}</b><span>{s.detail}</span></div>
            {s.bet && <span className="chips" style={at(0.52)}>{s.bet}</span>}
            {s.dealer && <span className="dealer" style={at(0.52)}>D</span>}
          </div>
        )
      })}
    </div>
  )
}

/** The table at a preflop decision, turned so that `bottom` sits closest to the reader. */
export function PreflopTable({ node, depth, bottom }: { node: PreNode; depth: number; bottom: number }) {
  const seats = SEATS.map((_, i): Seat => {
    const s = (bottom + i) % SEAT_COUNT
    const live = node.live.includes(s)
    return {
      name: SEATS[s], detail: live ? bb(depth - node.put[s]) : 'fold', bet: node.put[s] ? bb(node.put[s]).replace(' bb', '') : undefined,
      state: s === node.seat ? 'acting' : live ? undefined : 'out', dealer: SEATS[s] === 'BTN' && !node.put[s],
    }
  })
  const turn = node.seat < 0 ? '' : ` Vez de ${SEATS[node.seat]}.`
  return (
    <Table seats={seats} label={`Mesa com ${count(node.live.length)} jogadores na mão e pote de ${bb(node.pot)}.${turn}`}>
      <span>Pote</span><b>{bb(node.pot)}</b>
    </Table>
  )
}
