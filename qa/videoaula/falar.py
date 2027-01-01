"""Narração da videoaula. Cada frase é dita várias vezes e fica a que soa mais natural (UTMOS) entre as que têm as palavras
todas certas (Whisper). O timbre é o de qa/videoaula/voz.wav, uma voz inventada por computador: não imita ninguém.
Uso: python falar.py frases.json <pasta> <parte> <partes>"""
import sys, json, pathlib, re, unicodedata, time
import numpy as np, soundfile as sf, torch, librosa
from modelo_pt import carregar
from faster_whisper import WhisperModel
F, OUT, P, N = json.load(open(sys.argv[1], encoding="utf-8")), pathlib.Path(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]); OUT.mkdir(parents=True, exist_ok=True)
AQUI = pathlib.Path(__file__).parent; m = carregar(); m.prepare_conditionals(str(AQUI / "voz.wav"), exaggeration=.5)
W = WhisperModel("small", device="cpu", compute_type="int8"); mos = torch.hub.load("tarepan/SpeechMOS:v1.2.0", "utmos22_strong", trust_repo=True, skip_validation=True)
def pal(t):
    t = unicodedata.normalize("NFD", t.lower()).encode("ascii", "ignore").decode(); t = re.sub(r"[^a-z0-9 ]", " ", t)
    return re.sub(r"\b(ele pe esse|l p s|elepes\w*|ele pes\w*)\b", "lps", re.sub(r"\b[ck]u?wanza\b|\bcuanza\b|\bquanza\b", "kwanza", re.sub(r" +", " ", t))).split()
def erro(a, b):
    l = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        p, l[0] = l[0], i
        for j, y in enumerate(b, 1): p, l[j] = l[j], min(l[j] + 1, l[j - 1] + 1, p + (x != y))
    return l[-1] / max(1, len(a))
for i, (k, fala) in enumerate(sorted(F.items())):
    if i % N != P: continue
    melhor = None; t0 = time.time()
    for s in range(6):
        torch.manual_seed(100 + s); y = m.generate(fala, language_id="pt", exaggeration=.5, cfg_weight=.4, temperature=.65).cpu().numpy().squeeze()
        y, _ = librosa.effects.trim(y, top_db=38, frame_length=1024, hop_length=256)
        sf.write("t.wav", y, m.sr); seg, _ = W.transcribe(librosa.resample(y, orig_sr=m.sr, target_sr=16000).astype(np.float32), language="pt", initial_prompt="LPS Kwanza, LPS Loja, LPS Vendas, LPS Caixa, Safari, Chrome, Dock."); txt = " ".join(x.text.strip() for x in seg)
        e = erro(pal(fala), pal(txt)); nota = float(mos(torch.from_numpy(y).unsqueeze(0), m.sr)); cps = len(fala) / (len(y) / m.sr)
        pontos = nota - 6 * e - (1.5 if not 9 < cps < 21 else 0) # fala arrastada ou atropelada também não serve
        print(f"  {k} t{s} erro {e:.2f} nota {nota:.2f} {cps:.0f} letras/s | {txt}", flush=True)
        if melhor is None or pontos > melhor[0]: melhor = (pontos, e, nota, y, txt)
        if s >= 2 and melhor[1] <= .05 and melhor[2] > 3.6: break
    _, e, nota, y, txt = melhor; z = np.zeros(int(m.sr * .04), np.float32); y = np.concatenate([z, y / np.abs(y).max() * .85, z]); sf.write(OUT / f"{k}.wav", y, m.sr, subtype="PCM_16")
    print(f"FALA {k} erro {e:.2f} nota {nota:.2f} {len(y)/m.sr:.1f}s em {time.time()-t0:.0f}s | {fala} | ouviu-se: {txt}", flush=True)
