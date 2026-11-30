import { useEffect, useState } from 'react'
import { LabPage } from './features/lab/LabPage'
import { LivePage } from './features/live/LivePage'

function App() {
  const [live, setLive] = useState(() => window.location.hash === '#live')
  useEffect(() => {
    const onNavigate = () => setLive(window.location.hash === '#live')
    window.addEventListener('hashchange', onNavigate)
    return () => window.removeEventListener('hashchange', onNavigate)
  }, [])

  return (
    <>
      <nav className="app-modes" aria-label="Modos de análise">
        <a href="#lab" aria-current={!live ? 'page' : undefined}>
          Laboratório de áudio
        </a>
        <a href="#live" aria-current={live ? 'page' : undefined}>
          Ao vivo
        </a>
      </nav>
      {live ? <LivePage /> : <LabPage />}
    </>
  )
}

export default App
