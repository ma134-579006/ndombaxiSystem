import type { AgentCard, AgentLink } from '../api/types';

/** Cartões (produtos, lojas) e botões que o assistente junta à resposta. «acao:» abre algo do próprio site. */
export function AgentExtras({ cards, links }: { cards?: AgentCard[]; links?: AgentLink[] }) {
  if (!cards?.length && !links?.length) return null;
  const seguro = (u: string) => /^https:\/\//.test(u);
  return (
    <div className="hd-extra">
      {cards?.length ? <div className="hd-cards">{cards.filter((c) => seguro(c.url)).map((c) => (
        <a key={c.url} className="hd-card" href={c.url} target="_blank" rel="noopener noreferrer">
          {c.image && seguro(c.image) ? <img src={c.image} alt="" loading="lazy" /> : <span className="hd-card-i" aria-hidden="true">{c.title.slice(0, 1).toUpperCase()}</span>}
          <span className="hd-card-t">{c.title}</span>
          {c.subtitle ? <span className="hd-card-s">{c.subtitle}</span> : null}
          {c.price ? <span className="hd-card-p">{c.price}{c.oldPrice ? <s>{c.oldPrice}</s> : null}</span> : null}
          {c.badge ? <em className="hd-card-b">{c.badge}</em> : null}
        </a>))}</div> : null}
      {links?.length ? <div className="hd-links">{links.map((l) => l.url.startsWith('acao:')
        ? <button key={l.url} type="button" onClick={() => window.dispatchEvent(new CustomEvent('lps:abrir', { detail: l.url.slice(5) }))}>{l.label}</button>
        : seguro(l.url) ? <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a> : null)}</div> : null}
    </div>
  );
}
