"""速度の変化・つなぎ目の調べ・色合わせ・SNS の形を exe のコードで計算する（node tools/test_clips.cjs が突き合わせる）。
python tools/clips_expect.py > tools/fixtures/clips_expect.json"""
import json, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "eikobo" / "src"))
from eikobo import ops  # noqa: E402
from eikobo.core import color, edit, extend, matchcolor, sns  # noqa: E402
from eikobo.core.project import MediaItem, Project  # noqa: E402

out = {"ramps": [], "edges": [], "match": [], "sns": []}


def fresh():
    p = Project()
    p.ensure_default_tracks()
    m = MediaItem(id="mv", path="mv.mp4", name="mv.mp4", kind="video", duration=10.0, fps=30.0, width=1280, height=720, has_video=True, has_audio=True)
    p.media["mv"] = m
    p.media["im"] = MediaItem(id="im", path="a.jpg", name="a.jpg", kind="image", duration=0.0, fps=0.0, width=1000, height=1500, has_video=False, has_audio=False)
    return p


def dump(p):
    order = {t.id: i for i, t in enumerate(p.tracks)}
    return [[p.track(c.track).name, c.start, c.duration, c.src_in, c.speed, c.speed_end, c.src_out(p.fps), c.keys]
            for c in sorted(p.clips.values(), key=lambda c: (order[c.track], c.start))]


for name in ops.SPEED_RAMPS:
    p = fresh()
    v, _a = edit.insert_media(p, p.media["mv"], 0)
    edit.insert_media(p, p.media["mv"], 300)
    v.keys = {"scale": [[0, 1.0, "linear"], [200, 2.0, "linear"]]}
    ops.set_speed_ramp(p, v.id, preset=name)
    row = {"preset": name, "after": dump(p)}
    edit.ripple_delete_ranges(p, [(40, 55), (130, 160)])
    row["ripple"] = dump(p)
    edit.split_at(p, 77)
    row["split"] = dump(p)
    out["ramps"].append(row)

rng = np.random.default_rng(3)
for case in range(6):
    n = [60, 120, 90, 100, 10, 80][case]
    mo, sh = 3 + rng.random(n), 200 + 30 * rng.random(n)
    if case == 1:
        mo[2] = 60; mo[-3] = 70
    if case == 2:
        mo[1:4] = 0.01; sh[-2:] = 20
    if case == 3:
        mo[60:80] = 0.4
    if case == 5:
        sh[:3] = 40; mo[-1] = 0.0
    m = extend.Measure(np.arange(n) / 24, mo, sh, 24.0)
    e = extend.bad_edges(m)
    out["edges"].append({"motion": mo.tolist(), "sharp": sh.tolist(), "fps": 24, "edges": e, "points": extend.suggest_points(m, tail_cut=e["tail"])})

yy, xx = np.mgrid[0:54, 0:96]
base = np.stack([120 + 80 * np.sin(xx / 9) + yy, 90 + 60 * np.cos(yy / 7) + xx / 2, 60 + xx + yy / 2], -1)
for gain, off in ((1.0, (0, 0, 0)), (1.08, (6, -4, -10)), (0.85, (12, 8, 20)), (1.3, (0, 30, -30)), (None, None)):
    a = np.clip(base, 0, 255).astype(np.uint8)
    b = np.clip(base * gain + off, 0, 255).astype(np.uint8) if gain else rng.integers(0, 255, base.shape).astype(np.uint8)
    r = matchcolor.match([a, a], [b])
    row = {"a": a.reshape(-1).tolist(), "b": b.reshape(-1).tolist(), "w": 96, "h": 54, "similarity_raw": matchcolor.similarity(a, b),
           "difference": matchcolor.difference([a, a], [b]), **r}
    if r["curve"]:
        row["table"] = color.match_table(r["curve"]).reshape(256, 3).tolist()
    out["match"].append(row)

for mode in sns.MODES:
    for W, H, shift in ((1080, 1920, 0.0), (1080, 1080, 0.6), (1080, 1350, -1.0)):
        p = fresh()
        a = edit.insert_media(p, p.media["mv"], 0)[0]
        a.scale, a.pos_x, a.pos_y = 1.2, 30.0, -40.0
        a.keys = {"pos_x": [[0, 0.0, "linear"], [50, 100.0, "ease"]], "scale": [[0, 1.0, "linear"], [50, 1.5, "linear"]]}
        b = edit.insert_media(p, p.media["im"], 300)[0]
        b.fit = "fill"
        ops.add_subtitle(p, 10, 70, "字幕のテストです。とても長い一行の字幕がここに入ります")
        st0 = dict(p.subtitle_style)
        sns.reframe(p, W, H, mode, shift)
        out["sns"].append({"mode": mode, "W": W, "H": H, "shift": shift, "clips": [[c.scale, c.pos_x, c.pos_y, c.keys] for c in (a, b)],
                           "backdrop": bool(p.backdrop), "style0": st0, "style": p.subtitle_style,
                           "subs": [c.text for c in p.clips.values() if c.text]})
print(json.dumps(out, ensure_ascii=False))
