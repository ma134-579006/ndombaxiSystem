/**
 * Barras de separadores que não cabem no ecrã (telemóvel): o separador tocado, ou aberto por um atalho, vem para dentro da vista.
 * Um só ouvinte para todas as páginas. `container: 'nearest'` desliza só a barra; onde ainda não existe, o `block: 'nearest'`
 * também não mexe na página, porque a barra já está à vista.
 */
export function initTabScroll(): void {
  const show = (b: Element | null | undefined) => b?.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' } as ScrollIntoViewOptions);
  document.addEventListener('click', (e) => { const t = e.target; if (t instanceof Element) show(t.closest('.vd-tabs > button, .fx-tabs > button, .sx-tabs > button')); });
}
