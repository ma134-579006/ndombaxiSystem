import React, { useEffect, useRef } from 'react';
import { GOOGLE_CLIENT_ID } from '../config';

const GIS_SRC = 'https://accounts.google.com/gsi/client';
type Gis = { accounts?: { id?: { initialize(o: object): void; renderButton(el: HTMLElement, o: object): void } } };

function loadGis(): Promise<void> {
  return new Promise((resolve, reject) => {
    if ((window as unknown as { google?: Gis }).google?.accounts?.id) return resolve();
    const old = document.querySelector(`script[src="${GIS_SRC}"]`) as HTMLScriptElement | null;
    if (old) { old.addEventListener('load', () => resolve()); old.addEventListener('error', () => reject(new Error('gis'))); return; }
    const s = document.createElement('script');
    s.src = GIS_SRC; s.async = true; s.defer = true;
    s.onload = () => resolve(); s.onerror = () => reject(new Error('gis'));
    document.head.appendChild(s);
  });
}

export const googleOn = GOOGLE_CLIENT_ID.includes('.apps.googleusercontent.com');

/** Botão oficial «Continuar com Google» (Google Identity Services): devolve o ID token. */
export function GoogleKw({ onCredential, text = 'continue_with' }: { onCredential(credential: string): void; text?: 'continue_with' | 'signup_with' | 'signin_with' }) {
  const box = useRef<HTMLDivElement | null>(null);
  const cb = useRef(onCredential); cb.current = onCredential;
  useEffect(() => {
    if (!googleOn) return;
    let alive = true;
    loadGis().then(() => {
      const g = (window as unknown as { google?: Gis }).google?.accounts?.id;
      if (!alive || !g || !box.current) return;
      g.initialize({ client_id: GOOGLE_CLIENT_ID, callback: (r: { credential?: string }) => { if (r.credential) cb.current(r.credential); } });
      g.renderButton(box.current, { theme: 'outline', size: 'large', shape: 'pill', text, width: Math.min(360, Math.max(200, box.current.clientWidth || 300)) });
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [text]);
  if (!googleOn) return null;
  return <div ref={box} className="kw-google" />;
}
