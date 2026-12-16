import { useEffect, useId, useRef, useState, type JSX, type ReactNode } from 'react';
import { Info, X } from 'lucide-react';

/**
 * Un modal cuyo contenido sigue montado al cerrarse: los borradores, el formulario de rol y el
 * historial no se pierden por mirar otra cosa. `<dialog>` aporta el foco atrapado y Escape.
 */
export function Modal({ open, onClose, title, error, children, ...rest }: { open: boolean; onClose: () => void; title: string; error?: string; children: ReactNode; 'data-panel'?: string }): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.hasAttribute('open') === open) return;
    // Sin `showModal` (navegador antiguo o jsdom) el atributo basta para mostrarlo.
    if (open) { if (dialog.showModal) dialog.showModal(); else dialog.setAttribute('open', ''); }
    else if (dialog.close) dialog.close(); else dialog.removeAttribute('open');
  }, [open]);
  return <dialog ref={ref} className="machine-modal" aria-labelledby={titleId} onClose={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }} {...rest}>
    <div className="machine-modal-box">
      <header><h3 id={titleId}>{title}</h3><button type="button" className="btn small icon ghost" aria-label="Cerrar" onClick={onClose}><X size={15} aria-hidden="true" /></button></header>
      <div className="machine-modal-body">{open && error ? <p role="alert" className="notice danger">{error}</p> : null}{children}</div>
    </div>
  </dialog>;
}

/** La explicación larga, detrás de una (i). */
export function InfoButton({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn small icon ghost machine-info" aria-label={label} title={label} aria-haspopup="dialog" onClick={() => setOpen(true)}><Info size={15} aria-hidden="true" /></button>
    <Modal open={open} onClose={() => setOpen(false)} title={label}>{children}</Modal>
  </>;
}
