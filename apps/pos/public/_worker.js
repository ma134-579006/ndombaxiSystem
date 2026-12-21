/**
 * PONTE DA API no domínio do site (Cloudflare Pages, modo avançado).
 *
 * Porquê: os servidores da API (Railway e Render) usam certificados Let's Encrypt (cadeia ISRG).
 * Aparelhos ANTIGOS — Android 7 ou anterior, Chrome antigo, Windows 7 sem atualizações — não
 * confiam nessa cadeia: o site abria (o certificado do Cloudflare é aceite por todos), mas cada
 * pedido à API falhava e aparecia «Sem ligação ao servidor». Aqui, `/papi/*` no PRÓPRIO site é
 * reencaminhado pelo Cloudflare para a API (Render; se falhar, Railway). A app só usa a ponte
 * quando a ligação direta não funciona nesse aparelho (ver `src/cloudApi.ts`).
 *
 * Só corre para `/papi/*` (`_routes.json`): o resto do site continua estático, com `_headers` e
 * `_redirects` iguais. Mantenha este ficheiro IGUAL em apps/web, apps/pos e apps/store.
 */
const UPSTREAMS = [
  'https://ndombaxi-api-bwwr.onrender.com',
  'https://api-production-eb240263.up.railway.app',
];
const HOP_BY_HOP = ['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'te', 'trailer'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Ligações partilhadas do LPS Kwanza (/kwanza/s/<id>) e de UM produto (/kwanza/v/<empresa>/<produto>/<associado>):
    // a API devolve a página com a FOTO DO PRODUTO para as redes sociais (Open Graph) e reencaminha para o
    // produto; `x-lps-origin` diz-lhe o domínio. (Com «#/p/…» as redes só viam o logótipo.)
    const share = /^\/kwanza\/s\/[A-Za-z0-9_-]{6,16}(\/img)?$/.test(url.pathname)
      || /^\/kwanza\/v\/[^/]{1,160}\/[^/]{1,200}\/[A-Za-z0-9_-]{1,40}(\/img)?$/.test(url.pathname)
      || /^\/kwanza\/l\/[^/]{1,160}(\/img)?$/.test(url.pathname); // uma loja
    if (!share && url.pathname !== '/papi' && !url.pathname.startsWith('/papi/')) return env.ASSETS.fetch(request);
    const path = share ? url.pathname : url.pathname.slice('/papi'.length) || '/';
    const method = request.method.toUpperCase();
    // O corpo é lido uma vez para poder repetir no servidor de reserva.
    const body = method === 'GET' || method === 'HEAD' ? undefined : await request.arrayBuffer();
    const headers = new Headers(request.headers);
    for (const h of HOP_BY_HOP) headers.delete(h);
    // Só o IP que o Cloudflare viu (nunca um X-Forwarded-For enviado pelo próprio cliente).
    headers.delete('x-forwarded-for');
    const ip = request.headers.get('cf-connecting-ip');
    if (ip) headers.set('x-forwarded-for', ip);
    if (share) headers.set('x-lps-origin', url.origin);
    let last = null;
    for (let i = 0; i < UPSTREAMS.length; i++) {
      const isLast = i === UPSTREAMS.length - 1;
      try {
        // Leitura num servidor que não é o último: no máximo 10 s (ex.: a acordar) e segue para o seguinte.
        const signal = !isLast && (method === 'GET' || method === 'HEAD') && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(10000) : undefined;
        const res = await fetch(UPSTREAMS[i] + path + url.search, { method, headers, body, redirect: 'manual', signal });
        // Servidor em baixo/suspenso (página HTML da plataforma, não um 503 JSON da própria API): o pedido não
        // chegou à API, por isso pode seguir para o servidor seguinte — mesmo uma escrita.
        const ownJson = (res.headers.get('content-type') || '').includes('application/json');
        const isRead = method === 'GET' || method === 'HEAD';
        // Leitura: 502/503/504 da plataforma → seguinte. Escrita: só 503 em HTML (suspenso); um 502/504 pode vir depois de gravar.
        if (!isLast && !ownJson && (isRead ? (res.status === 502 || res.status === 503 || res.status === 504) : res.status === 503)) { last = res; continue; }
        const out = new Response(res.body, res);
        out.headers.set('x-lps-via', 'ponte');
        return out;
      } catch (e) {
        // Sem resposta: uma ESCRITA pode ter chegado — não se repete noutro servidor (nunca em duplicado).
        if (isLast || (method !== 'GET' && method !== 'HEAD')) break;
      }
    }
    if (last) return new Response(last.body, last);
    return new Response(JSON.stringify({ statusCode: 503, message: 'Servidor temporariamente indisponível. Tente novamente.' }), {
      status: 503,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  },
};
