import { useEffect, useState } from 'react'
import { LabPage } from './features/lab/LabPage'
import { LibraryPage } from './features/library/LibraryPage'
import { LivePage } from './features/live/LivePage'
import { StudioIcon } from './features/studio/StudioIcon'

type Mode = 'lab' | 'live' | 'library'

function modeFromHash(hash: string): Mode {
  if (hash === '#live') return 'live'
  if (hash === '#lab') return 'lab'
  return 'library'
}

function App() {
  const [mode, setMode] = useState<Mode>(() => modeFromHash(window.location.hash))

  useEffect(() => {
    const onNavigate = () => setMode(modeFromHash(window.location.hash))
    window.addEventListener('hashchange', onNavigate)
    return () => window.removeEventListener('hashchange', onNavigate)
  }, [])

  return (
    <div className={`app-shell app-shell--${mode}`}>
      <header className="app-header">
        <div className="app-header__inner">
          <a className="app-brand" href="#library">
            <span className="app-brand__mark">
              <StudioIcon name="wave" size={20} />
            </span>
            Vocal Analyzer
          </a>
          <nav className="app-modes" aria-label="Modos de análise">
            <a href="#library" aria-current={mode === 'library' ? 'page' : undefined}>
              Biblioteca
            </a>
            <a href="#live" aria-current={mode === 'live' ? 'page' : undefined}>
              Ao vivo
            </a>
            <a href="#lab" aria-current={mode === 'lab' ? 'page' : undefined}>
              Laboratório
            </a>
          </nav>
        </div>
      </header>
      {mode === 'live' ? <LivePage /> : mode === 'lab' ? <LabPage /> : <LibraryPage />}
    </div>
  )
}

export default App
