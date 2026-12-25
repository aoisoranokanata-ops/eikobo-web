"""エフェクトの式を埋めた結果（exe の effects.Effect.filters）と、--images で exe が描いた絵を作る。
python tools/effects_expect.py > tools/fixtures/effects_expect.json        （node tools/test_effects.cjs が突き合わせる）
python tools/effects_expect.py --images                                    （fixtures/fx_src.png と fx_exe_<id>.png）
python tools/effects_expect.py --compare                                   （ブラウザが書いた fx_web_<id>.png と比べる）"""
import json
import sys
from pathlib import Path

import numpy as np

EXE = Path(__file__).resolve().parents[2] / "eikobo" / "src"
FIX = Path(__file__).resolve().parent / "fixtures"
sys.path.insert(0, str(EXE))
from eikobo.core import effects  # noqa: E402

CASES = [(640, 360, 1.0, 0), (1920, 1080, 1.0, 7), (1280, 720, 0.6667, 133), (3840, 2160, 2.0, -5)]


def fx_list():
    return effects.normalize([{"id": e.id} for e in effects.catalog().values() if e.source == "builtin"])


if "--images" in sys.argv or "--compare" in sys.argv:
    from PIL import Image
    if "--images" in sys.argv:
        im = Image.open(FIX / "photo.jpg").convert("RGB").resize((960, 540))
        im.save(FIX / "fx_src.png")
        for it in fx_list():
            r = effects.Runner()
            Image.fromarray(r.apply(np.asarray(im), [it], 0.5, 40, 30.0)).save(FIX / f"fx_exe_{it['id']}.png")
            print(it["id"], r.errors or "ok")
    else:
        rows = []
        for it in fx_list():
            a, b = (np.asarray(Image.open(FIX / f"fx_{k}_{it['id']}.png").convert("RGB")).astype(float) for k in ("exe", "web"))
            print(f"{it['id']:14} 平均差 {abs(a - b).mean():6.2f}   色の平均 {a.mean((0, 1)).round(1)} / {b.mean((0, 1)).round(1)}   "
                  f"ばらつき {a.std():.1f} / {b.std():.1f}")
            rows.append(np.hstack([a[:270, 330:810], b[:270, 330:810]]))
        h = (len(rows) + 1) // 2
        rows += [rows[0] * 0] * (h * 2 - len(rows))
        Image.fromarray(np.hstack([np.vstack(rows[:h]), np.vstack(rows[h:])]).astype(np.uint8)).save(FIX / "fx_compare.png")
else:
    out = []
    for e in effects.catalog().values():
        if e.source != "builtin":
            continue
        for w, h, k, n in CASES:
            out.append([e.id, w, h, k, n, e.filters(e.defaults(), w, h, k, n, n / 30)])
    print(json.dumps({"filters": out, "hash": [[a, b, effects._hash01(a, b)] for a in (0, 1, 99, 5000, -3) for b in (0, 1, 1004)]}))
