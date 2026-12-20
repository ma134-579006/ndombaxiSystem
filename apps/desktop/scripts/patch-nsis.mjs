/**
 * Correções ao modelo NSIS do electron-builder 25 (corre antes de cada `electron-builder`):
 *
 * 1. INSTALAÇÃO RÁPIDA. O modelo extrai a app para a pasta temporária e depois COPIA tudo para o
 *    destino: cada ficheiro é escrito (e visto pelo antivírus) duas vezes. Aqui extrai-se para uma
 *    subpasta do próprio destino e os ficheiros MOVEM-SE — instantâneo, mesmo disco e as permissões da
 *    pasta de destino. Se algum não puder ser movido (ficheiro em uso), segue pelo caminho original,
 *    com as repetições e os avisos de sempre.
 *
 * 2. O INSTALADOR FECHAVA-SE SOZINHO, de vez em quando, sem instalar nada (0xC0000005 em System.dll):
 *    ao ler a pasta «Programas» do utilizador copiava 16 KB a partir de um texto com ~80 bytes e, com
 *    azar, entrava em memória que não é dele. Passa a copiar só até ao fim do texto.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const eb = fs.realpathSync(path.dirname(require.resolve('electron-builder/package.json')));
const nsis = path.join(path.dirname(createRequire(path.join(eb, 'package.json')).resolve('app-builder-lib/package.json')), 'templates', 'nsis');

function corrigir(rel, feito, mudar) {
  const alvo = path.join(nsis, rel);
  let s = fs.readFileSync(alvo, 'utf8').replace(/\r\n/g, '\n');
  if (s.includes(feito)) return;
  const trocar = (de, para) => {
    if (s.split(de).length !== 2) throw new Error(`O modelo NSIS do electron-builder mudou (${rel}): rever scripts/patch-nsis.mjs`);
    s = s.replace(de, () => para);
  };
  mudar(trocar, (f) => { s = f(s); });
  fs.rmSync(alvo); // o pnpm liga este ficheiro ao armazém: escreve-se um novo, sem tocar no original
  fs.writeFileSync(alvo, s);
  process.stdout.write(`  instalador: ${rel} corrigido\n`);
}

corrigir(path.join('include', 'extractAppPackage.nsh'), 'LpsMover', (trocar, tudo) => {
  tudo((s) => s.replaceAll('$PLUGINSDIR\\7z-out', '$INSTDIR\\.lps-novo'));
  trocar('  CreateDirectory "$INSTDIR\\.lps-novo"\n', '  RMDir /r "$INSTDIR\\.lps-novo" # restos de uma instalação interrompida\n  CreateDirectory "$INSTDIR\\.lps-novo"\n');
  const marca = '  # Retry counter\n  StrCpy $R1 0\n';
  trocar(marca, `  # LPS: mover em vez de copiar (ver apps/desktop/scripts/patch-nsis.mjs)
  StrCpy $R4 "0"
  FindFirst $R2 $R3 "$INSTDIR\\.lps-novo\\*"
  LpsMover:
    StrCmp $R3 "" LpsMoverFim
    StrCmp $R3 "." LpsMoverSeguinte
    StrCmp $R3 ".." LpsMoverSeguinte
    ClearErrors
    Rename "$INSTDIR\\.lps-novo\\$R3" "$OUTDIR\\$R3"
    IfErrors 0 LpsMoverSeguinte
    StrCpy $R4 "1"
  LpsMoverSeguinte:
    FindNext $R2 $R3
    Goto LpsMover
  LpsMoverFim:
  FindClose $R2
  ClearErrors
  StrCmp $R4 "0" DoneExtract7za

${marca}`);
  // Atualização: lançado em segundo plano, o Windows deixava a janela ATRÁS das outras e parecia que nada acontecia.
  trocar('!macro extractUsing7za FILE\n', `!macro extractUsing7za FILE
  \${if} \${isUpdated}
    System::Call 'user32::SetWindowPos(p $HWNDPARENT, p -1, i 0, i 0, i 0, i 0, i 0x0043)'
  \${endif}
`);
  trocar('  DoneExtract7za:\n', '  DoneExtract7za:\n  RMDir /r "$INSTDIR\\.lps-novo"\n');
});

corrigir('multiUser.nsh', 'lstrcpynW', (trocar) => {
  trocar("System::Call '*$2(&w${NSIS_MAX_STRLEN} .s)'", "System::Call 'kernel32::lstrcpynW(w .s, p r2, i ${NSIS_MAX_STRLEN})'");
});
process.stdout.write('  instalador: modelo NSIS pronto\n');
