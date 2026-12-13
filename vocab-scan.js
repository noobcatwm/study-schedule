// ==========================================
// vocab-scan.js：拍照（或選相簿圖片）辨識單字書，批次加入單字
//
// 流程：按「拍照抓單字」→ 前端把圖片縮到最長邊 1200px、JPEG 品質 0.8 → 轉成 Base64 →
//   直接用 fetch 呼叫 Google Gemini REST API（自動匹配最新可用 Flash 模型，要求只回傳 JSON）→
//   跳出「確認匯入單字」視窗，可逐欄修改、刪除誤抓的字、手動補空白列 →
//   確認後把單字加進目前開著的「輸入單字 / 編輯單字」視窗的單字列（和「批次貼上」一樣，
//   最後要按該視窗的「儲存」才會寫進單字庫）。
//
// 設定（都存在這台裝置的 localStorage，不會進備份檔，也不會傳到 Gemini 以外的地方）：
//   gemini_api_key     Google Gemini API Key
//   gemini_scan_note   要不要請 AI 產生「補充」欄（on | off，預設 on）
//   gemini_scan_model  自動偵測並快取的可用模型名稱
// ==========================================
const DB_GEMINI_KEY = 'gemini_api_key';
const DB_SCAN_NOTE = 'gemini_scan_note';
const DB_SCAN_MODEL = 'gemini_scan_model';
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const SCAN_MAX_SIDE = 1200;
const SCAN_JPEG_QUALITY = 0.8;
const SCAN_TIMEOUT_MS = 60000;

let scanContainerId = null;   // 辨識結果要加到哪個單字列容器
let scanBusy = false;

function getGeminiKey() {
    return (localStorage.getItem(DB_GEMINI_KEY) || '').trim();
}

function getActiveGeminiModel() {
    return (localStorage.getItem(DB_SCAN_MODEL) || DEFAULT_GEMINI_MODEL).trim();
}

function isScanNoteOn() {
    return localStorage.getItem(DB_SCAN_NOTE) !== 'off';
}

// ---------- 設定視窗 ----------
function openScanSettings() {
    document.getElementById('scan-key-input').value = getGeminiKey();
    document.getElementById('scan-key-input').type = 'password';
    syncScanSettingsUI();
    openModal('vocab-scan-settings-modal');
}

function syncScanSettingsUI() {
    const tgl = document.getElementById('scan-note-tgl');
    if (tgl) {
        tgl.classList.toggle('on', isScanNoteOn());
        tgl.setAttribute('aria-checked', isScanNoteOn() ? 'true' : 'false');
    }
    const status = document.getElementById('scan-key-status');
    if (status) status.textContent = getGeminiKey() ? '已儲存 API Key' : '尚未設定 API Key';
}

function toggleScanKeyVisible() {
    const el = document.getElementById('scan-key-input');
    el.type = el.type === 'password' ? 'text' : 'password';
}

function saveScanKey() {
    const key = document.getElementById('scan-key-input').value.trim();
    if (!key) return alert('請先貼上 API Key。');
    // 同時支援傳統 AIza 開頭與新版 Google Cloud AQ. 開頭的金鑰
    if (!/^(AIza|AQ\.)[0-9A-Za-z_\-\.]{15,}$/.test(key) && !confirm('這個 Key 看起來不像 Google 的 API Key（通常以 AIza 或 AQ. 開頭）。\n仍要儲存嗎？')) return;
    localStorage.setItem(DB_GEMINI_KEY, key);
    localStorage.removeItem(DB_SCAN_MODEL); // 換新 Key 時清除舊的模型快取，重新偵測
    syncScanSettingsUI();
    alert('API Key 已儲存在這台裝置上。');
}

function clearScanKey() {
    if (!getGeminiKey()) return;
    if (!confirm('確定要清除已儲存的 API Key 嗎？')) return;
    localStorage.removeItem(DB_GEMINI_KEY);
    localStorage.removeItem(DB_SCAN_MODEL);
    document.getElementById('scan-key-input').value = '';
    syncScanSettingsUI();
}

function toggleScanNote() {
    localStorage.setItem(DB_SCAN_NOTE, isScanNoteOn() ? 'off' : 'on');
    syncScanSettingsUI();
}

// ---------- 入口：拍照 / 選相簿 ----------
// source: 'camera'（直接開後置相機；電腦上會變成選檔）| 'gallery'（從相簿／檔案選圖）
function startVocabScan(containerId, source) {
    if (scanBusy) return;
    if (!getGeminiKey()) {
        if (confirm('還沒設定 Gemini API Key，需要先設定才能使用 AI 辨識。\n\n要現在去設定嗎？')) openScanSettings();
        return;
    }
    scanContainerId = containerId;
    const input = document.getElementById(source === 'gallery' ? 'vocab-scan-file-gallery' : 'vocab-scan-file');
    if (!input) return;
    input.value = '';   // 連續選同一張圖也要能觸發
    input.click();
}

function onVocabScanFile(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    runVocabScan(file);
}

function setScanBusy(busy) {
    scanBusy = busy;
    document.querySelectorAll('.scan-btn').forEach(b => { b.disabled = busy; b.style.opacity = busy ? '.5' : ''; });
    if (busy) openModal('vocab-scan-loading'); else closeModal('vocab-scan-loading');
}

async function runVocabScan(file) {
    if (scanBusy) return;
    setScanBusy(true);
    try {
        const base64 = await compressImageToBase64(file);
        const includeNote = isScanNoteOn();
        const words = await requestGeminiWords(base64, includeNote);
        setScanBusy(false);
        openScanPreview(words);
    } catch (err) {
        setScanBusy(false);
        console.error('[Scan]', err);
        alert('辨識失敗：' + friendlyScanError(err));
    }
}

// ---------- 圖片壓縮 ----------
// 等比例縮到最長邊不超過 1200px，輸出 JPEG（品質 0.8），回傳不含 data: 前綴的 Base64
function compressImageToBase64(file, maxSide = SCAN_MAX_SIDE, quality = SCAN_JPEG_QUALITY) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            try {
                const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
                const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
                const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#ffffff';   // 透明背景的圖轉 JPEG 會變黑，先鋪白底
                ctx.fillRect(0, 0, w, h);
                ctx.drawImage(img, 0, 0, w, h);
                const dataUrl = canvas.toDataURL('image/jpeg', quality);
                resolve(dataUrl.slice(dataUrl.indexOf(',') + 1));
            } catch (e) {
                reject(e);
            } finally {
                URL.revokeObjectURL(url);
            }
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('無法讀取這張圖片，請換一張（支援一般相片格式）。'));
        };
        img.src = url;
    });
}

// ---------- Gemini ----------
function buildScanPrompt(includeNote) {
    const noteRule = includeNote
        ? '補充（note）：25 個中文字以內的精簡補充，放這個單字最實用的搭配、片語或用法，必要時加上簡短中文說明。優先使用單字書上印出的超短例句、詞性變化或易混淆字提示，不要長篇大論。格式範例：\n' +
          '   - afford to + V / afford a car\n' +
          '   - apply for (申請) / apply to (向...申請)\n' +
          '   - relieve stress / pain（舒緩壓力/疼痛）'
        : '補充（note）：一律回傳空字串 ""。';
    return [
        '你是英文單字書的 OCR 與整理助手。請檢視圖片中的英文單字書內容，整理出單字清單。',
        '',
        '【篩選規則】',
        '- 如果圖片中的單字旁邊有手寫的「打勾（✓）」、「畫線」、「圈選」或「螢光筆標記」，請「只抓取有被標記的單字」。',
        '- 如果整張圖都沒有任何手寫記號，才抓取畫面中所有主要單字（標題與解說文字不要當成單字）。',
        '',
        '【欄位規則】針對每個單字，整理出四個欄位：',
        '1. 單字（word）：正確的英文單字原形（全小寫，專有名詞除外）。若是片語，保留完整片語。',
        '2. 意思（meaning）：1～2 個最核心、最常見的繁體中文解釋；兩個意思之間用全形分號「；」分隔。',
        '3. 讀音（reading）：KK 音標或自然發音提示，例如 /ˈæp.əl/。',
        '4. ' + noteRule,
        '',
        '【輸出格式】只回傳純 JSON 陣列（Array of Objects），每個物件的鍵固定是 word、meaning、reading、note。',
        '不要包含 Markdown 標記（例如 ```json）或任何多餘的說明文字。如果圖片中找不到任何單字，回傳空陣列 []。'
    ].join('\n');
}

// 自動向 Google API 查詢這把 Key 目前可用的最新 Flash 視覺模型
async function resolveAvailableGeminiModel(apiKey) {
    const res = await fetch(`[https://generativelanguage.googleapis.com/v1beta/models?key=$](https://generativelanguage.googleapis.com/v1beta/models?key=$){encodeURIComponent(apiKey)}`);
    if (!res.ok) return null;
    const data = await res.json();
    const models = (data && data.models) || [];
    // 篩選出支援 generateContent 且屬於 gemini 的視覺/通用模型（排除純文字 embedding、imagen、veo 等）
    const valid = models.filter(m =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent') &&
        /gemini/i.test(m.name) &&
        !/embedding|aqa|imagen|veo|tts/i.test(m.name)
    );
    if (valid.length === 0) return null;

    // 優先找最新版的 flash 模型，其次 pro 模型
    const flashModels = valid.filter(m => /flash/i.test(m.name)).sort((a, b) => b.name.localeCompare(a.name));
    const chosen = flashModels[0] || valid.sort((a, b) => b.name.localeCompare(a.name))[0];
    const cleanName = chosen.name.replace(/^models\//, '');
    localStorage.setItem(DB_SCAN_MODEL, cleanName);
    return cleanName;
}

async function callGeminiEndpoint(apiKey, modelName, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SCAN_TIMEOUT_MS);
    try {
        return await fetch(`[https://generativelanguage.googleapis.com/v1beta/models/$](https://generativelanguage.googleapis.com/v1beta/models/$){modelName}:generateContent?key=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: controller.signal
        });
    } finally {
        clearTimeout(timer);
    }
}

async function requestGeminiWords(base64Jpeg, includeNote) {
    const apiKey = getGeminiKey();
    if (!apiKey) throw new Error('NO_KEY');

    const body = {
        contents: [{
            role: 'user',
            parts: [
                { text: buildScanPrompt(includeNote) },
                { inline_data: { mime_type: 'image/jpeg', data: base64Jpeg } }
            ]
        }],
        generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: {
                type: 'ARRAY',
                items: {
                    type: 'OBJECT',
                    properties: {
                        word: { type: 'STRING' },
                        meaning: { type: 'STRING' },
                        reading: { type: 'STRING' },
                        note: { type: 'STRING' }
                    },
                    required: ['word', 'meaning', 'reading', 'note']
                }
            },
            temperature: 0.2,
            maxOutputTokens: 8192
        }
    };

    let currentModel = getActiveGeminiModel();
    let res = await callGeminiEndpoint(apiKey, currentModel, body);

    // 如果遇到 404（模型改名或找不到），自動向 Google 查詢可用模型並重試一次
    if (res.status === 404) {
        const detectedModel = await resolveAvailableGeminiModel(apiKey);
        if (detectedModel && detectedModel !== currentModel) {
            currentModel = detectedModel;
            res = await callGeminiEndpoint(apiKey, currentModel, body);
        }
    }

    if (!res.ok) {
        let message = '';
        try { message = ((await res.json()).error || {}).message || ''; } catch (e) { /* 不是 JSON */ }
        const err = new Error(message || `HTTP ${res.status}`);
        err.httpStatus = res.status;
        err.modelUsed = currentModel;
        throw err;
    }

    const data = await res.json();
    const cand = data && data.candidates && data.candidates[0];
    if (!cand) {
        const block = data && data.promptFeedback && data.promptFeedback.blockReason;
        throw new Error(block ? 'BLOCKED' : 'EMPTY_RESPONSE');
    }
    const text = ((cand.content && cand.content.parts) || []).map(p => p.text || '').join('').trim();
    if (!text) throw new Error(cand.finishReason === 'SAFETY' ? 'BLOCKED' : 'EMPTY_RESPONSE');

    const list = parseScanJson(text);
    const words = normalizeScanList(list, includeNote);
    if (words.length === 0) throw new Error('NO_WORDS');
    return words;
}

// 就算 AI 不小心包了 ```json 或外層物件，也盡量解析出陣列
function parseScanJson(text) {
    let t = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    let parsed;
    try {
        parsed = JSON.parse(t);
    } catch (e) {
        const a = t.indexOf('['), b = t.lastIndexOf(']');
        if (a >= 0 && b > a) {
            try { parsed = JSON.parse(t.slice(a, b + 1)); } catch (e2) { throw new Error('PARSE_FAILED'); }
        } else {
            throw new Error('PARSE_FAILED');
        }
    }
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
        const arr = Object.values(parsed).find(v => Array.isArray(v));
        if (arr) return arr;
    }
    throw new Error('PARSE_FAILED');
}

function normalizeScanList(list, includeNote) {
    return list.map(it => {
        it = it || {};
        const meaning = Array.isArray(it.meaning) ? it.meaning.join('；') : String(it.meaning ?? it.meanings ?? '');
        return {
            word: String(it.word ?? '').trim(),
            meaning: meaning.trim(),
            reading: String(it.reading ?? '').trim(),
            note: includeNote ? String(it.note ?? '').trim() : ''
        };
    }).filter(it => it.word !== '');
}

function friendlyScanError(err) {
    const msg = String((err && err.message) || err || '');
    const status = err && err.httpStatus;
    const modelName = (err && err.modelUsed) || getActiveGeminiModel();
    if (err && err.name === 'AbortError') return '等待 AI 回應逾時（超過 60 秒），請檢查網路後再試一次。';
    if (msg === 'NO_KEY') return '尚未設定 API Key，請到設定填寫。';
    if (msg === 'NO_WORDS') return '圖片中找不到任何單字。請對準單字書、拍清楚一點（光線充足、不要太斜）再試一次。';
    if (msg === 'PARSE_FAILED') return 'AI 回傳的內容無法解析成單字清單。請再試一次，或換一張更清楚的照片。';
    if (msg === 'EMPTY_RESPONSE') return 'AI 沒有回傳內容，請再試一次。';
    if (msg === 'BLOCKED') return '這張圖片被 AI 的安全機制擋下來了，請換一張圖。';
    if (status === 400 && /API key|API_KEY/i.test(msg)) return 'API Key 無效，請到設定重新貼上正確的 Key。';
    if (status === 400) return '請求格式被拒絕：' + msg;
    if (status === 401 || status === 403) return 'API Key 沒有權限使用這個服務（Key 無效、已停用，或所在地區不支援）。請到設定檢查。';
    if (status === 404) return '找不到指定的 AI 模型（' + modelName + '），可能已改名或停用。';
    if (status === 429) return '用量或頻率超過限制（免費額度有每分鐘與每日上限），請稍等一下再試。';
    if (status >= 500) return 'Google 的服務暫時忙碌或出錯（' + status + '），請稍後再試。';
    if (err instanceof TypeError || /Failed to fetch|NetworkError|Load failed/i.test(msg)) return '網路連線失敗，請確認有連上網路後再試一次。';
    return msg || '發生未知的錯誤。';
}

// ---------- 預覽與確認匯入 ----------
function existingWordSet(containerId) {
    const set = new Set();
    const c = document.getElementById(containerId);
    if (c) c.querySelectorAll('.input-word').forEach(i => { const v = i.value.trim().toLowerCase(); if (v) set.add(v); });
    return set;
}

function addScanCard(item, dupSet) {
    const list = document.getElementById('vocab-scan-list');
    const card = document.createElement('div');
    card.className = 'scan-card';

    const head = document.createElement('div');
    head.className = 'scan-card-head';
    const no = document.createElement('span');
    no.className = 'scan-no';
    const dup = document.createElement('span');
    dup.className = 'scan-dup';
    dup.textContent = '已在清單中';
    dup.hidden = true;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'scan-del';
    del.title = '移除這個單字';
    del.setAttribute('aria-label', '移除這個單字');
    del.innerHTML = iconSvg('x');
    del.onclick = () => { card.remove(); refreshScanCount(); };
    head.append(no, dup, del);
    card.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'scan-grid';
    [['word', '單字'], ['meaning', '意思'], ['reading', '讀音'], ['note', '補充']].forEach(([key, label]) => {
        const wrap = document.createElement('label');
        wrap.className = 'scan-field';
        const span = document.createElement('span');
        span.textContent = label;
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'scan-input';
        input.dataset.f = key;
        input.value = item[key] || '';
        input.oninput = () => { if (key === 'word') refreshScanDup(card, dupSet); refreshScanCount(); };
        wrap.append(span, input);
        grid.appendChild(wrap);
    });
    card.appendChild(grid);
    list.appendChild(card);
    card._dup = dup;
    refreshScanDup(card, dupSet);
    return card;
}

function refreshScanDup(card, dupSet) {
    const v = card.querySelector('[data-f="word"]').value.trim().toLowerCase();
    card._dup.hidden = !(v && dupSet && dupSet.has(v));
}

function readScanCards() {
    return Array.from(document.querySelectorAll('#vocab-scan-list .scan-card')).map(card => {
        const o = {};
        card.querySelectorAll('.scan-input').forEach(i => { o[i.dataset.f] = i.value.trim(); });
        return o;
    });
}

function refreshScanCount() {
    document.querySelectorAll('#vocab-scan-list .scan-card').forEach((card, i) => { card.querySelector('.scan-no').textContent = String(i + 1); });
    const n = readScanCards().filter(o => o.word).length;
    const btn = document.getElementById('vocab-scan-confirm');
    if (btn) { btn.textContent = `確認匯入（共 ${n} 個單字）`; btn.disabled = n === 0; btn.style.opacity = n === 0 ? '.5' : ''; }
}

let scanDupSet = new Set();

function openScanPreview(words) {
    document.getElementById('vocab-scan-list').innerHTML = '';
    scanDupSet = existingWordSet(scanContainerId);
    words.forEach(w => addScanCard(w, scanDupSet));
    refreshScanCount();
    openModal('vocab-scan-modal');
}

function addBlankScanCard() {
    const card = addScanCard({ word: '', meaning: '', reading: '', note: '' }, scanDupSet);
    refreshScanCount();
    card.scrollIntoView({ block: 'nearest' });
    card.querySelector('[data-f="word"]').focus();
}

function confirmScanImport() {
    const items = readScanCards().filter(o => o.word);
    if (items.length === 0) return alert('沒有可以匯入的單字。');
    const container = document.getElementById(scanContainerId);
    if (!container) { alert('找不到要加入的單字清單，請重新開啟編輯視窗。'); return; }

    // 先把完全空白的列拿掉（例如剛開啟時預設的那一行空白）
    container.querySelectorAll('.vocab-row').forEach(row => {
        const empty = Array.from(row.querySelectorAll('.vocab-field')).every(f => !f.value.trim());
        if (empty) row.remove();
    });

    let firstRow = null;
    items.forEach(it => {
        const meanings = it.meaning.split(/[；;]/).map(s => s.trim()).filter(Boolean);
        const row = addVocabRow(it.word, meanings, it.reading, scanContainerId, it.note);
        if (!firstRow) firstRow = row;
    });

    closeModal('vocab-scan-modal');
    if (firstRow) firstRow.scrollIntoView({ block: 'nearest' });
    if (typeof refreshVocabTextareas === 'function') refreshVocabTextareas();
    alert(`已加入 ${items.length} 個單字到清單。\n確認內容後，記得按「儲存」才會寫進單字庫。`);
}