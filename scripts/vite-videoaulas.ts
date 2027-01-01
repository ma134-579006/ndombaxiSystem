import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * VIDEOAULAS DA INSTALAÇÃO: uma por versão de cada sistema são centenas de MB, demasiado para o Git. Os vídeos vivem na Release
 * «videoaulas» (ficheiros `<id>-<bytes>.mp4` e `.jpg`) e entram em cada site ao construí-lo para publicação (Cloudflare Pages) ou com
 * AULAS=1. A lista é o aulas.json de cada app e a impressão digital de cada ficheiro está em aulas.sha256.json: um ficheiro trocado na
 * Release, mesmo com o mesmo tamanho, não entra no site. Se um vídeo da lista não vier ou não for o certo, a construção PÁRA: a versão publicada continua no ar e
 * ninguém carrega num botão que não abre nada. Nas outras construções (testes, apps) não se descarrega nada.
 */
const DE = process.env.AULAS_DE ?? 'https://github.com/ma134-579006/ndombaxiSystem/releases/download/videoaulas';
interface Aula { bytes: number; capa?: number }
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** `lista`: o aulas.json da app (apps/store: src/install; apps/web e apps/pos: src/instalar). */
export function videoaulas(raiz: string, lista: string): Plugin {
  return {
    name: 'videoaulas', apply: 'build',
    async buildStart() {
      const quer = process.env.AULAS ?? (process.env.CF_PAGES ? '1' : ''); if (!quer || quer === '0') return;
      const aulas = JSON.parse(fs.readFileSync(path.join(raiz, lista), 'utf8')) as Record<string, Aula>;
      const certas = JSON.parse(fs.readFileSync(path.join(raiz, 'aulas.sha256.json'), 'utf8')) as Record<string, string>;
      const pasta = path.join(raiz, 'public/aulas'); fs.mkdirSync(pasta, { recursive: true });
      // AULAS=iphone-27,ipad: só as que os testes usam.
      const so = quer === '1' ? null : quer.split(','); const ids = Object.keys(aulas).filter((id) => !so || so.some((s) => id.includes(s)));
      const tarefas = ids.flatMap((id) => ['mp4', 'jpg'].map((ext) => ({ id, ext }))); let novos = 0;
      const uma = async ({ id, ext }: { id: string; ext: string }) => {
        const f = path.join(pasta, `${id}.${ext}`), nome = `${id}-${aulas[id].bytes}.${ext}`, certa = certas[nome], url = `${DE}/${nome}`;
        if (!certa) throw new Error(`videoaula ${nome}: falta a impressão digital em aulas.sha256.json`);
        if (fs.existsSync(f) && sha256(fs.readFileSync(f)) === certa) return;
        for (let vez = 1; ; vez++) {
          try {
            const r = await fetch(url, { signal: AbortSignal.timeout(60_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const b = Buffer.from(await r.arrayBuffer()); if (sha256(b) !== certa) throw new Error('não é o ficheiro que se publicou (impressão digital diferente)');
            fs.writeFileSync(f, b); novos++; return;
          } catch (e) { if (vez >= 4) throw new Error(`videoaula ${id}.${ext}: ${(e as Error).message} (${url})`); await new Promise((ok) => setTimeout(ok, 1500 * vez)); }
        }
      };
      await Promise.all(Array.from({ length: 8 }, async () => { for (let t = tarefas.shift(); t; t = tarefas.shift()) await uma(t); }));
      console.log(`videoaulas: ${ids.length} prontas (${novos} ficheiros descarregados)`);
    },
  };
}
