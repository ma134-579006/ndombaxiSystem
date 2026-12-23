"""Carrega a voz de português de Portugal (Chatterbox, licença MIT)."""
import pathlib
from huggingface_hub import hf_hub_download as baixar
def carregar():
    from chatterbox.models.s3gen import S3Gen
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS
    d = pathlib.Path("modelo"); d.mkdir(exist_ok=True); PT = "ResembleAI/Chatterbox-Multilingual-pt-pt"
    for repo, de, para in ((PT, "t3_pt_pt.safetensors", None), (PT, "s3gen_v3.pt", "s3gen.pt"), (PT, "grapheme_mtl_merged_expanded_v1.json", None), ("ResembleAI/chatterbox", "ve.pt", None), ("ResembleAI/chatterbox", "conds.pt", None)):
        a = d / (para or de); a.exists() or a.symlink_to(baixar(repo, de))
    normal = S3Gen.load_state_dict
    def sem_tabelas(self, sd, strict=True, **k): # o ficheiro v3 não traz duas tabelas que o programa calcula sozinho ao arrancar
        r = normal(self, sd, strict=False, **k); assert not r.unexpected_keys and set(r.missing_keys) <= {"tokenizer._mel_filters", "tokenizer.window"}, r; return r
    S3Gen.load_state_dict = sem_tabelas
    return ChatterboxMultilingualTTS.from_local(d, "cpu", t3_model="t3_pt_pt.safetensors")
