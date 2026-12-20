/**
 * INSTALAÇÃO RÁPIDA NO WINDOWS: o modelo do electron-builder extrai a app para uma pasta temporária e
 * depois COPIA tudo para o destino — escreve cada ficheiro duas vezes (e o antivírus vê-o duas vezes).
 * Aqui, no mesmo disco, os ficheiros MOVEM-SE (instantâneo). Se algum não puder ser movido (outro disco,
 * ficheiro em uso), esse segue pelo caminho original, com as repetições e os avisos de sempre.
 *
 * Só na instalação para o utilizador: em «todos os utilizadores» (Program Files) copia-se, para os
 * ficheiros herdarem as permissões da pasta de destino.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const eb = fs.realpathSync(path.dirname(require.resolve('electron-builder/package.json')));
const alvo = path.join(path.dirname(createRequire(path.join(eb, 'package.json')).resolve('app-builder-lib/package.json')),
  'templates', 'nsis', 'include', 'extractAppPackage.nsh');
let s = fs.readFileSync(alvo, 'utf8').replace(/\r\n/g, '\n');
if (!s.includes('LpsMover')) {
  const marca = '  # Retry counter\n  StrCpy $R1 0\n';
  if (s.split(marca).length !== 2) throw new Error('O modelo NSIS do electron-builder mudou: rever scripts/patch-nsis.mjs');
  s = s.replace(marca, () => `  # LPS: mover em vez de copiar (ver apps/desktop/scripts/patch-nsis.mjs)
  \${if} $installMode != "all"
    StrCpy $R4 "0"
    FindFirst $R2 $R3 "$PLUGINSDIR\\7z-out\\*"
    LpsMover:
      StrCmp $R3 "" LpsMoverFim
      StrCmp $R3 "." LpsMoverSeguinte
      StrCmp $R3 ".." LpsMoverSeguinte
      ClearErrors
      Rename "$PLUGINSDIR\\7z-out\\$R3" "$OUTDIR\\$R3"
      IfErrors 0 LpsMoverSeguinte
      StrCpy $R4 "1"
    LpsMoverSeguinte:
      FindNext $R2 $R3
      Goto LpsMover
    LpsMoverFim:
    FindClose $R2
    ClearErrors
    StrCmp $R4 "0" DoneExtract7za
  \${endif}

${marca}`);
  fs.rmSync(alvo); // o pnpm liga este ficheiro ao armazém: escreve-se um novo, sem tocar no original
  fs.writeFileSync(alvo, s);
}
process.stdout.write(`  instalador: move os ficheiros em vez de os copiar (${alvo})\n`);
