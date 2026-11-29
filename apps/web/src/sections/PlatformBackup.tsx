import React, { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { PlatformBackupOverview } from '../api/types';
import { confirmDialog, toast } from '../components/feedback';
import { Switch } from '../components/ui';

/**
 * Super Admin → Backup da base de dados.
 *  • Descarregar AGORA o backup completo de toda a base (Aiven): todos os esquemas,
 *    tabelas e dados de todas as empresas, num .sql.gz que se repõe com psql.
 *  • Backup automático diário: um workflow agendado do GitHub verifica de hora a hora se
 *    o backup do dia já foi feito e, se não, fá-lo — sem ninguém entrar no sistema. Fica
 *    guardado no GitHub CIFRADO com a palavra-passe definida aqui (o repositório é público).
 *  • Abrir um backup automático: decifra o ficheiro no próprio navegador.
 */

const MAGIC = 'LPSBK1';
const ITER = 310_000;

function fmtSize(n: number): string {
  if (!n) return '—';
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
const fmtDate = (s: string | null) => (s ? new Date(s).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' }) : '—');

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Decifra um .lpsbk (AES-256-GCM, chave PBKDF2-SHA256 da palavra-passe) — igual à API. */
async function decryptBackup(file: File, passphrase: string): Promise<Blob> {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (new TextDecoder().decode(buf.subarray(0, 6)) !== MAGIC) throw new Error('Este ficheiro não é um backup automático do LPS Vendas.');
  const salt = buf.subarray(6, 22);
  const iv = buf.subarray(22, 34);
  const data = buf.subarray(34);
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
    return new Blob([plain], { type: 'application/gzip' });
  } catch {
    throw new Error('Palavra-passe errada ou ficheiro danificado.');
  }
}

export function PlatformBackup() {
  const [ov, setOv] = useState<PlatformBackupOverview | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [encFile, setEncFile] = useState<File | null>(null);
  const [encPass, setEncPass] = useState('');

  const load = () => api.platformBackup.overview().then(setOv).catch((e) => toast.error(e instanceof ApiError ? e.message : 'Falha ao carregar.'));
  useEffect(() => { void load(); }, []);

  const guard = async (fn: () => Promise<void>, ok?: string) => {
    setBusy(true);
    try { await fn(); if (ok) toast.success(ok); }
    catch (e) { toast.error(e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Operação falhou.'); }
    finally { setBusy(false); }
  };

  const downloadNow = async () => {
    setDownloading(true);
    try {
      const blob = await api.platformBackup.download();
      const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(/:/g, '');
      saveBlob(blob, `lps-backup-completo-${stamp}.sql.gz`);
      toast.success('Backup completo descarregado.');
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Falha no backup.');
    } finally {
      setDownloading(false);
      void load();
    }
  };

  const savePass = () => guard(async () => {
    if (pass.trim().length < 12) throw new Error('Mínimo de 12 caracteres.');
    if (pass !== pass2) throw new Error('As palavras-passe não coincidem.');
    if (ov?.hasPassphrase) {
      const ok = await confirmDialog({ message: 'Trocar a palavra-passe? Os backups automáticos antigos continuam a abrir só com a palavra-passe antiga.' });
      if (!ok) return;
    }
    setOv(await api.platformBackup.settings({ passphrase: pass }));
    setPass(''); setPass2('');
  }, 'Palavra-passe guardada.');

  const toggleAuto = (on: boolean) => guard(async () => { setOv(await api.platformBackup.settings({ autoEnabled: on })); }, on ? 'Backup automático diário ligado.' : 'Backup automático desligado.');

  const openEncrypted = () => guard(async () => {
    if (!encFile) throw new Error('Escolha o ficheiro .lpsbk.');
    const blob = await decryptBackup(encFile, encPass);
    saveBlob(blob, encFile.name.replace(/\.lpsbk$/i, '') || 'lps-backup.sql.gz');
    setEncPass('');
  }, 'Backup decifrado e descarregado.');

  if (!ov) return <div className="fx-card">A carregar…</div>;
  const running = ov.runs.some((r) => r.status === 'RUNNING');

  return (
    <div className="fx-wrap">
      <div className="fx-card">
        <div className="fx-card-h">
          <h3>Backup completo da base de dados</h3>
        </div>
        <div className="fx-actions">
          <button className="btn primary" disabled={downloading} onClick={() => void downloadNow()}>
            {downloading ? 'A gerar o backup…' : 'Descarregar backup completo agora'}
          </button>
        </div>
      </div>

      <div className="fx-card">
        <div className="fx-card-h">
          <h3>Backup automático diário</h3>
          <span className={`fx-badge ${ov.autoEnabled ? (ov.overdue ? 'bad' : 'ok') : 'off'}`}>
            <span className={`fx-dot ${ov.autoEnabled ? (ov.overdue ? 'bad' : 'ok') : 'off'}`} />
            {ov.autoEnabled ? (ov.overdue ? 'Ligado · sem backup nas últimas 26 h' : 'Ligado') : 'Desligado'}
          </span>
        </div>
        <div className="fx-meta">
          <div><small>Último backup automático</small><b>{fmtDate(ov.lastAutoOkAt)}</b></div>
          <div><small>Palavra-passe</small><b>{ov.hasPassphrase ? 'Definida' : 'Por definir'}</b></div>
          <div><small>Alterado por</small><b>{ov.updatedBy ? `${ov.updatedBy} · ${fmtDate(ov.updatedAt)}` : '—'}</b></div>
        </div>
        <div className="fx-grid" style={{ marginTop: 12 }}>
          <div className="field">
            <label>Palavra-passe dos backups automáticos (mín. 12)</label>
            <input type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
          </div>
          <div className="field">
            <label>Repetir a palavra-passe</label>
            <input type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} />
          </div>
        </div>
        <div className="fx-actions">
          <button className="btn" disabled={busy || !pass} onClick={() => void savePass()}>Guardar palavra-passe</button>
          <label className="fx-switch-row" style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
            <Switch checked={ov.autoEnabled} onChange={(v) => void toggleAuto(v)} />
            <span>Backup automático todos os dias</span>
          </label>
        </div>
      </div>

      <div className="fx-card">
        <div className="fx-card-h">
          <h3>Abrir backup automático (.lpsbk)</h3>
        </div>
        <div className="fx-grid">
          <div className="field">
            <label>Ficheiro</label>
            <input type="file" accept=".lpsbk,application/octet-stream" onChange={(e) => setEncFile(e.target.files?.[0] ?? null)} />
          </div>
          <div className="field">
            <label>Palavra-passe</label>
            <input type="password" autoComplete="off" value={encPass} onChange={(e) => setEncPass(e.target.value)} />
          </div>
        </div>
        <div className="fx-actions">
          <button className="btn" disabled={busy || !encFile || !encPass} onClick={() => void openEncrypted()}>Decifrar e descarregar</button>
        </div>
      </div>

      <div className="fx-card">
        <div className="fx-card-h">
          <h3>Histórico</h3>
          <button className="btn ghost" disabled={busy} onClick={() => void load()}>{running ? 'A correr… atualizar' : 'Atualizar'}</button>
        </div>
        {ov.runs.length === 0 ? <div className="fx-empty">—</div> : (
          <div className="fx-list">
            {ov.runs.map((r) => (
              <div key={r.id} className="fe-doc">
                <div>
                  <b>{r.kind === 'AUTO' ? 'Automático' : 'Descarga manual'}</b>
                  <small style={{ display: 'block' }}>
                    {fmtDate(r.startedAt)} · {fmtSize(r.sizeBytes)} · {r.tables.toLocaleString('pt-PT')} tabelas · {r.rows.toLocaleString('pt-PT')} linhas{r.by ? ` · ${r.by}` : ''}
                  </small>
                  {r.error ? <small style={{ display: 'block', color: r.status === 'FAILED' ? 'var(--danger)' : 'var(--muted)' }}>{r.error}</small> : null}
                </div>
                <div className="fe-doc-a">
                  <span className={`fx-badge ${r.status === 'OK' ? 'ok' : r.status === 'FAILED' ? 'bad' : 'off'}`}>
                    <span className={`fx-dot ${r.status === 'OK' ? 'ok' : r.status === 'FAILED' ? 'bad' : 'off'}`} />
                    {r.status === 'OK' ? 'Feito' : r.status === 'FAILED' ? 'Falhou' : 'A correr'}
                  </span>
                  {r.location ? <a className="btn ghost" href={r.location} target="_blank" rel="noreferrer">Ficheiro no GitHub</a> : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
