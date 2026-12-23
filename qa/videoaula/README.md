# Videoaula da instalação (LPS Kwanza e Loja online)

O botão **Ver videoaula** (na janela «Instalar») mostra a aula feita para o ecrã de quem a vê: aparelho, versão e navegador.
Quem escolhe é `aulaPara()` em `apps/store/src/install/VideoAula.tsx`; os vídeos estão em `apps/store/public/aulas`.

| Peça | O que faz |
| --- | --- |
| `.github/workflows/videoaula-fotos.yml` | Instala de verdade no iPhone, iPad e Mac da Apple, em português, e fotografa cada passo com o sítio do toque |
| `roteiro.mjs` | O que se lê e o que se ouve em cada passo |
| `falar.py` + `voz.wav` | Narração em português de Portugal; fica a tentativa mais natural com as palavras todas certas. A voz é inventada, não imita ninguém |
| `afinar.py`, `limpar.py` | Acertam o realce pela própria imagem e tiram a app de testes do ecrã principal |
| `cena.html` + `gerar.mjs` | Desenham o vídeo quadro a quadro (H.264, abre desde o iOS 11) |
| `qa/visual/videoaula.mjs` | Testa o leitor em telemóveis, iPad e Mac |

**Saiu uma versão nova do iOS ou do macOS:** juntar a máquina em `videoaula-fotos.yml`, a versão em `videos.mjs`, a frase do passo 1 em
`roteiro.mjs` e a escolha em `aulaPara()`. Depois pôr em `origem.json` o número da corrida das fotografias: a montagem corre sozinha
(as frases já gravadas são aproveitadas) e deixa o artefacto `aulas`, que se copia para `apps/store/public/aulas`
(o `aulas.json` vai para `apps/store/src/install`).

O Chrome do iPhone não existe no simulador da Apple: o primeiro ecrã dessa aula é desenhado (`chrome.html`) e os restantes são iguais, porque a folha de partilha é da Apple.

Licenças: Chatterbox pt-PT (MIT), Qwen3-TTS (Apache 2.0, só para inventar o timbre).
