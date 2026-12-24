/**
 * Empezar una sesión desde cero.
 *
 * Lo primero es lo que se quiere que haga; el resto llega puesto con lo último que se usó y casi
 * nunca hay que tocarlo: máquina, carpeta —con las de siempre a un toque—, agente y permiso.
 *
 * No se ofrece lo imposible: si una máquina no tiene ese agente, no se puede elegir. Pero «no lo he
 * comprobado» no es «no lo tiene»: mientras el sondeo no conteste, no se deshabilita nada.
 */
import type { JSX } from 'react';
import { useEffect, useMemo, useState } from 'react';
import type { PermissionProfile, Provider } from '@jarvis/contracts';
import { useHosts, useSessions, useStartSession } from '../api/queries.js';
import { terminalHref } from '../api/links.js';
import { navigate } from '../router.js';
import { ErrorNote } from './bits.jsx';
import { ChipChoices, Choices } from './choices.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, PERMISSION_ICON, PROVIDER_ICON, STATUS_ICON } from './icons.jsx';
import { effortLabel, modelLabel, PERMISSION } from './labels.js';
import { EffortPicker, isUsableModel, ModelPicker } from './model-picker.jsx';
import { COARSE, matches } from './media.js';
import { readPermissionPreference, savePermissionPreference } from './permission-preference.js';
import { Sheet } from './sheet.jsx';
import { isSubmitKey } from './submit-key.js';

const PROVIDERS: Provider[] = ['claude', 'codex', 'opencode'];
const EVENT = 'jarvis:new-session';
const LAST_KEY = 'jarvis.new-session';

export interface NewSessionPrefill {
  host?: string;
  provider?: Provider;
  cwd?: string | null;
  /** Un trabajo que se encarga, o una consola donde teclear. */
  mode?: 'task' | 'terminal';
}

/**
 * Abrirlo desde cualquier parte, sin pasar el estado por media aplicación.
 *
 * Admite valores de partida porque casi nunca se empieza en el vacío: se llega desde una carpeta o
 * desde una sesión que no se puede continuar, y volver a teclearlas es repetir lo que ya se sabe.
 */
export const openNewSession = (prefill?: NewSessionPrefill): void => {
  window.dispatchEvent(new CustomEvent<NewSessionPrefill | undefined>(EVENT, { detail: prefill }));
};

/** Con qué se empezó la última vez, que es con lo que se va a empezar ésta. */
const readLast = (): { host: string; provider: Provider } => {
  try {
    const saved = JSON.parse(window.localStorage.getItem(LAST_KEY) ?? '{}') as { host?: unknown; provider?: unknown };
    return {
      host: typeof saved.host === 'string' ? saved.host : '',
      provider: PROVIDERS.find((candidate) => candidate === saved.provider) ?? 'claude',
    };
  } catch { return { host: '', provider: 'claude' }; }
};

export function NewSessionDialog(): JSX.Element {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'task' | 'terminal'>('task');
  const [picked, setHost] = useState('');
  const [provider, setProvider] = useState<Provider>('claude');
  const [cwd, setCwd] = useState('');
  const [profile, setProfile] = useState<PermissionProfile>('safe');
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const start = useStartSession();

  useEffect(() => {
    const onOpen = (event: Event): void => {
      const prefill = (event as CustomEvent<NewSessionPrefill | undefined>).detail;
      const last = readLast();
      setHost(prefill?.host ?? last.host);
      setProvider(prefill?.provider ?? last.provider);
      setCwd(prefill?.cwd ?? '');
      setProfile(readPermissionPreference());
      setMode(prefill?.mode ?? 'task');
      setModel('');
      setEffort('');
      setOpen(true);
    };
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, []);

  // Lo escrito no se tira al cerrar: un toque fuera sin querer no puede costar un párrafo.
  const close = (): void => { setOpen(false); start.reset(); };

  /*
   * Dos consultas, porque responden a dos preguntas. Qué máquinas hay sale de lo que ya se sabe y
   * contesta al momento. Qué tiene cada una exige sondear —un SSH por máquina— y no contesta hasta
   * que lo hace la última. Mientras tanto se puede elegir igual.
   */
  const known = useHosts();
  const probe = useHosts({ probe: true, enabled: open });
  const hosts = probe.data ? probe : known;
  const fleet = useMemo(() => hosts.data?.hosts ?? [], [hosts.data]);
  const probed = hosts.data?.probed === true;
  // Se calcula y no se guarda: corregirlo después, con un efecto, dejaba la hoja sin máquina —y sin
  // poder empezar— cuando la lista llegaba justo al abrirla.
  const host = fleet.length && !fleet.some((candidate) => candidate.host === picked) ? hosts.data?.bastionHost ?? fleet[0]?.host ?? '' : picked;

  /** Lo que sabemos de una máquina, cuando lo sabemos. `null` significa «sin comprobar». */
  const capabilitiesOf = (name: string): { providers: Provider[]; tmux: boolean } | null => {
    const found = fleet.find((candidate) => candidate.host === name);
    if (!found || !probed || found.stale === true) return null;
    return { providers: found.providers, tmux: found.tmux };
  };
  const hostAllows = (name: string, which: Provider): boolean => {
    const capabilities = capabilitiesOf(name);
    if (!capabilities) return true;
    if (mode === 'terminal' && !capabilities.tmux) return false;
    return capabilities.providers.includes(which);
  };


  /** Las carpetas de esa máquina donde ya se ha trabajado, la más reciente primero. */
  const sessions = useSessions({});
  const folders = useMemo(() => [...new Set((sessions.data?.sessions ?? [])
    .filter((session) => session.ref.host === host && session.cwd && !session.empty)
    .sort((a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''))
    .map((session) => session.cwd!))], [sessions.data, host]);
  const suggestions = folders.filter((folder) => folder !== cwd && (!cwd || folder.toLowerCase().includes(cwd.toLowerCase()) || folders.includes(cwd))).slice(0, 8);

  const usable = fleet.filter((candidate) => hostAllows(candidate.host, provider));
  const impossible = Boolean(host) && !hostAllows(host, provider);
  const blocked = start.isPending || !host || impossible || !isUsableModel(model);
  const terminal = mode === 'terminal';

  async function submit(): Promise<void> {
    if (blocked) return;
    const created = await start.mutateAsync({
      host, provider, mode, cwd: cwd.trim() || null, permissionProfile: profile,
      ...(!terminal && prompt.trim() ? { prompt, ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : {}),
    }).catch(() => null);
    if (!created) return;
    try { window.localStorage.setItem(LAST_KEY, JSON.stringify({ host, provider })); } catch { /* La próxima vez empieza en el bastión. */ }
    if (!terminal) setPrompt('');
    close();
    navigate(created.mode === 'terminal' ? terminalHref({ host: created.terminal.host, open: created.terminal.name }) : `/w/${created.workspace.id}`);
  }

  return (
    <Sheet open={open} onClose={close} title={terminal ? 'Abrir una terminal' : 'Nueva sesión'} className="new-session"
      actions={<button type="button" className="btn small ghost" onClick={() => setMode(terminal ? 'task' : 'terminal')}>
        <Glyph icon={terminal ? NAV_ICON.sessions : NAV_ICON.terminal} />{terminal ? 'Mejor un trabajo' : 'Mejor una terminal'}
      </button>}
      footer={<button type="button" className="btn primary" disabled={blocked} onClick={() => void submit()}>
        <Glyph icon={terminal ? ACTION_ICON.connect : prompt.trim() ? ACTION_ICON.send : ACTION_ICON.open} />
        {start.isPending ? 'Empezando…' : terminal ? `Abrir en ${host || 'la máquina'}` : prompt.trim() ? 'Empezar y enviar' : 'Empezar sin mensaje'}
      </button>}>
      {terminal ? <p className="muted">Una consola del agente en la máquina, para mirar y teclear dentro. Sigue abierta aunque cierres Jarvis.</p> : (
        <textarea className="textarea new-prompt" {...(matches(COARSE) ? {} : { 'data-autofocus': '' })} value={prompt} placeholder="¿Qué quieres que haga?" aria-label="Qué quieres que haga"
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => { if (isSubmitKey(event)) { event.preventDefault(); void submit(); } }} />
      )}

      <ChipChoices legend="Máquina" value={host} onChange={setHost} options={fleet.map((candidate) => {
        const allowed = hostAllows(candidate.host, provider);
        return { value: candidate.host, label: candidate.host, disabled: !allowed && candidate.host !== host, ...(allowed ? {} : { help: `No tiene ${terminal && capabilitiesOf(candidate.host)?.tmux === false ? 'tmux' : provider}` }) };
      })} />
      {impossible ? (
        <p className="notice warn" role="status"><Glyph icon={ACTION_ICON.error} size={16} /><span>{host} no tiene {provider}{terminal ? ' o no tiene tmux' : ''}.
          {usable.length ? ` Sí está en ${usable.slice(0, 3).map((candidate) => candidate.host).join(', ')}.` : ' Ninguna máquina lo tiene instalado.'}</span></p>
      ) : null}

      <div className="field">
        <label className="field-label" htmlFor="ns-cwd">Carpeta</label>
        <input id="ns-cwd" className="input mono" value={cwd} placeholder="La de por defecto en esa máquina" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          onChange={(event) => setCwd(event.target.value)} />
        {suggestions.length ? (
          <div className="chips folder-chips" role="group" aria-label="Carpetas recientes">
            {suggestions.map((folder) => <button key={folder} type="button" className="chip-btn" title={folder} onClick={() => setCwd(folder)}><Glyph icon={STATUS_ICON.folder} size={14} />{folder.split('/').filter(Boolean).at(-1) ?? '/'}</button>)}
          </div>
        ) : null}
      </div>

      <ChipChoices legend="Agente" value={provider} onChange={(next) => { setProvider(next); setModel(''); setEffort(''); }}
        options={PROVIDERS.map((candidate) => ({ value: candidate, label: candidate, icon: PROVIDER_ICON[candidate] ?? NAV_ICON.terminal }))} />

      <details className="more-options" key={`permiso-${open}`}>
        <summary><span className="field-label">Permiso</span><span className={`picker ${PERMISSION[profile].tone}`}><Glyph icon={PERMISSION_ICON[profile]} size={15} />{PERMISSION[profile].name}</span></summary>
        <Choices legend="Qué puede hacer el agente" hideLegend value={profile} onChange={(value) => { setProfile(value); savePermissionPreference(value); }}
          options={(['safe', 'auto', 'yolo'] as const).map((value) => ({ value, label: PERMISSION[value].name, help: PERMISSION[value].help, icon: PERMISSION_ICON[value], tone: PERMISSION[value].tone }))} />
      </details>
      {terminal ? null : (
        <details className="more-options" key={`modelo-${open}`}>
          <summary><span className="field-label">Modelo</span><span className="picker">{model ? modelLabel(model) : 'El de la máquina'}{effort ? `, razona ${effortLabel(effort)}` : ''}</span></summary>
          <EffortPicker provider={provider} value={effort} onChange={setEffort} />
          <ModelPicker provider={provider} value={model} onChange={setModel} />
        </details>
      )}
      <ErrorNote error={start.error} />
    </Sheet>
  );
}
