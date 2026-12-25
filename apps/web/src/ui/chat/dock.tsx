/**
 * El muelle: lo que está pasando ahora y la caja donde se le contesta.
 *
 * Tres reglas que no cambian nunca:
 *   · el permiso se ve antes de mandar, con lo que puede hacer el agente y no con el nombre de una
 *     bandera; el destino está siempre en la cabecera;
 *   · lo escrito no se pierde por navegar, fallar ni recargar, y sólo se borra cuando el servidor
 *     confirma que el trabajo existe;
 *   · un doble toque no manda dos veces.
 */
import type { JSX } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AskedTools, Attachment, PermissionProfile, Provider, Run } from '@jarvis/contracts';
import { isMediaFile } from '@jarvis/contracts/media';
import { useRunStream } from '../../api/run-stream.js';
import { useCreateRun, useSaveDraft, useSendNow, useTarget } from '../../api/queries.js';
import { timeZone, useWhatsappOffer } from '../../api/whatsapp.js';
import { usePolish } from '../ai/polish.jsx';
import { announce } from '../announce.jsx';
import { ErrorNote } from '../bits.jsx';
import { Choices } from '../choices.jsx';
import { Composer } from '../composer.jsx';
import type { Engine } from '../engine.js';
import { attachForkContext, decodeForkDraft, encodeForkDraft } from '../fork-metadata.js';
import { ACTION_ICON, Glyph, PERMISSION_ICON, RUN_STATUS_ICON, STATUS_ICON } from '../icons.jsx';
import { effortLabel, engineLabel, isRunLive, modelLabel, PERMISSION } from '../labels.js';
import { EffortPicker, isUsableModel, ModelPicker } from '../model-picker.jsx';
import { readPermissionPreference, savePermissionPreference } from '../permission-preference.js';
import { canInject } from '../send-now.js';
import { Sheet } from '../sheet.jsx';
import { askAside, SideQuestion } from '../side-question.jsx';
import type { PromptAttachment } from '../turns.js';
import { AttachmentStrip, useAttachments } from './attachments.jsx';
import { NowBar } from './now-bar.jsx';
import { PhrasesSheet } from './phrases.jsx';
import { pickedTools, ToolsSheet } from './tools-sheet.jsx';
import { GrantSheet, isGrantOffered, type Grant } from './whatsapp-grant.jsx';

/** Espejo local del borrador: cubre los segundos entre teclear y que el servidor confirme. */
const mirrorKey = (workspaceId: string): string => `jarvis.draft.${workspaceId}`;
const readMirror = (workspaceId: string): string | null => { try { return window.localStorage.getItem(mirrorKey(workspaceId)); } catch { return null; } };
const writeMirror = (workspaceId: string, value: string | null): void => {
  try { if (value === null) window.localStorage.removeItem(mirrorKey(workspaceId)); else window.localStorage.setItem(mirrorKey(workspaceId), value); } catch { /* Queda el del servidor. */ }
};

/** Una huella del envío entero: dos mensajes distintos no pueden pasar por el mismo. */
function fingerprint(value: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}${value.length.toString(36)}`;
}

const TIMING_KEY = 'jarvis.send-timing';

export interface Sending { text: string; files: PromptAttachment[] }

export function Dock({ workspaceId, provider, host, runs, draft, attachments, engine, onSending }: {
  workspaceId: string;
  provider: Provider;
  host: string;
  runs: Run[];
  draft: { body: string; version: number };
  attachments: Attachment[];
  engine: Engine;
  /** Lo que se está mandando, para enseñarlo en el hilo antes de que el servidor conteste. */
  onSending: (sending: Sending | null) => void;
}): JSX.Element {
  const [profile, setProfile] = useState<PermissionProfile>(readPermissionPreference);
  // Lo normal es seguir con lo mismo que se pidió en el último trabajo de esta sesión.
  const [model, setModel] = useState(runs[0]?.model ?? '');
  const [effort, setEffort] = useState(runs[0]?.effort ?? '');
  const [sheet, setSheet] = useState<'permission' | 'engine' | 'phrases' | 'tools' | 'whatsapp' | null>(null);
  const [now, setNow] = useState(() => { try { return window.localStorage.getItem(TIMING_KEY) === 'now'; } catch { return false; } });
  const permissionButton = useRef<HTMLButtonElement>(null);
  const engineButton = useRef<HTMLButtonElement>(null);
  const toolsButton = useRef<HTMLButtonElement>(null);
  const target = useTarget(workspaceId, profile);
  const createRun = useCreateRun(workspaceId);
  const sendNow = useSendNow();
  const saveDraft = useSaveDraft(workspaceId);
  const tray = useAttachments(workspaceId, attachments);
  // Con un vídeo o un audio adjunto se enciende solo; lo que se toque manda hasta que el mensaje salga.
  const [media, setMedia] = useState<boolean | null>(null);
  const watch = media ?? tray.ready.some((file) => isMediaFile(file.displayName, file.mimeType));

  // Qué chats deja leer este mensaje. Al siguiente hay que volver a decirlo.
  const [grant, setGrant] = useState<Grant | null>(null);
  const offer = useWhatsappOffer();
  const offersWhatsapp = isGrantOffered(offer);
  // Y qué otras herramientas tiene que usar sí o sí.
  const [use, setUse] = useState<AskedTools>({});
  const tools = { media: watch, grant, use };
  const picked = pickedTools(tools);

  // ---- el borrador ----
  const [restored] = useState(() => {
    const mirrored = readMirror(workspaceId);
    const saved = mirrored && mirrored !== draft.body ? mirrored : draft.body;
    const fork = decodeForkDraft(saved);
    return { context: fork?.context ?? null, body: fork?.body ?? saved };
  });
  const [body, setBody] = useState(restored.body);
  const [context, setContext] = useState(restored.context);
  const version = useRef(draft.version);
  version.current = draft.version;
  const pending = useRef<{ timer: number; save: () => void } | null>(null);
  const flush = useCallback(() => {
    if (!pending.current) return;
    window.clearTimeout(pending.current.timer);
    pending.current.save();
    pending.current = null;
  }, []);
  // Salir de la conversación guarda ya lo que esperaba su turno: así aparece en el otro dispositivo.
  useEffect(() => flush, [flush]);
  const write = (value: string): void => {
    setBody(value);
    const saved = context ? encodeForkDraft(context, value) : value;
    writeMirror(workspaceId, saved);
    if (pending.current) window.clearTimeout(pending.current.timer);
    const store = (): void => saveDraft.mutate({ body: saved, expectedVersion: version.current });
    pending.current = { save: store, timer: window.setTimeout(() => { pending.current = null; store(); }, 600) };
  };

  const polish = usePolish(body, write);

  // ---- mandar ----
  const sent = useRef(0);
  const live = runs.find((run) => isRunLive(run.status) && run.status !== 'queued');
  // El siguiente en la cola se escucha desde ya: su flujo es quien avisa de que ha empezado.
  useRunStream(live ? null : runs.filter((run) => run.status === 'queued').at(-1)?.id ?? null);
  const queued = runs.filter((run) => run.status === 'queued' && !run.steeringIntoRunId).length;
  const injectable = live && canInject({ provider, permissionProfile: profile, executionHost: target.data?.target.executionHost ?? live.executionHost }, live);
  const modelOk = isUsableModel(model);

  async function send(text: string): Promise<void> {
    if (createRun.isPending || (!text.trim() && !tray.ready.length)) return;
    const aside = (provider === 'claude' || provider === 'codex') && /^\/btw(?:\s+([^]*\S))?\s*$/i.exec(text.trim());
    if (aside) { if (askAside(workspaceId, aside[1] ?? '')) write(''); return; }

    const prompt = context ? attachForkContext(text, context) : text;
    const attachmentIds = tray.ready.map((file) => file.id);
    const whatsapp = grant ? { account: grant.account.id, chats: grant.chats.map((chat) => chat.jid), timeZone: timeZone() } : null;
    const intoRun = injectable && now ? live : null;
    if (pending.current) { window.clearTimeout(pending.current.timer); pending.current = null; }
    onSending({ text, files: tray.ready.map((file) => ({ name: file.displayName, mime: file.mimeType, size: file.sizeBytes })) });
    setBody('');
    try {
      const { run } = await createRun.mutateAsync({
        prompt,
        permissionProfile: profile,
        idempotencyKey: `${workspaceId}:${version.current}:${sent.current}:${fingerprint(JSON.stringify([prompt, profile, model, effort, attachmentIds, ...(watch ? ['media'] : []), ...(whatsapp ? [whatsapp] : []), ...(Object.keys(use).length ? [use] : [])]))}`,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(attachmentIds.length ? { attachmentIds } : {}),
        ...(watch ? { media: true } : {}),
        ...(whatsapp ? { whatsapp } : {}),
        timeZone: timeZone(),
        ...(Object.keys(use).length ? { use } : {}),
      });
      // El borrador sólo se limpia cuando el servidor ya tiene el trabajo.
      sent.current += 1;
      setContext(null);
      setMedia(null);
      setGrant(null);
      setUse({});
      writeMirror(workspaceId, null);
      saveDraft.mutate({ body: '', expectedVersion: version.current });
      announce('Mensaje enviado');
      if (intoRun && run.status === 'queued') sendNow.mutate({ runId: run.id, mode: 'inject' });
    } catch {
      // No salió: lo escrito vuelve a la caja, delante de lo que se haya tecleado mientras tanto.
      setBody((current) => (current.trim() ? `${text}\n\n${current}` : text));
    } finally { onSending(null); }
  }

  const permission = PERMISSION[profile];
  const engineText = model || engine.model ? modelLabel((model || engine.model)!).split(',')[0] : 'Modelo';
  const level = effort || engine.effort;
  const elsewhere = target.data?.target && target.data.target.executionHost !== host ? target.data.target.executionHost : null;

  return (
    <section className="dock" aria-label="Escribir al agente">
      {live ? <NowBar run={live} queued={queued} /> : null}
      {live && injectable && body.trim() ? (
        <div className="timing" role="group" aria-label="Cuándo se entrega">
          {([['Cuando termine', false], ['Ahora, sin pararlo', true]] as const).map(([text, value]) => (
            <button key={text} type="button" aria-pressed={now === value} onClick={() => {
              setNow(value);
              try { window.localStorage.setItem(TIMING_KEY, value ? 'now' : 'queue'); } catch { /* Vale para esta visita. */ }
            }}>{text}</button>
          ))}
        </div>
      ) : null}
      {context ? <p className="dock-note"><Glyph icon={ACTION_ICON.fork} size={14} />Lleva el contexto de la conversación original</p> : null}
      {elsewhere ? <p className="dock-note"><Glyph icon={STATUS_ICON.host} size={14} />Se ejecuta desde {elsewhere}, trabajando sobre {host}</p> : null}
      {picked ? <p className="dock-note"><Glyph icon={ACTION_ICON.tools} size={14} /><span className="truncate" title={picked}>Tendrá que usar {picked}</span>
        <button type="button" className="linklike" onClick={() => { setMedia(false); setGrant(null); setUse({}); }}>Quitar</button></p> : null}
      {polish.note}
      <Composer value={body} onChange={write} onSubmit={() => void send(body)} onFiles={tray.add}
        placeholder={live ? 'Añade algo más…' : '¿Qué quieres que haga?'} label="Qué quieres que haga el agente"
        submitLabel="Enviar" submitting={createRun.isPending} disabled={tray.busy || !modelOk} allowEmpty={tray.ready.length > 0}
        before={<AttachmentStrip tray={tray} />}
        controls={<>
          <button type="button" className="icon-btn" aria-label="Atajos" title="Atajos" onClick={() => setSheet('phrases')}><Glyph icon={ACTION_ICON.phrases} size={18} /></button>
          <button ref={toolsButton} type="button" className="icon-btn tools-toggle" aria-label="Herramientas" title="Herramientas (MCP) que tiene que usar en este mensaje" aria-haspopup="dialog" aria-pressed={picked !== null} onClick={() => setSheet('tools')}><Glyph icon={ACTION_ICON.tools} size={18} /></button>
          <button ref={permissionButton} type="button" className={`picker ${permission.tone}`} aria-haspopup="dialog" title={permission.help} onClick={() => setSheet('permission')}>
            <Glyph icon={PERMISSION_ICON[profile]} size={15} /><span className="visually-hidden">Permiso: </span><span className="picker-permission">{permission.name}</span>
          </button>
          <button ref={engineButton} type="button" className="picker engine" aria-haspopup="dialog" title={engineLabel(model || engine.model, level, provider)} onClick={() => setSheet('engine')}>
            <span className="visually-hidden">Modelo: </span><span className="truncate">{engineText}</span>{level ? <span className="picker-extra">{effortLabel(level)}</span> : null}
          </button>
          <span className="grow" />
          {polish.offered || polish.busy ? <button type="button" className="icon-btn polish" aria-label={polish.busy ? 'Ordenando el mensaje…' : 'Ordenar el mensaje con IA'} title="Ordenar el mensaje con IA: más claro, sin perder nada" disabled={polish.busy} onClick={polish.run}>
            <Glyph icon={polish.busy ? RUN_STATUS_ICON.running : ACTION_ICON.aiWrite} size={18} className={polish.busy ? 'spin' : undefined} /></button> : null}
        </>} />
      <ErrorNote error={createRun.error ?? sendNow.error ?? (target.error && !live ? target.error : null)} />

      <Sheet open={sheet === 'permission'} onClose={() => setSheet(null)} title="Qué puede hacer" anchor={permissionButton}>
        <Choices legend="Qué puede hacer el agente" hideLegend value={profile}
          onChange={(value) => { setProfile(value); savePermissionPreference(value); }} onPick={() => setSheet(null)}
          options={(['safe', 'auto', 'yolo'] as const).map((value) => ({ value, label: PERMISSION[value].name, help: PERMISSION[value].help, icon: PERMISSION_ICON[value], tone: PERMISSION[value].tone }))} />
      </Sheet>
      <Sheet open={sheet === 'engine'} onClose={() => setSheet(null)} title="Con qué trabaja" anchor={engineButton}>
        <EffortPicker provider={provider} value={effort} onChange={setEffort} current={engine.effort} />
        <ModelPicker provider={provider} value={model} onChange={setModel} current={engine.model} />
      </Sheet>
      <ToolsSheet open={sheet === 'tools'} onClose={() => setSheet(null)} anchor={toolsButton} value={tools} onMedia={setMedia} onUse={setUse}
        onWhatsapp={offersWhatsapp ? () => setSheet('whatsapp') : undefined} />
      {offersWhatsapp ? <GrantSheet offer={offer} open={sheet === 'whatsapp'} onClose={() => setSheet(null)} value={grant} onChange={setGrant} profile={profile} host={elsewhere ?? host} /> : null}
      <PhrasesSheet open={sheet === 'phrases'} onClose={() => setSheet(null)} draft={body}
        onInsert={(phrase) => { write(body.trim() ? `${body.trimEnd()}\n${phrase}` : phrase); setSheet(null); }}
        onSend={(phrase) => { setSheet(null); void send(phrase); }}
        onAside={provider === 'claude' || provider === 'codex' ? () => { setSheet(null); askAside(workspaceId); } : undefined} />
      {provider === 'claude' || provider === 'codex' ? <SideQuestion workspaceId={workspaceId} model={model} /> : null}
    </section>
  );
}
