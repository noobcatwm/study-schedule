// ==========================================
// vocab-scan.js：拍照（或選相簿圖片）辨識單字書，批次加入單字
//
// 流程：按「拍照抓單字」→ 前端把圖片縮到最長邊 1200px、JPEG 品質 0.8 → 轉成 Base64 →
//   直接用 fetch 呼叫 Google Gemini REST API（預設 gemini-3.5-flash-lite；該模型找不到時，自動向 Google
//   查詢這把 Key 可用的標準模型，依固定的穩定版順序挑選，要求只回傳 JSON）→
//   跳出「確認匯入單字」視窗，可逐欄修改、刪除誤抓的字、手動補空白列 →
//   確認後把單字加進目前開著的「輸入單字 / 編輯單字」視窗的單字列（和「批次貼上」一樣，
//   最後要按該視窗的「儲存」才會寫進單字庫）。
//
// 設定（都存在這台裝置的 localStorage，不會進備份檔，也不會傳到 Gemini 以外的地方）：
//   gemini_api_key     Google Gemini API Key（AIza 開頭，或新版 AQ. 開頭）
//   gemini_prompt_presets  System Prompt 預設集（單字庫可指定用哪一個，存在單字庫的 scanPromptId）
//   gemini_scan_model  自動偵測後快取的可用模型名稱
//   gemini_system_prompt  進階設定：System Prompt（沒存＝用預設）
//   gemini_temperature    進階設定：Temperature（0～1，預設 0）（不合格或換 Key 時會自動清掉重新偵測）
// ==========================================
const DB_GEMINI_KEY = 'gemini_api_key';
const DB_SCAN_PRESETS = 'gemini_prompt_presets';   // 提示詞預設集 [{ id, name, prompt }]
const DB_SCAN_MODEL = 'gemini_scan_model';
const DB_SCAN_SYSPROMPT = 'gemini_system_prompt';
const DB_SCAN_TEMP = 'gemini_temperature';
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
// 自動偵測時固定從最新穩定版依序挑選
const GEMINI_MODEL_PRIORITY = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3-flash', 'gemini-2.5-flash'];
// 這些模型不是用 POST :generateContent 的標準文字／多模態模型（即時串流、語音、圖片生成、實驗版…），
// 呼叫會得到 405 / 400，一律排除
const GEMINI_MODEL_EXCLUDE = /live|audio|tts|exp|thinking|image|embedding|imagen|veo|aqa/i;
// 網址用拼接的方式組成：避免經過聊天視窗或 Markdown 編輯器複製貼上時被自動轉成連結格式
const GEMINI_API_BASE = ['https:', '', 'generativelanguage.googleapis.com', 'v1beta'].join('/');
const SCAN_MAX_SIDE = 1200;
const SCAN_JPEG_QUALITY = 0.8;
const SCAN_TIMEOUT_MS = 60000;

// 預設的 System Prompt（使用者沒改、或按「恢復預設值」時使用）
const DEFAULT_SCAN_SYSTEM_PROMPT = [
    "# Role",
    "你是一個極度精準、毫無創造力的「單字書圖片與文本結構化引擎」。你的唯一任務是將使用者提供的【單字書照片】或【單字書原文】100% 忠實轉換為指定的 JSON 結構，以填入單字學習 App 的對應欄位。",
    "",
    "# Core Directives (最高指導原則 — 違反任何一條即視為任務失敗)",
    "",
    "1. **絕對封閉知識庫（Zero External Knowledge）**：",
    "   - 你**只能**提取畫面或文字中實際出現的單字書內容。",
    "   - **嚴禁**使用你預訓練的英文知識來補充、修正、延伸或猜測任何單字書上沒寫的詞性、釋義、讀音、片語或例句。",
    "   - 若某個欄位（如讀音或補充內容）在單字書上完全沒出現，請輸出空字串 `\"\"`，**絕對禁止自行生成**。",
    "",
    "2. **詞性標準化與獨立拆解規則（最關鍵規則）**：",
    "   - 單字書中出現的**每一個詞性**，都必須拆成獨立的項目放進 `meanings` 陣列中，**嚴禁將不同詞性合併在同一行**。",
    "   - 每個項目的格式必須嚴格遵守 `[詞性縮寫][英文句點][中文釋義]`（中間不留空格，例如：`nu.住屋（總稱）`、`n.協定`、`vi.一致`）。",
    "   - **名詞詞性符號強制轉換規則**（若單字書使用 `[U]`、`[C]`、不可數、集合名詞等標示，請統一轉換為以下指定縮寫）：",
    "     * 一般可數名詞 / 未標示可數性之名詞：`n.`",
    "     * 不可數名詞（如 `[U]`、`uncountable`）：`nu.`",
    "     * 集合名詞（如 `collective`、`[C]集合`）：`N.`",
    "     * 集合名詞且不可數（如 `[U]集合`）：`Nu.`",
    "     * 其他常見詞性維持標準縮寫：`vt.`（及物動詞）、`vi.`（不及物動詞）、`v.`（動詞）、`adj.`（形容詞）、`adv.`（副詞）、`prep.`（介系詞）、`conj.`（連接詞）、`pron.`（代名詞）。",
    "",
    "3. **100% 完整萃取，嚴禁偷懶省略（Anti-Laziness）**：",
    "   - 若同一個詞性底下有多個中文釋義（例如 `(1) ... (2) ...` 或以分號、頓號分隔），必須**全部完整保留**在該詞性的釋義字串中，不可只抓第一個意思。",
    "   - 單字書上所有的補充內容（包含片語、搭配詞、同義字、反義字、衍生字、文法說明、例句與中譯），必須**逐字完整收錄**進 `notes` 欄位中，並使用換行符號 `\\n` 分隔不同項目（例如：`public housing 公共住宅，國宅\\nhousing cost/prices 房價`），不得遺漏任何一條。",
    "",
    "4. **忠實保留用字（Verbatim Fidelity）**：",
    "   - 中文釋義、括號註解（如 `（總稱）`、`與…一致`）與英文片語請完全照抄單字書的原始用字與標點，不要自行改寫或潤飾。",
    "",
    "# Self-Check Before Output",
    "輸出 JSON 前請逐字核對：",
    "1. 圖片/原文中的每一個單字是否都已提取？",
    "2. 每個單字的每一個詞性是否都獨立拆開，且不可數/集合名詞已正確標記為 `nu.` / `N.` / `Nu.`？",
    "3. 補充欄位 `notes` 是否完整收錄了單字書上所有的片語、例句與補充說明，且沒有摻雜任何單字書以外的腦補內容？"
].join('\n');
const DEFAULT_SCAN_TEMPERATURE = 0;

function getGlobalScanPrompt() {
    const saved = localStorage.getItem(DB_SCAN_SYSPROMPT);
    return (saved && saved.trim()) ? saved : DEFAULT_SCAN_SYSTEM_PROMPT;
}

function getScanTemperature() {
    const n = parseFloat(localStorage.getItem(DB_SCAN_TEMP));
    return (Number.isFinite(n) && n >= 0 && n <= 1) ? n : DEFAULT_SCAN_TEMPERATURE;
}

// 回應格式：每個單字的每個詞性是 meanings 陣列裡獨立的一項
const SCAN_RESPONSE_SCHEMA = {
    type: 'OBJECT',
    properties: {
        words: {
            type: 'ARRAY',
            items: {
                type: 'OBJECT',
                properties: {
                    word: { type: 'STRING' },
                    meanings: { type: 'ARRAY', items: { type: 'STRING' } },
                    pronunciation: { type: 'STRING' },
                    notes: { type: 'STRING' }
                },
                required: ['word', 'meanings', 'pronunciation', 'notes']
            }
        }
    },
    required: ['words']
};

let scanContainerId = null;   // 辨識結果要加到哪個單字列容器
let scanBusy = false;

function getGeminiKey() {
    return (localStorage.getItem(DB_GEMINI_KEY) || '').trim();
}

// 模型名稱是否是可以用 generateContent 的標準 Gemini 模型
function isUsableGeminiModelName(name) {
    return /^gemini-[0-9a-z.\-]+$/i.test(name || '') && !GEMINI_MODEL_EXCLUDE.test(name);
}

// 目前要用的模型：快取裡存的如果是舊的（例如 2.5-flash）或不合格的，自動清掉改用最新預設
function getActiveGeminiModel() {
    const cached = (localStorage.getItem(DB_SCAN_MODEL) || '').trim();
    if (cached && (!isUsableGeminiModelName(cached) || (/^gemini-[12]\./i.test(cached) && !GEMINI_MODEL_PRIORITY.includes(cached)))) {
        localStorage.removeItem(DB_SCAN_MODEL);
        return DEFAULT_GEMINI_MODEL;
    }
    return cached || DEFAULT_GEMINI_MODEL;
}

// 補充內容一律收錄（原本的開關已移除）
function isScanNoteOn() {
    return true;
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
        const status = document.getElementById(p + '-key-status');
        if (status) status.textContent = getGeminiKey() ? '已儲存 API Key' : '尚未設定 API Key';
        const sp = document.getElementById(p + '-sysprompt-input');
        if (sp && document.activeElement !== sp) sp.value = getGlobalScanPrompt();
        const temp = document.getElementById(p + '-temp-input');
        if (temp && document.activeElement !== temp) temp.value = getScanTemperature();
        const tempVal = document.getElementById(p + '-temp-val');
        if (tempVal) tempVal.textContent = getScanTemperature().toFixed(1);
    });
    renderScanPresetSelects();
}

// ----- System Prompt 預設集 -----
function getScanPresets() {
    try {
        const a = JSON.parse(storeGetItem(DB_SCAN_PRESETS) || '[]');
        return Array.isArray(a) ? a.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.prompt === 'string') : [];
    } catch (e) { return []; }
}

function saveScanPresets(list) {
    storeSetItem(DB_SCAN_PRESETS, JSON.stringify(list));
}

function renderScanPresetSelects() {
    const list = getScanPresets();
    SCAN_SETTING_PREFIXES.forEach(p => {
        const sel = document.getElementById(p + '-preset-select');
        if (!sel) return;
        const cur = sel.value;
        sel.innerHTML = '<option value="">— 選擇預設集 —</option>' + list.map(x => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.name)}</option>`).join('');
        sel.value = list.some(x => x.id === cur) ? cur : '';
    });
    renderGroupScanPresetSelect(vocabBanks.find(g => g.groupId === currentSelectedGroupId));
}

function setScanPresetSelection(id) {
    SCAN_SETTING_PREFIXES.forEach(p => { const sel = document.getElementById(p + '-preset-select'); if (sel) sel.value = id; });
}

// 把輸入框目前的內容存成預設集（同名會覆蓋）
function saveScanPreset(p = 'scan') {
    const ta = document.getElementById(p + '-sysprompt-input');
    if (!ta) return;
    const text = ta.value.trim();
    if (!text) return alert('提示詞是空的，無法儲存。');
    const list = getScanPresets();
    const sel = document.getElementById(p + '-preset-select');
    const selected = list.find(x => x.id === (sel && sel.value));
    const input = prompt('預設集名稱：', selected ? selected.name : '');
    if (input === null) return;
    const name = input.trim();
    if (!name) return alert('請輸入預設集名稱。');
    let id;
    const dup = list.find(x => x.name === name);
    if (dup) {
        if (!confirm(`已經有「${name}」這個預設集，要覆蓋嗎？`)) return;
        dup.prompt = ta.value;
        id = dup.id;
    } else {
        id = 'sp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        list.push({ id: id, name: name, prompt: ta.value });
    }
    saveScanPresets(list);
    renderScanPresetSelects();
    setScanPresetSelection(id);
}

// 把預設集放進輸入框，成為全域的 System Prompt
function loadScanPreset(p = 'scan') {
    const sel = document.getElementById(p + '-preset-select');
    const preset = getScanPresets().find(x => x.id === (sel && sel.value));
    if (!preset) return alert('請先選擇一個預設集。');
    if (!confirm(`要把「${preset.name}」載入成全域的 System Prompt 嗎？目前輸入框的內容會被取代。`)) return;
    if (preset.prompt.trim() === DEFAULT_SCAN_SYSTEM_PROMPT.trim()) localStorage.removeItem(DB_SCAN_SYSPROMPT);
    else localStorage.setItem(DB_SCAN_SYSPROMPT, preset.prompt);
    syncScanSettingsUI();
}

function deleteScanPreset(p = 'scan') {
    const sel = document.getElementById(p + '-preset-select');
    const list = getScanPresets();
    const preset = list.find(x => x.id === (sel && sel.value));
    if (!preset) return alert('請先選擇一個預設集。');
    const used = vocabBanks.filter(g => g.scanPromptId === preset.id).length;
    if (!confirm(`確定要刪除預設集「${preset.name}」嗎？` + (used > 0 ? `\n有 ${used} 個單字庫指定了它，刪除後會改用全域提示詞。` : ''))) return;
    saveScanPresets(list.filter(x => x.id !== preset.id));
    if (used > 0) { vocabBanks.forEach(g => { if (g.scanPromptId === preset.id) delete g.scanPromptId; }); saveVocabBanks(); }
    renderScanPresetSelects();
}

// 單字庫（主題）的提示詞：「檢視單元」畫面的下拉選單
function renderGroupScanPresetSelect(group) {
    const sel = document.getElementById('vocab-scan-preset-select');
    if (!sel) return;
    const list = getScanPresets();
    sel.innerHTML = '<option value="">使用全域提示詞</option>' + list.map(x => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.name)}</option>`).join('');
    sel.value = (group && list.some(x => x.id === group.scanPromptId)) ? group.scanPromptId : '';
}

function changeVocabScanPreset() {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group) return;
    const id = document.getElementById('vocab-scan-preset-select').value;
    if (id) group.scanPromptId = id; else delete group.scanPromptId;
    saveVocabBanks();
}

// 這次掃描要用的 System Prompt：目前編輯的單元所屬的單字庫有指定預設集就用它，否則用全域的
function getScanSystemPrompt() {
    let unitId = null;
    let group = null;
    if (scanContainerId === 'vocab-input-rows-container') {
        unitId = currentWorkingTask && currentWorkingTask.vocabBankId;
        const customGroupId = currentWorkingTask && currentWorkingTask.__customPathGroupId;
        if (customGroupId) group = (vocabBanks || []).find(g => g.groupId === customGroupId) || null;
    }
    else if (scanContainerId === 'vocab-rows-container') unitId = currentWorkingBankId;
    if (!group) group = unitId ? findGroupByUnitId(unitId) : null;
    if (group && group.scanPromptId) {
        const preset = getScanPresets().find(x => x.id === group.scanPromptId);
        if (preset && preset.prompt.trim()) return preset.prompt;
    }
    return getGlobalScanPrompt();
}

// ----- 進階設定：System Prompt 與 Temperature（兩個設定區塊共用，改一邊另一邊同步）-----
// 內容和預設值一樣、或清空時，就不另外存（之後預設值有更新會自動套用）
function saveScanSystemPrompt(p = 'scan') {
    const el = document.getElementById(p + '-sysprompt-input');
    if (!el) return;
    const text = el.value.trim();
    if (!text || text === DEFAULT_SCAN_SYSTEM_PROMPT.trim()) localStorage.removeItem(DB_SCAN_SYSPROMPT);
    else localStorage.setItem(DB_SCAN_SYSPROMPT, el.value);
    el.blur();
    syncScanSettingsUI();
}

function resetScanSystemPrompt(p = 'scan') {
    if (!confirm('要把 System Prompt 恢復成預設值嗎？你修改的內容會被覆蓋。')) return;
    localStorage.removeItem(DB_SCAN_SYSPROMPT);
    const el = document.getElementById(p + '-sysprompt-input');
    if (el) el.blur();
    syncScanSettingsUI();
}

function saveScanTemperature(p = 'scan') {
    const el = document.getElementById(p + '-temp-input');
    if (!el) return;
    let n = parseFloat(el.value);
    if (!Number.isFinite(n)) n = DEFAULT_SCAN_TEMPERATURE;
    n = Math.round(Math.min(1, Math.max(0, n)) * 10) / 10;
    if (n === DEFAULT_SCAN_TEMPERATURE) localStorage.removeItem(DB_SCAN_TEMP);
    else localStorage.setItem(DB_SCAN_TEMP, String(n));
    el.blur();
    syncScanSettingsUI();
}

// 滑桿拖曳中：只即時更新數字，放開後才存
function previewScanTemperature(p = 'scan') {
    const el = document.getElementById(p + '-temp-input');
    const val = document.getElementById(p + '-temp-val');
    if (el && val) val.textContent = (parseFloat(el.value) || 0).toFixed(1);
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

// 選好照片後不直接送出：先進「編輯／標記照片」視窗（vocab-scan-edit.js）。
// 編輯視窗已經開著時（按了視窗裡的「新增照片」），就把照片加進去。
function onVocabScanFile(event) {
    const files = Array.from((event.target.files) || []);
    if (files.length === 0) return;
    if (typeof scanEdit !== 'undefined' && scanEdit && scanEdit.open) { addScanEditorFiles(files); return; }
    openScanEditor(files);
}

// 辨識中的遮罩：關閉時不播退場動畫、立刻移除。
// 送出時先把底下的視窗（照片編輯／批次貼上）收起來，畫面上只留一層遮罩，不然兩層疊起來會閃一下。
let scanHiddenModal = null;

function setScanBusy(busy) {
    scanBusy = busy;
    document.querySelectorAll('.scan-btn').forEach(b => { b.disabled = busy; b.style.opacity = busy ? '.5' : ''; });
    if (busy) {
        scanHiddenModal = null;
        if (typeof scanEdit !== 'undefined' && scanEdit && scanEdit.open) {
            scanHiddenModal = 'scan-edit-modal';
        } else {
            const paste = document.getElementById('vocab-paste-modal');
            if (paste && paste.classList.contains('active')) scanHiddenModal = 'vocab-paste-modal';
        }
        if (scanHiddenModal) document.getElementById(scanHiddenModal).classList.remove('active', 'closing');
        showHourglassLoading('正在透過 AI 辨識單字中...', '通常需要幾秒鐘，請稍候');
    } else {
        hideHourglassLoading();
    }
}

// 等瀏覽器把畫面更新完（遮罩真的不見了）再往下做
function waitForPaint() {
    return new Promise(resolve => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 30));
        else setTimeout(resolve, 30);
    });
}

// 辨識流程（拍照、選圖、批次貼上共用）：getPayload 回傳 { base64Jpeg } 或 { text }
// keepEditorOnFail: 拍照流程用；失敗時照片編輯視窗保持開啟，並可選擇直接重試
async function runScanJob(getPayload, opts = {}) {
    if (scanBusy) return false;
    const startedAt = Date.now();
    setScanBusy(true);
    let words = null, failure = null;
    try {
        const payload = await getPayload();
        words = await requestGeminiWords(payload, isScanNoteOn());
    } catch (err) {
        failure = err;
        console.error('[Scan]', err);
    }
    // 漏斗至少先顯示一秒，失敗時才不會一按就跳走
    const left = 1000 - (Date.now() - startedAt);
    if (left > 0) await new Promise(resolve => setTimeout(resolve, left));
    setScanBusy(false);        // 先徹底關掉遮罩…
    await waitForPaint();      // …等畫面更新…
    if (failure) {
        if (scanHiddenModal) { openModal(scanHiddenModal); scanHiddenModal = null; }   // 失敗：把剛剛收起來的視窗放回來
        const message = '辨識失敗：' + friendlyScanError(failure);
        const editorOpen = typeof scanEdit !== 'undefined' && scanEdit && scanEdit.open;
        if (opts.keepEditorOnFail && editorOpen) {
            // 用滑動確認視窗問要不要重試：原生 confirm 在部分 App 內建瀏覽器會「立刻回 true」，
            // 失敗時就會變成無限自動重試，畫面一直開關閃爍
            if (await swipeConfirm(message + '\n\n照片和標記都還留著。要直接重試嗎？', { title: '辨識失敗', label: '往右滑動重試' })) {
                return runScanJob(getPayload, opts);
            }
            // 按「取消」：回到照片編輯視窗，照片不會不見
        } else if (typeof showToast === 'function') {
            showToast(message);   // 不用 alert：App 內建瀏覽器會直接把 alert 關掉，看不到訊息
        } else {
            alert(message);
        }
        return false;
    }
    const paste = document.getElementById('vocab-paste-modal');
    if (paste && paste.classList.contains('active')) paste.classList.remove('active', 'closing');   // 來自批次貼上：收起貼上視窗
    scanHiddenModal = null;
    openScanPreview(words);
    return true;
}

// 單張照片、不經過編輯視窗直接送出（整頁解析）
function runVocabScan(file) {
    return runScanJob(async () => ({ images: [await compressImageToBase64(file)], mode: 'full' }));
}

// 批次貼上視窗的「AI 整理」：把貼上的單字書原文交給 AI，依同一套規則拆成單字、詞性、讀音、補充
function startAiPasteScan() {
    if (scanBusy) return;
    const text = (document.getElementById('vocab-paste-text').value || '').trim();
    if (!text) return alert('請先貼上單字書的原文。');
    if (!getGeminiKey()) {
        if (confirm('還沒設定 Gemini API Key，需要先設定才能使用 AI 整理。\n\n要現在去設定嗎？')) openScanSettings();
        return;
    }
    if (typeof vocabPasteContainerId === 'undefined' || !vocabPasteContainerId) return alert('找不到要加入的單字清單，請重新開啟批次貼上。');
    scanContainerId = vocabPasteContainerId;
    return runScanJob(async () => ({ text: text }));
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
// 給使用者訊息的部分（System Prompt 另外用 systemInstruction 帶入）
// mode: 'marked'（預設）= 只處理有手寫標記的單字｜'full' = 處理整頁所有單字、不依標記篩選
function buildScanUserText(includeNote, pastedText, imageCount, mode) {
    const lines = [];
    if (pastedText) {
        lines.push('請依照系統指示，把下面的【單字書原文】轉成 JSON。', '', '【單字書原文】', pastedText);
    } else {
        const n = imageCount || 1;
        lines.push('請嚴格依據以下提供的單字書圖片' + (n > 1 ? `（共 ${n} 張，依序為第 1～${n} 張）` : '') + '進行整理，並依照系統指示輸出 JSON。' +
            (n > 1 ? '多張圖片的結果請合併成同一個 words 陣列，同一個單字不要重複。' : ''));
        if (mode === 'full') {
            lines.push('注意：請處理圖片中整頁所有的單字，不要依手寫記號篩選。請完整提取詞性、釋義與補充內容（標題與解說文字不要當成單字）。');
        } else {
            lines.push('注意：若圖片中有手寫圈選、螢光筆劃記、打勾或打叉標記，請「僅提取」被圈選、劃記或打勾的單字；被打叉（✗）的單字代表不要，即使旁邊還有其他記號也請略過；若整頁完全沒有任何標記，才處理整頁所有單字。請完整提取詞性、釋義與補充內容（標題與解說文字不要當成單字）。');
        }
    }
    if (!includeNote) lines.push('', '本次不需要補充內容：每個單字的 notes 一律輸出空字串 ""。');
    return lines.join('\n');
}

// 向 Google 查詢這把 Key 目前能用的標準模型：
//   只留支援 generateContent 的 gemini 模型，並嚴格排除 live / audio / tts / exp / thinking / image /
//   embedding / imagen / veo 這類不是標準文字／多模態的模型；
//   再依 GEMINI_MODEL_PRIORITY 的固定順序挑最新穩定版，都沒有時才退而求其次選名稱最新的 flash。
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

// thinkingBudget: 0 支援 2.5 與 3.x 的 flash 系列（lite 模型預設無深度思考，帶入前確認支援性）
function buildGeminiBody(model, payload, includeNote, withThinking = true) {
    const generationConfig = {
        responseMimeType: 'application/json',   // 強制只回傳 JSON
        responseSchema: SCAN_RESPONSE_SCHEMA,
        temperature: getScanTemperature()
    };
    if (withThinking && /^gemini-(2\.5|3(\.5)?)-flash$/i.test(model)) {
        generationConfig.thinkingConfig = { thinkingBudget: 0 };   // 單純擷取，不需要推理，速度快很多
    }
    // 多張圖片打包成同一個請求：第一段是文字說明，後面每張圖一個 inline_data
    const images = payload.images || (payload.base64Jpeg ? [payload.base64Jpeg] : []);
    const parts = [{ text: buildScanUserText(includeNote, payload.text, images.length, payload.mode) }];
    images.forEach(b64 => parts.push({ inline_data: { mime_type: 'image/jpeg', data: b64 } }));
    return {
        systemInstruction: { parts: [{ text: getScanSystemPrompt() }] },
        contents: [{ role: 'user', parts: parts }],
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

async function requestGeminiWords(payload, includeNote) {
    const apiKey = getGeminiKey();
    if (!apiKey) throw new Error('NO_KEY');

    let model = getActiveGeminiModel();
    let withThinking = true;
    let res = await callGeminiEndpoint(apiKey, model, buildGeminiBody(model, payload, includeNote, withThinking));

    // 找不到模型（404）或這個模型不能用 generateContent（405）：自動偵測可用的標準模型，換一個重試一次
    if (res.status === 404 || res.status === 405) {
        localStorage.removeItem(DB_SCAN_MODEL);
        const detected = await resolveAvailableGeminiModel(apiKey);
        if (detected && detected !== model) {
            model = detected;
            res = await callGeminiEndpoint(apiKey, model, buildGeminiBody(model, payload, includeNote, withThinking));
        }
    }

    // 這個模型不接受 thinkingConfig（HTTP 400 且訊息提到 thinking）：不帶它再試一次
    if (res.status === 400) {
        let msg = '';
        try { msg = ((await res.clone().json()).error || {}).message || ''; } catch (e) { /* 不是 JSON */ }
        if (/thinking/i.test(msg)) {
            withThinking = false;
            res = await callGeminiEndpoint(apiKey, model, buildGeminiBody(model, payload, includeNote, withThinking));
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

// 把回應整理成預覽用的格式：meaning 是「每行一個詞性」的多行文字，note 保留換行
// （也容許舊格式：meaning 單一字串、reading、note）
function normalizeScanList(list, includeNote) {
    return list.map(it => {
        it = it || {};
        let meanings = [];
        if (Array.isArray(it.meanings)) meanings = it.meanings;
        else if (Array.isArray(it.meaning)) meanings = it.meaning;
        else if (typeof it.meanings === 'string') meanings = it.meanings.split(/\r?\n/);
        else if (typeof it.meaning === 'string') meanings = it.meaning.split(/\r?\n/);
        meanings = meanings.map(m => String(m ?? '').trim()).filter(Boolean);
        const note = String(it.notes ?? it.note ?? '').replace(/\r\n?/g, '\n').replace(/\\n/g, '\n').trim();
        return {
            word: String(it.word ?? '').trim(),
            meaning: meanings.join('\n'),
            reading: String(it.pronunciation ?? it.reading ?? '').trim(),
            note: includeNote ? note : ''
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
    if (status === 404 || status === 405) return 'HTTP ' + status + '（模型：' + modelName + '）：' + msg;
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
    [['word', '單字'], ['reading', '讀音'], ['meaning', '意思（每行一個詞性）'], ['note', '補充（片語、例句…）']].forEach(([key, label]) => {
        const multiline = (key === 'meaning' || key === 'note');
        const wrap = document.createElement('label');
        wrap.className = 'scan-field' + (multiline ? ' scan-wide' : '');
        const span = document.createElement('span');
        span.textContent = label;
        const input = document.createElement(multiline ? 'textarea' : 'input');
        if (multiline) input.rows = key === 'meaning' ? 2 : 3;
        else input.type = 'text';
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
        const meanings = it.meaning.split(/\r?\n/).map(s => s.trim()).filter(Boolean);   // 每行一個詞性（釋義裡的分號不拆）
        const row = addVocabRow(it.word, meanings, it.reading, scanContainerId, it.note);
        if (!firstRow) firstRow = row;
    });

    closeModal('vocab-scan-modal');
    if (firstRow) firstRow.scrollIntoView({ block: 'nearest' });
    if (typeof refreshVocabTextareas === 'function') refreshVocabTextareas();
    alert(`已加入 ${items.length} 個單字到清單。\n確認內容後，記得按「儲存」才會寫進單字庫。`);
}
