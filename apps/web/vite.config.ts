import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { dvhFallback } from '../../scripts/vite-dvh-fallback';
import { videoaulas } from '../../scripts/vite-videoaulas';
import { seoPages } from './scripts/vite-seo-pages';

// Painel de administração LPS Vendas. VITE_API_URL define a API.
// `design.html` = style guide vivo do Design System (estático, sem dados).
export default defineConfig({
  plugins: [react(), seoPages(), videoaulas(__dirname, 'src/instalar/aulas.json')],
  // Fallback em vh para motores sem dvh (QA-023).
  css: { postcss: { plugins: [dvhFallback()] } },
  resolve: {
    alias: { '@nexus/ui/ui.css': resolve(__dirname, '../../packages/ui/src/ui.css'), '@nexus/ui': resolve(__dirname, '../../packages/ui/src/index.tsx') },
  },
  server: {
    port: 5175,
    host: true,
    // DEV ONLY (igual ao da loja): proxy /papi → API de produção, reescrevendo
    // a Origin para um domínio permitido — permite navegar o painel no preview
    // local com dados reais (auditoria/QA). Nunca afeta builds de produção.
    proxy: {
      '/papi': {
        target: process.env.PAPI_TARGET || 'https://ndombaxi-api-bwwr.onrender.com',
        changeOrigin: true,
        secure: true,
        rewrite: (p) => p.replace(/^\/papi/, ''),
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.setHeader('origin', 'https://lpsvendas.com.de');
          });
        },
      },
    },
  },
  preview: { port: 5175 },
  build: {
    // COMPATIBILIDADE com navegadores antigos (Safari 12–14 do iPhone/iPad,
    // WebViews Android antigas, Samsung Internet, Edge 79+): o esbuild converte o
    // JS moderno (?. ??) e o CSS moderno (ex.: `inset` → top/right/bottom/left)
    // para o que esses navegadores entendem. Sem isto, modais e ecrãs inteiros
    // desmontavam-se fora do Chrome recente.
    target: ['es2019', 'chrome64', 'edge79', 'firefox67', 'safari12'],
    cssTarget: ['chrome64', 'edge79', 'firefox67', 'safari12'],
    // Sem cálculo de tamanhos gzip no relatório: build mais leve (tempo/memória
    // no Cloudflare Pages); o resultado publicado é o mesmo.
    reportCompressedSize: false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        design: resolve(__dirname, 'design.html'),
        ds: resolve(__dirname, 'ds.html'),
      },
    },
  },
});
