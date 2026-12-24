import { useRef, useState, type JSX } from 'react';
import { ACTION_ICON, Glyph } from './icons.jsx';

/** Una página que escribió el agente, viva dentro del chat y aislada de él: su marco no ve la consola. */

export function CanvasPreview({ html }: { html: string }): JSX.Element {
  const [open, setOpen] = useState(true);
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState(html);
  const [rendered, setRendered] = useState(html);
  const frame = useRef<HTMLIFrameElement>(null);

  function download(): void {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/html' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'canvas.html';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section className="canvas-preview" aria-label="Canvas HTML">
    <div className="canvas-toolbar">
      <button className="btn small ghost canvas-name" type="button" aria-expanded={open} onClick={() => setOpen(!open)}><Glyph icon={ACTION_ICON.chevron} size={15} />Página interactiva</button>
      {open ? <>
        <button className="icon-btn" type="button" aria-label={editing ? 'Ocultar el código' : 'Editar el código'} title={editing ? 'Ocultar el código' : 'Editar el código'} aria-pressed={editing} onClick={() => setEditing(!editing)}><Glyph icon={ACTION_ICON.rename} size={17} /></button>
        <button className="icon-btn" type="button" aria-label="Descargar la página" title="Descargar la página" onClick={download}><Glyph icon={ACTION_ICON.download} size={17} /></button>
        <button className="icon-btn" type="button" aria-label="Ver a pantalla completa" title="Ver a pantalla completa" onClick={() => { void frame.current?.requestFullscreen?.().catch(() => undefined); }}><Glyph icon={ACTION_ICON.fullscreen} size={17} /></button>
      </> : null}
    </div>
    {open ? <>
      {editing ? <><textarea className="canvas-editor" aria-label="Código HTML del canvas" spellCheck={false} value={source} onChange={(event) => setSource(event.target.value)} />
        <button className="btn small" type="button" disabled={source === rendered} onClick={() => setRendered(source)}>Actualizar la vista</button></> : null}
      <iframe ref={frame} key={rendered} title="Vista previa del canvas" sandbox="allow-scripts" referrerPolicy="no-referrer" src="/canvas-frame.html" onLoad={(event) => event.currentTarget.contentWindow?.postMessage({ type: 'jarvis-canvas', html: rendered }, '*')} />
    </> : null}
  </section>;
}
