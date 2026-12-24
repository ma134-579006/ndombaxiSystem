import React from 'react';
import { isChunkError, reloadForNewVersion } from '../lazyRetry';

/**
 * Captura erros de render para que a app NUNCA fique em "tela branca".
 * Mostra uma mensagem clara + botões de recarregar / terminar sessão, e
 * regista o erro na consola para diagnóstico.
 */
function justTriggeredReload(): boolean {
  try { return Date.now() - Number(sessionStorage.getItem("nx.chunkReload") || 0) < 8000; } catch { return true; }
}
interface State { error: Error | null }

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // eslint-disable-next-line no-console
    console.error('[ErrorBoundary]', error, info?.componentStack);
    // Nova versão publicada → o ficheiro antigo já não existe: recarrega (sem mostrar o erro).
    if (isChunkError(error)) reloadForNewVersion();
  }

  private hardReload = () => {
    try { /* limpa sessão volátil para um arranque limpo */ sessionStorage.clear(); } catch { /* ignore */ }
    location.reload();
  };

  render() {
    if (!this.state.error) return this.props.children;
    // Ficheiro antigo após uma publicação: mostra só «A actualizar…» enquanto recarrega.
    if (isChunkError(this.state.error) && justTriggeredReload()) {
      return <div style={{ minHeight: 'calc(100dvh / var(--uz, 1))', display: 'grid', placeItems: 'center', background: '#f3f7fe', color: '#212529', fontFamily: "'DM Sans', system-ui, sans-serif" }}>A atualizar…</div>;
    }
    return (
      <div style={{ minHeight: 'calc(100dvh / var(--uz, 1))', display: 'grid', placeItems: 'center', padding: 24, background: '#f3f7fe', color: '#212529', fontFamily: "'DM Sans', system-ui, sans-serif" }}>
        <div style={{ width: '100%', maxWidth: 470, boxSizing: 'border-box', background: '#fff', border: '1px solid #dfe5f0', borderRadius: 4, padding: 25, boxShadow: '0 1px 3px rgba(15,23,42,.08)' }} role="alert">
          <h1 style={{ margin: '0 0 8px', fontSize: 24, fontWeight: 600 }}>Algo correu mal</h1>
          <p style={{ color: '#4b5563', fontSize: 15, margin: 0 }}>
            Os seus dados estão guardados. Recarregue a página para continuar.
          </p>
          <pre style={{ margin: '16px 0 0', fontSize: 12, color: '#4b5563', background: '#f8faff', border: '1px solid #dfe5f0', borderRadius: 4, padding: 10, overflow: 'auto', maxHeight: 120, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {String(this.state.error?.message || this.state.error)}
          </pre>
          <button type="button" onClick={this.hardReload} style={{ marginTop: 20, width: '100%', height: 48, borderRadius: 50, border: 0, background: '#1b45f4', color: '#fff', fontFamily: 'inherit', fontSize: 17, fontWeight: 600, cursor: 'pointer' }}>
            Recarregar
          </button>
        </div>
      </div>
    );
  }
}
