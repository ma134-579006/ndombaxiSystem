"""Amostras de voz para a videoaula: três vozes livres para uso comercial, a mesma fala. Mede clareza (transcreve e
compara) e naturalidade (previsão de nota humana, 1 a 5). Uso: python vozes.py <kokoro|qwen|chatterbox> <pasta>"""
import sys, pathlib, re, json, time
import numpy as np, soundfile as sf
QUAL, OUT = sys.argv[1], pathlib.Path(sys.argv[2]); OUT.mkdir(parents=True, exist_ok=True)
FALAS = ["Olá! Vou mostrar-lhe como pôr o LPS Kwanza no seu telemóvel. É rápido, e só precisa de o fazer uma vez.",
         "Em baixo, à esquerda do endereço, toque no botão com três linhas. Depois, toque em Partilhar.",
         "Pronto! O ícone já está no seu ecrã principal. A partir de agora, é só tocar e começar a comprar. Boas compras!"]
T = " ".join(FALAS); t0 = time.time()
def junta(ws, sr): z = np.zeros(int(sr * .45), np.float32); return np.concatenate([np.concatenate([np.asarray(w, np.float32).squeeze(), z]) for w in ws])
def grava(nome, w, sr): sf.write(OUT / f"{nome}.wav", w / max(1e-6, np.abs(w).max()) * .89, sr); print(nome, round(len(w) / sr, 1), "s de áudio em", round(time.time() - t0), "s", flush=True)
if QUAL == "kokoro":
    from tts_eu_pt import TTS
    tts = TTS(); grava("kokoro-pt-pt", junta([tts.say(f) for f in FALAS], 24000), 24000)
elif QUAL == "qwen":
    import torch
    from qwen_tts import Qwen3TTSModel
    m = Qwen3TTSModel.from_pretrained("Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign", device_map="cpu", dtype=torch.bfloat16)
    for nome, instr in (("qwen-amiga", "Voz feminina jovem adulta, portuguesa de Lisboa, sotaque europeu. Calorosa, suave e amigável, como uma amiga a explicar com calma e um sorriso na voz. Ritmo natural, com pequenas pausas."),
                        ("qwen-homem", "Voz masculina adulta, portuguesa de Lisboa, sotaque europeu. Calma, próxima e simpática, como quem ajuda um cliente na loja. Ritmo natural.")):
        w, sr = m.generate_voice_design(text=T, language="Portuguese", instruct=instr); grava(nome, np.asarray(w[0]), sr)
elif QUAL == "chatterbox":
    # Versão treinada só para português de Portugal (MIT). O timbre vem de uma voz de referência SINTÉTICA
    # (as das outras amostras): nunca se imita uma pessoa verdadeira.
    import shutil, torch
    from huggingface_hub import hf_hub_download as baixar
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS
    d = pathlib.Path("modelo"); d.mkdir(exist_ok=True); PT = "ResembleAI/Chatterbox-Multilingual-pt-pt"
    for repo, de, para in ((PT, "t3_pt_pt.safetensors", None), (PT, "s3gen_v3.pt", "s3gen.pt"), (PT, "grapheme_mtl_merged_expanded_v1.json", None), ("ResembleAI/chatterbox", "ve.pt", None), ("ResembleAI/chatterbox", "conds.pt", None)):
        alvo = d / (para or de); alvo.exists() or alvo.symlink_to(baixar(repo, de))
    m = ChatterboxMultilingualTTS.from_local(d, "cpu", t3_model="t3_pt_pt.safetensors")
    for ref in [None, *sorted(pathlib.Path(sys.argv[3]).glob("*.wav"))] if len(sys.argv) > 3 else [None]:
        if ref: m.prepare_conditionals(str(ref), exaggeration=.5)
        torch.manual_seed(7)
        grava("ptpt-" + (ref.stem if ref else "propria"), junta([m.generate(f, language_id="pt", exaggeration=.5, cfg_weight=.4, temperature=.7).cpu().numpy() for f in FALAS], m.sr), m.sr)
