# 06 — Segurança (complemento à Fase A)

Achados de segurança desta sessão: AUD-001 (P1), AUD-002 (P1, BLOQUEADO), AUD-003 (P2), AUD-004 (P2), AUD-007/008/009 (P3). Confirmado sem falhas: JWT adulterado → 401; token offline `alg:none` → 401; tenant só do JWT; sem 5xx em 2 614 chamadas não autorizadas.

NÃO VERIFICADO nesta sessão: cabeçalhos HTTP/CSP no front, XSS nos painéis, upload de ficheiros (comprovativos, imagens), SSRF nas integrações, 2FA ponta a ponta. Ver `qa/PENTEST-2026-11-24.md` e `qa/PENTEST-2026-12-01.md`.
