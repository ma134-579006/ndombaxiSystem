/** As videoaulas que existem, UMA POR VERSÃO do sistema, e o artefacto (videoaula-fotos.yml) de onde vêm as fotografias de cada uma. */
const ap = (nome, art) => [15, 16, 17, 18, 26, 27].flatMap((v) => (v < 16 ? ['safari'] : ['safari', 'chrome']) // antes do iOS 16.4 só o Safari adiciona ao ecrã principal
  .map((n) => ({ id: `${nome}-${v}-${n}`, art: `cenas-${art} ${v}` })));
export const VIDEOS = [...ap('iphone', 'iOS'), ...ap('ipad', 'iPad'), { id: 'mac-15-safari', art: 'cenas-macos-15' }, { id: 'mac-26-safari', art: 'cenas-macos-26' }, { id: 'mac-27-safari', art: 'cenas-xcode-27' }];
if (process.argv[2] === '--matriz') console.log(JSON.stringify(VIDEOS));
