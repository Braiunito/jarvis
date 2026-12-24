import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.jsx';
import { registerServiceWorker } from './api/push.js';
import { applyTheme, readTheme } from './ui/theme.js';
import './styles/index.css';

applyTheme(readTheme());

/*
 * Una pestaña abierta desde antes de un despliegue pide trozos que ya no existen. Recargar una vez
 * trae los nuevos; si aun así falla, se deja ver el error en vez de recargar sin fin.
 */
window.addEventListener('vite:preloadError', (event) => {
  const key = 'jarvis.reloaded';
  if (sessionStorage.getItem(key) === import.meta.url) return;
  sessionStorage.setItem(key, import.meta.url);
  event.preventDefault();
  window.location.reload();
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Después de pintar: el worker sólo hace falta para las notificaciones y no debe retrasar nada.
registerServiceWorker();
