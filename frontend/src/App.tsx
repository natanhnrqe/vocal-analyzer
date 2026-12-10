import { useEffect, useState } from 'react'
import { LabPage } from './features/lab/LabPage'
import { LibraryPage } from './features/library/LibraryPage'
import { LivePage } from './features/live/LivePage'

type Mode = 'lab' | 'live' | 'library'

function modeFromHash(hash: string): Mode {
  if (hash === '#live') return 'live'
  if (hash === '#library') return 'library'
  return 'lab'
}

function App() {
  const [mode, setMode] = useState<Mode>(() => modeFromHash(window.location.hash))

  useEffect(() => {
    const onNavigate = () => setMode(modeFromHash(window.location.hash))
    window.addEventListener('hashchange', onNavigate)
    return () => window.removeEventListener('hashchange', onNavigate)
  }, [])

  return (
    <>
      <nav className="app-modes" aria-label="Modos de análise">
        <a href="#lab" aria-current={mode === 'lab' ? 'page' : undefined}>
          Laboratório de áudio
        </a>
        <a href="#live" aria-current={mode === 'live' ? 'page' : undefined}>
          Ao vivo
        </a>
        <a href="#library" aria-current={mode === 'library' ? 'page' : undefined}>
          Biblioteca
        </a>
      </nav>
      {mode === 'live' ? <LivePage /> : mode === 'library' ? <LibraryPage /> : <LabPage />}
    </>
  )
}

export default App
