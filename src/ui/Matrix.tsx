import { type KeyboardEvent, useRef } from 'react'
import { className } from '../engine/cards.ts'

export type Cell = {
  /** 0..1, how much of this hand is still in the range; drawn as fill height. */
  weight: number
  /** Colour and share of each action, drawn left to right. */
  parts: { color: string; share: number }[]
  /** Small figure under the hand name. */
  note?: string
}

type Props = {
  cells: Cell[]
  label: string
  selected?: number | null
  onSelect?: (cls: number) => void
  /** Drag-painting for range editing; called once per hand touched. */
  onPaint?: (cls: number, first: boolean) => void
}

const fill = ({ weight, parts }: Cell) => {
  if (weight <= 0) return undefined
  const stops: string[] = []
  let at = 0
  for (const { color, share } of parts) {
    if (share <= 0) continue
    stops.push(`${color} ${(at * 100).toFixed(1)}% ${((at + share) * 100).toFixed(1)}%`)
    at += share
  }
  // Rare hands keep a visible sliver.
  return { backgroundImage: `linear-gradient(90deg, ${stops.join(', ')})`, backgroundSize: `100% ${Math.max(6, weight * 100)}%` }
}

export function Matrix({ cells, label, selected = null, onSelect, onPaint }: Props) {
  const grid = useRef<HTMLDivElement>(null)
  const last = useRef(-1)
  /** Where a finger came down. Painting waits until it is clear that the finger is not scrolling the page. */
  const pending = useRef<[number, number] | null>(null)

  const onKey = (e: KeyboardEvent, i: number) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -13, ArrowDown: 13 }[e.key]
    if (!step) return
    const to = i + step
    if (to < 0 || to > 168 || (Math.abs(step) === 1 && Math.floor(to / 13) !== Math.floor(i / 13))) return
    e.preventDefault()
    ;(grid.current!.children[to] as HTMLElement).focus()
    onSelect?.(to)
  }
  const paintAt = (x: number, y: number, first: boolean) => {
    const el = document.elementFromPoint(x, y)
    const i = el ? [...grid.current!.children].indexOf(el.closest('button') as Element) : -1
    if (i >= 0 && i !== last.current) onPaint!((last.current = i), first)
  }

  const settle = () => {
    if (pending.current) paintAt(...pending.current, true)
    pending.current = null
  }

  return (
    <div
      ref={grid} className={`matrix${onPaint ? ' matrix-paint' : ''}`} role="group" aria-label={label}
      onPointerDown={onPaint && ((e) => {
        last.current = -1
        if (e.pointerType === 'touch') pending.current = [e.clientX, e.clientY]
        else paintAt(e.clientX, e.clientY, true)
      })}
      onPointerMove={onPaint && ((e) => {
        if (pending.current) settle()
        else if (e.buttons & 1) paintAt(e.clientX, e.clientY, false)
      })}
      onPointerUp={onPaint && settle}
      onPointerCancel={onPaint && (() => { pending.current = null })}
    >
      {cells.map((cell, i) => (
        <button
          key={i} type="button" style={fill(cell)} className={cell.weight <= 0 ? 'out' : undefined}
          tabIndex={i === (selected ?? 0) ? 0 : -1} aria-pressed={selected === i}
          onKeyDown={(e) => {
            if (onPaint && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); onPaint(i, true) }
            onKey(e, i)
          }}
          onClick={onSelect && (() => onSelect(i))}
        >
          <span>{className(i)}</span>
          {cell.note !== undefined && <small>{cell.note}</small>}
        </button>
      ))}
    </div>
  )
}
