/* ------------------------------------------------------------
   効果音ライブラリ: 映工房が計算で作った 22 種（assets/se、tools/make_se.py で exe から）と、自分で足した音。
   分類・タグ・文字で探す、試し聴き、大きさ（LUFS）、利用条件の記録、再生位置に置く。
   自分の音は IndexedDB の sounds（情報）と OPFS（ファイル、ID は se_ 始まり）。使った物は作品の素材に写すので、消しても作品は変わらない。
   ------------------------------------------------------------ */
const Sounds = (() => {
  let builtin = null, own = [], playing = null;

  async function load() {
    if (!builtin) {
      const d = await (await fetch('./assets/se/se.json')).json();
      builtin = d.sounds.map((s) => ({ ...s, builtin: true, license: d.license }));
    }
    own = await Store.all('sounds').catch(() => []);
  }
  const all = () => [...builtin, ...own];

  async function fileOf(s) {
    if (!s.builtin) { const f = await Store.readFile(s.id); if (!f) throw new Error('音のファイルが見つかりません'); return new File([f], s.file, { type: s.mime || f.type }); }
    const r = await fetch(`./assets/se/${s.id}.wav`);
    if (!r.ok) throw new Error('効果音を読み込めませんでした');
    return new File([await r.blob()], `${s.name}.wav`, { type: 'audio/wav' });
  }
  const decode = async (f) => Media.audioContext().decodeAudioData(await f.arrayBuffer());

  /** ラウドネス（400ms に満たない音は全体を 1 つとして）と、一番大きい 50ms の実効値（dB） */
  function measure(buf) {
    const m = AudioFx.measureBuffer(buf);
    let lufs = m.integrated();
    const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
    if (!isFinite(lufs) && buf.duration < 0.4) {
      // 末尾に無音を足して 1 ブロックにし、長さの分を戻す
      const n = Math.ceil(buf.sampleRate * 0.4) + 1, l = new Float32Array(n), r = new Float32Array(n);
      l.set(L.subarray(0, n)); r.set(R.subarray(0, n));
      const q = new AudioFx.LoudnessMeter(buf.sampleRate);
      q.feed(l, r);
      lufs = (q.blocks[0] > 0 ? -0.691 + 10 * Math.log10(q.blocks[0]) : -Infinity) + 10 * Math.log10(0.4 / buf.duration);
    }
    const w = Math.max(1, Math.min(L.length, Math.round(buf.sampleRate * 0.05)));
    let acc = 0, top = 0;
    for (let i = 0; i < L.length; i++) {
      acc += (L[i] * L[i] + R[i] * R[i]) / 2;
      if (i >= w) acc -= (L[i - w] * L[i - w] + R[i - w] * R[i - w]) / 2;
      if (i >= w - 1 && acc > top) top = acc;
    }
    return { lufs: isFinite(lufs) ? lufs : null, loud: top > 0 ? 10 * Math.log10(top / w) : null, peak: m.peakDb() };
  }
  /** 組み込みの音と同じ聞こえ方（一番大きい 50ms が −15dBFS、ピーク −3dB まで）にそろえる量 */
  const evenGain = (s) => (s.builtin || s.loud === null || s.loud === undefined ? 0 : clamp(Math.min(-15 - s.loud, -3 - s.peak), -30, 24));

  function stop() { if (playing) { try { playing.node.stop(); } catch { /* 済み */ } playing.btn.textContent = '▶'; playing = null; } }
  async function audition(s, btn, db) {
    const again = playing && playing.id === s.id;
    stop();
    if (again) return;
    const cx = Media.audioContext();
    if (cx.state !== 'running') cx.resume();
    Engine.pause();
    const buf = await decode(await fileOf(s));
    stop();
    const node = cx.createBufferSource(), g = cx.createGain();
    node.buffer = buf; g.gain.value = 10 ** ((db + evenGain(s)) / 20);
    node.connect(g).connect(cx.destination);
    const me = playing = { id: s.id, node, btn };
    btn.textContent = '■';
    node.onended = () => { if (playing === me) { playing = null; btn.textContent = '▶'; } };
    node.start();
  }

  /** 再生位置に置く（「SE」トラックの空いている所。1 回で取り消せる） */
  async function place(P, s, db) {
    const at = Math.round(Engine.position());
    // 同じ音をもう読み込んであれば、その素材を使う
    let m = Object.values(P.media).find((x) => x.kind === 'audio' && x.sound === s.id), rec = null;
    if (!m) {
      const f = await fileOf(s);
      rec = await Media.importFile(f);
      m = { ...Media.projectInfo(rec), sound: s.id };
    }
    let c = null;
    App.edit('効果音を置く', () => {
      if (rec) P.media[m.id] = m;
      const dur = Math.max(1, Proj.mediaFrames(P, m));
      const free = P.tracks.find((t) => t.kind === 'audio' && /^SE/.test(t.name) && !t.locked && Proj.isFree(P, t.id, at, at + dur));
      let tid = free && free.id;
      if (!tid) { const t = Proj.addTrack(P, 'audio'), n = P.tracks.filter((x) => /^SE/.test(x.name)).length; t.name = n ? `SE ${n + 1}` : 'SE'; tid = t.id; }
      [c] = Proj.insertMedia(P, P.media[m.id], at, { atrack: tid });
      c.volume_db = Math.round((db + evenGain(s)) * 10) / 10;
    });
    App.refreshBin();
    Engine.preloadAudio();
    return c;
  }

  async function addFiles(files) {
    let n = 0;
    for (const f of files) {
      const id = uid('se_');
      try {
        const buf = await decode(f);
        await Store.writeFile(id, f);
        await Store.put('sounds', { id, file: f.name, mime: f.type, name: f.name.replace(/\.[^.]+$/, ''), category: '自分の音', tags: [], seconds: Math.round(buf.duration * 100) / 100, license: '', added: Date.now(), ...measure(buf) });
        n++;
      } catch (err) { console.warn(err); toast(`${f.name} を読み込めませんでした`, 3500); }
    }
    await load();
    if (n) toast(`${n} 個の音を足しました。利用条件も書いておくと後で困りません`, 3500);
  }

  async function editInfo(s) {
    const f = (label, v, ph) => { const i = h('input', { type: 'text', class: 'wide-input', value: v || '', placeholder: ph || '' }); return [i, h('label', null, label, i)]; };
    const [name, a] = f('名前', s.name), [cat, b] = f('分類', s.category), [tags, c] = f('タグ（、で区切る）', (s.tags || []).join('、'));
    const [lic, d] = f('利用条件・入手元', s.license, '例: CC0 / 効果音ラボ・表記不要 / 自作');
    const v = await showDialog({ title: '音の情報', body: h('div', { class: 'form' }, a, b, c, d), buttons: [{ label: 'ライブラリから消す', value: 'del', danger: true }, { label: 'やめる', value: null }, { label: '保存', value: 'ok', primary: true }] });
    if (v === 'ok') await Store.put('sounds', { ...s, name: name.value.trim() || s.name, category: cat.value.trim() || '自分の音', tags: tags.value.split(/[、,，]/).map((x) => x.trim()).filter(Boolean), license: lic.value.trim() });
    else if (v === 'del' && await confirmDlg(`「${s.name}」をライブラリから消します。作品に置いた物はそのまま残ります。`, '消す', true)) { await Store.del('sounds', s.id); await Store.removeFile(s.id); }
    await load();
  }

  async function open(P) {
    try { await load(); } catch { toast('効果音を読み込めませんでした（通信を確かめてください）'); return; }
    const cat = h('select'), word = h('input', { type: 'search', class: 'wide-input', placeholder: '名前・タグで探す' });
    const vol = h('input', { type: 'range', min: -24, max: 6, step: 1, value: 0 }), volT = h('span', null, '0 dB');
    vol.addEventListener('input', () => { volT.textContent = `${vol.value} dB`; });
    const list = h('div', { class: 'batch-list se-list' });
    const input = h('input', { type: 'file', multiple: true, accept: 'audio/*,.mp3,.wav,.m4a,.aac,.caf', hidden: true });
    const fill = () => {
      const cur = cat.value;
      cat.textContent = '';
      cat.append(h('option', { value: '' }, 'すべての分類'), ...[...new Set(all().map((s) => s.category))].map((x) => h('option', { value: x, selected: x === cur }, x)));
      const q = word.value.trim().toLowerCase();
      list.textContent = '';
      for (const s of all()) {
        if (cat.value && s.category !== cat.value) continue;
        if (q && !`${s.name} ${s.category} ${(s.tags || []).join(' ')}`.toLowerCase().includes(q)) continue;
        const play = h('button', { class: 'small', 'aria-label': '試し聴き', onclick: () => audition(s, play, Number(vol.value)).catch((e) => toast(e.message)) }, '▶');
        const put = h('button', { class: 'small primary', onclick: async () => {
          put.disabled = true;
          try { const c = await place(P, s, Number(vol.value)); if (c) toast(`「${s.name}」を ${fmtTC(c.start, Proj.fps(P))} に置きました`); } catch (e) { console.error(e); toast(e.message, 4000); }
          put.disabled = false;
        } }, '置く');
        list.append(h('div', { class: 'batch-row' }, play,
          h('span', { class: 'batch-name' }, s.name, h('small', null, [s.category, ...(s.tags || []).filter((t) => t !== s.category), `${s.seconds} 秒`, s.lufs !== null && s.lufs !== undefined ? `${s.lufs.toFixed(1)} LUFS` : ''].filter(Boolean).join('・') + (s.builtin ? '' : `　利用条件: ${s.license || '未記入'}`))),
          s.builtin ? null : h('button', { class: 'small', onclick: async () => { await editInfo(s); fill(); } }, '情報'), put));
      }
      if (!list.childNodes.length) list.append(h('p', { class: 'hint' }, '見つかりませんでした。'));
    };
    cat.addEventListener('change', fill);
    word.addEventListener('input', fill);
    input.addEventListener('change', async () => { const f = [...input.files]; input.value = ''; if (f.length) { await addFiles(f); fill(); } });
    fill();
    const body = h('div', { class: 'form' },
      h('div', { class: 'se-find' }, cat, word),
      h('label', { class: 'insp-row' }, h('span', null, '大きさ'), vol, volT), list,
      h('div', { class: 'batch-add' }, h('button', { type: 'button', onclick: () => input.click() }, '＋ 自分の音を足す'), h('button', { type: 'button', onclick: () => App.duck() }, '声の間は下げる…'), input),
      h('p', { class: 'hint' }, `はじめから入っている音: ${builtin[0].license}。音の大きさは、置く時にそろえます。`));
    await showDialog({ title: '効果音', body, wide: true, buttons: [{ label: '閉じる', value: null, primary: true }] });
    stop();
  }

  return { open, load, place, addFiles, measure, evenGain, get list() { return builtin ? all() : []; } };
})();
