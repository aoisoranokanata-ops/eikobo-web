/* AI で作った素材の条件（プロンプト・シード・モデル）。exe の core/genmeta.py と同じ形で media.gen に持ち、.ekp に残す。 */
const GenMeta = (() => {
  const stem = (name) => name.replace(/\.[^.]+$/, '').normalize('NFC').toLowerCase();
  /** 夢工房・幻工房の控えの .json → 条件（別の .json なら null） */
  function normalize(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
    const req = d.request && typeof d.request === 'object' && !Array.isArray(d.request) ? d.request : {};
    const prompt = d.prompt || req.prompt, family = d.family || req.family || '';
    if (!prompt || !(family || d.generator)) return null;
    const g = { app: d.generator || (['h3', 'wan'].includes(family) ? '夢工房' : ''), family, label: d.label || '', prompt: String(prompt) };
    for (const k of ['mode', 'seed', 'quality', 'with_audio', 'audio_prompt', 'negative', 'tail_frames', 'width', 'height']) {
      const v = req[k] !== undefined ? req[k] : d[k];
      if (v !== undefined && v !== null && v !== '') g[k] = v;
    }
    if (req.seconds) g.seconds = req.seconds;
    if (Array.isArray(req.refs) && req.refs.length) g.refs = req.refs.map(String);
    for (const [k, v] of [['audio', req.audio_path], ['end_image', req.end_image], ['extended_from', req.source], ['source', d.source || d.path]]) if (v) g[k] = String(v);
    return g;
  }
  return { normalize, stem };
})();

if (typeof module !== 'undefined') module.exports = GenMeta;
