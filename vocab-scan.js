// ==========================================
// vocab-scan.js：拍照（或選相簿圖片）辨識單字書，批次加入單字
//
// 流程：按「拍照抓單字」→ 前端把圖片縮到最長邊 1200px、JPEG 品質 0.8 → 轉成 Base64 →
//   直接用 fetch 呼叫 Google Gemini REST API（預設 gemini-2.5-flash；該模型找不到時，自動向 Google
//   查詢這把 Key 可用的標準模型，依固定的穩定版順序挑選，要求只回傳 JSON）→
//   跳出「確認匯入單字」視窗，可逐欄修改、刪除誤抓的字、手動補空白列 →
//   確認後把單字加進目前開著的「輸入單字 / 編輯單字」視窗的單字列（和「批次貼上」一樣，
//   最後要按該視窗的「儲存」才會寫進單字庫）。
//
// 設定（都存在這台裝置的 localStorage，不會進備份檔，也不會傳到 Gemini 以外的地方）：
//   gemini_api_key     Google Gemini API Key（AIza 開頭，或新版 AQ. 開頭）
//   gemini_scan_note   要不要請 AI 產生「補充」欄（on | off，預設 on）
//   gemini_scan_model  自動偵測後快取的可用模型名稱（不合格或換 Key 時會自動清掉重新偵測）
// ==========================================
const DB_GEMINI_KEY = 'gemini_api_key';
const DB_SCAN_NOTE = 'gemini_scan_note';
const DB_SCAN_MODEL = 'gemini_scan_model';
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
// 自動偵測時固定從穩定版依序挑選
const GEMINI_MODEL_PRIORITY = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.0-flash-001', 'gemini-1.5-flash'];
// 這些模型不是用 POST :generateContent 的標準文字／多模態模型（即時串流、語音、圖片生成、實驗版…），
// 呼叫會得到 405 / 400，一律排除
const GEMINI_MODEL_EXCLUDE = /live|audio|tts|exp|thinking|image|embedding|imagen|veo|aqa/i;
// 網址用拼接的方式組成：這個檔案如果經過聊天視窗或 Markdown 編輯器複製貼上，完整的網址字串
// 可能被自動轉成 [網址](網址) 的連結格式，結果請求會變成打到自己網站（POST 靜態網站就會得到 HTTP 405）。
const GEMINI_API_BASE = ['https:', '', 'generativelanguage.googleapis.com', 'v1beta'].join('/');
const SCAN_MAX_SIDE = 1200;
const SCAN_JPEG_QUALITY = 0.8;
const SCAN_TIMEOUT_MS = 60000;

let scanContainerId = null;   // 辨識結果要加到哪個單字列容器
let scanBusy = false;

function getGeminiKey() {
    return (localStorage.getItem(DB_GEMINI_KEY) || '').trim();
}

// 模型名稱是否是可以用 generateContent 的標準 Gemini 模型
function isUsableGeminiModelName(name) {
    return /^gemini-[0-9a-z.\-]+$/i.test(name || '') && !GEMINI_MODEL_EXCLUDE.test(name);
}

// 目前要用的模型：快取裡存的如果是舊的或不合格的（例如 live、audio），自動清掉改用預設
function getActiveGeminiModel() {
    const cached = (localStorage.getItem(DB_SCAN_MODEL) || '').trim();
    if (cached && !isUsableGeminiModelName(cached)) {
        localStorage.removeItem(DB_SCAN_MODEL);
        return DEFAULT_GEMINI_MODEL;
    }
    return cached || DEFAULT_GEMINI_MODEL;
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

// 設定有兩個地方：拍照視窗旁的小設定視窗（前綴 scan）與「進階工具」裡的區塊（前綴 tools），內容同步
const SCAN_SETTING_PREFIXES = ['scan', 'tools'];

function syncScanSettingsUI() {
    SCAN_SETTING_PREFIXES.forEach(p => {
        const tgl = document.getElementById(p + '-note-tgl');
        if (tgl) {
            tgl.classList.toggle('on', isScanNoteOn());
            tgl.setAttribute('aria-checked', isScanNoteOn() ? 'true' : 'false');
        }
        const status = document.getElementById(p + '-key-status');
        if (status) status.textContent = getGeminiKey() ? '已儲存 API Key' : '尚未設定 API Key';
    });
}

// 開啟「進階工具」時，把已儲存的 Key 帶進輸入框
function refreshToolsScanSettings() {
    const input = document.getElementById('tools-key-input');
    if (input) { input.value = getGeminiKey(); input.type = 'password'; }
    syncScanSettingsUI();
}

function toggleScanKeyVisible(p = 'scan') {
    const el = document.getElementById(p + '-key-input');
    if (el) el.type = el.type === 'password' ? 'text' : 'password';
}

function saveScanKey(p = 'scan') {
    const key = document.getElementById(p + '-key-input').value.trim();
    if (!key) return alert('請先貼上 API Key。');
    // 同時接受傳統 AIza 開頭與新版 AQ. 開頭的 Key
    if (!/^(AIza|AQ\.)[0-9A-Za-z_\-\.]{15,}$/.test(key) && !confirm('這個 Key 看起來不像 Google 的 API Key（通常以 AIza 或 AQ. 開頭）。\n仍要儲存嗎？')) return;
    localStorage.setItem(DB_GEMINI_KEY, key);
    localStorage.removeItem(DB_SCAN_MODEL);   // 換 Key 時，舊的模型快取作廢，重新偵測
    SCAN_SETTING_PREFIXES.forEach(q => { const el = document.getElementById(q + '-key-input'); if (el) el.value = key; });
    syncScanSettingsUI();
    alert('API Key 已儲存在這台裝置上。');
}

function clearScanKey(p = 'scan') {
    if (!getGeminiKey()) return;
    if (!confirm('確定要清除已儲存的 API Key 嗎？')) return;
    localStorage.removeItem(DB_GEMINI_KEY);
    localStorage.removeItem(DB_SCAN_MODEL);
    SCAN_SETTING_PREFIXES.forEach(q => { const el = document.getElementById(q + '-key-input'); if (el) el.value = ''; });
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

// 辨識中的遮罩：關閉時不播退場動畫、立刻移除。
// （alert 會卡住整個頁面，退場動畫的計時器跑不完，遮罩就會一直蓋在錯誤訊息後面）
function setScanBusy(busy) {
    scanBusy = busy;
    document.querySelectorAll('.scan-btn').forEach(b => { b.disabled = busy; b.style.opacity = busy ? '.5' : ''; });
    const overlay = document.getElementById('vocab-scan-loading');
    if (busy) {
        openModal('vocab-scan-loading');
    } else if (overlay) {
        overlay.classList.remove('active', 'closing');
    }
}

// 等瀏覽器把畫面更新完（遮罩真的不見了）再往下做
function waitForPaint() {
    return new Promise(resolve => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 30));
        else setTimeout(resolve, 30);
    });
}

async function runVocabScan(file) {
    if (scanBusy) return;
    setScanBusy(true);
    let words = null, failure = null;
    try {
        const base64 = await compressImageToBase64(file);
        words = await requestGeminiWords(base64, isScanNoteOn());
    } catch (err) {
        failure = err;
        console.error('[Scan]', err);
    }
    setScanBusy(false);        // 先徹底關掉遮罩…
    await waitForPaint();      // …等畫面更新…
    if (failure) {
        alert('辨識失敗：' + friendlyScanError(failure));   // …才跳出錯誤訊息
    } else {
        openScanPreview(words);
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
        ? '補充（note）：嚴禁寫完整的長例句。請萃取 1～2 組這個單字最核心的「2～4 個字的英文搭配詞（collocation）或固定介系詞結構」，每組後面附上簡短的繁體中文翻譯（括號包起來），整欄總長度在 25 個中文字以內。兩組之間用「；」分隔。格式範例：\n' +
          '   - relieve stress (舒緩壓力)\n' +
          '   - apply for (申請)；apply to (向…申請)\n' +
          '   - afford to + V (負擔得起做…)'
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

// 向 Google 查詢這把 Key 目前能用的標準模型：
//   只留支援 generateContent 的 gemini 模型，並嚴格排除 live / audio / tts / exp / thinking / image /
//   embedding / imagen / veo 這類不是標準文字／多模態的模型；
//   再依 GEMINI_MODEL_PRIORITY 的固定順序挑穩定版，都沒有時才退而求其次選名稱最新的 flash。
async function resolveAvailableGeminiModel(apiKey) {
    const res = await fetch(`${GEMINI_API_BASE}/models?pageSize=200&key=${encodeURIComponent(apiKey)}`);
    if (!res.ok) return null;
    const data = await res.json();
    const names = ((data && data.models) || [])
        .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map(m => String(m.name || '').replace(/^models\//, ''))
        .filter(isUsableGeminiModelName);
    if (names.length === 0) return null;

    let chosen = GEMINI_MODEL_PRIORITY.find(p => names.includes(p));
    if (!chosen) chosen = names.filter(n => /flash/i.test(n)).sort((a, b) => b.localeCompare(a))[0] || null;
    if (chosen) localStorage.setItem(DB_SCAN_MODEL, chosen);
    return chosen;
}

// thinkingBudget: 0 只有 2.5 系列的 flash 支援；其他模型帶這個欄位會被拒絕（HTTP 400）
function buildGeminiBody(model, base64Jpeg, includeNote) {
    const generationConfig = {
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
    };
    if (/^gemini-2\.5-flash/i.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };   // 單純擷取，不需要推理，速度快很多
    return {
        contents: [{
            role: 'user',
            parts: [
                { text: buildScanPrompt(includeNote) },
                { inline_data: { mime_type: 'image/jpeg', data: base64Jpeg } }
            ]
        }],
        generationConfig: generationConfig
    };
}

async function callGeminiEndpoint(apiKey, model, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SCAN_TIMEOUT_MS);
    try {
        return await fetch(`${GEMINI_API_BASE}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, {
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

    let model = getActiveGeminiModel();
    let res = await callGeminiEndpoint(apiKey, model, buildGeminiBody(model, base64Jpeg, includeNote));

    // 找不到模型（404）或這個模型不能用 generateContent（405）：自動偵測可用的標準模型，換一個重試一次
    if (res.status === 404 || res.status === 405) {
        localStorage.removeItem(DB_SCAN_MODEL);
        const detected = await resolveAvailableGeminiModel(apiKey);
        if (detected && detected !== model) {
            model = detected;
            res = await callGeminiEndpoint(apiKey, model, buildGeminiBody(model, base64Jpeg, includeNote));
        }
    }

    if (!res.ok) {
        let message = '';
        try { message = ((await res.json()).error || {}).message || ''; } catch (e) { /* 不是 JSON */ }
        const err = new Error(message || `HTTP ${res.status}`);
        err.httpStatus = res.status;
        err.modelUsed = model;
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
    if (status === 404 || status === 405) return '找不到可以使用的 AI 模型（試過 ' + modelName + '，伺服器回應 HTTP ' + status + '）。這把 Key 可能沒有開通 Gemini API，請到 Google AI Studio 確認後再試。';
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
