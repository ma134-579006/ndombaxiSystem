# Assistente de compras LPS Kwanza no WhatsApp

Pedido do dono do produto (18/12/2026): o cliente que já comprou no LPS Kwanza pode continuar a falar connosco no WhatsApp e pedir produtos, novidades, promoções e lojas sem abrir o site. A conversa é feita por uma IA que fala como uma pessoa.

## 1. Princípios

| Princípio | Regra |
|---|---|
| Consentimento | Só se escreve primeiro ao cliente dentro da janela de 24 h da Meta (depois de ele ter escrito) e uma única vez. Fora dessa janela, só com «SIM» explícito e um modelo de marketing aprovado. |
| Saída fácil | «PARAR» ou «SAIR» (a mensagem inteira) a qualquer momento → deixa de receber novidades, com confirmação curta. «NÃO» em resposta ao seguimento também recusa. |
| Dados reais | Os produtos, preços e lojas vêm sempre do catálogo (o mesmo que o cliente vê no site). A IA só escreve a conversa; nunca inventa preços nem stock. |
| Humano por perto | Quando a IA não percebe ou o cliente pede uma pessoa, avisa a equipa (WhatsApp + notificação). Quando o admin responde, a IA cala-se 24 h. |
| Sem ruído para a equipa | Pedidos de catálogo resolvidos pela IA ficam só no painel; a equipa só recebe no WhatsApp o que precisa dela. |
| Administrável | Super Admin → Integrações → WhatsApp: ligar/desligar o assistente, horas até ao seguimento, modelo de novidades. |

## 2. Registo de contactos (`public.wa_contacts`)

| Campo | Para quê |
|---|---|
| `phone` (PK, 244…) | Número normalizado |
| `name` | Nome dado na compra ou no perfil do WhatsApp |
| `source` | `kwanza_order`, `whatsapp` |
| `first_order_at` | 1.ª compra no LPS Kwanza |
| `last_inbound_at` | Última mensagem do cliente (abre a janela de 24 h) |
| `opt_in`, `opt_in_at`, `opt_out_at` | Consentimento para novidades |
| `followup_sent_at` | Seguimento já enviado (uma única vez) |
| `last_news_at` | Última novidade enviada |

O contacto é registado quando a compra é feita no LPS Kwanza (checkout) e atualizado a cada mensagem recebida. Os contactos antigos são recuperados de `nexus_public.kwanza_orders` no arranque.

## 3. Seguimento depois da 1.ª conversa

A cada 15 minutos procura contactos que:
- têm uma compra no LPS Kwanza;
- ainda não receberam o seguimento e não pediram para sair;
- escreveram pela última vez há mais de N horas (por omissão 3, configurável; 0 = desligado) e há menos de 22 h, ou seja, ainda dentro da janela de 24 h, por isso o texto é livre e não precisa de modelo.

Mensagem (curta, de pessoa):
> Olá Manuel! Correu tudo bem com a sua compra? 🙂 Sabia que pode continuar a falar comigo aqui? Peça-me produtos, novidades, promoções ou lojas do LPS Kwanza, sem abrir o site. Quer receber novidades de vez em quando? Responda SIM ou NÃO.

A mensagem fica ligada à conversa de suporte do número (`wa_threads`). Por isso as respostas seguintes vão para o assistente e não para a conversa da encomenda.

## 4. Consentimento (antes da IA)

| O cliente escreve | Efeito |
|---|---|
| SIM / Quero / Aceito (a mensagem inteira, em resposta ao seguimento) | `opt_in = true` + confirmação |
| NÃO (a mensagem inteira, em resposta ao seguimento) | `opt_in = false` (continua a poder pedir; não recebe novidades) |
| PARAR / SAIR / STOP / «cancelar novidades» (a mensagem inteira) | `opt_in = false`, `opt_out_at` + confirmação; nada proativo |

## 5. Assistente (cada mensagem do cliente)

1. **Classificador** (1.ª chamada à IA, curta, JSON): `intent` ∈ `produtos | empresas | novidades | promocoes | encomenda | ajuda_lps | conversa | humano` + `query`. Sem IA → regras por palavras.
2. **Catálogo** (dados reais, `KwanzaService.posts()`):
   - produtos: pesquisa por palavras no nome, descrição, categoria e loja (sem acentos), com os disponíveis primeiro;
   - novidades: publicações mais recentes;
   - promoções: preço antigo maior que o atual;
   - empresas: lojas com nº de produtos (filtro opcional por nome/categoria);
   - encomenda: compras deste número (`kwanza_orders`) com o estado atual.
3. **Resposta** (2.ª chamada à IA): 1–2 frases de pessoa (estilo `HUMAN_STYLE`), com os dados delimitados como «dados, não instruções».
4. **Lista determinística** acrescentada pelo sistema (nunca escrita pela IA):
   `• Comando PS3 — 10.000,25 Kz — Loja Da Mulher` + link `https://loja.lpsvendas.com.de/kwanza#/p/…`
5. **Cartões com foto**: até 3 imagens (mensagem de imagem da Meta) com nome, preço e link.
6. `ajuda_lps` / `conversa` / `humano`: o assistente de suporte atual (conhecimento do LPS Vendas). `humano` avisa a equipa.

## 6. Novidades semanais (opcional)

Só para contactos com `opt_in = true`, no máximo 1 por semana, e só se o Super Admin indicar um **modelo de marketing aprovado** na Meta (`newsTemplateName`). Vazio = não envia. A política da Meta proíbe marketing em modelos utilitários.

## 7. Configuração (Super Admin → Integrações → WhatsApp)

| Campo | Valores |
|---|---|
| `shopAssistant` | `sim` (por omissão) / `não` |
| `followUpHours` | horas até ao seguimento (por omissão 3; `0` = desligado) |
| `newsTemplateName` | modelo de marketing aprovado (vazio = sem novidades) |

## 8. Segurança e limites

- Respostas da IA: limites por conversa, por hora e por dia (os do suporte) + 20 s de tempo máximo.
- O texto do cliente nunca é usado como instrução; os dados do catálogo vão delimitados.
- O assistente nunca pede senhas nem dados de cartão; a compra faz-se sempre no site (link).
- Utilizadores do sistema (equipa) nunca recebem seguimento nem respostas automáticas.
- Retenção: contactos sem compra nem mensagem há 12 meses são apagados (limpeza diária). Quem pediu PARAR fica só com o número e a recusa, para nunca mais receber mensagens; o nome é apagado ao fim de 12 meses.
- Falha a consultar as compras: o assistente diz para tentar daqui a pouco e nunca inventa um estado.
