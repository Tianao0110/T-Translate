# One GPT-SoVITS v2Pro / v2ProPlus voice for the voice host, step 2 of
# scripts/build/build-gsv-packs.js: the T2S encoder and decoders (one KV cache
# tensor per layer, sampling left to the caller), the VITS decoder, and the
# reference features computed once (prompt semantic tokens, reference
# spectrogram, speaker embedding, reference phones and their BERT features).
# CPU only; the install's tts_infer.yaml is never written.
#
#   <install>\runtime\python.exe export_voice.py --gpt X.ckpt --sovits X.pth
#       --ref-wav ref.wav --ref-text ref.txt --ref-lang en|zh --out <dir>      (cwd = <install>)
#
# Writes t2s_encoder.onnx, t2s_fsdec.onnx, t2s_sdec.onnx, vits.onnx, ref.json,
# ref_spec.f32, sv_emb.f32 and, for a reference with BERT features, ref_bert.f32.
import argparse
import json
import os
import sys

import numpy as np

G = os.getcwd()
sys.path.insert(0, G)
sys.path.insert(0, os.path.join(G, "GPT_SoVITS"))

ap = argparse.ArgumentParser()
for name in ("--gpt", "--sovits", "--ref-wav", "--ref-text", "--out"):
    ap.add_argument(name, required=True)
ap.add_argument("--ref-lang", default="en")
args = ap.parse_args()
OUT = os.path.abspath(args.out)
os.makedirs(OUT, exist_ok=True)

import torch  # noqa: E402
import torch.onnx._internal.onnx_proto_utils as _opu  # noqa: E402
from torch import nn  # noqa: E402

_opu._add_onnxscript_fn = lambda model_bytes, custom_opsets: model_bytes
torch.set_num_threads(8)

from TTS_infer_pack.TTS import TTS, TTS_Config  # noqa: E402

TTS_Config.save_configs = lambda self, *a, **k: None

ref_text = open(args.ref_text, encoding="utf-8").read().strip() if os.path.isfile(args.ref_text) else args.ref_text.strip()
tts = TTS({"custom": {
    "device": "cpu",
    "is_half": False,
    "version": "v2ProPlus",
    "t2s_weights_path": args.gpt,
    "vits_weights_path": args.sovits,
    "bert_base_path": "GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large",
    "cnhuhbert_base_path": "GPT_SoVITS/pretrained_models/chinese-hubert-base",
}})
version = tts.configs.version
if not tts.is_v2pro:
    sys.exit(f"only v2Pro / v2ProPlus voices are supported (this one is {version})")

# --- reference features -------------------------------------------------------
SPLITS = set("，。？！,.?!~:：—…")
tts.set_ref_audio(args.ref_wav)
prompt_semantic = tts.prompt_cache["prompt_semantic"].cpu().numpy().astype(np.int64)
spec, audio16k = tts.prompt_cache["refer_spec"][0]
with torch.no_grad():
    sv_emb = tts.sv_model.compute_embedding3(audio16k).float().cpu().numpy()
if ref_text[-1] not in SPLITS:
    ref_text += "." if args.ref_lang == "en" else "。"
ref_phones, ref_bert, _ = tts.text_preprocessor.segment_and_extract_feature_for_text(ref_text, args.ref_lang, version)
spec_np = spec.float().cpu().numpy().astype(np.float32)
spec_np.tofile(os.path.join(OUT, "ref_spec.f32"))
sv_emb.astype(np.float32).tofile(os.path.join(OUT, "sv_emb.f32"))
ref_bert_np = ref_bert.float().cpu().numpy().astype(np.float32)  # [1024, n]
has_bert = float(np.abs(ref_bert_np).sum()) > 0
if has_bert:
    ref_bert_np.tofile(os.path.join(OUT, "ref_bert.f32"))
ref_meta = {
    "promptSemantic": prompt_semantic.tolist(),
    "refPhones": list(map(int, ref_phones)),
    "specShape": list(spec_np.shape),
    "svEmbShape": list(sv_emb.shape),
    "sampleRate": int(tts.configs.sampling_rate),
    "version": version,
    **({"refBertShape": list(ref_bert_np.shape)} if has_bert else {}),
}
json.dump(ref_meta, open(os.path.join(OUT, "ref.json"), "w"))
print(f"reference: {len(prompt_semantic)} semantic tokens, {len(ref_phones)} phones, BERT {'yes' if has_bert else 'none'}")

# --- T2S: logits out, sampling in the caller; one KV tensor per layer ---------
import AR.models.t2s_model_onnx as t2som  # noqa: E402
from AR.models.t2s_lightning_module_onnx import Text2SemanticLightningModule as T2SOnnx  # noqa: E402
from module.models_onnx import SynthesizerTrn as SynthOnnx  # noqa: E402
from process_ckpt import load_sovits_new  # noqa: E402

_captured = {}


def _sample_stub(logits, previous_tokens, **kw):
    _captured["logits"] = logits
    return torch.argmax(logits, dim=-1, keepdim=True).to(previous_tokens.dtype), None


t2som.sample = _sample_stub
dict_s1 = torch.load(args.gpt, map_location="cpu", weights_only=False)
t2s_l = T2SOnnx(dict_s1["config"], "ojbk", is_train=False)
t2s_l.load_state_dict(dict_s1["weight"])
t2s_l.eval()
t2s = t2s_l.model
t2s.init_onnx()
L = t2s.num_layers


class FSDec(nn.Module):
    def __init__(self, dec):
        super().__init__()
        self.dec = dec

    def forward(self, x, prompt):
        _, k, v, y_emb, x_example = self.dec(x, prompt)
        return (_captured["logits"].unsqueeze(0), y_emb, x_example, *k.unbind(0), *v.unbind(0))


class SDec(nn.Module):
    def __init__(self, dec):
        super().__init__()
        self.d = dec

    def forward(self, iy, iy_emb, ix_example, *kv):
        d = self.d
        cache = {
            "all_stage": L,
            "k": [torch.cat([k, k[:1] * 0], 0) for k in kv[:L]],
            "v": [torch.cat([v, v[:1] * 0], 0) for v in kv[L:]],
            "y_emb": iy_emb,
            "first_infer": 0,
            "stage": 0,
        }
        y_emb = torch.cat([iy_emb, d.ar_audio_embedding(iy[:, -1:])], 1)
        y_pos = d.ar_audio_position(y_emb)
        xy_pos = y_pos[:, -1:]
        y_example = y_pos[:, :, 0] * 0.0
        xy_attn_mask = torch.zeros_like(torch.cat([ix_example, y_example], dim=1), dtype=torch.bool)
        xy_dec = d.h(xy_pos, mask=xy_attn_mask, cache=cache)
        logits = d.ar_predict_layer(xy_dec[:, -1])
        return (logits, y_emb, *cache["k"], *cache["v"])


kv_in = [f"k{i}" for i in range(L)] + [f"v{i}" for i in range(L)]
kv_out = [f"ok{i}" for i in range(L)] + [f"ov{i}" for i in range(L)]
with torch.no_grad():
    seq = torch.LongTensor([ref_meta["refPhones"] * 2])
    torch.onnx.export(
        t2s.onnx_encoder, (seq, torch.randn((1, 1024, seq.shape[1]))), os.path.join(OUT, "t2s_encoder.onnx"),
        input_names=["phoneme_ids", "bert"], output_names=["x"],
        dynamic_axes={"phoneme_ids": {1: "n"}, "bert": {2: "n"}, "x": {1: "n"}}, opset_version=17, dynamo=False,
    )
    x = torch.randn((1, 40, 512))
    prompt = torch.LongTensor(prompt_semantic).unsqueeze(0)
    fs = FSDec(t2s.first_stage_decoder)
    torch.onnx.export(
        fs, (x, prompt), os.path.join(OUT, "t2s_fsdec.onnx"),
        input_names=["x", "prompts"], output_names=["logits", "y_emb", "x_example", *kv_out],
        dynamic_axes={"x": {1: "n"}, "prompts": {1: "p"}, "y_emb": {1: "p"}, "x_example": {1: "n"},
                      **{name: {0: "kv"} for name in kv_out}},
        opset_version=17, dynamo=False,
    )
    out = fs(x, prompt)
    sd = SDec(t2s.stage_decoder)
    iy = torch.LongTensor([[5]])
    torch.onnx.export(
        sd, (iy, out[1], out[2], *out[3:]), os.path.join(OUT, "t2s_sdec.onnx"),
        input_names=["iy", "iy_emb", "ix_example", *kv_in], output_names=["logits", "y_emb", *kv_out],
        dynamic_axes={"iy_emb": {1: "ye"}, "ix_example": {1: "n"}, "y_emb": {1: "ye2"},
                      **{name: {0: "kv"} for name in kv_in}, **{name: {0: "kv2"} for name in kv_out}},
        opset_version=17, dynamo=False,
    )
print(f"t2s exported ({L} layers)")


# --- check: the per-layer graphs decode like GPT-SoVITS's own stacked-cache ONNX
# export, greedy over 20 steps in onnxruntime; the reference graphs are then dropped.
class FSDecRef(nn.Module):
    def __init__(self, dec):
        super().__init__()
        self.dec = dec

    def forward(self, x, prompt):
        _, k, v, y_emb, x_example = self.dec(x, prompt)
        return _captured["logits"].unsqueeze(0), k, v, y_emb, x_example


class SDecRef(nn.Module):
    def __init__(self, dec):
        super().__init__()
        self.dec = dec

    def forward(self, iy, ik, iv, iy_emb, ix_example):
        _, k, v, y_emb, logits, _ = self.dec(iy, ik, iv, iy_emb, ix_example)
        return logits, k, v, y_emb


ref_fs = os.path.join(OUT, "_ref_fsdec.onnx")
ref_sd = os.path.join(OUT, "_ref_sdec.onnx")
with torch.no_grad():
    fr = FSDecRef(t2s.first_stage_decoder)
    torch.onnx.export(
        fr, (x, prompt), ref_fs, input_names=["x", "prompts"], output_names=["logits", "k", "v", "y_emb", "x_example"],
        dynamic_axes={"x": {1: "n"}, "prompts": {1: "p"}, "k": {1: "kv"}, "v": {1: "kv"}, "y_emb": {1: "p"}, "x_example": {1: "n"}},
        opset_version=17, dynamo=False,
    )
    _, k0, v0, ye0, xe0 = fr(x, prompt)
    torch.onnx.export(
        SDecRef(t2s.stage_decoder), (iy, k0, v0, ye0, xe0), ref_sd,
        input_names=["iy", "ik", "iv", "iy_emb", "ix_example"], output_names=["logits", "k", "v", "y_emb"],
        dynamic_axes={"iy": {1: "iy_len"}, "ik": {1: "kv"}, "iv": {1: "kv"}, "iy_emb": {1: "ye"}, "ix_example": {1: "n"},
                      "k": {1: "kv2"}, "v": {1: "kv2"}, "y_emb": {1: "ye2"}},
        opset_version=17, dynamo=False,
    )

import onnxruntime as ort  # noqa: E402

cpu = ["CPUExecutionProvider"]
sess = {name: ort.InferenceSession(path, providers=cpu) for name, path in (
    ("enc", os.path.join(OUT, "t2s_encoder.onnx")), ("fs", os.path.join(OUT, "t2s_fsdec.onnx")),
    ("sd", os.path.join(OUT, "t2s_sdec.onnx")), ("fsr", ref_fs), ("sdr", ref_sd))}
phones = np.array([ref_meta["refPhones"]], dtype=np.int64)
xo = sess["enc"].run(None, {"phoneme_ids": phones, "bert": np.zeros((1, 1024, phones.shape[1]), np.float32)})[0]
pr = prompt.numpy()
fs_names = [o.name for o in sess["fs"].get_outputs()]
sd_names = [o.name for o in sess["sd"].get_outputs()]
a = dict(zip(["logits", "k", "v", "y_emb", "x_example"], sess["fsr"].run(None, {"x": xo, "prompts": pr})))
b = dict(zip(fs_names, sess["fs"].run(None, {"x": xo, "prompts": pr})))
worst = 0.0
same = True
for _ in range(20):
    worst = max(worst, float(np.abs(a["logits"] - b["logits"]).max()))
    ta, tb = int(a["logits"].argmax()), int(b["logits"].argmax())
    same = same and ta == tb
    a.update(zip(["logits", "k", "v", "y_emb"], sess["sdr"].run(None, {
        "iy": np.array([[ta]], np.int64), "ik": a["k"], "iv": a["v"], "iy_emb": a["y_emb"], "ix_example": a["x_example"]})))
    feeds = {"iy": np.array([[tb]], np.int64), "iy_emb": b["y_emb"], "ix_example": b["x_example"]}
    for i in range(L):
        feeds[f"k{i}"], feeds[f"v{i}"] = b[f"ok{i}"], b[f"ov{i}"]
    b.update(zip(sd_names, sess["sd"].run(None, feeds)))
del sess
os.remove(ref_fs)
os.remove(ref_sd)
print(f"decoder check vs GPT-SoVITS's own export: max logits diff {worst:.2e} over 20 steps, same tokens: {same}")
if worst > 1e-3 or not same:
    sys.exit("the per-layer decoder does not match GPT-SoVITS's own export")

# --- VITS ----------------------------------------------------------------------
dict_s2 = load_sovits_new(args.sovits)
hps = dict_s2["config"]
hps["model"]["semantic_frame_rate"] = "25hz"
hps["model"]["version"] = version
vq = SynthOnnx(
    hps["data"]["filter_length"] // 2 + 1,
    hps["train"]["segment_size"] // hps["data"]["hop_length"],
    n_speakers=hps["data"]["n_speakers"],
    **hps["model"],
)
vq.load_state_dict(dict_s2["weight"], strict=False)
vq.eval()


class Vits(nn.Module):
    def __init__(self, vq):
        super().__init__()
        self.vq = vq

    def forward(self, text_seq, pred_semantic, refer, sv_emb):
        return self.vq(pred_semantic, text_seq, refer, noise_scale=0.5, speed=1, sv_emb=sv_emb)[0, 0]


with torch.no_grad():
    torch.onnx.export(
        Vits(vq), (torch.LongTensor([ref_meta["refPhones"]]), torch.randint(0, 1024, (1, 1, 60)),
                   torch.from_numpy(spec_np), torch.from_numpy(sv_emb)),
        os.path.join(OUT, "vits.onnx"),
        input_names=["text_seq", "pred_semantic", "refer", "sv_emb"], output_names=["audio"],
        dynamic_axes={"text_seq": {1: "n"}, "pred_semantic": {2: "t"}, "refer": {2: "f"}, "audio": {0: "samples"}},
        opset_version=17, dynamo=False,
    )
print("vits exported")
