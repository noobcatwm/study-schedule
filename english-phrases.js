const $ = id => document.getElementById(id);
const FIELDS = ['片語', '詞義', '搭配', '辨析', '語法', '例句'];
const BASE = 'data/english-phrases/';

function parseShard(name, text) {
  const lines = text.replace(/\r/g, '').split('\n').filter(line => line.trim());
  if (lines.length && lines[0].startsWith('片語\t')) lines.shift();
  return lines.map((line, i) => {
    const cols = line.split('\t');
    const rec = { _file: name, _line: i + 2 };
    FIELDS.forEach((field, idx) => { rec[field] = (cols[idx] || '').trim(); });
    return rec;
  });
}

async function fetchShard(name) {
  const res = await fetch(BASE + encodeURIComponent(name));
  if (!res.ok) throw new Error(`${name} 讀取失敗（HTTP ${res.status}）`);
  return parseShard(name, await res.text());
}

const names = await (await fetch(BASE + 'index.json')).json();
const data = (await Promise.all(names.map(fetchShard))).flat();

const missing = data.filter(rec => FIELDS.some(field => !rec[field]));
const byPhrase = new Map();
for (const rec of data) {
  const key = rec['片語'].toLowerCase().replace(/\s+/g, ' ');
  if (!byPhrase.has(key)) byPhrase.set(key, []);
  byPhrase.get(key).push(rec);
}
const duplicateWords = [...byPhrase.entries()].filter(([, list]) => list.length > 1);

window.__phraseStats = {
  shards: names.length,
  total: data.length,
  unique: byPhrase.size,
  missing: missing.length,
  missingSamples: missing.slice(0, 20).map(rec => `${rec._file}:${rec._line} ${rec['片語']}`),
  duplicates: duplicateWords.length,
  duplicateSamples: duplicateWords.slice(0, 30).map(([word, list]) => `${word} ×${list.length} (${list.map(r => r._file).join(', ')})`)
};

$('statsText').textContent = `共 ${data.length} 筆，不重複片語 ${byPhrase.size} 筆，缺欄 ${missing.length} 筆，重複片語 ${duplicateWords.length} 組。`;
$('statusText').textContent = missing.length || duplicateWords.length ? '資料已載入，以下是檢查結果。' : '資料檢查完成：3000 筆皆完整且無重複。';

const jsonLink = $('saveJson');
jsonLink.href = URL.createObjectURL(new Blob([JSON.stringify(data.map(rec => Object.fromEntries(FIELDS.map(f => [f, rec[f]]))), null, 2)], { type: 'application/json' }));
jsonLink.download = 'english-phrases-3000.json';
jsonLink.textContent = '下載合併 JSON';
jsonLink.hidden = false;

const tsvLink = $('saveTsv');
const tsvText = [FIELDS.join('\t'), ...data.map(rec => FIELDS.map(f => rec[f]).join('\t'))].join('\n') + '\n';
tsvLink.href = URL.createObjectURL(new Blob([tsvText], { type: 'text/tab-separated-values' }));
tsvLink.download = 'english-phrases-3000.tsv';
tsvLink.textContent = '下載合併 TSV';
tsvLink.hidden = false;

const main = document.querySelector('main');
let results, pos;
function show() {
  for (const item of results.slice(pos, pos + 40)) {
    const card = document.createElement('article');
    const title = document.createElement('h2');
    title.textContent = item['片語'];
    card.append(title);
    for (const field of FIELDS.slice(1)) {
      const el = document.createElement('p');
      const b = document.createElement('b');
      b.textContent = field + '　';
      el.append(b, item[field]);
      card.append(el);
    }
    main.append(card);
  }
  pos += 40;
  $('more').hidden = pos >= results.length;
}
function filter() {
  pos = 0;
  main.replaceChildren();
  const q = $('query').value.trim().toLowerCase();
  results = q ? data.filter(item => FIELDS.some(f => item[f].toLowerCase().includes(q))) : data;
  $('statusText').textContent = `符合 ${results.length} 筆／共 ${data.length} 筆`;
  show();
}
$('more').onclick = show;
$('query').oninput = filter;
filter();
