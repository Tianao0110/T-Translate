# Base packs for GPT-SoVITS voices, step 1 of scripts/build/build-gsv-packs.js:
# BERT as ONNX, the g2pW model, and every table the JS text frontend
# (electron/services/voice-host/gsv/frontend) reads, taken from a GPT-SoVITS
# install's live objects so the JS sees what GPT-SoVITS sees. CPU only.
#
#   <install>\runtime\python.exe export_base.py <out_dir>      (cwd = <install>)
#
# Writes <out>/bert.onnx (fp32), <out>/g2pw.onnx, <out>/frontend/zh/...,
# <out>/frontend/en/...
import json
import os
import re
import shutil
import subprocess
import sys

import numpy as np

G = os.getcwd()
sys.path.insert(0, G)
sys.path.insert(0, os.path.join(G, "GPT_SoVITS"))
OUT = os.path.abspath(sys.argv[1])
ZH = os.path.join(OUT, "frontend", "zh")
EN = os.path.join(OUT, "frontend", "en")
for d in (ZH, os.path.join(ZH, "opencc"), EN):
    os.makedirs(d, exist_ok=True)

import onnxruntime  # noqa: E402

onnxruntime.get_available_providers = lambda: ["CPUExecutionProvider"]

import torch  # noqa: E402
import torch.onnx._internal.onnx_proto_utils as _opu  # noqa: E402

# No onnxscript functions in these graphs: skip the post-pass that needs the onnx package.
_opu._add_onnxscript_fn = lambda model_bytes, custom_opsets: model_bytes

import jieba_fast  # noqa: E402
import jieba_fast.finalseg as finalseg  # noqa: E402
import jieba_fast.posseg as posseg  # noqa: E402
import nltk  # noqa: E402
import opencc  # noqa: E402
import wordsegment  # noqa: E402
from pypinyin import Style  # noqa: E402
from pypinyin.constants import PHRASES_DICT, PINYIN_DICT, RE_HANS  # noqa: E402
from pypinyin.contrib.tone_convert import to_finals_tone3, to_initials  # noqa: E402
from pypinyin.converter import UltimateConverter  # noqa: E402
from transformers import AutoModelForMaskedLM, AutoTokenizer  # noqa: E402

from text import chinese2, english, symbols, symbols2  # noqa: E402
from text.g2pw import g2pw as g2pw_mod  # noqa: E402
from text.zh_normalization import char_convert  # noqa: E402


def dump(folder, name, obj):
    with open(os.path.join(folder, name), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def tup(d):
    return {"|".join(k) if isinstance(k, tuple) else k: v for k, v in d.items()}


# --- jieba -------------------------------------------------------------------
jieba_fast.dt.check_initialized()
dump(ZH, "jieba_freq.json", {"total": jieba_fast.dt.total, "freq": dict(jieba_fast.dt.FREQ.items())})
dump(ZH, "jieba_tag.json", posseg.dt.word_tag_tab)
dump(ZH, "jieba_finalseg.json", {
    "start": finalseg.start_P, "trans": finalseg.trans_P, "emit": finalseg.emit_P,
    "forceSplit": sorted(finalseg.Force_Split_Words) if hasattr(finalseg, "Force_Split_Words") else [],
})
dump(ZH, "jieba_posseg.json", {
    "start": tup(posseg.start_P),
    "trans": {"|".join(k): tup(v) for k, v in posseg.trans_P.items()},
    "emit": {"|".join(k): v for k, v in posseg.emit_P.items()},
    "charState": {c: ["|".join(s) for s in states] for c, states in posseg.char_state_tab_P.items()},
})

# --- pypinyin ----------------------------------------------------------------
dump(ZH, "pinyin_single.json", {chr(k): v for k, v in PINYIN_DICT.items()})
dump(ZH, "pinyin_phrases.json", PHRASES_DICT)
conv = UltimateConverter(v_to_u=False, neutral_tone_with_five=True, tone_sandhi=False)
marked = set()
for v in PINYIN_DICT.values():
    marked.update(v.split(","))
for v in PHRASES_DICT.values():
    for item in v:
        marked.update(item)
style_table = {}
for syl in sorted(marked):
    style_table[syl] = [
        conv.convert_style("", syl, Style.TONE3, True),
        conv.convert_style("", syl, Style.FINALS_TONE3, True),
        conv.convert_style("", syl, Style.INITIALS, True),
    ]
tone3_set = {v[0] for v in style_table.values()}

# --- g2pW --------------------------------------------------------------------
g = chinese2.g2pw._g2pw
tok = g.tokenizer
mono = {c: g.style_convert_func(p) for c, p in g.monophonic_chars_dict.items()}
tone3_set.update(v for v in mono.values() if v)
labels_pinyin = [g.style_convert_func(lab) for lab in g.labels]
tone3_set.update(v for v in labels_pinyin if v)
dump(ZH, "g2pw.json", {
    "labels": g.labels,
    "labelsPinyin": labels_pinyin,
    "char2phonemes": g.char2phonemes,
    "chars": g.chars,
    "polyphonic": sorted(g.polyphonic_chars_new),
    "mono": mono,
    "useCharPhoneme": bool(g.config.use_char_phoneme),
    "useMask": bool(g.config.use_mask),
    "contextChars": g.polyphonic_context_chars,
    "sentenceDedup": g.enable_sentence_dedup,
    "opencc": g.enable_opencc,
})
dump(ZH, "bert_vocab.json", {"vocab": tok.get_vocab(), "lower": bool(getattr(tok, "do_lower_case", True))})
dump(ZH, "polyphonic_dict.json", g2pw_mod.pp_dict)
dump(ZH, "trad2simp.json", dict(zip(char_convert.traditional_characters, char_convert.simplified_charcters)))
tone3_table = {}
for s in sorted(tone3_set):
    if s and s[0].isalpha():
        tone3_table[s] = [to_initials(s), to_finals_tone3(s, neutral_tone_with_five=True)]
dump(ZH, "pinyin_style.json", {"marked": style_table, "tone3": tone3_table, "reHans": RE_HANS.pattern})
shutil.copyfile(os.path.join(G, "GPT_SoVITS", "text", "G2PWModel", "g2pW.onnx"), os.path.join(OUT, "g2pw.onnx"))

# --- misc + normalization ----------------------------------------------------
tm = chinese2.tone_modifier
dump(ZH, "misc.json", {
    "mustNeural": sorted(tm.must_neural_tone_words),
    "mustNotNeural": sorted(tm.must_not_neural_tone_words),
    "sandhiPunc": tm.punc,
    "mustErhua": sorted(chinese2.must_erhua),
    "notErhua": sorted(chinese2.not_erhua),
    "opencpop": chinese2.pinyin_to_symbol_map,
    "punctuation": symbols.punctuation,
    "symbols2": symbols2.symbols,
    "numericChars": "".join(chr(c) for c in range(0x110000) if not (0xD800 <= c < 0xE000) and chr(c).isnumeric()),
    "repMap": chinese2.rep_map,
})


def ranges(pred):
    out = []
    start = None
    for cp in range(0x110000 + 1):
        ok = cp < 0x110000 and pred(cp)
        if ok and start is None:
            start = cp
        elif not ok and start is not None:
            out.append([start, cp - 1])
            start = None
    return out


digit_re = re.compile(r"\d")
dump(ZH, "normalize.json", {
    "t2s": char_convert.t2s_dict,
    "pyDigitRanges": ranges(lambda cp: bool(digit_re.fullmatch(chr(cp)))),
    "pySpaceRanges": ranges(lambda cp: chr(cp).isspace()),
})

# --- OpenCC s2tw dictionaries, as text from the installed package -----------
clib = os.path.join(os.path.dirname(opencc.__file__), "clib")
for name in ("CJK_Compatibility_Ideographs", "STPhrases", "STPhrases_GeneratedFromRegionalPhrases",
             "STCharacters", "TWVariantsPhrases", "TWVariants"):
    subprocess.run([os.path.join(clib, "bin", "opencc_dict.exe"), "-i", os.path.join(clib, "share", "opencc", name + ".ocd2"),
                    "-o", os.path.join(ZH, "opencc", name + ".txt"), "-f", "ocd2", "-t", "text"], check=True)

# --- English ------------------------------------------------------------------
eg = english._g2p


def dump_pron_table(d, path):
    # word<TAB>first pronunciation, phones space-joined; only [0] is ever used.
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        for w, prons in d.items():
            f.write(w + "\t" + " ".join(prons[0]) + "\n")


dump_pron_table(eg.cmu, os.path.join(EN, "cmu.tsv"))
dump_pron_table(eg.namedict, os.path.join(EN, "names.tsv"))
dump(EN, "homographs.json", {k: [list(v[0]), list(v[1]), v[2]] for k, v in eg.homograph2features.items()})
tagger = nltk.tag._get_tagger("eng")
dump(EN, "tagger.json", {"weights": tagger.model.weights, "tagdict": tagger.tagdict, "classes": sorted(tagger.classes)})
for name, table in (("unigrams", wordsegment.UNIGRAMS), ("bigrams", wordsegment.BIGRAMS)):
    with open(os.path.join(EN, name + ".tsv"), "w", encoding="utf-8", newline="\n") as f:
        for w, c in table.items():
            f.write(w + "\t" + repr(c) + "\n")
GRU = ["enc_emb", "enc_w_ih", "enc_w_hh", "enc_b_ih", "enc_b_hh", "dec_emb", "dec_w_ih", "dec_w_hh", "dec_b_ih", "dec_b_hh", "fc_w", "fc_b"]
header = {"tensors": [], "graphemes": eg.graphemes, "phonemes": eg.phonemes}
off = 0
with open(os.path.join(EN, "g2p_gru.bin"), "wb") as f:
    for n in GRU:
        a = np.ascontiguousarray(getattr(eg, n), dtype="<f4")
        f.write(a.tobytes())
        header["tensors"].append({"name": n, "shape": list(a.shape), "offset": off})
        off += a.nbytes
dump(EN, "g2p_gru.json", header)
dump(EN, "symbols.json", {"symbols2": list(symbols2.symbols), "punctuation": list(symbols.punctuation)})
print("frontend tables written")

# --- BERT: hidden_states[-3] of the 24-layer model == output of its first 22 layers
BERT_DIR = os.path.join(G, "GPT_SoVITS", "pretrained_models", "chinese-roberta-wwm-ext-large")
tokenizer = AutoTokenizer.from_pretrained(BERT_DIR)
model = AutoModelForMaskedLM.from_pretrained(BERT_DIR).eval()
sample = tokenizer("今天天气不错，我们一起去公园散步吧。", return_tensors="pt")
with torch.no_grad():
    want = model(**sample, output_hidden_states=True)["hidden_states"][-3][0].numpy()
enc = model.bert
enc.encoder.layer = enc.encoder.layer[:22]


class BertHidden(torch.nn.Module):
    def __init__(self, enc):
        super().__init__()
        self.enc = enc

    def forward(self, input_ids, attention_mask, token_type_ids):
        return self.enc(input_ids=input_ids, attention_mask=attention_mask, token_type_ids=token_type_ids).last_hidden_state


bert_path = os.path.join(OUT, "bert.onnx")
with torch.no_grad():
    torch.onnx.export(
        BertHidden(enc).eval(), (sample["input_ids"], sample["attention_mask"], sample["token_type_ids"]), bert_path,
        input_names=["input_ids", "attention_mask", "token_type_ids"], output_names=["hidden"],
        dynamic_axes={"input_ids": {1: "l"}, "attention_mask": {1: "l"}, "token_type_ids": {1: "l"}, "hidden": {1: "l"}},
        opset_version=17, dynamo=False,
    )
sess = onnxruntime.InferenceSession(bert_path, providers=["CPUExecutionProvider"])
got = sess.run(None, {k: sample[k].numpy() for k in ("input_ids", "attention_mask", "token_type_ids")})[0][0]
diff = float(np.abs(got - want).max())
print(f"bert.onnx written; max abs diff vs hidden_states[-3]: {diff:.2e}")
if diff > 1e-3:
    sys.exit("bert.onnx does not match the PyTorch model")
