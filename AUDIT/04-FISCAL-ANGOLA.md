# 04 — Fiscal (Angola)

Verificado dinamicamente: IVA 14/7/5/ISE/OUT com motivo de isenção obrigatório; arredondamento meio-para-cima ao cêntimo por linha; numeração sem buracos por (tipo, série, ano); cadeia de hash SHA-256 `data;data-hora;número;bruto;hash-anterior`; NC só por anulação/devolução (o caixa não emite NC); série WEB/L… reservada; imutabilidade das faturas e do trilho de auditoria; emitente com NIF provisório não emite (código).

Achado: AUD-010 (P4) — `signature_key_version` alterável.
NÃO VERIFICADO nesta sessão: SAF-T (XSD), assinatura RSA da plataforma, comunicação à AGT (FE), ver `docs/compliance/*`.
