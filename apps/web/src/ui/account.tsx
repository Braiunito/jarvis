/** La cuenta: con quién se entró, el tema y salir. Lo que se toca una vez al mes, en un solo sitio. */
import { useContext, useRef, useState, type JSX } from 'react';
import { MeContext } from './health-shield.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, type LucideIcon } from './icons.jsx';
import { PHONE, useMedia } from './media.js';
import { navigate } from '../router.js';
import { Sheet } from './sheet.jsx';
import { saveTheme, useTheme, type Theme } from './theme.js';

const THEMES: Array<{ value: Theme; label: string; icon: LucideIcon }> = [
  { value: 'auto', label: 'Como el sistema', icon: ACTION_ICON.themeAuto },
  { value: 'light', label: 'Claro', icon: ACTION_ICON.themeLight },
  { value: 'dark', label: 'Oscuro', icon: ACTION_ICON.themeDark },
];

export function AccountButton(): JSX.Element {
  const me = useContext(MeContext);
  const theme = useTheme();
  const phone = useMedia(PHONE);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const name = me?.user.displayName ?? 'Cuenta';
  return <>
    <button ref={button} type="button" className="avatar" aria-haspopup="dialog" aria-expanded={open}
      aria-label={`Cuenta de ${name}`} title={`Cuenta de ${name}`} onClick={() => setOpen(true)}>
      {name.slice(0, 1).toUpperCase()}
    </button>
    <Sheet open={open} onClose={() => setOpen(false)} title={name} anchor={button}>
      <fieldset className="options">
        <legend>Tema</legend>
        {THEMES.map((option) => (
          <label key={option.value} className="option">
            <input type="radio" name="tema" checked={theme === option.value} onChange={() => saveTheme(option.value)} />
            <Glyph icon={option.icon} size={18} />
            <span className="option-text"><strong>{option.label}</strong></span>
            <Glyph icon={ACTION_ICON.approve} size={18} className="tick" />
          </label>
        ))}
      </fieldset>
      {/* En ancho está en el carril; la barra del teléfono ya va llena. */}
      {phone ? <button type="button" className="option" onClick={() => { setOpen(false); navigate('/whatsapp'); }}>
        <Glyph icon={NAV_ICON.whatsapp} size={18} />
        <span className="option-text"><strong>WhatsApp</strong></span>
      </button> : null}
      <button type="button" className="option" onClick={() => { setOpen(false); window.dispatchEvent(new Event('jarvis:logout')); }}>
        <Glyph icon={ACTION_ICON.logout} size={18} />
        <span className="option-text"><strong>Salir</strong></span>
      </button>
    </Sheet>
  </>;
}
