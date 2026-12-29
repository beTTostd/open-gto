import { useEffect, useLayoutEffect, useState } from 'react'
import { Suit } from './ui/Cards.tsx'
import { Hands } from './ui/Hands.tsx'
import { Icm, type IcmSetup } from './ui/Icm.tsx'
import { Postflop } from './ui/Postflop.tsx'
import { type FlopSetup, Preflop } from './ui/Preflop.tsx'
import { Trainer } from './ui/Trainer.tsx'
import { Session } from './ui/session.ts'

const TABS = { pre: 'Pré-flop', post: 'Pós-flop', train: 'Treino', hands: 'Mãos', icm: 'ICM' }
type Tab = keyof typeof TABS

/** The control reached by keyboard, if any. Noted on focus because any key press makes a clicked button `:focus-visible` too. */
let tabbedTo: EventTarget | null = null
const noteFocus = (e: FocusEvent) => { tabbedTo = (e.target as Element).matches(':focus-visible') ? e.target : null }

/** Space presses the fold button on screen, unless keyboard focus is on a control that wants the key itself. */
function foldOnSpace(e: KeyboardEvent) {
  if (e.code !== 'Space' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
  const focused = document.activeElement as HTMLElement | null
  if (focused === tabbedTo) return
  const fold = [...document.querySelectorAll<HTMLElement>('[aria-keyshortcuts="Space"]:enabled')].find((b) => b.offsetParent)
  if (!fold) return
  e.preventDefault()
  focused?.blur() // Otherwise releasing the key would also press the last button clicked.
  if (!e.repeat) fold.click()
}

export function App() {
  const [tab, setTab] = useState<Tab>('pre')
  const [setup, setSetup] = useState<FlopSetup | null>(null)
  const [setups, setSetups] = useState(0)
  const [session, setSession] = useState<Session | null>(null)
  const [icm, setIcm] = useState<{ setup: IcmSetup | null; id: number }>({ setup: null, id: 0 })
  useEffect(() => {
    addEventListener('focusin', noteFocus)
    addEventListener('keydown', foldOnSpace)
    return () => {
      removeEventListener('focusin', noteFocus)
      removeEventListener('keydown', foldOnSpace)
    }
  }, [])
  useLayoutEffect(() => { scrollTo(0, 0) }, [tab])
  const replace = (next: Session | null) => {
    session?.close()
    setSession(next)
  }
  return (
    <>
      <header className="top">
        <strong><Suit suit={3} /><span>Open GTO</span></strong>
        <nav>
          {(Object.keys(TABS) as Tab[]).map((t) => (
            <button key={t} type="button" aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}>{TABS[t]}</button>
          ))}
        </nav>
      </header>
      {/* Kept mounted so switching tabs does not lose the line being studied. */}
      <div hidden={tab !== 'pre'}>
        <Preflop onFlop={(s) => { replace(null); setSetup(s); setSetups(setups + 1); setTab('post') }} />
      </div>
      <div hidden={tab !== 'post'}>
        <Postflop key={setups} setup={setup} session={session} onSession={replace} />
      </div>
      {tab === 'train' && <Trainer session={session} onPostflop={() => setTab('post')} />}
      <div hidden={tab !== 'hands'}>
        <Hands
          onFlop={({ spec, names }) => {
            const s = new Session(spec, names, 0.01)
            replace(s)
            void s.run()
            setTab('post')
          }}
          onIcm={(setup) => { setIcm({ setup, id: icm.id + 1 }); setTab('icm') }}
        />
      </div>
      <div hidden={tab !== 'icm'}><Icm key={icm.id} setup={icm.setup} /></div>
    </>
  )
}
