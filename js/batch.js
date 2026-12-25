/* ------------------------------------------------------------
   まとめて書き出し（バッチ）: 作品を登録しておき、同じ設定（大きさ・画質・AI 高画質化・字幕）で順に書き出す。
   AI 高画質化をたくさんの動画に掛ける用。動画ファイルを選ぶと 1 本ずつ作品を作って登録する。

   - 登録（作品の ID の並び）と設定は localStorage（この端末のこのブラウザだけ）。
   - 書き出しは 1 本ずつその作品を開いて Exporter.run（quiet・keepOthers）。出来たファイルは OPFS の
     eikobo-web/export/ に並べて残し、最後に「まとめて共有・保存」（iPad の共有シートで「"ファイル"に保存」
     なら保存先のフォルダを選べる、「ビデオを保存」で写真へ）と 1 本ずつのダウンロード。
   - 1 本が失敗しても次へ進む。「やめる」は全体を止める。終わったら元の画面（作品か一覧）へ戻る。
   ------------------------------------------------------------ */
const Batch = (() => {
  const KEY = 'eikobo-web:batch';
  const DEF = { size: '1080', quality: 'std', ai: 'general', aiAll: false, aiFaces: true, sns: '', snsMode: 'fill', loud: '', subtitles: true };
  const SIZES = [['full', '作品の大きさのまま'], ['2160', '2160p（4K）'], ['1080', '1080p'], ['720', '720p']];
  let results = [];          // 最後のまとめて書き出しの結果 [{name, file, error}]
  let urls = [];

  function state() {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || '{}');
      return { ids: Array.isArray(v.ids) ? v.ids : [], opts: { ...DEF, ...(v.opts || {}) } };
    } catch { return { ids: [], opts: { ...DEF } }; }
  }
  function put(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 保存できなくても今は使える */ } }

  const ids = () => state().ids;
  const has = (id) => ids().includes(id);
  const opts = () => state().opts;
  function add(id) { const s = state(); if (!s.ids.includes(id)) s.ids.push(id); put(s); }
  function remove(id) { const s = state(); s.ids = s.ids.filter((x) => x !== id); put(s); }
  function setOpts(o) { const s = state(); s.opts = { ...s.opts, ...o }; put(s); }
  function move(id, d) {
    const s = state();
    const i = s.ids.indexOf(id);
    const j = clamp(i + d, 0, s.ids.length - 1);
    if (i < 0 || i === j) return;
    s.ids.splice(j, 0, s.ids.splice(i, 1)[0]);
    put(s);
  }

  /** 登録した作品（消された作品は登録からも外す） */
  async function projects() {
    const all = new Map((await Store.all('projects')).map((p) => [p.id, p]));
    const s = state();
    const keep = s.ids.filter((id) => all.has(id));
    if (keep.length !== s.ids.length) { s.ids = keep; put(s); }
    return keep.map((id) => all.get(id));
  }

  // ---- 画面 -------------------------------------------------------------------------
  /** まとめて書き出しの画面。登録の一覧・追加・設定・実行 */
  async function open() {
    if (App.project) await App.save();
    await Sns.load().catch(() => {});
    const list = h('div', { class: 'batch-list' });
    const o = opts();
    const sizes = SIZES.some(([v]) => v === o.size) ? SIZES : [...SIZES, [o.size, `${o.size}p`]];
    const size = h('select', null, ...sizes.map(([v, t]) => h('option', { value: v, selected: v === o.size }, t)));
    const quality = h('select', null, ...Object.entries(Exporter.QUALITY).map(([k, [t]]) => h('option', { value: k, selected: k === o.quality }, t)));
    const ai = h('select', null, h('option', { value: '' }, 'しない'),
      ...Object.entries(AiEnhance.MODELS).map(([k, [, t]]) => h('option', { value: k, selected: k === o.ai }, t)));
    const aiAll = h('input', { type: 'checkbox', checked: !!o.aiAll });
    const aiFaces = h('input', { type: 'checkbox', checked: o.aiFaces !== false });
    const sns = h('select', null, h('option', { value: '' }, '使わない'), ...Sns.list.map((x) => h('option', { value: x.id, selected: x.id === o.sns }, x.name)));
    const snsMode = h('select', null, ...Object.entries(Sns.MODES).map(([k, t]) => h('option', { value: k, selected: k === o.snsMode }, t)));
    const loud = h('select', null, ...[['', 'そのまま'], ['-14', '−14 LUFS（YouTube・SNS）'], ['-16', '−16 LUFS（Podcast）'], ['-23', '−23 LUFS（放送）']].map(([k, t]) => h('option', { value: k, selected: k === String(o.loud) }, t)));
    sns.addEventListener('change', () => { const s = Sns.get(sns.value); if (s) loud.value = String(s.loudness); });
    const subs = h('input', { type: 'checkbox', checked: o.subtitles !== false });
    const note = h('p', { class: 'hint' });
    const fileIn = h('input', { type: 'file', multiple: true, accept: 'video/*,.mov,.mp4,.m4v', hidden: true });
    let action = null;
    const refresh = async () => {
      const prs = await projects();
      list.textContent = '';
      if (!prs.length) list.append(h('p', { class: 'hint' }, 'まだ登録がありません。下の「＋ 作品を選ぶ」「＋ 動画を読み込んで登録」か、書き出しの画面の「まとめて書き出しに登録」から入れてください。'));
      prs.forEach((pr, i) => {
        const r = results.find((x) => x.id === pr.id);
        list.append(h('div', { class: 'batch-row' },
          h('span', { class: 'batch-no' }, String(i + 1)),
          h('span', { class: 'batch-name' }, pr.name, h('small', null, `${pr.width}×${pr.height}・${fmtDur(pr.total || 0)}${r ? (r.file ? '　✓ 書き出し済み' : '　✗ ' + r.error) : ''}`)),
          h('button', { class: 'small', 'aria-label': '上へ', onclick: () => { move(pr.id, -1); refresh(); } }, '↑'),
          h('button', { class: 'small', 'aria-label': '下へ', onclick: () => { move(pr.id, 1); refresh(); } }, '↓'),
          h('button', { class: 'small danger', 'aria-label': '外す', onclick: () => { remove(pr.id); refresh(); } }, '外す')));
      });
      size.disabled = !!sns.value;
      snsMode.disabled = !sns.value;
      const g = await AiEnhance.support();
      if (!g.webgpu) { ai.value = ''; ai.disabled = true; aiAll.disabled = true; }
      note.textContent = (ai.value
        ? 'AI 高画質化は 1280×720 以下の動画が対象で、時間がかかります（PC の RTX 3060 の Chrome で 480p 1 コマ約 0.1〜0.2 秒）。'
        : '') + 'ファイル名は「元の名前_1080p_AI高画質」のように、変えた内容を後ろに付けます。書き出し中は画面を開いたままにしてください。'
        + (!g.webgpu ? '（このブラウザは WebGPU に対応していないので AI 高画質化は使えません）' : '');
    };
    const saveOpts = () => setOpts({ size: size.value, quality: quality.value, ai: ai.disabled ? '' : ai.value, aiAll: aiAll.checked, aiFaces: aiFaces.checked, sns: sns.value, snsMode: snsMode.value, loud: loud.value, subtitles: subs.checked });
    [size, quality, ai, aiAll, aiFaces, sns, snsMode, loud, subs].forEach((e) => e.addEventListener('change', () => { saveOpts(); refresh(); }));
    const body = h('div', { class: 'form' },
      list,
      h('div', { class: 'batch-add' },
        h('button', { type: 'button', onclick: () => { action = 'pick'; closeDlg('pick'); } }, '＋ 作品を選ぶ'),
        h('button', { type: 'button', onclick: () => fileIn.click() }, '＋ 動画を読み込んで登録'), fileIn),
      h('label', null, 'SNS に合わせる', sns),
      h('label', null, '余白・はみ出し（形が変わる時）', snsMode),
      h('label', null, '大きさ（短い辺）', size),
      h('label', null, '画質', quality),
      h('label', null, '音の大きさをそろえる', loud),
      h('label', null, 'AI 高画質化', ai),
      h('label', { class: 'inline' }, aiAll, '拡大しない動画にも掛ける（ノイズ除去として）'),
      h('label', { class: 'inline' }, aiFaces, '遠くの小さい顔を別に直す（AI 高画質化の時）'),
      h('label', { class: 'inline' }, subs, '字幕を動画に入れる（焼き込み）'),
      note);
    let closeDlg = null;
    fileIn.addEventListener('change', () => {
      const files = [...(fileIn.files || [])];
      fileIn.value = '';
      if (files.length) { action = { videos: files }; closeDlg('videos'); }
    });
    await refresh();
    const v = await showDialog({
      title: 'まとめて書き出し', body, wide: true,
      buttons: [{ label: '閉じる', value: null }, { label: 'まとめて書き出す', value: 'run', primary: true }],
      onOpen: (_box, close) => { closeDlg = close; },
    });
    saveOpts();
    if (v === 'pick' || action === 'pick') { await pickProjects(); return open(); }
    if (v === 'videos' && action && action.videos) { await addVideos(action.videos); return open(); }
    if (v === 'run') await run();
  }

  /** 作品の一覧から選んで登録 */
  async function pickProjects() {
    const all = (await Store.all('projects')).sort((a, b) => b.modified - a.modified);
    const reg = new Set(ids());
    const boxes = [];
    const body = h('div', { class: 'batch-pick' }, ...all.map((pr) => {
      const cb = h('input', { type: 'checkbox', checked: reg.has(pr.id) });
      boxes.push([pr.id, cb]);
      return h('label', { class: 'inline' }, cb, `${pr.name}（${pr.width}×${pr.height}・${fmtDur(pr.total || 0)}）`);
    }));
    if (!all.length) body.append(h('p', { class: 'hint' }, '作品がありません。'));
    const ok = await showDialog({ title: '登録する作品を選ぶ', body, buttons: [{ label: 'やめる', value: false }, { label: '登録', value: true, primary: true }] });
    if (!ok) return;
    for (const [id, cb] of boxes) { if (cb.checked) add(id); else if (reg.has(id)) remove(id); }
  }

  /** 動画ファイルを 1 本ずつ作品にして登録（名前はファイル名、大きさは動画に合わせる） */
  async function addVideos(files) {
    const back = App.project ? App.project.id : null;
    let n = 0;
    for (const f of files) {
      const pr = Proj.create(f.name.replace(/\.[^.]+$/, ''));
      await Store.put('projects', pr);
      await App.openProject(pr.id);
      await App.importFiles([f]);
      await App.save();
      if (Object.keys(App.project.clips).length) { add(pr.id); n++; } else await Store.del('projects', pr.id);
    }
    if (back) await App.openProject(back); else await App.showHome();
    toast(`${n} 本の動画を作品にして登録しました`, 3000);
  }

  // ---- 書き出し ---------------------------------------------------------------------
  async function run() {
    const prs = await projects();
    if (!prs.length) { toast('登録がありません'); return; }
    if (!window.VideoEncoder || !window.VideoFrame) {
      showDialog({ title: 'まとめて書き出し', body: 'このブラウザは動画の書き出し（WebCodecs）に対応していません。' });
      return;
    }
    const o = opts();
    await Sns.load().catch(() => {});
    const sn = Sns.get(o.sns);
    if (App.project) await App.save();
    const back = App.project ? App.project.id : null;
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = [];
    results = [];
    await Store.removeExport();                 // 前の書き出しの残りを片付けてから並べる
    const used = new Set();
    const t0 = performance.now();
    let stopped = false;
    for (let i = 0; i < prs.length && !stopped; i++) {
      const pr = prs[i];
      try {
        await App.openProject(pr.id);
        const P = App.project;
        if (!P || !Object.keys(P.clips).length) throw new Error('タイムラインが空です');
        for (const c of Object.values(P.clips)) {
          if (c.media && !(await Store.readFile(c.media))) throw new Error(`見つからない素材があります（${(P.media[c.media] || {}).name || c.media}）`);
        }
        const fps = Proj.fps(P);
        const [w, hh] = sn ? [sn.width, sn.height] : Exporter.outSize(P, o.size);
        const len = Proj.duration(P);
        const x = { a: 0, b: sn && sn.max_seconds ? Math.min(len, Math.floor(sn.max_seconds * fps)) : len, mode: o.snsMode, shift: 0, loudness: o.loud ? Number(o.loud) : null, width: w, height: hh, subtitles: o.subtitles !== false, ai: o.ai ? { kind: o.ai, all: !!o.aiAll, faces: o.aiFaces !== false } : null };
        let name = Exporter.exportName(P, x);
        for (let k = 2; used.has(name); k++) name = `${Exporter.exportName(P, x)}_${k}`;
        used.add(name);
        const file = await Exporter.run(P, {
          ...x, bitrate: Exporter.bitrateFor(o.quality, w, hh, fps), name, quiet: true, keepOthers: true,
          tmp: `batch_${i + 1}.bin`, title: `まとめて書き出し ${i + 1} / ${prs.length}：${P.name}`,
        });
        results.push({ id: pr.id, name: file.name, file });
      } catch (err) {
        if (err && err.message === 'cancel') { stopped = true; break; }
        console.error(err);
        results.push({ id: pr.id, name: pr.name, error: String((err && err.message) || err) });
      }
    }
    if (back) await App.openProject(back); else await App.showHome();
    deliver((performance.now() - t0) / 1000, stopped, prs.length);
  }

  /** 結果: まとめて共有・1 本ずつのダウンロード */
  function deliver(sec, stopped, total) {
    const files = results.filter((r) => r.file).map((r) => r.file);
    const errs = results.filter((r) => r.error);
    const canShare = files.length && navigator.canShare && navigator.canShare({ files });
    const rows = results.map((r) => {
      if (!r.file) return h('div', { class: 'batch-row' }, h('span', { class: 'batch-name' }, r.name, h('small', null, '✗ ' + r.error)));
      const url = URL.createObjectURL(r.file);
      urls.push(url);
      return h('div', { class: 'batch-row' },
        h('span', { class: 'batch-name' }, r.file.name, h('small', null, fmtBytes(r.file.size))),
        navigator.canShare && navigator.canShare({ files: [r.file] })
          ? h('button', { class: 'small', onclick: () => navigator.share({ files: [r.file], title: r.file.name }).catch(() => {}) }, '共有') : null,
        h('a', { class: 'button small', href: url, download: r.file.name }, 'ダウンロード'));
    });
    const body = h('div', null,
      h('p', { class: 'modal-text' }, `${files.length} / ${total} 本を書き出しました（かかった時間 ${fmtDur(sec)}）`
        + (stopped ? '\n途中でやめました。' : '') + (errs.length ? `\n書き出せなかったもの ${errs.length} 本` : '')),
      h('div', { class: 'batch-list' }, ...rows),
      h('p', { class: 'hint' }, 'iPad では「まとめて共有・保存」→「"ファイル"に保存」で保存先のフォルダを選べます（「ビデオを保存」なら写真へ）。'
        + 'ファイルは次に書き出すまでこの端末に残ります。'));
    const buttons = [];
    if (canShare) {
      buttons.push({ label: `まとめて共有・保存（${files.length} 本）`, primary: true, value: () => {
        navigator.share({ files, title: '映工房の書き出し' }).catch((e) => { if (e && e.name !== 'AbortError') toast('共有できませんでした: ' + e.message); });
        return 'keep';
      } });
    }
    if (files.length && typeof GDrive !== 'undefined' && GDrive.configured()) {
      // 1 本目でサインイン（小窓はクリックの中でしか開けない）、残りは続けて送る
      buttons.push({ label: `☁️ Google Drive にまとめて保存（${files.length} 本）`, value: () => {
        drive = (async () => {
          for (const f of files) await GDrive.go({ kind: 'upload', blob: f, name: f.name });
        })();
        return 'keep';
      } });
    }
    buttons.push({ label: '書き出せたものを登録から外す', value: () => { for (const r of results) if (r.file) remove(r.id); toast('登録から外しました'); return 'keep'; } });
    buttons.push({ label: '閉じる', value: 'close' });
    let drive = null;
    const loop = async () => {
      const v = await showDialog({ title: 'まとめて書き出しました', body, buttons, wide: true });
      if (drive) { await drive; drive = null; }      // 送り終わってから出し直す
      if (v === 'keep') loop();
    };
    loop();
  }

  return { open, run, add, remove, has, ids, opts, setOpts, projects, move };
})();
