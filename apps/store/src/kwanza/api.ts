import { request } from '../api/client';
import { disablePush } from '../pushClient';
import { PUBLIC_ORIGIN } from '../config';

/** LPS Kwanza — cliente da API do marketplace central (contas globais de associado). */
export interface Listing {
  companyCode: string; companyName: string; productCode: string; name: string; description: string | null; imageUrl: string | null;
  gallery: string[]; category: string | null; grossPrice: number; listPrice: number | null; inStock: boolean; stockQty?: number; commissionPct: number;
  affiliation: 'OPEN' | 'RESTRICTED'; allowMarkup: boolean; maxMarkupPct: number | null; materials: string[]; views: number; sold: number; associates?: number;
  /** Publicação de um associado (o que o cliente normal vê): preço do associado, imagens e vídeo. */
  postId?: string; postImages?: string[]; basePrice?: number; associate?: { code: string; name: string; photoUrl: string | null }; videoUrl?: string | null; caption?: string | null;
}
export interface Associate {
  id: string; name: string; phone: string; email: string | null; code: string; photoUrl: string | null; taxId: string | null;
  province: string | null; municipality: string | null; address: string | null; bio: string | null; createdAt: string; taxIdVerified?: boolean;
  /** Conta criada pela empresa com senha temporária: tem de a trocar antes de continuar. */
  mustChangePassword?: boolean;
}
export interface Affiliation {
  id: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; companyCode: string; companyName: string; productCode: string; name: string; imageUrl: string | null;
  grossPrice: number; commissionPct: number; negotiated: boolean; markupPct: number | null; affiliation: string; allowMarkup: boolean; maxMarkupPct: number | null;
  published: boolean; postImages: string[]; postVideo: string | null; postCaption: string | null; price: number;
  /** Imagens da empresa (do produto e as que juntou): ficam sempre na publicação, depois das do associado. */
  companyImages?: string[];
}
export interface CompanyBalance { companyId: string; companyCode: string; companyName: string; pending: number; available: number; withdrawn: number; requested: number; balance: number; banks?: string[] }
export interface TwoFaStatus { enabled: boolean; method: 'EMAIL' | 'WHATSAPP' | null; to: string | null; channels: { email: boolean; whatsapp: boolean } }
type Sent = { channel: string; to: string; emailTo?: string; waTo?: string };
export interface KOrder {
  token: string; companyCode: string; companyName: string; orderId: string; orderNumber: string; status: string; total: number; paymentMethod: string | null; paymentClaimed: boolean;
  deliveryMethod: string | null; address: string | null; invoiced: boolean; gpsAt: string | null; date: string; updatedAt: string;
  items: { productCode: string; name: string; quantity: number; total: number; imageUrl: string | null }[];
}
export interface Social {
  rating: number; count: number; stars: Record<number, number>; likes: number; dislikes: number; mine: number;
  reviews: { id: string; name: string; rating: number; comment: string | null; reply: string | null; verified: boolean; date: string }[];
  policy: { returnDays: number; text: string | null };
}
export interface Complaint { code: string; kind: string; body: string; status: string; reply: string | null; company: string; date: string; repliedAt: string | null }
export interface Dashboard {
  frozen?: Record<string, string>;
  code: string; pending: number; available: number; withdrawn: number; requested: number; balance: number; companies: CompanyBalance[];
  sales: { companyCode: string; companyName: string; orderNumber: string; product: string; quantity: number; amount: number; date: string; state: 'PENDING' | 'AVAILABLE' | 'CANCELLED'; orderStatus?: string; paymentClaimed?: boolean; updatedAt?: string }[];
  withdrawals: { id: string; companyCode: string; companyName: string; amount: number; method: string; details: string | null; status: string; note: string | null; proofUrl: string | null; date: string;
    dueAt?: string; postponedAt?: string | null; escalation?: string | null; extendedUntil?: string | null; complainedAt?: string | null; refundRef?: string | null; decidedAt?: string | null }[];
}
export interface PayoutAccount { id: string; method: string; bank: string | null; holder: string; details: string; createdAt: string }
export interface KNote { id: string; kind: string; title: string; body: string | null; link: string | null; read: boolean; createdAt: string }
export interface KChat { companyCode: string; companyName: string; last: string; at: string; unread: number; canSend?: boolean; platform?: boolean }
/** Código da conversa com o LPS Kwanza (Super Admin). */
export const KW_PLATFORM_CODE = 'lps-kwanza';
export interface KMsg { id: string; sender: 'ASSOCIATE' | 'COMPANY' | 'PLATFORM'; senderName: string; body: string; createdAt: string }
type Session = { token: string; associate: Associate };

const KEY = 'ndombaxi.kwanza.session';
export const session = {
  get(): Session | null { try { return JSON.parse(localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || 'null'); } catch { return null; } },
  /** `remember` ("Lembrar-me"): fica no aparelho; desmarcado, a sessão acaba ao fechar. */
  set(s: Session, remember = true) {
    try {
      if (remember) { localStorage.setItem(KEY, JSON.stringify(s)); sessionStorage.removeItem(KEY); }
      else { sessionStorage.setItem(KEY, JSON.stringify(s)); localStorage.removeItem(KEY); }
    } catch { /* */ }
    window.dispatchEvent(new Event('kwanza:session'));
  },
  /** Grava a sessão SEM avisar a app (a app só muda de ecrã no `set`): sobrevive a recarregar a página. */
  save(s: Session) { try { localStorage.setItem(KEY, JSON.stringify(s)); sessionStorage.removeItem(KEY); } catch { /* */ } },
  clear() { void disablePush(); try { localStorage.removeItem(KEY); sessionStorage.removeItem(KEY); } catch { /* */ } window.dispatchEvent(new Event('kwanza:session')); },
};

const e = encodeURIComponent;
export const kw = {
  market: (t?: string) => request<Listing[]>('GET', '/kwanza/market', undefined, t),
  visualStatus: () => request<{ available: boolean }>('GET', '/kwanza/market/visual'),
  /** Pesquisa por imagem: a IA diz que produto é (a fotografia não é guardada). */
  visual: (image: string, categories: string[]) => request<{ query: string; keywords: string[]; category: string | null }>('POST', '/kwanza/market/visual', { image, categories }),
  view: (c: string, p: string) => request<{ ok: true }>('POST', `/kwanza/market/${e(c)}/${e(p)}/view`),
  register: (b: { name: string; phone: string; email?: string; password: string; taxId?: string; province?: string; municipality?: string; interests?: string[]; document?: string; documentAi?: string; acceptTerms: boolean; termsVersion: string; googleCredential?: string }) => request<Session>('POST', '/kwanza/auth/register', b),
  nif: (nif: string) => request<NifCheck>('POST', '/kwanza/nif', { nif }),
  login: (b: { login: string; password: string; twoFaCode?: string; twoFaResend?: boolean }) => request<Session>('POST', '/kwanza/auth/login', b),
  /** Entrar com Google: sessão, ou (sem conta) o nome e o e-mail para o registo. */
  google: (b: { credential: string; twoFaCode?: string; twoFaResend?: boolean }) => request<Session | { needsRegister: true; email: string; name: string } | { needsLink: true; email: string }>('POST', '/kwanza/auth/google', b),
  /** Liga a conta Google (mesmo e-mail) à conta com sessão. */
  googleLink: (t: string, credential: string) => request<{ ok: true }>('POST', '/kwanza/me/google', { credential }, t),
  pushKey: () => request<{ key: string }>('GET', '/kwanza/push/key'),
  pushSubscribe: (t: string, sub: PushSubscriptionJSON) => request<{ ok: true }>('POST', '/kwanza/me/push', sub, t),
  recover: (login: string, via?: 'EMAIL' | 'WHATSAPP') => request<{ sent: true; viaEmail: boolean; via: 'EMAIL' | 'WHATSAPP' | null; to: string | null; twoFa: boolean; track?: string | null; sms?: boolean }>('POST', '/kwanza/auth/recover', { login, via }),
  /** Estado de entrega da mensagem por WhatsApp (enviada → entregue → lida, ou falhou). */
  deliveryStatus: (track: string) => request<{ status: string; error: string | null }>('GET', `/auth/forgot-password/status?t=${encodeURIComponent(track)}`),
  recoverConfirm: (b: { login: string; code: string; password: string; twoFaCode?: string; twoFaResend?: boolean }) => request<{ ok: true }>('POST', '/kwanza/auth/recover/confirm', b),
  me: (t: string) => request<Associate>('GET', '/kwanza/me', undefined, t),
  favorites: (t: string) => request<string[]>('GET', '/kwanza/me/favorites', undefined, t),
  saveFavorites: (t: string, codes: string[]) => request<string[]>('PUT', '/kwanza/me/favorites', { codes }, t),
  interests: (t: string) => request<string[]>('GET', '/kwanza/me/interests', undefined, t),
  saveInterests: (t: string, interests: string[]) => request<string[]>('PUT', '/kwanza/me/interests', { interests }, t),
  saveProfile: (t: string, b: Partial<Associate>) => request<Associate>('PUT', '/kwanza/me', b, t),
  deleteAccount: (t: string, password: string, confirm: string) => request<{ ok: true }>('POST', '/kwanza/me/delete', { password, confirm }, t),
  password: (t: string, current: string, next: string, twoFaCode?: string) => request<{ ok: true; token?: string }>('POST', '/kwanza/me/password', { current, next, twoFaCode }, t),
  twoFa: {
    status: (t: string) => request<TwoFaStatus>('GET', '/kwanza/me/two-factor', undefined, t),
    setup: (t: string, method: 'EMAIL' | 'WHATSAPP', target: string) => request<Sent>('POST', '/kwanza/me/two-factor/setup', { method, target }, t),
    confirm: (t: string, code: string) => request<TwoFaStatus>('POST', '/kwanza/me/two-factor/confirm', { code }, t),
    disableRequest: (t: string) => request<Sent>('POST', '/kwanza/me/two-factor/disable/request', undefined, t),
    disable: (t: string, code: string) => request<TwoFaStatus>('POST', '/kwanza/me/two-factor/disable', { code }, t),
    code: (t: string) => request<{ channel: string | null; to: string | null }>('POST', '/kwanza/me/two-factor/code', undefined, t),
  },
  complainWithdrawal: (t: string, id: string, text?: string) => request<{ ok: true }>('POST', `/kwanza/me/withdrawals/${e(id)}/complain`, { text }, t),
  dashboard: (t: string) => request<Dashboard>('GET', '/kwanza/me/dashboard', undefined, t),
  affiliations: (t: string) => request<Affiliation[]>('GET', '/kwanza/me/affiliations', undefined, t),
  affiliate: (t: string, companyCode: string, productCode: string, note?: string) => request<{ status: string }>('POST', '/kwanza/me/affiliations', { companyCode, productCode, note }, t),
  savePost: (t: string, b: { companyCode: string; productCode: string; price: number | null; images: string[]; videoUrl: string | null; caption: string | null; published: boolean }) =>
    request<{ ok: true; price: number; published: boolean }>('PUT', '/kwanza/me/posts', b, t),
  markup: (t: string, companyCode: string, productCode: string, markupPct: number | null) => request<{ markupPct: number | null }>('POST', '/kwanza/me/markup', { companyCode, productCode, markupPct }, t),
  accounts: (t: string) => request<PayoutAccount[]>('GET', '/kwanza/me/accounts', undefined, t),
  addAccount: (t: string, b: { method: string; bank?: string; holder: string; details: string }) => request<{ ok: true }>('POST', '/kwanza/me/accounts', b, t),
  removeAccount: (t: string, id: string) => request<{ ok: true }>('DELETE', `/kwanza/me/accounts/${e(id)}`, undefined, t),
  notes: (t: string) => request<{ unread: number; items: KNote[] }>('GET', '/kwanza/me/notifications', undefined, t),
  notesRead: (t: string, ids: string[], read = true) => request<{ ok: true }>('POST', `/kwanza/me/notifications/${read ? 'read' : 'unread'}`, { ids }, t),
  notesReadAll: (t: string) => request<{ ok: true }>('POST', '/kwanza/me/notifications/read-all', undefined, t),
  notesDelete: (t: string, ids: string[]) => request<{ ok: true }>('POST', '/kwanza/me/notifications/delete', { ids }, t),
  notesDeleteAll: (t: string) => request<{ ok: true }>('DELETE', '/kwanza/me/notifications', undefined, t),
  chats: (t: string) => request<KChat[]>('GET', '/kwanza/me/chats', undefined, t),
  talkable: (t: string) => request<string[]>('GET', '/kwanza/me/talkable', undefined, t),
  chat: (t: string, c: string) => request<KMsg[]>('GET', `/kwanza/me/chats/${e(c)}`, undefined, t),
  send: (t: string, c: string, body: string) => request<KMsg[]>('POST', `/kwanza/me/chats/${e(c)}`, { body }, t),
  listing: (c: string, p: string, a?: string) => request<Listing>('GET', `/kwanza/listing/${e(c)}/${e(p)}${a ? `?a=${e(a)}` : ''}`),
  checkout: (b: { companyCode: string; associateCode?: string; lines: { productCode: string; quantity: number }[]; name: string; phone: string; address?: string; province?: string; municipality?: string; deliveryMethod: 'DELIVERY' | 'PICKUP'; paymentMethod?: string; notes?: string; geoLat: number; geoLng: number; geoAccuracy?: number; geoSource?: 'GPS' | 'NETWORK' | 'MANUAL'; geoRefLat?: number; geoRefLng?: number; geoRefAccuracy?: number; geoConsent: true; device?: string }) =>
    request<{ token: string; orderId: string; orderNumber: string; grossTotal: number; companyCode: string; companyName: string }>('POST', '/kwanza/checkout', b),
  orders: (tokens: string[]) => request<KOrder[]>('POST', '/kwanza/orders/list', { tokens }),
  findOrder: (phone: string, orderNumber: string) => request<KOrder>('POST', '/kwanza/orders/find', { phone, orderNumber }),
  orderLocation: (token: string, b: { lat: number; lng: number; accuracy?: number; source?: 'GPS' | 'NETWORK' | 'MANUAL' }) => request<{ ok: true }>('POST', `/kwanza/orders/${e(token)}/location`, b),
  social: (c: string, p: string, device: string) => request<Social>('GET', `/kwanza/social/${e(c)}/${e(p)}?device=${e(device)}`),
  react: (c: string, p: string, device: string, value: number) => request<Social>('POST', `/kwanza/social/${e(c)}/${e(p)}/react`, { device, value }),
  review: (c: string, p: string, b: { name?: string; phone?: string; rating: number; comment?: string }, token?: string) => request<{ ok: true }>('POST', `/kwanza/social/${e(c)}/${e(p)}/review`, b, token),
  complain: (b: { companyCode: string; productCode?: string; associateCode?: string; orderNumber?: string; name: string; phone: string; kind: string; body: string }) => request<{ ok: true; code: string }>('POST', '/kwanza/complaints', b),
  complaint: (code: string) => request<Complaint>('GET', `/kwanza/complaints/${e(code.trim())}`),
  withdraw: (t: string, companyCode: string, amount: number, accountId: string, twoFaCode?: string, twoFaResend?: boolean) => request<{ ok: true }>('POST', '/kwanza/me/withdrawals', { companyCode, amount, accountId, twoFaCode, twoFaResend }, t),
  affiliateMany: (t: string, items: { companyCode: string; productCode: string }[]) =>
    request<{ companyCode: string; productCode: string; status?: string; error?: string }[]>('POST', '/kwanza/me/affiliations/bulk', { items }, t),
  /** Publica/despublica muitos de uma vez (uma operação por 500). */
  publishMany: (t: string, items: { companyCode: string; productCode: string }[], published: boolean) =>
    request<{ ok: number; skipped: number }>('POST', '/kwanza/me/affiliations/publish', { items, published }, t),
  /** Margem (%) do associado em muitos produtos de uma vez (respeita o limite de cada empresa). */
  markupMany: (t: string, items: { companyCode: string; productCode: string }[], markupPct: number) =>
    request<{ ok: number; capped: number; blocked: number; skipped: number }>('POST', '/kwanza/me/affiliations/markup', { items, markupPct }, t),
  unaffiliate: (t: string, companyCode: string, productCode: string) => request<{ ok: true }>('DELETE', `/kwanza/me/affiliations/${e(companyCode)}/${e(productCode)}`, undefined, t),
  /** Partilha de um, vários ou todos os produtos: ligação curta com a imagem dos produtos nas redes. */
  createShare: (t: string, items: { companyCode: string; productCode: string }[], image?: string) =>
    request<{ id: string; path: string; count: number }>('POST', '/kwanza/me/shares', { items, image }, t),
  share: (id: string) => request<{ id: string; associateCode: string; associateName: string | null; items: { companyCode: string; productCode: string }[] }>('GET', `/kwanza/shares/${e(id)}`),
};


/** Ligação do associado: abre o produto NO LPS KWANZA (a compra faz-se lá) com o código dele. */
/** Ligação curta de uma partilha (pré-visualização com a imagem dos produtos nas redes sociais). */
export const shortShareLink = (path: string) => `${PUBLIC_ORIGIN}${path}`;

/** Ligação do associado para UM produto. Passa pela página com a FOTO DO PRODUTO para as redes
 *  (WhatsApp, Facebook…) — com «#/p/…» os robôs ignoravam o que vem depois do # e mostravam o logótipo —
 *  e segue logo para o produto no LPS Kwanza com o código do associado. */
export const shareLink = (companyCode: string, productCode: string, ref: string) =>
  `${PUBLIC_ORIGIN}/kwanza/v/${e(companyCode)}/${e(productCode)}/${e(ref || '-')}`;
/** Ligação de uma loja: nas redes mostra o logótipo (ou um produto) dessa EMPRESA. */
export const shopLink = (companyCode: string) => `${PUBLIC_ORIGIN}/kwanza/l/${e(companyCode)}`;
/** Ligação direta (dentro da app, sem passar pela página das redes). */
export const directLink = (companyCode: string, productCode: string, ref: string) =>
  `${PUBLIC_ORIGIN}/kwanza#/p/${e(companyCode)}/${e(productCode)}/${ref}`;

/** Anúncio de uma empresa no marketplace (gerido no painel da empresa). */
/** Preço ao cliente: o da empresa + comissão do associado + margem própria (a mesma regra do servidor, kwanza-price.ts). */
export const withPct = (base: number, pct: number) => Math.round((base * (1 + pct / 100) + Number.EPSILON) * 100) / 100;

export interface KBanner {
  id: string; companyCode: string; companyName: string; title: string; subtitle: string | null; buttonLabel: string | null;
  link: { kind: 'product' | 'search' | 'url'; value: string } | null; image: string | null;
}
export const banners = () => request<KBanner[]>('GET', '/kwanza/banners');

/** Publicidade do próprio LPS Kwanza (Super Admin). */
export interface PlatformAd { id: string; slot: 'HERO' | 'MAIN' | 'MID' | 'VIDEO'; title: string; subtitle: string; buttonLabel: string; link: string; tone: string; image: string | null; video?: string | null }
export const platformAds = () => request<PlatformAd[]>('GET', '/kwanza/ads');

export type NifCheck = { found: true; nif: string; name: string; email: string | null; active: boolean } | { found: false; reason: 'INVALID' | 'NOT_FOUND' | 'UNAVAILABLE'; message: string };
export const KW_PROVINCES = ['Bengo', 'Benguela', 'Bié', 'Cabinda', 'Cuando', 'Cuanza Norte', 'Cuanza Sul', 'Cubango', 'Cunene', 'Huambo', 'Huíla', 'Icolo e Bengo', 'Luanda', 'Lunda Norte', 'Lunda Sul', 'Malanje', 'Moxico', 'Moxico Leste', 'Namibe', 'Uíge', 'Zaire'];
