/**
 * DIRETÓRIO DE UTILIZADORES de todas as empresas: e-mail e telemóvel → empresa.
 *
 * Cada empresa tem o seu esquema, por isso «de que empresa é este e-mail?» obrigava a abrir
 * a tabela `users` de TODAS. Com muitas empresas o login ficava lento e, no caso do e-mail,
 * só se procurava nas primeiras 100: os funcionários das seguintes não conseguiam entrar.
 *
 * A tabela é mantida por um GATILHO em cada `users` (e não pelo código da API): criar,
 * mudar de e-mail, desativar ou apagar um utilizador — pela gestão, pela sincronização do
 * posto ou por SQL — atualiza-a na mesma transação. Guarda só o necessário para encontrar a
 * empresa; senhas e PIN continuam apenas no esquema de cada uma.
 *
 * Uma empresa só conta como pronta depois de o gatilho existir e as linhas estarem copiadas
 * (`user_directory_ready`). Até lá continua a ser consultada diretamente, como antes.
 *
 * Fica no esquema `public` porque o Prisma só gere o `nexus_public` (como `wa_status`).
 */
import { PHONE9_SQL } from '../common/phone';

const phone9 = (row: string): string => PHONE9_SQL.replace('coalesce(phone', `coalesce(${row}phone`);

/** Tabelas e função partilhadas. Idempotente. */
export const USER_DIRECTORY_GLOBAL: string[] = [
  `CREATE TABLE IF NOT EXISTS public.user_directory (
     schema_name TEXT NOT NULL, user_id UUID NOT NULL, email TEXT, phone9 TEXT, is_active BOOLEAN NOT NULL,
     PRIMARY KEY (schema_name, user_id))`,
  `CREATE INDEX IF NOT EXISTS user_directory_email_idx ON public.user_directory (email)`,
  `CREATE INDEX IF NOT EXISTS user_directory_email_lower_idx ON public.user_directory (lower(email))`,
  `CREATE INDEX IF NOT EXISTS user_directory_phone_idx ON public.user_directory (phone9)`,
  `CREATE TABLE IF NOT EXISTS public.user_directory_ready (schema_name TEXT PRIMARY KEY, ready_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE OR REPLACE FUNCTION public.user_directory_sync() RETURNS trigger LANGUAGE plpgsql AS $d$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.user_directory WHERE schema_name = TG_TABLE_SCHEMA AND user_id = OLD.id;
    RETURN NULL;
  END IF;
  INSERT INTO public.user_directory (schema_name, user_id, email, phone9, is_active)
  VALUES (TG_TABLE_SCHEMA, NEW.id, NEW.email, ${phone9('NEW.')}, NEW.is_active)
  ON CONFLICT (schema_name, user_id) DO UPDATE SET email = EXCLUDED.email, phone9 = EXCLUDED.phone9, is_active = EXCLUDED.is_active;
  RETURN NULL;
END $d$`,
];

/** Liga uma empresa ao diretório: gatilho + cópia do que já existe. Correr numa só transação. */
export function userDirectoryTenant(schema: string): string[] {
  const t = `"${schema}"."users"`;
  return [
    // O bloqueio impede que um utilizador criado a meio da cópia fique de fora.
    `LOCK TABLE ${t} IN SHARE ROW EXCLUSIVE MODE`,
    `DROP TRIGGER IF EXISTS user_directory_sync ON ${t}`,
    `CREATE TRIGGER user_directory_sync AFTER INSERT OR DELETE OR UPDATE OF email, phone, is_active ON ${t} FOR EACH ROW EXECUTE FUNCTION public.user_directory_sync()`,
    `DELETE FROM public.user_directory WHERE schema_name = '${schema}'`,
    `INSERT INTO public.user_directory (schema_name, user_id, email, phone9, is_active) SELECT '${schema}', u.id, u.email, ${phone9('u.')}, u.is_active FROM ${t} u`,
    `INSERT INTO public.user_directory_ready (schema_name) VALUES ('${schema}') ON CONFLICT (schema_name) DO NOTHING`,
  ];
}

/** Empresa removida: sai do diretório. */
export const userDirectoryDrop = (schema: string): string[] => [
  `DELETE FROM public.user_directory WHERE schema_name = '${schema}'`,
  `DELETE FROM public.user_directory_ready WHERE schema_name = '${schema}'`,
];

/**
 * Empresas ainda por ligar: sem registo de prontas OU sem o gatilho (ex.: base reposta de um
 * backup antigo). Uma só consulta para todas.
 */
export const USER_DIRECTORY_PENDING = `
  SELECT n.nspname AS schema_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relname = 'users' AND c.relkind = 'r' AND n.nspname LIKE 'tenant\\_%'
     AND (NOT EXISTS (SELECT 1 FROM public.user_directory_ready r WHERE r.schema_name = n.nspname)
       OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgname = 'user_directory_sync'))
   ORDER BY 1`;
