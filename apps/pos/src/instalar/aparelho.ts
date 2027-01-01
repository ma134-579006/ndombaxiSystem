/**
 * QUE APARELHO É ESTE: sistema, versão, navegador e, no iPhone, o modelo (pelo tamanho do ecrã, que é o que a Apple deixa ver).
 * O Mac não diz ao site que modelo é: lá conta a versão do Safari, que é o que muda os botões.
 */
export type Browser = 'safari' | 'chrome' | 'edge' | 'firefox' | 'inapp' | 'other';
export interface Env { os: 'ios' | 'mac' | 'outro'; ipad: boolean; browser: Browser; inApp: string | null; ios: number; safari: number; modelo: string | null }

const IN_APP: [RegExp, string][] = [
  [/Instagram/i, 'Instagram'], [/FBAN|FBAV|FB_IAB|FBIOS/i, 'Facebook'], [/musical_ly|Bytedance|TikTok/i, 'TikTok'], [/Snapchat/i, 'Snapchat'],
  [/LinkedInApp/i, 'LinkedIn'], [/Twitter/i, 'X'], [/Pinterest/i, 'Pinterest'], [/Line\//i, 'LINE'], [/\bGSA\//i, 'Google'],
];

/** Ecrãs do iPhone em pontos, ao alto. Vários modelos têm o mesmo ecrã (e os mesmos botões): dizem-se todos. */
const ECRAS: Record<string, string> = {
  '320x480': 'iPhone 4s', '320x568': 'iPhone 5s ou SE (1.ª geração)', '375x667': 'iPhone 6, 6s, 7, 8 ou SE', '414x736': 'iPhone 6, 6s, 7 ou 8 Plus',
  '375x812': 'iPhone X, XS, 11 Pro, 12 mini ou 13 mini', '414x896': 'iPhone XR, XS Max, 11 ou 11 Pro Max', '390x844': 'iPhone 12, 13, 14, 16e ou 17e',
  '428x926': 'iPhone 12 Pro Max, 13 Pro Max ou 14 Plus', '393x852': 'iPhone 14 Pro, 15, 15 Pro ou 16', '430x932': 'iPhone 14 Pro Max, 15 Plus, 15 Pro Max ou 16 Plus',
  '402x874': 'iPhone 16 Pro, 17, 17 Pro ou 18 Pro', '420x912': 'iPhone Air', '440x956': 'iPhone 16, 17 ou 18 Pro Max',
};
export const modeloIphone = (w: number, h: number): string | null => ECRAS[`${Math.min(w, h)}x${Math.max(w, h)}`] ?? null;

export function lerAparelho(ua = navigator.userAgent, toques = navigator.maxTouchPoints, ecra = { w: screen.width, h: screen.height }): Env {
  const ios = !/android/i.test(ua) && (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && toques > 1));
  const mac = !ios && !/android/i.test(ua) && /macintosh|mac os x/i.test(ua);
  const ipad = ios && !/iphone|ipod/i.test(ua);
  const num = (re: RegExp) => Number(ua.match(re)?.[1] ?? 0);
  const safari = num(/Version\/(\d+)/);
  // O Safari 26 e seguintes continuam a dizer «OS 18_6»: a versão real vem em «Version/26». Versão menor: 16.4 = 16,04.
  const m = ua.match(/OS (\d+)[_.](\d+)/);
  const v = ios ? Math.max(m && !/macintosh/i.test(ua) ? Number(m[1]) + Number(m[2]) / 100 : 0, /CriOS|EdgiOS|FxiOS|OPiOS/.test(ua) ? 0 : safari) : 0;
  const inApp = IN_APP.find(([re]) => re.test(ua))?.[1] ?? null;
  let browser: Browser = 'other';
  if (inApp) browser = 'inapp';
  else if (/EdgiOS|Edg\//.test(ua)) browser = 'edge';
  else if (/FxiOS|Firefox\//.test(ua)) browser = 'firefox';
  else if (/OPiOS|OPR\//.test(ua)) browser = 'other';
  else if (/CriOS|Chrome\//.test(ua)) browser = 'chrome';
  else if (/Safari\//.test(ua) && safari) browser = 'safari';
  else if (ios) browser = 'inapp'; // vista web sem «Safari» no nome: está dentro de outra app
  return { os: ios ? 'ios' : mac ? 'mac' : 'outro', ipad, browser, inApp: inApp ?? (browser === 'inapp' ? 'outra app' : null), ios: v, safari, modelo: ios && !ipad ? modeloIphone(ecra.w, ecra.h) : null };
}
