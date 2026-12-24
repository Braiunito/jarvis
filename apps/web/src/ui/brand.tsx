import type { JSX } from 'react';

/** La marca: una J de tres trozos de cinta. El mismo dibujo que `public/favicon.svg`, con los colores de cada tema. */
export function Brand({ size = 26 }: { size?: number }): JSX.Element {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="4 4 24 24" aria-hidden="true" focusable="false">
      <path className="edit" d="M21 5H25V9H21Z" />
      <path className="web" d="M25 13V18A9 9 0 0 1 16.74 26.97L17.29 22.83A5 5 0 0 0 21 18V13Z" />
      <path className="agent" d="M12.81 26.42A9 9 0 0 1 7 18V17H11V18A5 5 0 0 0 13.43 22.29Z" />
    </svg>
  );
}
