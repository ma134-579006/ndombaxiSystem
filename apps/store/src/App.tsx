import React from 'react';
import { Splash } from './components/Splash';
import { StorePicker } from './components/StorePicker';
import { KeyboardProvider } from './keyboard/KeyboardProvider';
import { Storefront } from './pages/Storefront';
import { StoreChat } from './components/StoreChat';
import { StoreProvider, useStore } from './state/StoreContext';
import { RepairTrack } from './views/RepairTrack';
import { MembersApp } from './members/MembersApp';
import { isMembersArea } from './members/area';
import { KwanzaApp } from './kwanza/KwanzaApp';
import { KWANZA_APP } from './config';
import { InstallHost, isOldNativeApp, OldAppGate } from './install/WebAppInstall';

/** App antiga LPS Loja (APK): já só serve para passar à app instalada pelo navegador, na mesma loja. */
function LojaOldApp() {
  const { code } = useStore();
  return <OldAppGate app="loja" store={code} />;
}

function Gate() {
  const { code, setCode, status, error } = useStore();

  if (!code) return <StorePicker onOpen={setCode} />;

  if (status === 'loading' || status === 'idle') {
    return (
      <Splash />
    );
  }

  if (status === 'error') {
    return <StorePicker onOpen={setCode} error={error ? `Não foi possível abrir a loja “${code}”: ${error}` : null} />;
  }

  if (isMembersArea()) return <MembersApp />;

  return (
    <>
      <Storefront />
      <StoreChat code={code} />
    </>
  );
}

export function App() {
  // PORTAL DO CLIENTE: se o URL trouxer ?os=<token>&loja=<code> (QR da folha de
  // serviço), mostra o rastreio do reparo — página autónoma, sem gate nem carrinho.
  // App antiga (APK/EXE) do Kwanza ou da Loja: obrigatório passar à nova, instalada pelo navegador.
  if (KWANZA_APP) return <OldAppGate app="kwanza" />;
  if (isOldNativeApp()) return <StoreProvider><LojaOldApp /></StoreProvider>;
  // LPS KWANZA: marketplace central (todas as empresas), fora de qualquer loja.
  if (window.location.pathname.split('/').filter(Boolean)[0]?.toLowerCase() === 'kwanza') {
    return <KwanzaApp />;
  }
  const params = new URLSearchParams(window.location.search);
  const os = params.get('os');
  const loja = params.get('loja') || params.get('code');
  if (os && loja) {
    return (
      <KeyboardProvider>
        <RepairTrack code={loja} token={os} />
      </KeyboardProvider>
    );
  }
  return (
    <StoreProvider>
      <KeyboardProvider>
        <Gate />
      </KeyboardProvider>
      {/* Loja online instalada pelo navegador (como as apps da Afro). */}
      <InstallHost app="loja" />
    </StoreProvider>
  );
}
