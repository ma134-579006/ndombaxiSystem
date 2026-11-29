import { createPublicKey, createVerify, type JsonWebKey } from 'node:crypto';

/**
 * Autenticação do backup automático SEM segredo partilhado: o workflow agendado do
 * GitHub (`.github/workflows/db-backup.yml`) pede ao GitHub um token OIDC assinado e a
 * API confirma que vem MESMO desse workflow, deste repositório, no ramo `main`, por
 * agendamento ou execução manual. Um fork, um PR ou outro repositório recebem tokens com
 * outro `repository`/`workflow_ref`/`event_name` e são recusados.
 *
 * https://docs.github.com/actions/security-for-github-actions/security-hardening-your-deployments/about-security-hardening-with-openid-connect
 */
export const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
export const OIDC_AUDIENCE = 'lps-backup';
const JWKS_URL = `${OIDC_ISSUER}/.well-known/jwks`;

export interface GithubOidcClaims {
  iss: string; aud: string | string[]; exp: number; nbf?: number; iat?: number;
  repository: string; ref: string; workflow_ref: string; event_name: string; run_id: string; run_attempt?: string; sha?: string;
}

let jwksCache: { at: number; keys: (JsonWebKey & { kid?: string })[] } | null = null;
async function jwks(fetchImpl: typeof fetch): Promise<(JsonWebKey & { kid?: string })[]> {
  if (jwksCache && Date.now() - jwksCache.at < 3_600_000) return jwksCache.keys;
  const r = await fetchImpl(JWKS_URL, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`JWKS do GitHub indisponível (${r.status})`);
  const body = (await r.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
  jwksCache = { at: Date.now(), keys: body.keys ?? [] };
  return jwksCache.keys;
}

const b64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export async function verifyGithubOidc(
  token: string,
  expect: { repository: string; workflowPath: string; branch?: string },
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<GithubOidcClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Token inválido');
  const header = JSON.parse(b64url(parts[0]).toString('utf8')) as { alg?: string; kid?: string };
  if (header.alg !== 'RS256') throw new Error('Algoritmo não suportado');
  let keys = await jwks(fetchImpl);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) { jwksCache = null; keys = await jwks(fetchImpl); jwk = keys.find((k) => k.kid === header.kid); }
  if (!jwk) throw new Error('Chave do token desconhecida');
  const ok = createVerify('RSA-SHA256').update(`${parts[0]}.${parts[1]}`).verify(createPublicKey({ key: jwk, format: 'jwk' }), b64url(parts[2]));
  if (!ok) throw new Error('Assinatura inválida');
  const c = JSON.parse(b64url(parts[1]).toString('utf8')) as GithubOidcClaims;
  const sec = Math.floor(now / 1000);
  if (c.iss !== OIDC_ISSUER) throw new Error('Emissor inválido');
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.includes(OIDC_AUDIENCE)) throw new Error('Audiência inválida');
  if (!c.exp || c.exp < sec - 30) throw new Error('Token expirado');
  if (c.nbf && c.nbf > sec + 30) throw new Error('Token ainda não válido');
  const branch = expect.branch ?? 'main';
  if (c.repository !== expect.repository) throw new Error('Repositório não autorizado');
  if (c.ref !== `refs/heads/${branch}`) throw new Error('Ramo não autorizado');
  if (c.workflow_ref !== `${expect.repository}/${expect.workflowPath}@refs/heads/${branch}`) throw new Error('Workflow não autorizado');
  if (!['schedule', 'workflow_dispatch'].includes(c.event_name)) throw new Error('Evento não autorizado');
  return c;
}

/** Só para testes. */
export function __resetJwksCache(): void { jwksCache = null; }
