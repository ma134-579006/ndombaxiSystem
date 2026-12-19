/**
 * Temas da montra. Por defeito usa o tema claro com a cor da marca de
 * cada loja; «Escuro» é o tema escuro (data-theme no <html>).
 * A escolha do visitante persiste no localStorage.
 */
export interface ThemeDef { id: string; label: string; swatch: string }

export const THEMES: ThemeDef[] = [
  { id: '', label: 'Padrão da loja', swatch: 'var(--accent)' },
  { id: 'neon', label: 'Escuro', swatch: '#0f1128' },
];

const LS_KEY = 'ndombaxi.store.theme';

export function getTheme(): string {
  try { return localStorage.getItem(LS_KEY) ?? ''; } catch { return ''; }
}
export function applyTheme(id: string): void {
  const el = document.documentElement;
  if (id) el.setAttribute('data-theme', id); else el.removeAttribute('data-theme');
}
export function setTheme(id: string): void {
  try { localStorage.setItem(LS_KEY, id); } catch { /* ignora */ }
  applyTheme(id);
}
export function initTheme(): void { applyTheme(getTheme()); }
