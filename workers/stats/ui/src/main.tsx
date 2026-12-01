import { FilmAdmin } from './views/FilmAdmin'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { FilmApp } from './views/FilmApp'
import { filmDashboard } from './components/Shell'
import { App } from './app/App'

if (filmDashboard) document.title = 'Everyfilm stats'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/^\/everyfilm\/admin\/?$/.test(location.pathname) ? <FilmAdmin /> : filmDashboard ? <FilmApp /> : <App />}
  </StrictMode>,
)
