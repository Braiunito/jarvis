/** El nombre que trae el fichero lo puso quien lo mandó: sin rutas ni saltos, y entero en UTF-8. */
export function disposition(name: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069/\\]/g, ' ').trim().slice(0, 150) || 'fichero';
  const plain = clean.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/["%]/g, '') || 'fichero';
  return `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(clean).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`;
}
