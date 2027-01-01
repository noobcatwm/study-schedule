// ==========================================
// vocab-picker.js：從內建詞表混級挑選陌生字
// ==========================================

const DB_BUILTIN_PICK_PROGRESS = `builtinPickProgress_${DB_VERSION}`;
const BUILTIN_PICK_GROUP_ID = 'builtin_mixed_pick';
const BUILTIN_PICK_GROUP_NAME = '混級單字';
const BUILTIN_PICK_DEFAULT_LIMIT = 40;

let builtinPickRecordsByLevel = null;
let builtinPickState = null;
let builtinPickRoundLevels = [];
let builtinPickRoundIndex = 0;
let builtinPickStartLevel = 3;
let builtinPickStartWeight = 1;
let builtinPickFirstRound = true;
let builtinPickLimit = BUILTIN_PICK_DEFAULT_LIMIT;
let builtinPickBusy = false;
let builtinPickLoading = false;

function builtinPickValidLevel(value) {
    const level = Number(value);
    return BUILTIN_VOCAB_LEVELS.some(meta => meta.level === level) ? level : null;
}

function getBuiltinPickProgressSummary() {
    let saved = null;
    try { saved = JSON.parse(storeGetItem(DB_BUILTIN_PICK_PROGRESS) || 'null'); } catch (e) { saved = null; }
    const hasSupportedVersion = saved && (saved.version === 1 || saved.version === 2);
    const pendingByLevel = {};
    (Array.isArray(saved && saved.pending) ? saved.pending : []).forEach(ref => {
        const level = Number(ref && ref.level);
        pendingByLevel[level] = (pendingByLevel[level] || 0) + 1;
    });

    const levels = BUILTIN_VOCAB_LEVELS.map(meta => {
        const entry = hasSupportedVersion && saved.levels ? saved.levels[meta.level] : null;
        const total = entry && Array.isArray(entry.order) && entry.order.length ? entry.order.length : meta.wordCount;
        const seen = Math.min(total, Math.max(0, entry && Number.isInteger(entry.cursor) ? entry.cursor : 0));
        const savedCollected = entry && Number.isSafeInteger(entry.collected) && entry.collected >= 0
            ? entry.collected
            : (pendingByLevel[meta.level] || 0);
        const collected = Math.min(seen, savedCollected);
        const familiar = entry
            ? (typeof entry.familiar === 'string' ? decodeBuiltinPickFamiliar(entry.familiar, total).length
                : (Array.isArray(entry.familiar) ? entry.familiar.length : 0))
            : 0;
        return { level: meta.level, label: meta.pickLabel || `LV ${meta.level}`, total, seen, remaining: total - seen, collected, familiar };
    });
    const total = levels.reduce((sum, item) => sum + item.total, 0);
    const seen = levels.reduce((sum, item) => sum + item.seen, 0);
    const remaining = total - seen;
    const collected = levels.reduce((sum, item) => sum + item.collected, 0);
    const familiar = levels.reduce((sum, item) => sum + item.familiar, 0);
    const complete = total > 0 && remaining === 0;
    const percent = complete ? 100 : (total ? Math.min(99, Math.floor(seen / total * 100)) : 0);
    return { levels, total, seen, remaining, collected, familiar, percent, complete };
}

function renderBuiltinPickProgress() {
    const container = document.getElementById('builtin-pick-progress');
    if (!container) return;
    const summary = getBuiltinPickProgressSummary();
    const scannedLabel = `${summary.seen.toLocaleString()} / ${summary.total.toLocaleString()} 個`;
    container.innerHTML = `
        <div class="builtin-pick-progress-total">
            <div class="builtin-pick-progress-total-line"><strong>總覆蓋率</strong><strong>${summary.percent}%</strong></div>
            <div class="builtin-pick-progress-meter"><i style="width:${summary.percent}%"></i></div>
            <div class="builtin-pick-progress-note">已看 ${scannedLabel}・已收錄 ${summary.collected.toLocaleString()} 個不熟字</div>
        </div>
        <div class="builtin-pick-progress-table" role="table" aria-label="各級單字掃描進度">
            <div class="builtin-pick-progress-row heading" role="row"><span>Level</span><span>已看</span><span>待看</span><span>已收錄</span></div>
            ${summary.levels.map(item => `
                <div class="builtin-pick-progress-row" role="row">
                    <strong>${escapeHtml(item.label)}</strong>
                    <span>${item.seen.toLocaleString()}</span>
                    <span>${item.remaining.toLocaleString()}</span>
                    <span>${item.collected.toLocaleString()}</span>
                </div>`).join('')}
        </div>
        <p class="builtin-pick-progress-state">${summary.complete ? '所有 Level 都已完整掃過，可以開始新一輪。' : (summary.seen ? `還有 ${summary.remaining.toLocaleString()} 個字待看；繼續後會從未看過的字接續。` : '尚未開始；所有 Level 都會依序混合掃過。')}</p>`;

    const button = document.getElementById('builtin-pick-start-btn');
    if (button) button.textContent = summary.complete ? '開始新一輪挑選' : (summary.seen ? '繼續挑選' : '開始挑選');
    const reviewButton = document.getElementById('builtin-pick-review-btn');
    if (reviewButton) reviewButton.textContent = `回看已標熟悉的單字（${summary.familiar.toLocaleString()}）`;
}

function openBuiltinPickSetupModal() {
    const level = document.getElementById('builtin-pick-start-level');
    const weight = document.getElementById('builtin-pick-start-weight');
    const limit = document.getElementById('builtin-pick-limit');
    if (level) level.value = '3';
    if (weight) weight.value = '1';
    if (limit) limit.value = String(BUILTIN_PICK_DEFAULT_LIMIT);
    renderBuiltinPickProgress();
    openModal('builtin-pick-setup-modal');
}

function openBuiltinFamiliarReviewModal() {
    const selector = document.getElementById('builtin-familiar-review-level');
    const progress = document.getElementById('builtin-familiar-review-progress');
    const list = document.getElementById('builtin-familiar-review-list');
    if (selector) selector.value = 'all';
    if (progress) progress.innerHTML = '';
    if (list) list.innerHTML = '<div class="builtin-familiar-review-empty">正在讀取內建單字…</div>';
    openModal('builtin-familiar-review-modal');
    loadBuiltinPickRecords().then(() => {
        builtinPickState = loadBuiltinPickState();
        renderBuiltinFamiliarReview();
    }).catch(error => {
        if (list) list.innerHTML = `<div class="builtin-familiar-review-empty">讀取失敗：${escapeHtml(error && error.message ? error.message : error)}</div>`;
    });
}

function renderBuiltinFamiliarReview() {
    const selector = document.getElementById('builtin-familiar-review-level');
    const progress = document.getElementById('builtin-familiar-review-progress');
    const list = document.getElementById('builtin-familiar-review-list');
    if (!selector || !progress || !list || !builtinPickState || !builtinPickRecordsByLevel) return;

    const selectedLevel = selector.value;
    const selectedLevels = selectedLevel === 'all'
        ? BUILTIN_VOCAB_LEVELS
        : BUILTIN_VOCAB_LEVELS.filter(meta => String(meta.level) === selectedLevel);
    const selectedMeta = selectedLevel === 'all' ? null : BUILTIN_VOCAB_LEVELS.find(meta => String(meta.level) === selectedLevel);
    const label = selectedLevel === 'all' ? '全部 Level' : (selectedMeta ? (selectedMeta.pickLabel || `Level ${selectedMeta.level}`) : `Level ${selectedLevel}`);
    const total = selectedLevels.reduce((sum, meta) => sum + (builtinPickState.levels[meta.level]?.order.length || 0), 0);
    const seen = selectedLevels.reduce((sum, meta) => {
        const levelState = builtinPickState.levels[meta.level];
        return sum + Math.min(levelState ? levelState.order.length : 0, levelState ? levelState.cursor : 0);
    }, 0);
    const percent = total ? Math.min(100, Math.floor(seen / total * 100)) : 0;
    const familiarRefs = selectedLevels.flatMap(meta => {
        const levelState = builtinPickState.levels[meta.level];
        return (levelState && Array.isArray(levelState.familiar) ? levelState.familiar : [])
            .map(index => ({ level: meta.level, index }));
    }).filter(ref => (builtinPickRecordsByLevel[ref.level] || [])[ref.index]);
    const queued = new Set(builtinPickState.reviewQueue.map(ref => `${ref.level}:${ref.index}`));
    const queuedCount = builtinPickState.reviewQueue.filter(ref => selectedLevels.some(meta => meta.level === ref.level)).length;
    progress.innerHTML = `
        <div class="builtin-familiar-review-progress-line"><strong>本輪覆蓋率・${label}</strong><strong>${percent}%</strong></div>
        <div class="builtin-familiar-review-meter"><i style="width:${percent}%"></i></div>
        <div class="builtin-familiar-review-note">已看 ${seen.toLocaleString()} / ${total.toLocaleString()} 個・已標熟悉 ${familiarRefs.length.toLocaleString()} 個・待重看 ${queuedCount.toLocaleString()} 個</div>
        <div class="builtin-familiar-review-note">按「重看」加入待看佇列，再從挑選流程重新分類。</div>`;

    if (!familiarRefs.length) {
        list.innerHTML = '<div class="builtin-familiar-review-empty">此篩選條件下尚無已標熟悉的單字。</div>';
        return;
    }
    list.innerHTML = familiarRefs.map(ref => {
        const record = builtinPickRecordsByLevel[ref.level][ref.index] || {};
        const meta = BUILTIN_VOCAB_LEVELS.find(item => item.level === ref.level);
        const word = String(record['單字'] ?? '').trim();
        const reading = String(record['讀音'] ?? '').trim();
        const meaning = String(record['詞義'] ?? '').trim();
        const isQueued = queued.has(`${ref.level}:${ref.index}`);
        return `
            <article class="builtin-familiar-word-card">
                <div class="builtin-familiar-word-details">
                    <span class="builtin-familiar-word-level">${escapeHtml(meta ? (meta.pickLabel || `LV ${ref.level}`) : `LV ${ref.level}`)}</span>
                    <div class="builtin-familiar-word">${escapeHtml(word)}</div>
                    <div class="builtin-familiar-word-reading">${escapeHtml(reading) || '讀音：未提供'}</div>
                    <div class="builtin-familiar-word-meaning">${escapeHtml(meaning) || '（沒有提供詞義）'}</div>
                </div>
                <button type="button" class="action-btn builtin-familiar-review-btn" onclick="queueBuiltinFamiliarForReview(${ref.level}, ${ref.index})" ${isQueued ? 'disabled' : ''}>${isQueued ? '已排入' : '重看'}</button>
            </article>`;
    }).join('');
}

function queueBuiltinFamiliarForReview(level, index) {
    if (!builtinPickState) return;
    const levelState = builtinPickState.levels[level];
    if (!levelState || !levelState.familiar.includes(index)) return;
    if (builtinPickState.reviewQueue.some(ref => ref.level === level && ref.index === index)) return;

    builtinPickState.reviewQueue.push({ level, index });
    try {
        saveBuiltinPickState();
    } catch (error) {
        builtinPickState.reviewQueue.pop();
        alert('無法儲存待重看佇列，請確認裝置仍有可用儲存空間後再試。');
        return;
    }
    renderBuiltinFamiliarReview();
    renderBuiltinPickProgress();
}

async function loadBuiltinPickRecords() {
    if (builtinPickRecordsByLevel) return builtinPickRecordsByLevel;
    const entries = await Promise.all(BUILTIN_VOCAB_LEVELS.map(async meta => {
        const records = await fetchBuiltinVocabRecords(meta);
        return [meta.level, records];
    }));
    builtinPickRecordsByLevel = Object.fromEntries(entries);
    return builtinPickRecordsByLevel;
}

function shuffleBuiltinPickOrder(length) {
    const order = Array.from({ length }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
}

// 固定種子的洗牌：儲存時只留 seed（需要時重建相同順序）
function builtinPickRandomSeed() {
    return (Math.floor(Math.random() * 0xffffffff) >>> 0) || 1;
}

function shuffleBuiltinPickOrderSeeded(length, seed) {
    let s = (seed >>> 0) || 1;
    const rand = function () {
        s = (s + 0x6D2B79F5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const order = Array.from({ length }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
}

function newBuiltinPickLevelState(length) {
    const seed = builtinPickRandomSeed();
    return { seed: seed, order: shuffleBuiltinPickOrderSeeded(length, seed), cursor: 0, collected: 0, familiar: [] };
}

// 熟悉清單用位元圖（bitset）存成 base64：1000 個單字只佔約 170 個字元
function encodeBuiltinPickFamiliar(list, length) {
    const size = Math.max(1, Math.ceil(length / 8));
    const bytes = new Uint8Array(size);
    (list || []).forEach(index => {
        if (Number.isInteger(index) && index >= 0 && index < length) bytes[index >> 3] |= (1 << (index & 7));
    });
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    try { return btoa(bin); } catch (e) { return null; }
}

function decodeBuiltinPickFamiliar(encoded, length) {
    if (typeof encoded !== 'string' || !encoded) return [];
    try {
        const bin = atob(encoded);
        const out = [];
        for (let i = 0; i < bin.length && out.length < length; i++) {
            const value = bin.charCodeAt(i);
            if (!value) continue;
            for (let bit = 0; bit < 8; bit++) {
                if (!(value & (1 << bit))) continue;
                const index = i * 8 + bit;
                if (index < length) out.push(index);
            }
        }
        return out;
    } catch (e) { return []; }
}

function createBuiltinPickState() {
    const levels = {};
    BUILTIN_VOCAB_LEVELS.forEach(meta => {
        levels[meta.level] = newBuiltinPickLevelState((builtinPickRecordsByLevel[meta.level] || []).length);
    });
    return { version: 2, levels, pending: [], reviewQueue: [], pendingBatchId: null, pendingLimit: null };
}

function isBuiltinPickPermutation(order, length) {
    if (!Array.isArray(order) || order.length !== length) return false;
    const seen = new Uint8Array(length);
    for (const index of order) {
        if (!Number.isInteger(index) || index < 0 || index >= length || seen[index]) return false;
        seen[index] = 1;
    }
    return true;
}

function loadBuiltinPickState() {
    let saved = null;
    try { saved = JSON.parse(storeGetItem(DB_BUILTIN_PICK_PROGRESS) || 'null'); } catch (e) { saved = null; }
    if (!saved || (saved.version !== 1 && saved.version !== 2) || !saved.levels) return createBuiltinPickState();

    const state = { version: 2, levels: {}, pending: [], reviewQueue: [], pendingBatchId: null, pendingLimit: null };
    const collectedWasSaved = {};
    BUILTIN_VOCAB_LEVELS.forEach(meta => {
        const length = (builtinPickRecordsByLevel[meta.level] || []).length;
        const entry = saved.levels[meta.level];
        const cursor = entry && entry.cursor;
        const hasCollected = entry && Number.isSafeInteger(entry.collected) && entry.collected >= 0;
        collectedWasSaved[meta.level] = !!hasCollected;
        let order = entry && entry.order;
        let seed = entry && entry.seed;
        if (entry && Number.isInteger(seed) && !Array.isArray(order)) {
            order = shuffleBuiltinPickOrderSeeded(length, seed);
        }
        if (entry && isBuiltinPickPermutation(order, length) && Number.isInteger(cursor) && cursor >= 0 && cursor <= length) {
            const familiarSeen = new Set();
            let familiarRaw = [];
            if (saved.version === 2) {
                if (typeof entry.familiar === 'string') familiarRaw = decodeBuiltinPickFamiliar(entry.familiar, length);
                else if (Array.isArray(entry.familiar)) familiarRaw = entry.familiar;
            }
            const familiar = familiarRaw.filter(index => {
                if (!Number.isInteger(index) || index < 0 || index >= length || familiarSeen.has(index)) return false;
                familiarSeen.add(index);
                return true;
            });
            const levelState = {
                order: order.slice(),
                cursor,
                collected: hasCollected ? Math.min(cursor, entry.collected) : 0,
                familiar
            };
            if (Number.isInteger(seed)) levelState.seed = seed;
            state.levels[meta.level] = levelState;
        } else {
            state.levels[meta.level] = newBuiltinPickLevelState(length);
        }
    });

    const pendingSeen = new Set();
    (Array.isArray(saved.pending) ? saved.pending : []).forEach(ref => {
        const level = Number(ref && ref.level);
        const index = Number(ref && ref.index);
        const records = builtinPickRecordsByLevel[level];
        const key = `${level}:${index}`;
        if (records && Number.isInteger(index) && index >= 0 && index < records.length && !pendingSeen.has(key)) {
            state.pending.push({ level, index });
            pendingSeen.add(key);
        }
    });
    const reviewSeen = new Set();
    (saved.version === 2 && Array.isArray(saved.reviewQueue) ? saved.reviewQueue : []).forEach(ref => {
        const level = Number(ref && ref.level);
        const index = Number(ref && ref.index);
        const records = builtinPickRecordsByLevel[level];
        const key = `${level}:${index}`;
        const levelState = state.levels[level];
        if (records && levelState && Number.isInteger(index) && index >= 0 && index < records.length
            && levelState.familiar.includes(index) && !reviewSeen.has(key)) {
            state.reviewQueue.push({ level, index });
            reviewSeen.add(key);
        }
    });
    BUILTIN_VOCAB_LEVELS.forEach(meta => {
        if (!collectedWasSaved[meta.level]) {
            state.levels[meta.level].collected = state.pending.filter(ref => ref.level === meta.level).length;
        }
    });
    state.pendingBatchId = state.pending.length && typeof saved.pendingBatchId === 'string'
        ? saved.pendingBatchId
        : (state.pending.length ? newWordId() : null);
    state.pendingLimit = state.pending.length && Number.isSafeInteger(saved.pendingLimit) && saved.pendingLimit > 0
        ? saved.pendingLimit
        : null;
    return state;
}

function saveBuiltinPickState() {
    const levelsOut = {};
    BUILTIN_VOCAB_LEVELS.forEach(meta => {
        const levelState = builtinPickState && builtinPickState.levels ? builtinPickState.levels[meta.level] : null;
        if (!levelState) return;
        const length = (builtinPickRecordsByLevel[meta.level] || []).length;
        const familiarPacked = encodeBuiltinPickFamiliar(levelState.familiar, length);
        const out = {
            cursor: levelState.cursor,
            collected: levelState.collected,
            familiar: familiarPacked !== null ? familiarPacked : (levelState.familiar || [])
        };
        if (Number.isInteger(levelState.seed)) {
            out.seed = levelState.seed;   // 只存種子，不存整串洗牌順序
        } else {
            out.order = levelState.order;
        }
        levelsOut[meta.level] = out;
    });
    storeSetItem(DB_BUILTIN_PICK_PROGRESS, JSON.stringify({
        version: 2,
        levels: levelsOut,
        pending: builtinPickState.pending,
        reviewQueue: builtinPickState.reviewQueue,
        pendingBatchId: builtinPickState.pendingBatchId,
        pendingLimit: builtinPickState.pendingLimit
    }));
}

function builtinPickHasUnseenWords() {
    return BUILTIN_VOCAB_LEVELS.some(meta => {
        const level = builtinPickState.levels[meta.level];
        return level && level.cursor < level.order.length;
    });
}

function builtinPickHasRemaining() {
    return (builtinPickState.reviewQueue && builtinPickState.reviewQueue.length > 0) || builtinPickHasUnseenWords();
}

function builtinPickAllComplete() {
    return !builtinPickHasUnseenWords();
}

function resetBuiltinPickCycle() {
    BUILTIN_VOCAB_LEVELS.forEach(meta => {
        const length = (builtinPickRecordsByLevel[meta.level] || []).length;
        builtinPickState.levels[meta.level] = newBuiltinPickLevelState(length);
    });
}

function prepareBuiltinPickRound() {
    const active = BUILTIN_VOCAB_LEVELS
        .map(meta => meta.level)
        .filter(level => builtinPickState.levels[level].cursor < builtinPickState.levels[level].order.length);
    if (!active.length) {
        builtinPickRoundLevels = [];
        builtinPickRoundIndex = 0;
        return false;
    }

    const slots = 30;
    const weights = active.map(level => level === builtinPickStartLevel ? builtinPickStartWeight : 1);
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const quotas = weights.map(weight => slots * weight / totalWeight);
    const counts = quotas.map(Math.floor);
    let extraSlots = slots - counts.reduce((sum, count) => sum + count, 0);
    while (extraSlots > 0) {
        const bestRemainder = Math.max(...quotas.map((quota, i) => quota - counts[i]));
        const candidates = quotas.map((quota, i) => ({ i, remainder: quota - counts[i] }))
            .filter(item => Math.abs(item.remainder - bestRemainder) < 1e-9);
        counts[candidates[Math.floor(Math.random() * candidates.length)].i]++;
        extraSlots--;
    }

    const mixedOrder = [];
    active.forEach((level, i) => {
        for (let n = 0; n < counts[i]; n++) mixedOrder.push(level);
    });
    for (let i = mixedOrder.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [mixedOrder[i], mixedOrder[j]] = [mixedOrder[j], mixedOrder[i]];
    }
    if (builtinPickFirstRound) {
        const preferredIndex = mixedOrder.indexOf(builtinPickStartLevel);
        if (preferredIndex > 0) {
            mixedOrder.splice(preferredIndex, 1);
            mixedOrder.unshift(builtinPickStartLevel);
        }
        builtinPickFirstRound = false;
    }
    builtinPickRoundLevels = mixedOrder;
    builtinPickRoundIndex = 0;
    return true;
}

function getCurrentBuiltinPick() {
    if (builtinPickState.reviewQueue.length) {
        const ref = builtinPickState.reviewQueue[0];
        return { level: ref.level, index: ref.index, record: builtinPickRecordsByLevel[ref.level][ref.index], isReview: true };
    }
    while (true) {
        if (builtinPickRoundIndex >= builtinPickRoundLevels.length && !prepareBuiltinPickRound()) return null;
        const level = builtinPickRoundLevels[builtinPickRoundIndex];
        const levelState = builtinPickState.levels[level];
        if (!levelState || levelState.cursor >= levelState.order.length) {
            builtinPickRoundIndex++;
            continue;
        }
        const index = levelState.order[levelState.cursor];
        return { level, index, record: builtinPickRecordsByLevel[level][index], isReview: false };
    }
}

function startBuiltinPickSession() {
    if (builtinPickLoading) return;
    const level = parseInt(document.getElementById('builtin-pick-start-level').value, 10);
    const weight = Number(document.getElementById('builtin-pick-start-weight').value);
    const limit = Number(document.getElementById('builtin-pick-limit').value);
    if (builtinPickValidLevel(level) === null) return alert('請選擇起始程度。');
    if (![0.5, 1, 2, 3].includes(weight)) return alert('請選擇有效的混級比例。');
    if (!Number.isSafeInteger(limit) || limit < 1) return alert('每個單元的陌生字上限請填 1 以上的整數。');

    builtinPickLoading = true;
    builtinPickStartLevel = level;
    builtinPickStartWeight = weight;
    builtinPickFirstRound = true;
    builtinPickLimit = limit;
    builtinPickBusy = false;
    closeModal('builtin-pick-setup-modal');
    openModal('builtin-pick-modal');
    const container = document.getElementById('builtin-pick-session');
    container.innerHTML = '<div class="builtin-pick-message">正在讀取內建單字…</div>';

    loadBuiltinPickRecords().then(() => {
        builtinPickLoading = false;
        builtinPickState = loadBuiltinPickState();
        if (builtinPickAllComplete()) {
            if (builtinPickState.pending.length && !builtinPickState.reviewQueue.length) {
                finishBuiltinPick('complete');
                return;
            }
            if (!builtinPickState.pending.length && !builtinPickState.reviewQueue.length) resetBuiltinPickCycle();
        }
        if (builtinPickState.pending.length) {
            if (!builtinPickState.pendingBatchId) builtinPickState.pendingBatchId = newWordId();
            if (builtinPickState.pendingLimit) builtinPickLimit = builtinPickState.pendingLimit;
            else builtinPickState.pendingLimit = builtinPickLimit;
        } else {
            builtinPickState.pendingLimit = null;
        }
        saveBuiltinPickState();
        if (builtinPickState.pending.length >= builtinPickLimit) {
            finishBuiltinPick('limit');
            return;
        }
        prepareBuiltinPickRound();
        renderBuiltinPickCard();
    }).catch(error => {
        builtinPickLoading = false;
        container.innerHTML = `
            <div class="builtin-pick-message">
                <p>讀取內建單字失敗：${escapeHtml(error && error.message ? error.message : error)}</p>
                <button type="button" class="action-btn" onclick="startBuiltinPickSession()">重新讀取</button>
            </div>`;
    });
}

function renderBuiltinPickCard() {
    const container = document.getElementById('builtin-pick-session');
    const current = getCurrentBuiltinPick();
    if (!current) {
        finishBuiltinPick('complete');
        return;
    }

    const record = current.record || {};
    const meta = BUILTIN_VOCAB_LEVELS.find(item => item.level === current.level);
    const levelLabel = meta ? (meta.pickLabel || `LV ${current.level}`) : `LV ${current.level}`;
    const word = String(record['單字'] ?? '').trim();
    const meaning = String(record['詞義'] ?? '').trim();
    const reading = String(record['讀音'] ?? '').trim();
    container.innerHTML = `
        <div class="builtin-pick-count">已收錄不熟的字：${builtinPickState.pending.length} / ${builtinPickLimit}</div>
        <div class="builtin-pick-card" id="builtin-pick-card" aria-label="${escapeHtml(levelLabel)} 單字卡">
            <span class="builtin-pick-level">${escapeHtml(levelLabel)}</span>
            <div class="builtin-pick-word">${escapeHtml(word)}</div>
            ${reading ? `<div class="builtin-pick-reading">${escapeHtml(reading)}</div>` : ''}
            <div class="builtin-pick-meaning">${escapeHtml(meaning) || '（沒有提供詞義）'}</div>
            <div class="builtin-pick-hint">向左滑：熟悉・略過　／　向右滑：不熟・收錄</div>
        </div>
        <div class="builtin-pick-actions">
            <button type="button" class="action-btn" onclick="classifyBuiltinPick(false)">熟悉，略過</button>
            <button type="button" class="action-btn complete-btn" onclick="classifyBuiltinPick(true)">不熟，收進單元</button>
        </div>`;
    bindBuiltinPickSwipe();
}

function bindBuiltinPickSwipe() {
    const card = document.getElementById('builtin-pick-card');
    if (!card) return;
    let startX = 0, startY = 0, pointerId = null;

    card.addEventListener('pointerdown', event => {
        if (builtinPickBusy || event.button !== 0) return;
        startX = event.clientX;
        startY = event.clientY;
        pointerId = event.pointerId;
        card.classList.add('dragging');
        if (card.setPointerCapture) card.setPointerCapture(pointerId);
    });
    card.addEventListener('pointermove', event => {
        if (pointerId !== event.pointerId) return;
        const dx = event.clientX - startX;
        const dy = event.clientY - startY;
        if (Math.abs(dx) < Math.abs(dy)) return;
        card.style.transform = `translateX(${dx}px) rotate(${dx / 24}deg)`;
        card.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / 260));
    });
    card.addEventListener('pointerup', event => {
        if (pointerId !== event.pointerId) return;
        const dx = event.clientX - startX;
        pointerId = null;
        card.classList.remove('dragging');
        if (dx < -75) classifyBuiltinPick(false);
        else if (dx > 75) classifyBuiltinPick(true);
        else {
            card.style.transform = '';
            card.style.opacity = '';
        }
    });
    card.addEventListener('pointercancel', () => {
        pointerId = null;
        card.classList.remove('dragging');
        card.style.transform = '';
        card.style.opacity = '';
    });
}

function classifyBuiltinPick(isUnfamiliar) {
    if (builtinPickBusy || !builtinPickState) return;
    const current = getCurrentBuiltinPick();
    if (!current) return finishBuiltinPick('complete');
    builtinPickBusy = true;

    const levelState = builtinPickState.levels[current.level];
    const oldCursor = levelState.cursor;
    const oldCollected = levelState.collected || 0;
    const oldFamiliar = levelState.familiar.slice();
    const oldPending = builtinPickState.pending.slice();
    const oldReviewQueue = builtinPickState.reviewQueue.slice();
    const oldRoundIndex = builtinPickRoundIndex;
    const oldBatchId = builtinPickState.pendingBatchId;
    const oldPendingLimit = builtinPickState.pendingLimit;

    if (current.isReview) {
        builtinPickState.reviewQueue.shift();
        if (isUnfamiliar) levelState.familiar = levelState.familiar.filter(index => index !== current.index);
    } else if (!isUnfamiliar && !levelState.familiar.includes(current.index)) {
        levelState.familiar.push(current.index);
    }
    if (isUnfamiliar) {
        const alreadyPending = builtinPickState.pending.some(ref => ref.level === current.level && ref.index === current.index);
        if (!alreadyPending) {
            if (!builtinPickState.pending.length) builtinPickState.pendingLimit = builtinPickLimit;
            if (!builtinPickState.pendingBatchId) builtinPickState.pendingBatchId = newWordId();
            builtinPickState.pending.push({ level: current.level, index: current.index });
            levelState.collected = oldCollected + 1;
        }
    }
    if (!current.isReview) {
        levelState.cursor++;
        builtinPickRoundIndex++;
    }
    try {
        saveBuiltinPickState();
    } catch (error) {
        levelState.cursor = oldCursor;
        levelState.collected = oldCollected;
        levelState.familiar = oldFamiliar;
        builtinPickState.pending = oldPending;
        builtinPickState.reviewQueue = oldReviewQueue;
        builtinPickRoundIndex = oldRoundIndex;
        builtinPickState.pendingBatchId = oldBatchId;
        builtinPickState.pendingLimit = oldPendingLimit;
        builtinPickBusy = false;
        alert('無法儲存挑選進度，請確認裝置仍有可用儲存空間後再試。');
        renderBuiltinPickCard();
        return;
    }

    const card = document.getElementById('builtin-pick-card');
    if (card) {
        card.style.transition = 'transform .18s ease, opacity .18s ease';
        card.style.transform = `translateX(${isUnfamiliar ? 120 : -120}%) rotate(${isUnfamiliar ? 12 : -12}deg)`;
        card.style.opacity = '0';
    }
    setTimeout(() => {
        builtinPickBusy = false;
        if (builtinPickState.pending.length >= builtinPickLimit) finishBuiltinPick('limit');
        else if (!builtinPickHasRemaining()) finishBuiltinPick('complete');
        else renderBuiltinPickCard();
    }, 180);
}

function createBuiltinPickUnit() {
    if (!builtinPickState || !builtinPickState.pending.length) return null;
    const batchId = builtinPickState.pendingBatchId || newWordId();
    for (const group of vocabBanks) {
        const existing = (group.units || []).find(unit => unit.builtinPickBatchId === batchId);
        if (existing) return { groupId: group.groupId, unitName: existing.name, count: (existing.words || []).length, batchId };
    }

    const snapshot = JSON.stringify(vocabBanks);
    try {
        let group = vocabBanks.find(item => item.groupId === BUILTIN_PICK_GROUP_ID);
        if (!group) {
            group = { groupId: BUILTIN_PICK_GROUP_ID, groupName: BUILTIN_PICK_GROUP_NAME, units: [] };
            vocabBanks.push(group);
        }
        group.units = group.units || [];
        let unitNo = 1;
        while (group.units.some(unit => (unit.name || unit.title) === `${BUILTIN_PICK_GROUP_NAME} ${unitNo}`)) unitNo++;

        const words = builtinPickState.pending.map(ref => {
            const record = (builtinPickRecordsByLevel[ref.level] || [])[ref.index];
            return record ? builtinVocabWord(record, newWordId()) : null;
        }).filter(Boolean);
        if (!words.length) return null;
        const unitName = `${BUILTIN_PICK_GROUP_NAME} ${unitNo}`;
        group.units.push({
            groupId: group.groupId,
            groupName: group.groupName,
            id: newWordId(),
            name: unitName,
            words,
            vocabFont: 'default',
            builtinPickBatchId: batchId
        });
        saveVocabBanks();
        return { groupId: group.groupId, unitName, count: words.length, batchId };
    } catch (error) {
        vocabBanks = JSON.parse(snapshot);
        throw error;
    }
}

function finishBuiltinPick(reason) {
    if (!builtinPickState) return;
    builtinPickBusy = false;
    const container = document.getElementById('builtin-pick-session');
    let unit = null;
    let progressWarning = false;

    if (builtinPickState.pending.length) {
        try {
            unit = createBuiltinPickUnit();
        } catch (error) {
            container.innerHTML = `
                <div class="builtin-pick-message">
                    <p>單元儲存失敗：${escapeHtml(error && error.message ? error.message : error)}</p>
                    <button type="button" class="primary-btn" onclick="finishBuiltinPick('${reason}')">再試一次</button>
                </div>`;
            return;
        }
        if (unit) {
            const pending = builtinPickState.pending;
            const batchId = builtinPickState.pendingBatchId;
            const pendingLimit = builtinPickState.pendingLimit;
            builtinPickState.pending = [];
            builtinPickState.pendingBatchId = null;
            builtinPickState.pendingLimit = null;
            try { saveBuiltinPickState(); }
            catch (error) {
                builtinPickState.pending = pending;
                builtinPickState.pendingBatchId = batchId;
                builtinPickState.pendingLimit = pendingLimit;
                progressWarning = true;
            }
        }
    }

    const exhausted = reason === 'complete';
    let message = '';
    if (unit) {
        message = `已建立「${escapeHtml(unit.unitName)}」，收錄 ${unit.count} 個不熟的單字。`;
        if (exhausted) message += ' 內建單字本輪已全部看過。';
    } else if (exhausted) {
        message = '內建單字本輪已全部看過，沒有挑到不熟的單字。';
    } else {
        message = '挑選已完成。';
    }
    if (progressWarning) message += ' 單元已儲存，但挑選進度更新失敗；下次開啟時會自動同步。';

    container.innerHTML = `
        <div class="builtin-pick-message">
            <h3>挑選完成</h3>
            <p>${message}</p>
            ${unit ? `<button type="button" class="primary-btn" onclick="closeBuiltinPickResult(true)">查看新單元</button>` : ''}
            <button type="button" class="action-btn" onclick="closeBuiltinPickResult(false)">完成</button>
        </div>`;
    builtinPickResultGroupId = unit ? unit.groupId : null;
    renderVocabManager();
}

let builtinPickResultGroupId = null;
function closeBuiltinPickResult(openUnitList) {
    closeModal('builtin-pick-modal');
    renderVocabManager();
    const groupId = openUnitList ? builtinPickResultGroupId : null;
    builtinPickResultGroupId = null;
    if (groupId) setTimeout(() => openVocabUnitsModal(groupId), 190);
}
