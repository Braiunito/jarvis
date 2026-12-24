/**
 * Las herramientas de Jarvis que el agente tiene que usar sí o sí en el mensaje que se va a mandar.
 *
 * Las tiene siempre y las usa cuando le parece; esto es para cuando no se da cuenta. Al mandar se apaga.
 * WhatsApp es la excepción: sin elegir aquí los chats no puede leer ninguno (ADR-0011), y por eso su fila
 * abre otra hoja en vez de marcarse.
 */
import type { JSX, ReactNode, RefObject } from 'react';
import type { AskedTools } from '@jarvis/contracts';
import { ChipChoices } from '../choices.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, PROVIDER_ICON, STEP_ICON, type LucideIcon } from '../icons.jsx';
import { providerName } from '../activity.js';
import { Sheet } from '../sheet.jsx';
import { grantNames, type Grant } from './whatsapp-grant.jsx';

export interface ToolPick { media: boolean; grant: Grant | null; use: AskedTools }
type Who = NonNullable<AskedTools['agents']>;

const LIST = new Intl.ListFormat('es', { type: 'conjunction' });
/** Lo marcado, en una línea. `null` si no hay nada. */
export function pickedTools({ media, grant, use }: ToolPick): string | null {
  const names = [
    media ? 'vídeos y audios' : null,
    grant ? `WhatsApp (${grantNames(grant)})` : null,
    use.agents ? (use.agents === 'any' ? 'otros agentes' : `otro agente (${providerName(use.agents)})`) : null,
    use.room ? 'la Sala' : null,
    use.alert ? 'el aviso al teléfono' : null,
  ].filter((name): name is string => name !== null);
  return names.length ? LIST.format(names) : null;
}

const Text = ({ icon, name, help }: { icon: LucideIcon; name: string; help: string }): JSX.Element => <>
  <Glyph icon={icon} size={18} />
  <span className="option-text"><strong>{name}</strong><small>{help}</small></span>
  <span className="option-box" aria-hidden="true"><Glyph icon={ACTION_ICON.approve} size={14} /></span>
</>;

function Tool({ checked, disabled = false, onChange, children, ...text }: {
  icon: LucideIcon; name: string; help: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void; children?: ReactNode;
}): JSX.Element {
  return (
    <>
      <label className="option" aria-disabled={disabled || undefined}>
        <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
        <Text {...text} />
      </label>
      {checked ? children : null}
    </>
  );
}

export function ToolsSheet({ open, onClose, anchor, value, onMedia, onUse, onWhatsapp }: {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  value: ToolPick;
  onMedia: (media: boolean) => void;
  onUse: (use: AskedTools) => void;
  /** Elegir los chats. Falta si no hay ninguna cuenta que ofrecer. */
  onWhatsapp?: (() => void) | undefined;
}): JSX.Element {
  const { media, grant, use } = value;
  const set = (key: keyof AskedTools, on: AskedTools[keyof AskedTools]): void => {
    const { [key]: _, ...rest } = use;
    onUse(on ? { ...rest, [key]: on } : rest);
  };
  return (
    <Sheet open={open} onClose={onClose} title="Herramientas" anchor={anchor} className="tools-sheet"
      description="El agente las usa por su cuenta cuando le hacen falta. Marca las que tenga que usar sí o sí en este mensaje."
      footer={<button type="button" className="btn primary" onClick={onClose}>Listo</button>}>
      <fieldset className="options">
        <legend className="visually-hidden">Herramientas para este mensaje</legend>
        <Tool icon={ACTION_ICON.media} name="Vídeos y audios" help="GPT-6.3 Astra los ve y los escucha. Se marca sola al adjuntar uno." checked={media} onChange={onMedia} />
        {onWhatsapp ? (
          <button type="button" className={`option${grant ? ' on' : ''}`} aria-haspopup="dialog" aria-pressed={grant !== null} disabled={Boolean(use.agents)} onClick={onWhatsapp}>
            <Text icon={NAV_ICON.whatsapp} name="WhatsApp" help={use.agents ? 'No a la vez que otros agentes: lo que se lee ahí no se le pasa a nadie más.' : grant ? `Leerá ${grantNames(grant)}.` : 'Lee los chats que elijas. Sin elegirlos aquí no puede leer ninguno.'} />
          </button>
        ) : null}
        <Tool icon={STEP_ICON.agent} name="Otros agentes" checked={Boolean(use.agents)} disabled={grant !== null} onChange={(on) => set('agents', on ? 'any' : undefined)}
          help={grant ? 'No a la vez que WhatsApp: lo que se lee ahí no se le pasa a nadie más.' : 'Les encarga partes del trabajo y junta lo que averigüen.'}>
          <div className="option-more">
            <ChipChoices<Who> legend="A quién" value={use.agents ?? 'any'} onChange={(who) => set('agents', who)}
              options={[{ value: 'any', label: 'El que mejor venga' }, ...(['claude', 'codex', 'opencode'] as const).map((one) => ({ value: one, label: providerName(one) ?? one, icon: PROVIDER_ICON[one]! }))]} />
          </div>
        </Tool>
        <Tool icon={NAV_ICON.room} name="Sala de máquinas" help="Lee lo que hay hablado y escribe si le toca a alguien de allí." checked={use.room === true} onChange={(on) => set('room', on)} />
        <Tool icon={NAV_ICON.alerts} name="Aviso al teléfono" help="Te avisa en cuanto tenga el resultado." checked={use.alert === true} onChange={(on) => set('alert', on)} />
      </fieldset>
    </Sheet>
  );
}
