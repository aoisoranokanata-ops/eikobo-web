"""exe の sesynth.py で作った効果音 22 種を assets/se/ に書く（モノラル 16bit WAV と se.json）。exe 側を直したら走らせ直す。"""
import json, sys, wave
from pathlib import Path
import numpy as np
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT.parent / "eikobo" / "src"))
from eikobo.core import audiofx, audiolib, sesynth
out = ROOT / "assets" / "se"
out.mkdir(parents=True, exist_ok=True)
rows = []
for key, (name, cat, tags, _f) in sesynth.SOUNDS.items():
    x = sesynth.render(key)
    meter = audiofx.LoudnessMeter()
    meter.feed(np.stack([x, x], 1).astype(np.float32))
    with wave.open(str(out / f"{key}.wav"), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sesynth.SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).round().astype("<i2").tobytes())
    rows.append({"id": key, "name": name, "category": cat, "tags": tags.split(","), "seconds": round(len(x) / sesynth.SR, 2), "lufs": round(audiolib.integrated(meter), 1)})
(out / "se.json").write_text(json.dumps({"license": "映工房が計算で作った自作の音。動画に自由に使えます（表記も不要）", "sounds": rows}, ensure_ascii=False, indent=1), encoding="utf-8")
print(len(rows), sum(p.stat().st_size for p in out.iterdir()))
