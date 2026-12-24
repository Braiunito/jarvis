/**
 * La cabecera de una pantalla: de dónde vengo, dónde estoy y lo que se puede hacer aquí.
 *
 * Una por pantalla y no una común con huecos: así cada una gasta sólo lo que necesita. En el
 * teléfono lleva además lo que en ancho vive en el carril —buscar y el escudo—, que si no
 * quedarían a tres toques.
 */
import type { JSX, ReactNode } from 'react';
import { useEffect } from 'react';
import { goBack } from '../router.js';
import { openCommandPalette } from './command-palette.jsx';
import { ACTION_ICON, Glyph } from './icons.jsx';
import { PHONE, useMedia } from './media.js';
import { HealthShield } from './health-shield.jsx';

export function TopBar({ title, heading, subtitle, back, actions, documentTitle, tools = true, children }: {
  title: string;
  /** El título, si es algo más que texto: por ejemplo, uno que se puede cambiar. */
  heading?: ReactNode;
  subtitle?: ReactNode;
  back?: { to: string; label: string };
  actions?: ReactNode;
  documentTitle?: string;
  /** Buscar y salud, en el teléfono. Un chat prescinde de ellos para dejar sitio al título. */
  tools?: boolean;
  /** Una segunda fila que también se queda arriba: filtros, un buscador. */
  children?: ReactNode;
}): JSX.Element {
  const phone = useMedia(PHONE);
  useEffect(() => { document.title = `${documentTitle ?? title} | Jarvis`; }, [documentTitle, title]);
  return (
    <header className="topbar">
      <div className="topbar-row">
        {back ? (
          <a className="icon-btn back" href={back.to} aria-label={back.label} title={back.label}
            onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); goBack(back.to); }}>
            <Glyph icon={ACTION_ICON.back} size={20} />
          </a>
        ) : null}
        <div className="topbar-title">
          {heading ?? <h1 className="truncate">{title}</h1>}
          {subtitle ? <p className="topbar-sub">{subtitle}</p> : null}
        </div>
        <div className="topbar-actions">
          {actions}
          {phone && tools ? <>
            <button type="button" className="icon-btn" aria-label="Buscar y saltar a cualquier sitio" onClick={openCommandPalette}>
              <Glyph icon={ACTION_ICON.search} size={20} />
            </button>
            <HealthShield />
          </> : null}
        </div>
      </div>
      {children}
    </header>
  );
}
