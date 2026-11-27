import { useState, type JSX } from 'react';

/** El origen opaco y la CSP impiden que el HTML acceda a Jarvis o cargue recursos remotos. */
const POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;

export function CanvasPreview({ html }: { html: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState(html);
  const [rendered, setRendered] = useState(html);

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
      <strong>Canvas interactivo</strong>
      <button className="btn small" type="button" onClick={() => setOpen(!open)}>{open ? 'Cerrar' : 'Abrir canvas'}</button>
      {open ? <>
        <button className="btn small" type="button" onClick={() => setEditing(!editing)}>{editing ? 'Ocultar código' : 'Editar código'}</button>
        <button className="btn small" type="button" onClick={download}>Descargar HTML</button>
      </> : null}
    </div>
    {open ? <>
      {editing ? <><textarea className="canvas-editor" aria-label="Código HTML del canvas" value={source} onChange={(event) => setSource(event.target.value)} /><button className="btn small" type="button" onClick={() => setRendered(source)}>Actualizar vista previa</button><span className="tiny muted"> Los cambios en el editor son temporales; descarga el HTML para guardarlos.</span></> : null}
      <iframe title="Vista previa del canvas" sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={POLICY + rendered} />
    </> : null}
  </section>;
}
