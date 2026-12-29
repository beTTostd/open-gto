import { RANKS, cardName } from '../engine/cards.ts'

/** Drawn rather than typed: phones may swap the suit characters for emoji. */
const SHAPE = [
  'M8 1a3.1 3.1 0 0 1 2.7 4.7 3.1 3.1 0 1 1-1.9 5.2c.1 1.6.6 3 1.7 4.1h-5c1.1-1.1 1.6-2.5 1.7-4.1a3.1 3.1 0 1 1-1.9-5.2A3.1 3.1 0 0 1 8 1z',
  'M8 .8 13.2 8 8 15.2 2.8 8z',
  'M8 14.8C4.4 11.7 1.2 9 1.2 5.6A3.6 3.6 0 0 1 8 3.9a3.6 3.6 0 0 1 6.8 1.7c0 3.4-3.2 6.1-6.8 9.2z',
  'M8 .8c2.3 3 6.4 4.8 6.4 8.2a3.2 3.2 0 0 1-5.6 2.1c.1 1.5.6 2.8 1.7 3.9h-5c1.1-1.1 1.6-2.4 1.7-3.9A3.2 3.2 0 0 1 1.6 9C1.6 5.6 5.7 3.8 8 .8z',
]
const NAME = ['paus', 'ouros', 'copas', 'espadas']
const label = (c: number) => `${RANKS[c >> 2]} de ${NAME[c & 3]}`

export const Suit = ({ suit }: { suit: number }) => (
  <svg className="suit" viewBox="0 0 16 16" aria-hidden="true"><path d={SHAPE[suit]} fill="currentColor" /></svg>
)

export function Card({ card, large }: { card: number; large?: boolean }) {
  return (
    <span className={`card suit-${card & 3}${large ? ' card-large' : ''}`} aria-label={label(card)} role="img">
      <b>{RANKS[card >> 2]}</b><Suit suit={card & 3} />
    </span>
  )
}

/** A full deck to pick from, one row per suit. */
export function Deck({ picked, dead = [], onPick }: { picked?: number[]; dead?: number[]; onPick: (card: number) => void }) {
  return (
    <div className="deck">
      {[3, 2, 1, 0].map((suit) => (
        <div key={suit} className="deck-row">
          {Array.from({ length: 13 }, (_, i) => (12 - i) * 4 + suit).map((c) => (
            <button
              key={c} type="button" className={`suit-${suit}`} aria-label={label(c)} data-card={cardName(c)}
              aria-pressed={picked?.includes(c)} disabled={dead.includes(c)} onClick={() => onPick(c)}
            >
              <b>{RANKS[c >> 2]}</b><Suit suit={suit} />
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}
