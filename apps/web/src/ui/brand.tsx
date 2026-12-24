import type { JSX } from 'react';

/** La marca: una J hecha de cintas de trabajo, con los colores que tienen en toda la consola. */
export function Brand({ size = 26 }: { size?: number }): JSX.Element {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="6 6 20 20" aria-hidden="true" focusable="false">
      <rect className="read" x="12" y="6.5" width="8" height="3" rx="1" /><rect className="edit" x="21" y="6.5" width="4.5" height="3" rx="1" />
      <rect className="read" x="19.5" y="10.5" width="6" height="3" rx="1" />
      <rect className="web" x="19.5" y="14.5" width="6" height="3" rx="1" />
      <rect className="agent" x="6.5" y="18.5" width="6" height="3" rx="1" /><rect className="run" x="19.5" y="18.5" width="6" height="3" rx="1" />
      <rect className="run" x="6.5" y="22.5" width="5" height="3" rx="1" /><rect className="web" x="12.5" y="22.5" width="8" height="3" rx="1" /><rect className="edit" x="21.5" y="22.5" width="4" height="3" rx="1" />
    </svg>
  );
}
