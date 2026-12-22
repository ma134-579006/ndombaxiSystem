# Mapa do sistema — LPS Vendas (22/12/2026)

Só factos confirmados no código, no GitHub ou por leitura dos endereços públicos. O que precisa de acesso a painéis está assinalado no fim.

## Peças

| Peça | O que é | Onde corre |
|---|---|---|
| `apps/api` | Servidor: NestJS 10, Prisma 5, 57 módulos, 735 rotas | Render (principal) e Railway (reserva), com a **mesma** base de dados |
| `apps/web` | Site, Gestão e Super Admin: React 18, Vite | Cloudflare Pages · `lpsvendas.com.de` |
| `apps/pos` | Caixa | Cloudflare Pages · `caixa.lpsvendas.com.de` e dentro das apps |
| `apps/store` | Loja online e LPS Kwanza | Cloudflare Pages · `loja.lpsvendas.com.de` |
| `apps/desktop` | App Windows (Electron 33; edição Windows 7 à parte) | Instalador nas releases do GitHub |
| `apps/mobile-shell` | App Android (Capacitor) | APK nas releases do GitHub |
| `apps/local-server` | Réplica da API e da base no computador da loja | Dentro da app Windows |
| `packages/*` | Documentos fiscais (`agt-xml`), motor offline, replicação, traduções, tokens de design | Partilhados |

```mermaid
flowchart LR
  subgraph Pessoas
    G[Gestão] --- C[Caixa] --- L[Loja e Kwanza]
  end
  G & C & L --> CF[Cloudflare Pages]
  G & C & L -->|HTTPS| R[API Render]
  R -. falha .-> RW[API Railway]
  R & RW --> PG[(PostgreSQL Aiven)]
  R --> R2[(Cloudflare R2: ficheiros)]
  C -->|sem internet| SQ[(SQLite no aparelho)]
  C --> LS[Servidor da loja]
  LS -->|replica| R
  GH[GitHub Actions] -->|instaladores, backup diário cifrado| Rel[Releases e artefactos]
  R --> Ext[Finanças · WhatsApp · Google · Facebook · IA · Vendus]
```

## Dados

- **Uma empresa = um esquema** no PostgreSQL: 77 tabelas base (≈ 93 com as migrações), 128 chaves estrangeiras. A plataforma fica em `nexus_public` (56 modelos).
- Cada pedido fixa o esquema da empresa na transação (`prisma.runInTenant`): é este o isolamento.
- Faturas imutáveis por regras e gatilhos na própria base, cadeia de assinatura e registo de auditoria encadeado.

## Segurança em vigor

- Senhas e PIN com Argon2id. Sessão de 15 min com renovação rodada de 7 dias; bloqueio por inatividade aos 2 min.
- Guardas globais: sessão, papel (RBAC) e limite de pedidos por IP. Validação que recusa campos desconhecidos.
- Produção confirmada: HTTPS com HSTS, CSP sem `unsafe-inline` em scripts, `X-Frame-Options`, documentação da API fechada (404), rotas protegidas (401).
- Sem segredos no Git (ficheiros atuais verificados).

## Pontos de falha

| Ponto | Consequência | Estado |
|---|---|---|
| Uma só base de dados (Aiven) | Sem ela, nada na nuvem funciona; as caixas instaladas continuam a vender | Backup diário cifrado no GitHub; reposição passa a ser provada no laboratório |
| Render gratuito | Adormece e tem limite de tráfego | Mantido acordado; troca automática para o Railway |
| Tempo real em memória | Um aviso emitido num servidor não chega a quem está ligado ao outro | Em aberto (só afeta durante a troca) |
| Conjunto de 5 ligações à base por servidor | Limita as operações simultâneas | Medido no Mundo LPS |
| Portal das Finanças, WhatsApp, IA | Se falharem, essa função espera; as vendas não param | Verificado: laboratório corre sem internet |

## Precisa de acesso que não tenho

Plano e limites do Aiven, variáveis no Render e no Railway, regras do Cloudflare, chave de assinatura AGT em produção.
