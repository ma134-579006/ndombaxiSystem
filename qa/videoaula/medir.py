"""Nota de naturalidade (UTMOS, 1 a 5) e palavras certas (Whisper) de cada amostra."""
import sys, pathlib, re, unicodedata, torch, librosa
from faster_whisper import WhisperModel
import importlib.util
src = pathlib.Path(__file__).with_name("vozes.py").read_text(encoding="utf-8"); FALAS = eval(re.search(r"FALAS = (\[.*?\])\n", src, re.S).group(1)); 
n = lambda t: re.sub(r"[^a-z0-9 ]", " ", unicodedata.normalize("NFD", t.lower()).encode("ascii", "ignore").decode()).split()
alvo = n(" ".join(FALAS)); W = WhisperModel("medium", device="cpu", compute_type="int8"); mos = torch.hub.load("tarepan/SpeechMOS:v1.2.0", "utmos22_strong", trust_repo=True, skip_validation=True)
def erro(a, b):
    d = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        p, d[0] = d[0], i
        for j, y in enumerate(b, 1): p, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, p + (x != y))
    return d[-1] / len(a)
for f in sorted(pathlib.Path(sys.argv[1]).rglob("*.wav")):
    y, sr = librosa.load(f, sr=None, mono=True); nota = float(mos(torch.from_numpy(y).unsqueeze(0), sr)); seg, info = W.transcribe(librosa.resample(y, orig_sr=sr, target_sr=16000).astype("float32"), language="pt"); txt = " ".join(s.text.strip() for s in seg)
    print(f"{f.stem:16} naturalidade {nota:.2f} | palavras certas {100 * (1 - erro(alvo, n(txt))):.0f} % | {len(y) / sr:.0f} s | {txt}", flush=True)
