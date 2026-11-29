import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { Transform } from 'node:stream';

/**
 * Cifra dos backups AUTOMÁTICOS (os que ficam guardados no GitHub, que é público):
 * AES-256-GCM com uma chave derivada da palavra-passe do backup (PBKDF2-SHA256).
 * Sem a palavra-passe o ficheiro é inútil.
 *
 * Formato (.sql.gz.lpsbk):
 *   "LPSBK1" (6 bytes) ‖ sal (16) ‖ iv (12) ‖ texto cifrado ‖ etiqueta GCM (16)
 * O texto em claro é o .sql.gz. A página do Super Admin (e `scripts/decifrar-backup.mjs`)
 * decifra com a mesma palavra-passe — no navegador, com WebCrypto (o formato
 * "texto cifrado ‖ etiqueta" é o que o AES-GCM do WebCrypto espera).
 */
export const BACKUP_MAGIC = Buffer.from('LPSBK1', 'ascii');
export const PBKDF2_ITER = 310_000;

export function deriveBackupKey(passphrase: string, salt: Buffer): Buffer {
  return pbkdf2Sync(passphrase, salt, PBKDF2_ITER, 32, 'sha256');
}

/** Transform que cifra o que passar por ele e escreve o cabeçalho e a etiqueta no fim. */
export function encryptingStream(passphrase: string): Transform {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveBackupKey(passphrase, salt), iv);
  let headerSent = false;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      try {
        if (!headerSent) { this.push(Buffer.concat([BACKUP_MAGIC, salt, iv])); headerSent = true; }
        const out = cipher.update(chunk);
        if (out.length) this.push(out);
        cb();
      } catch (e) { cb(e as Error); }
    },
    flush(cb) {
      try {
        if (!headerSent) this.push(Buffer.concat([BACKUP_MAGIC, salt, iv]));
        const fin = cipher.final();
        if (fin.length) this.push(fin);
        this.push(cipher.getAuthTag());
        cb();
      } catch (e) { cb(e as Error); }
    },
  });
}
