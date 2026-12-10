const base = location.pathname.replace(/\/s\/[0-9a-f]{32}\/?$/i, '') + '/';
const token = (location.pathname.match(/\/s\/([0-9a-f]{32})$/i) || [])[1];
const sources = { wechat: '微信公众号', moments: '微信朋友圈', note: '个人手记' };
const $ = s => document.querySelector(s);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };

async function main() {
  try {
    if (!token) throw new Error('分享链接无效。');
    const response = await fetch(`${base}api/share/${token}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || '无法打开这个分享。');
    const { entry, perArticle } = data;
    document.title = `${entry.title} · 分享`;
    $('#share-title').textContent = entry.title;
    $('#share-meta').textContent = `${entry.publishedAt || '日期待考'} · ${sources[entry.sourceType] || entry.sourceType}`;
    for (const topic of entry.topics || []) $('#share-topics').append(el('span', topic, 'tag'));
    $('#share-body').textContent = entry.body;
    for (const imageId of entry.images || []) {
      const img = document.createElement('img');
      img.src = `${base}api/share/${token}/image/${imageId}`;
      img.alt = '';
      img.loading = 'lazy';
      $('#share-images').append(img);
    }
    if (perArticle) {
      const box = $('#share-analysis');
      box.hidden = false;
      box.append(el('h2', '这一篇的 AI 分析'));
      if (perArticle.summary) box.append(el('p', perArticle.summary));
      const grid = el('div', undefined, 'share-dims');
      for (const dim of perArticle.dimensions || []) {
        const row = el('div', undefined, 'share-dim');
        row.append(el('span', `${dim.name}　${dim.score}`));
        if (dim.note) row.append(el('p', dim.note, 'muted'));
        grid.append(row);
      }
      box.append(grid);
      box.append(el('p', '以上由 AI 依据原文推断，仅供参考，以原文为准。', 'muted'));
    }
  } catch (error) {
    $('#share-title').textContent = '无法打开这个分享';
    $('#share-error').hidden = false;
    $('#share-error').textContent = error.message;
    $('#share-body').textContent = '';
  }
}
main();
