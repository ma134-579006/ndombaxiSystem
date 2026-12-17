import React, { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { MediaStorageInput, MediaStorageView, KwanzaAdCompany, KwanzaAdInput, KwanzaAdRow, KwanzaAdSlot } from '../api/types';
import { confirmDialog, toast } from '../components/feedback';
import { Switch } from '../components/ui';
import { API_URL } from '../config';

/** Super Admin → Publicidade LPS Kwanza: topo, carrossel e faixas do marketplace. */
const SLOTS: Record<KwanzaAdSlot, string> = { HERO: 'Topo (fundo)', MAIN: 'Carrossel', MID: 'Faixa a meio', VIDEO: 'Vídeo (publicidade / tutorial — carrossel automático)' };
const TONES: Record<string, [string, string]> = {
  blue: ['Azul', '#1a24c4'], navy: ['Marinho', '#0b1846'], gold: ['Dourado', '#b7791f'], green: ['Verde', '#0f766e'], wine: ['Vinho', '#831843'],
};
const EMPTY: KwanzaAdInput = { slot: 'MAIN', title: '', subtitle: '', buttonLabel: '', link: '', tone: 'blue', sortOrder: 0, active: true };
const MAX = 2 * 1024 * 1024;

const readImage = (f: File) => new Promise<string>((ok, bad) => {
  if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { bad(new Error('Use PNG, JPEG ou WebP.')); return; }
  if (f.size > MAX) { bad(new Error('Máximo 2 MB.')); return; }
  const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => bad(new Error('Não foi possível ler a imagem.')); r.readAsDataURL(f);
});

/** Vídeo tutorial (MP4/WebM até 35 MB): o servidor envia-o sozinho para o Cloudflare R2. */
const VIDEO_MAX = 35 * 1024 * 1024;
const readVideo = (f: File) => new Promise<string>((ok, bad) => {
  if (!/^video\/(mp4|webm)$/.test(f.type)) { bad(new Error('Use um vídeo MP4 ou WebM.')); return; }
  if (f.size > VIDEO_MAX) { bad(new Error('Máximo 35 MB.')); return; }
  const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => bad(new Error('Não foi possível ler o vídeo.')); r.readAsDataURL(f);
});

/**
 * Empresa dona do anúncio — só empresas já registadas (pesquisa por nome, código ou NIF).
 * O 2.º ecrã da caixa dessa empresa passa a mostrar só os anúncios dela; no LPS Kwanza aparecem todos.
 */
function CompanyPicker({ value, onChange }: { value: KwanzaAdCompany | null; onChange(c: KwanzaAdCompany | null): void }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<KwanzaAdCompany[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = window.setTimeout(() => { api.kwanzaAds.companies(q).then((r) => { if (live) setList(r); }).catch(() => { if (live) setList([]); }); }, 220);
    return () => { live = false; window.clearTimeout(t); };
  }, [q, open]);
  const pick = (c: KwanzaAdCompany | null) => { onChange(c); setOpen(false); setQ(''); };
  return (
    <div className="field ka-co">
      {value && !open ? <span className="label" id="ka-co-l">Empresa</span> : <label htmlFor="ka-co-q">Empresa</label>}
      {value && !open ? (
        <div className="ka-co-sel" role="group" aria-labelledby="ka-co-l">
          <span className="ka-co-av" aria-hidden="true">{value.name.trim().charAt(0).toUpperCase()}</span>
          <span className="ka-co-t"><b>{value.name}</b><small>{value.code}{value.nif ? ` · NIF ${value.nif}` : ''}</small></span>
          <button type="button" className="btn ghost" onClick={() => setOpen(true)}>Trocar</button>
          <button type="button" className="btn ghost" onClick={() => pick(null)} aria-label="Retirar a empresa">×</button>
        </div>
      ) : (
        <>
          <input id="ka-co-q" type="search" autoComplete="off" placeholder="Pesquisar empresa (nome, código ou NIF)" value={q}
            onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
            role="combobox" aria-expanded={open} aria-controls="ka-co-list" />
          {open ? (
            <ul id="ka-co-list" className="ka-co-list" role="listbox" aria-label="Empresas">
              {list === null ? <li className="muted">A procurar…</li> : list.length === 0 ? <li className="muted">Nenhuma empresa encontrada.</li> : list.map((c) => (
                <li key={c.id} role="option" aria-selected={value?.id === c.id}>
                  <button type="button" onClick={() => pick(c)}>
                    <span className="ka-co-av" aria-hidden="true">{c.name.trim().charAt(0).toUpperCase()}</span>
                    <span className="ka-co-t"><b>{c.name}</b><small>{c.code}{c.nif ? ` · NIF ${c.nif}` : ''}{c.status && c.status !== 'ACTIVE' ? ` · ${c.status}` : ''}</small></span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Cloudflare R2: onde ficam as imagens do LPS Kwanza. */
function MediaStorage() {
  const [v, setV] = useState<MediaStorageView | null>(null);
  const [d, setD] = useState<MediaStorageInput>({ enabled: false, accountId: '', bucket: '', publicBase: '', accessKeyId: '' });
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const fill = (x: MediaStorageView) => { setV(x); setD({ enabled: x.enabled, accountId: x.accountId, bucket: x.bucket, publicBase: x.publicBase, accessKeyId: x.accessKeyId }); };
  useEffect(() => { api.mediaStorage.get().then(fill).catch((e) => toast.error(e instanceof ApiError ? e.message : 'Falha ao carregar.')); }, []);
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (e) { toast.error(e instanceof ApiError ? e.message : 'Operação falhou.'); } finally { setBusy(false); } };
  const save = (p: Partial<MediaStorageInput> = {}) => run(async () => { fill(await api.mediaStorage.save({ ...d, ...p, secret: secret || undefined })); setSecret(''); toast.success('Guardado.'); });
  const f = (k: 'accountId' | 'bucket' | 'publicBase' | 'accessKeyId', label: string) => <div className="field"><label htmlFor={`r2-${k}`}>{label}</label><input id={`r2-${k}`} autoComplete="off" value={d[k]} onChange={(e) => setD({ ...d, [k]: e.target.value })} /></div>;
  return (
    <div className="fx-card">
      <div className="fx-card-h"><h3>Armazenamento · Cloudflare R2</h3><Switch checked={d.enabled} onChange={(x) => void save({ enabled: x })} /></div>
      {v ? <EspacoR2 v={v} /> : null}
      <div className="fx-grid" style={{ marginTop: 12 }}>
        {f('accountId', 'Account ID')}{f('bucket', 'Bucket')}{f('publicBase', 'Endereço público (https://…)')}{f('accessKeyId', 'Access Key ID')}
        <div className="field"><label htmlFor="r2-secret">Secret Access Key{v?.hasSecret ? ' (definida)' : ''}</label><input id="r2-secret" type="password" autoComplete="new-password" value={secret} onChange={(e) => setSecret(e.target.value)} /></div>
      </div>
      {v?.enabled ? <p className="muted" style={{ marginTop: 10 }}>Automático: todas as imagens, vídeos e documentos passam sozinhos para o R2 (os novos logo ao gravar; os antigos em segundo plano, automaticamente), sem ser preciso carregar em nada.</p> : null}
      <div className="fx-actions">
        <button className="btn primary" disabled={busy} onClick={() => void save()}>Guardar</button>
        <button className="btn ghost" disabled={busy || !v?.hasSecret} onClick={() => void run(async () => { const r = await api.mediaStorage.test(); if (r.ok) toast.success(r.message); else toast.error(r.message); })}>Testar</button>
      </div>
    </div>
  );
}

export function KwanzaAdsAdmin() {
  const [rows, setRows] = useState<KwanzaAdRow[] | null>(null);
  const [edit, setEdit] = useState<{ id: string | null; d: KwanzaAdInput; preview: string | null; vid?: string | null; company?: KwanzaAdCompany | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast.error(e instanceof ApiError || e instanceof Error ? e.message : 'Operação falhou.'); } finally { setBusy(false); }
  };
  useEffect(() => { void run(async () => setRows(await api.kwanzaAds.list())); }, []);
  const inputOf = ({ id: _id, image: _image, video: _video, company: _company, ...d }: KwanzaAdRow): KwanzaAdInput => d;
  const set = (p: Partial<KwanzaAdInput>) => setEdit((e) => (e ? { ...e, d: { ...e.d, ...p } } : e));
  const save = () => run(async () => {
    if (!edit) return;
    if (!edit.d.title.trim()) throw new Error('Indique o título.');
    setRows(edit.id ? await api.kwanzaAds.update(edit.id, edit.d) : await api.kwanzaAds.create(edit.d));
    setEdit(null); toast.success('Anúncio guardado.');
  });

  return (
    <div className="fx-wrap">
      <div className="fx-card">
        <div className="fx-card-h"><h3>Publicidade LPS Kwanza</h3><button className="btn primary" disabled={busy} onClick={() => setEdit({ id: null, d: { ...EMPTY, sortOrder: rows?.length ?? 0 }, preview: null })}>Novo anúncio</button></div>
        {rows === null ? 'A carregar…' : rows.length === 0 ? 'Nenhum anúncio.' : rows.map((r) => (
          <div key={r.id} className="fe-doc">
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', minWidth: 0, flexWrap: 'wrap' }}>
              <span style={{ width: 96, height: 54, borderRadius: 8, overflow: 'hidden', background: TONES[r.tone]?.[1], flex: 'none' }}>{r.image ? <img src={/^https:\/\//.test(r.image) ? r.image : `${API_URL}${r.image}`} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : r.video ? <video src={r.video} muted playsInline preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : null}</span>
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}><b>{r.title}</b><small style={{ display: 'block' }}>{r.company ? <b>{r.company.name} · </b> : 'LPS Kwanza · '}{r.video ? 'Vídeo · ' : r.image ? 'Imagem · ' : ''}{SLOTS[r.slot]} · ordem {r.sortOrder}{r.link ? ` · ${r.link}` : ''}</small></span>
            </div>
            <div className="fe-doc-a">
              <Switch checked={r.active} onChange={(v) => void run(async () => setRows(await api.kwanzaAds.update(r.id, { ...inputOf(r), active: v })))} />
              <button className="btn ghost" disabled={busy} onClick={() => setEdit({ id: r.id, d: inputOf(r), company: r.company, preview: r.image ? (/^https:\/\//.test(r.image) ? r.image : `${API_URL}${r.image}`) : null, vid: r.video })}>Editar</button>
              <button className="btn ghost" disabled={busy} onClick={() => void run(async () => { if (await confirmDialog({ message: `Apagar o anúncio «${r.title}»?` })) setRows(await api.kwanzaAds.remove(r.id)); })}>Apagar</button>
            </div>
          </div>
        ))}
      </div>
      {edit ? (
        <div className="fx-card">
          <div className="fx-card-h"><h3>{edit.id ? 'Editar anúncio' : 'Novo anúncio'}</h3></div>
          <div className="fx-grid">
            <CompanyPicker value={edit.company ?? null} onChange={(c) => setEdit((x) => (x ? { ...x, company: c, d: { ...x.d, companyId: c ? c.id : null } } : x))} />
            <div className="field"><label htmlFor="ka-slot">Posição</label><select id="ka-slot" value={edit.d.slot} onChange={(e) => set({ slot: e.target.value as KwanzaAdSlot })}>{Object.entries(SLOTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div className="field"><label htmlFor="ka-title">Título</label><input id="ka-title" maxLength={90} value={edit.d.title} onChange={(e) => set({ title: e.target.value })} /></div>
            <div className="field"><label htmlFor="ka-sub">Texto</label><input id="ka-sub" maxLength={180} value={edit.d.subtitle} onChange={(e) => set({ subtitle: e.target.value })} /></div>
            <div className="field"><label htmlFor="ka-btn">Botão</label><input id="ka-btn" maxLength={30} value={edit.d.buttonLabel} onChange={(e) => set({ buttonLabel: e.target.value })} /></div>
            <div className="field"><label htmlFor="ka-link">Ligação (https://… ou #/…)</label><input id="ka-link" maxLength={400} value={edit.d.link} onChange={(e) => set({ link: e.target.value })} /></div>
            <div className="field"><label htmlFor="ka-tone">Cor</label><select id="ka-tone" value={edit.d.tone} onChange={(e) => set({ tone: e.target.value })}>{Object.entries(TONES).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select></div>
            <div className="field"><label htmlFor="ka-ord">Ordem</label><input id="ka-ord" type="number" min={0} max={999} value={edit.d.sortOrder} onChange={(e) => set({ sortOrder: Math.max(0, Math.min(999, Math.trunc(Number(e.target.value) || 0))) })} /></div>
            <div className="field"><label htmlFor="ka-img">Imagem ou vídeo (PNG, JPEG, WebP · 2 MB · MP4, WebM · 35 MB)</label><input id="ka-img" type="file" accept="image/png,image/jpeg,image/webp,video/mp4,video/webm" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void run(async () => {
              // Vídeo → Cloudflare R2 (a imagem, se houver, fica como capa); imagem → cartaz ou capa.
              if (f.type.startsWith('video/')) { const video = await readVideo(f); setEdit((x) => (x ? { ...x, d: { ...x.d, video }, vid: URL.createObjectURL(f) } : x)); return; }
              const image = await readImage(f); setEdit((x) => (x ? { ...x, d: { ...x.d, image }, preview: image } : x));
            }); }} /></div>
          </div>
          {edit.vid ? <video src={edit.vid} controls playsInline preload="metadata" style={{ display: 'block', width: '100%', maxWidth: 260, maxHeight: 460, borderRadius: 12, marginTop: 12, background: '#000' }} /> : null}
          {edit.preview ? <img src={edit.preview} alt="" style={{ width: '100%', maxHeight: 260, objectFit: 'cover', borderRadius: 12, marginTop: 12 }} /> : null}
          <div className="fx-actions">
            <button className="btn primary" disabled={busy} onClick={() => void save()}>Guardar</button>
            {edit.preview ? <button className="btn ghost" disabled={busy} onClick={() => setEdit({ ...edit, d: { ...edit.d, image: '' }, preview: null })}>Retirar imagem</button> : null}
            {edit.vid ? <button className="btn ghost" disabled={busy} onClick={() => setEdit({ ...edit, d: { ...edit.d, video: '' }, vid: null })}>Retirar vídeo</button> : null}
            <button className="btn ghost" disabled={busy} onClick={() => setEdit(null)}>Cancelar</button>
          </div>
        </div>
      ) : null}
      <MediaStorage />
    </div>
  );
}


/** Tamanho legível: KB, MB ou GB. */
function tamanho(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(0, Math.round(n / 1024))} KB`;
}

/** Espaço usado no R2 face ao plano gratuito (10 GB), por tipo, e os ficheiros mais recentes. */
function EspacoR2({ v }: { v: MediaStorageView }) {
  const livre = v.freeBytes ?? 10 * 1024 ** 3;
  const pct = Math.min(100, (v.bytes / livre) * 100);
  const cor = pct >= 100 ? 'var(--nx-danger, #dc2626)' : pct >= 80 ? 'var(--nx-warning, #b45309)' : 'var(--nx-success, #15803d)';
  const k = v.byKind;
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div className="fx-meta">
        <div><small>Ficheiros no R2</small><b>{v.objects}</b></div>
        <div><small>Espaço usado</small><b>{tamanho(v.bytes)} de {tamanho(livre)} grátis</b></div>
        <div><small>Por enviar</small><b>{v.pending}</b></div>
      </div>
      <div role="progressbar" aria-label="Espaço usado no R2" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}
        style={{ height: 10, borderRadius: 999, background: 'color-mix(in srgb, var(--nx-text-muted, #64748b) 20%, transparent)', overflow: 'hidden' }}>
        <div style={{ width: `${Math.max(pct, v.bytes > 0 ? 1 : 0)}%`, height: '100%', background: cor, borderRadius: 999 }} />
      </div>
      {pct >= 80 ? (
        // Espaço grátis quase/totalmente cheio: leva direto à faturação do Cloudflare
        // (o R2 continua a guardar; o excedente é cobrado por GB).
        <a className="btn primary" style={{ justifySelf: 'start' }} target="_blank" rel="noreferrer"
          href={`https://dash.cloudflare.com/${encodeURIComponent(v.accountId || '')}/billing`}>Atualizar plano</a>
      ) : null}
      <small style={{ color: cor, fontWeight: 600 }}>
        {pct >= 100 ? 'Passou dos 10 GB grátis: o excedente custa cerca de 0,015 USD por GB/mês (sem custos de download).'
          : pct >= 80 ? `Atenção: ${pct.toFixed(0)}% do espaço grátis usado.`
            : `${pct.toFixed(pct < 1 ? 2 : 0)}% do espaço grátis usado.`}
      </small>
      {k ? (
        <div className="fx-meta">
          <div><small>Imagens</small><b>{k.imagens.count} · {tamanho(k.imagens.bytes)}</b></div>
          <div><small>Vídeos</small><b>{k.videos.count} · {tamanho(k.videos.bytes)}</b></div>
          <div><small>Documentos</small><b>{k.documentos.count} · {tamanho(k.documentos.bytes)}</b></div>
        </div>
      ) : null}
      {v.recent && v.recent.length > 0 ? (
        <details>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Ficheiros mais recentes ({v.recent.length})</summary>
          <div style={{ display: 'grid', gap: 6, marginTop: 8, maxHeight: 280, overflow: 'auto' }}>
            {v.recent.map((r) => (
              <div key={r.name} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto auto', gap: 10, alignItems: 'center', fontSize: 13 }}>
                {r.url
                  ? <a href={r.url} target="_blank" rel="noreferrer" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name.split('/').pop()}</a>
                  : <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name.split('/').pop()}</span>}
                <span className="muted">{r.kind}</span>
                <b>{tamanho(r.bytes)}</b>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}
