import { lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/figtree'
import App from './App'
import './styles.css'

// Schlanke Routing-Variante fürs zweite Fenster: dasselbe Renderer-Bundle,
// Rolle per Query-Parameter (?role=host) statt eigenem Vite-Einstiegspunkt.
// HostDeck wird lazy geladen: Das TV-Display (der Normalfall) bezahlt die
// ~1.200 Zeilen DJ-Deck samt Slidern/Pads sonst bei jedem Start mit.
const HostDeck = lazy(() =>
  import('./components/HostDeck').then((mod) => ({ default: mod.HostDeck }))
)

const role =
  new URLSearchParams(window.location.search).get('role') ??
  (window.location.hash.includes('role=host') ? 'host' : null)

createRoot(document.getElementById('root') as HTMLElement).render(
  role === 'host' ? (
    <Suspense fallback={null}>
      <HostDeck />
    </Suspense>
  ) : (
    <App />
  )
)
