/**
 * DETETOR DE ATAQUES (só autodefesa: lê os pedidos que CHEGAM a este servidor, nunca contacta ninguém).
 *
 * Só olha para sinais que um cliente verdadeiro nunca produz: caminhos que não existem em nenhuma das
 * nossas apps (`/.env`, `/wp-login.php`), subir pastas, injeção de SQL ou de código no endereço,
 * ferramentas de varrimento. O CORPO dos pedidos não é julgado — uma descrição de produto pode ter
 * qualquer texto e o Prisma já separa dados de comandos.
 */
export type ThreatKind = 'SONDA' | 'PASTAS' | 'SQL' | 'SCRIPT' | 'COMANDO' | 'FERRAMENTA' | 'TOKEN_FALSO' | 'SENHAS' | 'VARRIMENTO' | 'INUNDACAO';
export interface Signal { kind: ThreatKind; points: number; detail: string }

export const THREAT_LABEL: Record<ThreatKind, string> = {
  SONDA: 'procura de ficheiros sensíveis', PASTAS: 'tentativa de ler pastas do servidor', SQL: 'injeção de SQL', SCRIPT: 'injeção de código na página (XSS)',
  COMANDO: 'execução de comandos', FERRAMENTA: 'ferramenta de ataque', TOKEN_FALSO: 'sessões falsificadas', SENHAS: 'adivinhação de palavras-passe', VARRIMENTO: 'varrimento de endereços', INUNDACAO: 'excesso de pedidos',
};
/** Pontos a partir dos quais o endereço é travado. */
export const LIMIT = 100;

const MAX = 4096;
/** Descodifica até 2 vezes (`%252e` → `%2e` → `.`) sem rebentar com percentagens soltas. */
export function plain(raw: string): string {
  let s = raw.slice(0, MAX);
  for (let i = 0; i < 2 && /%[0-9a-f]{2}/i.test(s); i++) s = s.replace(/(?:%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))); } });
  return s.toLowerCase();
}

// Ficheiros e painéis de OUTROS sistemas (WordPress, PHP, Java…): nada disto existe aqui.
const PROBE = /(?:^|\/)(?:\.(?:env|git|svn|hg|aws|ssh|kube|docker|ds_store|htaccess|htpasswd|npmrc|vscode|idea|bash_history)(?:[/.\-_]|$)|wp-(?:login|admin|content|includes|config|json)|xmlrpc|wordpress|phpmyadmin|pma(?:\/|$)|adminer|cgi-bin|vendor\/phpunit|actuator|server-status|server-info|solr\/|jenkins|manager\/html|boaform|hnap1|_ignition|telescope\/|phpinfo|owa\/|autodiscover|webdav|druid\/|geoserver|struts|jmx-console|id_rsa|docker-compose|etc\/(?:passwd|shadow))|\.(?:php\d?|aspx?|jspx?|cgi|cfm|bak|old|swp|sql\.gz|dump)(?:\/|$)/;
const CLIMB = /(?:^|[/\\=])\.\.[/\\]|\0|\/etc\/(?:passwd|shadow|hosts)|\/proc\/self|win\.ini|boot\.ini|file:\/\//;
const SQL = /\bunion(?:\s|\/\*[^*]{0,40}\*\/|\+){1,6}(?:all(?:\s|\+){1,6})?select\b|['"]\s{0,6}(?:or|and)\s{1,6}['"(]?\s{0,4}[\w']{1,24}['"]?\s{0,4}(?:=|like\b|is\b)|;\s{0,6}(?:drop|delete|insert|update|alter|truncate|create)\s{1,6}(?:table|from|into|user|database)\b|\b(?:pg_sleep|sleep|benchmark|dbms_pipe|xp_cmdshell|load_file|extractvalue|updatexml)\s{0,4}\(|waitfor\s{1,4}delay|information_schema|pg_catalog|sqlite_master|into\s{1,4}outfile|['")]\s{0,4}--\s{0,4}$/;
const SCRIPT = /<\s{0,4}(?:script|iframe|object|embed|svg|math|base)\b|<[a-z][^>]{0,200}\son[a-z]{3,20}\s{0,4}=|javascript:\s{0,4}[^\s]|vbscript:|data:text\/html/;
const COMMAND = /\$\{\s{0,4}(?:jndi|env|sys|java|lower|upper)\s{0,4}:|(?:[;|`]|&&)\s{0,4}(?:(?:cat|ls|nc|bash|sh|ping)\s{1,4}[-/.]|(?:whoami|uname)\b|id\s{0,4}(?:$|[;|&])|(?:wget|curl|powershell)\s{1,4}[-/\w])|\$\((?:cat|id|whoami|curl|wget|uname)\b|\/bin\/(?:ba|z|da)?sh\b|cmd\.exe|powershell(?:\.exe)?\s{1,4}-|<\?php|\{\{\s{0,4}\d{1,6}\s{0,4}[*+]\s{0,4}\d{1,6}\s{0,4}\}\}|__proto__|constructor\[prototype\]/;
const TOOL = /\b(?:sqlmap|nikto|nmap|masscan|zgrab|acunetix|nessus|openvas|wpscan|dirbuster|dirsearch|gobuster|feroxbuster|ffuf|wfuzz|nuclei|jaeles|arachni|havij|w3af|burpsuite|commix|xsstrike|whatweb|skipfish|httpx - open-source)\b|\(hydra\)/i;

export interface Incoming { method: string; url: string; headers?: Record<string, string | string[] | undefined> }
const one = (v: string | string[] | undefined) => String(Array.isArray(v) ? v[0] : v ?? '');

/** Ataque evidente no próprio pedido? Devolve o sinal mais grave (ou null: pedido normal). */
export function inspect(req: Incoming): Signal | null {
  const ua = one(req.headers?.['user-agent']).slice(0, 400), ref = one(req.headers?.referer).slice(0, 400);
  const tool = TOOL.exec(ua); if (tool) return { kind: 'FERRAMENTA', points: LIMIT, detail: tool[0].toLowerCase() };
  const cut = req.url.indexOf('?'), path = plain(cut < 0 ? req.url : req.url.slice(0, cut)), query = cut < 0 ? '' : plain(req.url.slice(cut + 1).replace(/\+/g, ' '));
  const all = `${path}?${query}`;
  if (COMMAND.test(all) || COMMAND.test(ua.toLowerCase()) || /\$\{\s{0,4}jndi/i.test(ref)) return { kind: 'COMANDO', points: 70, detail: 'comando no pedido' };
  if (CLIMB.test(all)) return { kind: 'PASTAS', points: 60, detail: 'caminho fora do sistema' };
  if (SQL.test(query) || SQL.test(path)) return { kind: 'SQL', points: 60, detail: 'SQL no endereço' };
  if (SCRIPT.test(all)) return { kind: 'SCRIPT', points: 50, detail: 'código no endereço' };
  const p = PROBE.exec(path); if (p) return { kind: 'SONDA', points: 35, detail: p[0].replace(/^\//, '').slice(0, 40) };
  return null;
}

/** Sessão (JWT) feita à mão: sem assinatura (`alg: none`). Um navegador nunca envia isto. */
export function forgedToken(authorization: string | undefined): boolean {
  const t = /^bearer\s+([\w-]+)\.([\w-]+)\.([\w-]*)$/i.exec(authorization ?? ''); if (!t) return false;
  try { const h = JSON.parse(Buffer.from(t[1], 'base64url').toString('utf8')) as { alg?: unknown }; return String(h.alg ?? '').toLowerCase() === 'none' || !t[3]; } catch { return false; }
}

/** Tentativa de injeção no NOME da conta (nunca se lê a palavra-passe: pode ter qualquer símbolo). */
export function loginInjection(body: unknown): boolean {
  const b = body as Record<string, unknown> | null; if (!b || typeof b !== 'object') return false;
  return ['identifier', 'login', 'email', 'companyCode', 'userId'].some((k) => (typeof b[k] === 'string' ? SQL.test(plain(b[k] as string)) : b[k] !== null && typeof b[k] === 'object'));
}
export function loginAccount(body: unknown): string {
  const b = body as Record<string, unknown> | null; if (!b || typeof b !== 'object') return '';
  return ['companyCode', 'identifier', 'login', 'email', 'userId'].map((k) => (typeof b[k] === 'string' ? (b[k] as string).trim().toLowerCase().slice(0, 80) : '')).filter(Boolean).join('|');
}
/** Endereço sem identificadores: `/produtos/123` e `/produtos/456` contam como UM. */
export const shape = (path: string) => path.split('?')[0].slice(0, 160).replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id').replace(/\d{2,}/g, ':n').toLowerCase();

/** Janela deslizante com memória limitada: conta ocorrências e valores DIFERENTES por endereço. */
export class Window {
  private readonly m = new Map<string, { from: number; n: number; seen: Set<string> }>();
  constructor(private readonly ms: number, private readonly maxKeys = 5000, private readonly maxSeen = 200) {}
  add(key: string, value: string, now: number): { n: number; distinct: number } {
    let e = this.m.get(key); if (!e || now - e.from > this.ms) { this.m.delete(key); e = { from: now, n: 0, seen: new Set() }; this.m.set(key, e); }
    e.n++; if (value && e.seen.size < this.maxSeen) e.seen.add(value);
    if (this.m.size > this.maxKeys) { const oldest = this.m.keys().next().value; if (oldest !== undefined) this.m.delete(oldest); }
    return { n: e.n, distinct: e.seen.size };
  }
  peek(key: string, now: number) { const e = this.m.get(key); return e && now - e.from <= this.ms ? { n: e.n, distinct: e.seen.size } : { n: 0, distinct: 0 }; }
  clear(key: string) { this.m.delete(key); }
  get size() { return this.m.size; }
}

export interface Block { ip: string; level: number; from: number; until: number; reason: string; by: 'auto' | 'admin' }
const MIN = 60_000, HOUR = 60 * MIN;
/** Quanto dura cada travão: reincidir nas 24 h seguintes sobe de nível. */
export const DURATION = [15 * MIN, HOUR, 6 * HOUR, 24 * HOUR] as const;

/**
 * Contas por endereço IP. Em Angola muita gente partilha o mesmo IP (redes móveis), por isso:
 *  • NÍVEL 1 é «vigiado»: só passam pedidos normais, com ritmo reduzido; quem tem sessão continua a trabalhar;
 *  • do NÍVEL 2 em diante é «bloqueado»: sem sessão válida, nada passa. Quem já entrou continua a vender.
 * A pontuação cai para metade a cada 10 minutos.
 */
export class Ledger {
  private readonly score = new Map<string, { v: number; at: number }>();
  private readonly blocks = new Map<string, Block>();
  constructor(private readonly max = 20_000) {}

  hit(ip: string, s: Signal, now: number, maxLevel: number = DURATION.length): { score: number; block: Block | null } {
    const cur = this.score.get(ip); const v = (cur ? cur.v * 0.5 ** ((now - cur.at) / (10 * MIN)) : 0) + s.points;
    this.score.delete(ip); this.score.set(ip, { v, at: now }); if (this.score.size > this.max) { const k = this.score.keys().next().value; if (k !== undefined) this.score.delete(k); }
    if (v < LIMIT) return { score: v, block: null };
    const before = this.blocks.get(ip), active = !!before && before.until > now;
    // Já travado e a insistir: só sobe de nível depois de voltar a juntar os pontos todos (o contador recomeça).
    const level = Math.min(maxLevel, DURATION.length, before && now - before.until < 24 * HOUR ? before.level + 1 : 1);
    if (active && level <= before.level) { before.until = Math.max(before.until, now + DURATION[before.level - 1]); this.score.set(ip, { v: 0, at: now }); return { score: v, block: null }; }
    const block: Block = { ip, level, from: now, until: now + DURATION[level - 1], reason: s.kind, by: 'auto' };
    this.put(block); this.score.set(ip, { v: 0, at: now });
    return { score: v, block };
  }
  status(ip: string, now: number): Block | null { const b = this.blocks.get(ip); return b && b.until > now ? b : null; }
  put(b: Block) { this.blocks.delete(b.ip); this.blocks.set(b.ip, b); if (this.blocks.size > this.max) { const k = this.blocks.keys().next().value; if (k !== undefined) this.blocks.delete(k); } }
  /** Desbloqueio pelo administrador: começa do zero (não volta logo ao nível seguinte). */
  free(ip: string): boolean { this.score.delete(ip); return this.blocks.delete(ip); }
  active(now: number): Block[] { return [...this.blocks.values()].filter((b) => b.until > now); }
  /** Esquece o que já não conta. */
  sweep(now: number) { for (const [k, b] of this.blocks) if (now - b.until > 24 * HOUR) this.blocks.delete(k); for (const [k, s] of this.score) if (now - s.at > HOUR) this.score.delete(k); }
}
