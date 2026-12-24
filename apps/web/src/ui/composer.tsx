/**
 * Escribir, en toda la casa: una caja, y lo que hace falta para mandar justo debajo del texto.
 *
 * La usan la conversación con un agente y la sala. El campo crece con lo escrito hasta un tope; se
 * puede pegar una captura, soltar ficheros encima o elegirlos con el clip. Lo que decide cada sitio
 * —permiso, modelo, a quién— entra por los huecos `controls` y `before`.
 */
import type { JSX, ReactNode } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ACTION_ICON, Glyph } from './icons.jsx';
import { isSubmitKey } from './submit-key.js';

export interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  placeholder: string;
  /** Lo que lee un lector de pantalla al llegar al campo. */
  label: string;
  submitLabel: string;
  submitting?: boolean;
  disabled?: boolean;
  /** Se puede mandar sin texto: hay un fichero listo. */
  allowEmpty?: boolean;
  /** Si se pasa, aparece el clip y se admite pegar y soltar. */
  onFiles?: (files: File[]) => void;
  /** Encima del campo, dentro de la caja: los ficheros preparados. */
  before?: ReactNode;
  /** En la fila de abajo, entre el clip y el botón de enviar. */
  controls?: ReactNode;
  className?: string;
}

/** Una captura pegada se llama siempre `image.png`: con la hora se distinguen dos. */
const named = (file: File): File => (/^image\.\w+$/.test(file.name)
  ? new File([file], `captura-${new Date().toTimeString().slice(0, 8).replaceAll(':', '')}.${file.name.split('.').pop()}`, { type: file.type })
  : file);

export function Composer({
  value, onChange, onSubmit, placeholder, label, submitLabel, submitting = false, disabled = false, allowEmpty = false,
  onFiles, before, controls, className = '',
}: ComposerProps): JSX.Element {
  const field = useRef<HTMLTextAreaElement | null>(null);
  const [dropping, setDropping] = useState(false);
  const blocked = disabled || submitting || (!value.trim() && !allowEmpty);

  // Donde el navegador ya sabe ajustar el campo a su texto, no se toca nada.
  useLayoutEffect(() => {
    const element = field.current;
    if (!element || globalThis.CSS?.supports?.('field-sizing', 'content')) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [value]);

  // Se puede soltar en cualquier parte de la pantalla: apuntar a la caja es pedir demasiado.
  const files = useRef(onFiles);
  files.current = onFiles;
  const accepts = Boolean(onFiles);
  useEffect(() => {
    if (!accepts) return undefined;
    const carries = (event: DragEvent): boolean => Boolean(event.dataTransfer?.types.includes('Files'));
    const over = (event: DragEvent): void => { if (carries(event)) { event.preventDefault(); setDropping(true); } };
    const leave = (event: DragEvent): void => { if (!event.relatedTarget) setDropping(false); };
    const drop = (event: DragEvent): void => {
      setDropping(false);
      if (!carries(event)) return;
      event.preventDefault();
      const dropped = [...(event.dataTransfer?.files ?? [])];
      if (dropped.length) files.current?.(dropped);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [accepts]);

  return (
    <div className={`composer ${dropping ? 'dropping' : ''} ${className}`}>
      {before}
      <textarea ref={field} className="composer-field" value={value} rows={1} placeholder={dropping ? 'Suelta aquí los ficheros' : placeholder} aria-label={label}
        enterKeyHint="enter"
        onChange={(event) => onChange(event.target.value)}
        onPaste={(event) => {
          const pasted = [...event.clipboardData.files];
          // Copiar celdas trae a la vez texto e imagen: entonces se quiere el texto.
          if (!onFiles || !pasted.length || event.clipboardData.getData('text/plain')) return;
          event.preventDefault();
          onFiles(pasted.map(named));
        }}
        onKeyDown={(event) => {
          if (!isSubmitKey(event)) return;
          event.preventDefault();
          if (!blocked) onSubmit();
        }} />
      <div className="composer-row">
        {onFiles ? (
          <label className="icon-btn composer-clip" title="Adjuntar ficheros">
            <Glyph icon={ACTION_ICON.attach} size={19} />
            <span className="visually-hidden">Adjuntar ficheros</span>
            <input type="file" multiple className="visually-hidden" onChange={(event) => {
              const chosen = [...(event.target.files ?? [])];
              event.target.value = '';
              if (chosen.length) onFiles(chosen);
            }} />
          </label>
        ) : null}
        {controls}
        <button type="button" className="composer-send" disabled={blocked} aria-label={submitLabel} title={submitLabel} onClick={() => onSubmit()}>
          <Glyph icon={submitting ? ACTION_ICON.timer : ACTION_ICON.submit} size={20} />
        </button>
      </div>
    </div>
  );
}
