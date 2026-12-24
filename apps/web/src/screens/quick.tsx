/**
 * El modo efímero: preguntar algo de pasada sin abrir una sesión ni dejar nada escrito.
 *
 * Se ve como una conversación y no lo es: no tiene dirección propia, no sale en ninguna lista y se va al
 * borrarla o al recargar.
 */
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import type { AiEngineChoice } from '@jarvis/contracts';
import { useAi } from '../api/ai.js';
import { askQuick, clearQuick, rememberedEngine, rememberEngine, retryQuick, setQuickDraft, stopQuick, useQuick } from '../api/quick.js';
import { CopyButton, Empty } from '../ui/bits.jsx';
import { useChatFollow } from '../ui/chat-follow.js';
import { useChatKeyboard } from '../ui/chat-keyboard.js';
import { Mine } from '../ui/chat/turn.jsx';
import { Composer } from '../ui/composer.jsx';
import { ACTION_ICON, Glyph, NAV_ICON } from '../ui/icons.jsx';
import { AI_NAME } from '../ui/labels.js';
import { Markdown } from '../ui/markdown.jsx';
import { PHONE, useMedia } from '../ui/media.js';
import { TopBar } from '../ui/top-bar.jsx';

export function QuickScreen(): JSX.Element {
  useChatKeyboard();
  const phone = useMedia(PHONE);
  const chat = useQuick();
  const ai = useAi();
  const [chosen, setChosen] = useState(rememberedEngine);
  const { thread, away, scrollToLatest } = useChatFollow('quick', true);
  const dock = useRef<HTMLDivElement>(null);
  const started = chat.messages.length > 0;
  // La que se eligió puede ya no estar instalada.
  const engine = ai.data && chosen !== 'auto' && !ai.data.engines.some((one) => one.id === chosen && one.available) ? 'auto' : chosen;

  const focus = (): void => dock.current?.querySelector('textarea')?.focus();
  // Se viene a escribir. En el teléfono no: el teclado taparía media pantalla sin pedirlo.
  useEffect(() => { if (!phone) focus(); }, [phone]);
  const ask = (): void => { askQuick(chat.draft, engine); scrollToLatest(); };
  const clear = (): void => { clearQuick(); focus(); };

  return <>
    <TopBar title="Efímero" subtitle="No se guarda en Jarvis" tools={false} {...(phone ? { back: { to: '/', label: 'Volver a Sesiones' } } : {})}
      actions={started ? <button type="button" className="btn small ghost" onClick={clear}><Glyph icon={ACTION_ICON.remove} />Borrar</button> : null} />
    <div className="chat">
      <div className="chat-thread" ref={thread}>
        {started ? (
          <div className="thread" role="log" aria-label="Conversación efímera">
            {chat.messages.map((message, index) => (message.role === 'user'
              ? <Mine key={index} parts={[{ kind: 'text', text: message.text }]} at={null}><CopyButton text={message.text} label="Copiar mensaje" /></Mine>
              : <div key={index} className="answer"><Markdown source={message.text} />
                <div className="answer-actions"><CopyButton text={message.text} />{message.engine ? <span className="answer-meta"><span>{AI_NAME[message.engine]}</span></span> : null}</div></div>))}
            {chat.asking ? <p className="ai-waiting"><Glyph icon={NAV_ICON.quick} size={17} />{chat.engine ? `${AI_NAME[chat.engine]} está pensando…` : 'Preguntando…'}</p> : null}
          </div>
        ) : (
          <Empty icon={NAV_ICON.quick} title="Pregunta lo que sea"
            hint="No abre una sesión ni sale en ninguna lista. Se borra al recargar o al cerrar la pestaña." />
        )}
        {chat.error ? <div className="notice danger quick-error" role="alert"><span>{chat.error}</span>
          <button type="button" className="btn small" onClick={() => retryQuick(engine)}>Reintentar</button></div> : null}
      </div>
    </div>
    <div className="chat-foot" ref={dock}>
      {away ? <button type="button" className="to-latest" aria-label="Bajar a lo último" title="Bajar a lo último" onClick={scrollToLatest}><Glyph icon={ACTION_ICON.latest} size={20} /></button> : null}
      <Composer value={chat.draft} onChange={setQuickDraft} onSubmit={ask} submitting={chat.asking} placeholder="Pregunta algo rápido" label="Pregunta efímera" submitLabel="Preguntar"
        controls={<>
          <label className="picker room-pick" title="Con qué IA"><span className="visually-hidden">Con qué IA</span>
            <select value={engine} onChange={(event) => { const next = event.target.value as AiEngineChoice; setChosen(next); rememberEngine(next); }}>
              <option value="auto">Automático</option>
              {(ai.data?.engines ?? []).map(({ id, available }) => <option key={id} value={id} disabled={!available}>{AI_NAME[id]}{id === 'opencode' ? ' (sin internet)' : ''}</option>)}
            </select></label>
          <span className="grow" />
          {chat.asking ? <button type="button" className="icon-btn" aria-label="Dejar de esperar" title="Dejar de esperar" onClick={stopQuick}><Glyph icon={ACTION_ICON.halt} size={16} /></button> : null}
        </>} />
    </div>
  </>;
}
