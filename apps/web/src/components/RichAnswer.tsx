import React from 'react';

/**
 * Resposta da IA com design profissional (assistente do painel e bot de suporte): título com ícone,
 * CAMINHO em etiquetas ligadas por setas (Menu ➜ Submenu ➜ Botão), passos numerados, caixa de resultado
 * e de dica, listas e tabelas. React puro — nunca injeta HTML (o texto vem de uma IA).
 */
type Block =
  | { t: 'h'; text: string } | { t: 'path'; parts: string[] } | { t: 'step'; n: string; text: string }
  | { t: 'ok'; text: string } | { t: 'tip'; text: string } | { t: 'li'; text: string }
  | { t: 'table'; rows: string[][] } | { t: 'p'; text: string } | { t: 'gap' };

const KEYCAP: Record<string, string> = { '1️⃣': '1', '2️⃣': '2', '3️⃣': '3', '4️⃣': '4', '5️⃣': '5', '6️⃣': '6', '7️⃣': '7', '8️⃣': '8', '9️⃣': '9', '🔟': '10' };

export function parseAnswer(text: string): Block[] {
  const out: Block[] = [];
  const lines = text.replace(/\r/g, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const l = raw.trim();
    if (!l) { if (out.length && out[out.length - 1].t !== 'gap') out.push({ t: 'gap' }); continue; }
    if (l.startsWith('|')) {
      const rows: string[][] = [];
      for (; i < lines.length && lines[i].trim().startsWith('|'); i++) {
        const cells = lines[i].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
      }
      i--;
      if (rows.length) out.push({ t: 'table', rows });
      continue;
    }
    let m: RegExpMatchArray | null;
    if ((m = l.match(/^#{1,4}\s+(.+)$/))) { out.push({ t: 'h', text: m[1] }); continue; }
    if ((m = l.match(/^\*{0,2}(?:Caminho|Onde)\s*:\*{0,2}\s*(.+)$/i))) {
      const parts = m[1].split(/\s*(?:➜|→|->|›|»|>)\s*/).map((p) => p.replace(/\*\*/g, '').trim()).filter(Boolean);
      if (parts.length) { out.push({ t: 'path', parts }); continue; }
    }
    const cap = Object.keys(KEYCAP).find((k) => l.startsWith(k));
    if (cap) { out.push({ t: 'step', n: KEYCAP[cap], text: l.slice(cap.length).trim() }); continue; }
    if ((m = l.match(/^(\d{1,2})[.)]\s+(.+)$/))) { out.push({ t: 'step', n: m[1], text: m[2] }); continue; }
    if (l.startsWith('✅')) { out.push({ t: 'ok', text: l.slice(1).trim().replace(/^\*\*Resultado:\*\*\s*/i, '') }); continue; }
    if (l.startsWith('💡')) { out.push({ t: 'tip', text: l.slice(2).trim().replace(/^\*\*Dica:\*\*\s*/i, '') }); continue; }
    if ((m = l.match(/^[-•*]\s+(.+)$/))) { out.push({ t: 'li', text: m[1] }); continue; }
    out.push({ t: 'p', text: l });
  }
  while (out.length && out[out.length - 1].t === 'gap') out.pop();
  return out;
}

/** **negrito**, `código` e ligações do LPS Vendas (https://…lpsvendas.com.de, nova aba) dentro de uma linha; outras ficam texto. */
export function inline(text: string): React.ReactNode {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|https:\/\/[^\s<>()]+[^\s<>().,;:!?»"'])/g).map((p, i) => {
    if (p.startsWith('**') && p.endsWith('**') && p.length > 4) return <strong key={i}>{p.slice(2, -2)}</strong>;
    if (p.startsWith('`') && p.endsWith('`') && p.length > 2) return <code key={i}>{p.slice(1, -1)}</code>;
    if (p.startsWith('https://') && /^https:\/\/([a-z0-9-]+\.)*lpsvendas\.com\.de(\/|#|$)/i.test(p)) return <a key={i} className="ra-link" href={p} target="_blank" rel="noopener noreferrer">{p.replace(/^https:\/\//, '')}</a>;
    return <React.Fragment key={i}>{p}</React.Fragment>;
  });
}

export function RichAnswer({ text }: { text: string }) {
  const blocks = parseAnswer(text);
  const nodes: React.ReactNode[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.t === 'step') {
      const steps: Extract<Block, { t: 'step' }>[] = [];
      for (; i < blocks.length && blocks[i].t === 'step'; i++) steps.push(blocks[i] as Extract<Block, { t: 'step' }>);
      i--;
      nodes.push(<ol key={`s${i}`} className="ra-steps">{steps.map((s, k) => <li key={k}><span className="ra-n">{s.n}<span className="sr-only">.</span></span><span>{inline(s.text)}</span></li>)}</ol>);
    } else if (b.t === 'li') {
      const items: string[] = [];
      for (; i < blocks.length && blocks[i].t === 'li'; i++) items.push((blocks[i] as { text: string }).text);
      i--;
      nodes.push(<ul key={`l${i}`} className="ra-list">{items.map((x, k) => <li key={k}>{inline(x)}</li>)}</ul>);
    } else if (b.t === 'h') nodes.push(<h4 key={i} className="ra-h">{inline(b.text)}</h4>);
    else if (b.t === 'path') nodes.push(
      <div key={i} className="ra-path" role="group" aria-label={`Caminho: ${b.parts.join(', depois ')}`}>
        <span className="ra-path-l">Caminho</span>
        {b.parts.map((p, k) => <React.Fragment key={k}>{k ? <span className="ra-arrow" aria-hidden="true">➜</span> : null}<span className="ra-chip">{p}</span></React.Fragment>)}
      </div>,
    );
    else if (b.t === 'ok') nodes.push(<div key={i} className="ra-box ok"><span aria-hidden="true">✅</span><span><strong>Resultado: </strong>{inline(b.text)}</span></div>);
    else if (b.t === 'tip') nodes.push(<div key={i} className="ra-box tip"><span aria-hidden="true">💡</span><span><strong>Dica: </strong>{inline(b.text)}</span></div>);
    else if (b.t === 'table') nodes.push(
      <div key={i} className="ra-tablewrap"><table className="ra-table">
        <thead><tr>{b.rows[0].map((c, k) => <th key={k}>{inline(c)}</th>)}</tr></thead>
        <tbody>{b.rows.slice(1).map((r, k) => <tr key={k}>{r.map((c, j) => <td key={j}>{inline(c)}</td>)}</tr>)}</tbody>
      </table></div>,
    );
    else if (b.t === 'p') nodes.push(<p key={i} className="ra-p">{inline(b.text)}</p>);
  }
  return <div className="ra">{nodes}</div>;
}
