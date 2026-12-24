import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Logger, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
type CompressionFilter = (req: unknown, res: { getHeader(n: string): unknown }) => boolean;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const compression = require('compression') as ((o?: { threshold?: number; filter?: CompressionFilter }) => (req: unknown, res: unknown, next: () => void) => void) & { filter: CompressionFilter };
import { json, urlencoded, type Request } from 'express';
import { AppModule } from './app.module';
import type { Env } from './config/env.validation';
import { clientIpOf } from './common/client-ip-throttler.guard';
import { startKeepAwake } from './common/keep-awake';
import { DefenseService } from './security/defense.service';

async function bootstrap(): Promise<void> {
  // bodyParser:false → registamos nós o parser com um limite generoso, porque
  // logótipos e imagens de produtos são enviados como data-URI base64 (o default
  // do Express é 100 kB e rejeitava uploads de imagens com 413).
  const app = await NestFactory.create(AppModule, { bufferLogs: false, bodyParser: false });
  const config = app.get(ConfigService<Env, true>);
  const logger = new Logger('Bootstrap');

  // IP REAL do cliente atrás do proxy do Render: sem isto, `req.ip` era o do
  // balanceador e o limite de pedidos (ThrottlerGuard, por IP) era PARTILHADO por
  // todos os clientes — com várias lojas a vender ao mesmo tempo, toda a gente
  // recebia 429. TRUST_PROXY_HOPS define os saltos (Render = 1; local = 0).
  const hops = Number(process.env.TRUST_PROXY_HOPS ?? (process.env.RENDER ? 1 : 0));
  if (Number.isInteger(hops) && hops > 0) {
    (app.getHttpAdapter().getInstance() as { set(k: string, v: unknown): void }).set('trust proxy', hops);
  }
  // `req.ip` passa a ser o do cliente em todo o lado (limites, auditoria, sessões e defesa).
  app.use((req: Request, _res: unknown, next: () => void) => { const ip = clientIpOf(req); if (ip && ip !== req.ip) Object.defineProperty(req, 'ip', { value: ip, configurable: true }); next(); });
  app.use(helmet());
  // gzip: as listas (produtos, catálogos, relatórios) saem 70–90 % mais pequenas — o plano
  // gratuito do Render tem 5 GB/mês de tráfego e foi suspenso por os ultrapassar.
  // Os fluxos em tempo real (SSE) não se comprimem: a compressão reteria os eventos.
  app.use(compression({ threshold: 1024, filter: (req, res) => !String(res.getHeader('Content-Type') ?? '').includes('text/event-stream') && compression.filter(req, res) }));
  // CORS: aceita a lista explícita do env (CORS_ORIGINS) E, por conveniência,
  // qualquer subdomínio de plataformas de deploy grátis (Cloudflare Pages /
  // Vercel / Netlify) — assim não é preciso reconfigurar a cada novo deploy.
  // Pedidos sem Origin (curl, apps mobile) são sempre permitidos.
  const allowList = config.get('CORS_ORIGINS', { infer: true }) as string[];
  // Domínio(s) próprio(s) da plataforma: apex exacto + qualquer subdomínio
  // (www., loja., caixa., …) — assim não é preciso reconfigurar a cada subdomínio.
  // PRODUÇÃO: lpsvendas.com.de (registado por nós no Cloudflare). O domínio
  // anterior foi descartado. Outros domínios só via CORS_EXTRA_HOSTS (env):
  // nunca fixar no código um domínio que não esteja registado por nós.
  const extraHosts = config.get('CORS_EXTRA_HOSTS', { infer: true }) as string[];
  const allowHosts = ['lpsvendas.com.de', ...extraHosts];
  // SEGURANÇA (pentest 2026-11): antes aceitava QUALQUER *.pages.dev / *.vercel.app /
  // *.netlify.app — qualquer pessoa publica lá um site. Agora só os NOSSOS projetos
  // Cloudflare Pages (e as pré-visualizações deles, <hash>.<projeto>.pages.dev).
  const ourPagesProjects = ['ndombaxisystem-admin', 'ndombaxisystem-caixa', 'ndombaxisystem-loja'];
  const allowHostSuffixes = ['.lpsvendas.com.de', ...ourPagesProjects.map((p) => `.${p}.pages.dev`), ...extraHosts.map((h) => `.${h}`)];
  allowHosts.push(...ourPagesProjects.map((p) => `${p}.pages.dev`));
  // Aplicações instaladas (Windows/Android/iOS): a interface é servida do DISCO
  // do posto. No DESKTOP (Electron) pelo protocolo próprio `ndombaxi://`; no
  // MÓVEL (Capacitor) a WebView serve de `https://localhost` (Android) e
  // `capacitor://localhost` (iOS) — precisa de contexto seguro para o
  // `crypto.subtle` da cifra offline, por isso não pode usar um esquema próprio.
  // Sem estas origens, o `fetch` do login no telemóvel era bloqueado por CORS e
  // a app dizia "Sem ligação ao servidor" mesmo com internet. A autenticação é
  // por Bearer (cabeçalho, não cookie), logo aceitar `localhost` não abre CSRF.
  const allowAppOrigins = [
    'ndombaxi://gestao', 'ndombaxi://caixa',        // desktop (Electron)
    'https://localhost', 'capacitor://localhost',   // móvel (Capacitor Android/iOS)
  ];
  app.enableCors({
    credentials: true,
    // Cache do pré-pedido (OPTIONS): sem isto o browser repete-o a cada ~5 s por
    // endereço, e cada um custa um round-trip inteiro até à API.
    maxAge: 86400,
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (allowList.includes(origin)) return callback(null, true);
      if (allowAppOrigins.includes(origin)) return callback(null, true);
      try {
        const host = new URL(origin).hostname;
        if (allowHosts.includes(host) || allowHostSuffixes.some((suf) => host.endsWith(suf))) {
          return callback(null, true);
        }
      } catch {
        /* origin malformado → rejeitar abaixo */
      }
      // Origem não permitida: sem cabeçalhos CORS (o browser bloqueia) — e não um 500 no preflight.
      return callback(null, false);
    },
  });

  // Autodefesa: recusa ataques ANTES de ler o corpo do pedido (até 50 MB) e de chegar às rotas.
  // Fica depois do CORS para a app conseguir mostrar a mensagem quando um pedido é recusado.
  app.use(app.get(DefenseService).handle);

  // 50 MB: os ficheiros de migração (Excel/CSV/SAF-T XML/.sql) chegam como
  // base64 (infla ~33%), logo um ficheiro binário de ~30 MB precisa de ~40 MB
  // de corpo. Sem esta folga, ficheiros grandes davam 413 ("erro de servidor").
  // Webhook do WhatsApp: guarda o corpo original para validar a assinatura da Meta (X-Hub-Signature-256).
  app.use(json({ limit: '50mb', verify: (req, _res, buf) => { if ((req as { url?: string }).url?.includes('/webhooks/whatsapp')) (req as { rawBody?: Buffer }).rawBody = Buffer.from(buf); } }));
  app.use(urlencoded({ extended: true, limit: '50mb' }));
  // Anti-DoS: um documento com milhares de linhas é recusado JÁ, antes da validação
  // linha a linha (20 000 linhas prendiam a API vários segundos). O limite (1000)
  // é o mesmo do EmitInvoiceDto; aqui só se corta cedo o que nunca passaria.
  app.use((req: { method?: string; path?: string; body?: { lines?: unknown } }, res: { status(c: number): { json(b: unknown): void } }, next: () => void) => {
    const lines = req.method === 'POST' && /^\/pos\/invoices\/?$/.test(req.path ?? '') ? req.body?.lines : undefined;
    if (Array.isArray(lines) && lines.length > 1000) {
      res.status(400).json({ statusCode: 400, message: 'Documento com demasiadas linhas (máximo 1000).', error: 'Bad Request' });
      return;
    }
    next();
  });

  const prefix = config.get('API_PREFIX', { infer: true });
  if (prefix) app.setGlobalPrefix(prefix);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  if (config.get('NODE_ENV', { infer: true }) !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('LPS Vendas API')
      .setDescription('Core API — multi-tenant, auth, RBAC, POS/ERP/e-commerce (AGT)')
      .setVersion('3.0.0')
      .addBearerAuth()
      .build();
    const doc = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup(prefix ? `${prefix}/docs` : 'docs', app, doc);
  }

  const port = config.get('PORT', { infer: true });
  await app.listen(port);
  // Uma ligação parada fica aberta mais tempo do que o servidor da frente a guarda. Com os 5 s de origem, a API fechava-a no
  // instante em que chegava um pedido novo e a pessoa via um erro sem razão (1 em cada 100 mil, visto na simulação).
  const server = app.getHttpServer() as { keepAliveTimeout: number; headersTimeout: number };
  server.keepAliveTimeout = 125_000; server.headersTimeout = 130_000;
  logger.log(`LPS Vendas API em http://localhost:${port}${prefix ? '/' + prefix : ''}`);

  // Render grátis: a API visita-se a si própria para nunca adormecer (só no Render).
  if (startKeepAwake(process.env.RENDER_EXTERNAL_URL, { log: (m) => logger.warn(m) })) {
    logger.log('Keep-awake ligado: a API chama o seu endereço público de 9 em 9 minutos.');
  }
}

void bootstrap();
