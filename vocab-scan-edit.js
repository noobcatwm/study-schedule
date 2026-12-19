// ==========================================
// vocab-scan-edit.js：拍照抓單字之前的「編輯／標記照片」視窗
//
// 流程：選好照片（拍照 1 張，或相簿一次最多 5 張）→ 先進到這個視窗 → 用螢光筆、畫筆、打勾印章在照片上
//   標出要抓的單字，需要的話裁切掉頁首頁尾 → 按「完成標記」把所有照片（連同標記痕跡）一起交給 AI。
//
// 資料：每張照片是一個 item { base, strokes, crop, history }
//   base     縮到最長邊 1600px 的畫布（原圖留在記憶體太大）
//   strokes  標記清單（座標都用 base 的像素）：{ type: 'hl' | 'pen' | 'check', color, pts: [[x, y], ...] }
//   crop     裁切範圍 { x, y, w, h }（base 的像素），null = 不裁切
//   history  復原用的快照：{ strokes, crop }
// 送出時才依裁切範圍輸出成最長邊 1200px 的 JPEG（品質 0.8）。
// ==========================================
const SCAN_EDIT_MAX_IMAGES = 5;
const SCAN_EDIT_BASE_SIDE = 1600;
const SCAN_COLOR_CHOICES = {
    hl:    ['#ffe600', '#7cfc00', '#ff9ecb'],   // 螢光筆：黃、綠、粉
    pen:   ['#e53935', '#1e66f5'],              // 畫筆：紅、藍
    check: ['#e53935', '#1e66f5']               // 打勾印章：紅、藍
};

let scanEdit = null;   // { open, items, index, tool, colors, drawing, cropDrag, append }

// ---------- 開啟 / 關閉 ----------
async function openScanEditor(files) {
    if (scanBusy) return;
    scanEdit = {
        open: true, items: [], index: 0, tool: 'hl',
        colors: { hl: SCAN_COLOR_CHOICES.hl[0], pen: SCAN_COLOR_CHOICES.pen[0], check: SCAN_COLOR_CHOICES.check[0] },
        drawing: null, cropDrag: null, append: false
    };
    openModal('scan-edit-modal');
    await addScanEditorFiles(files);
    if (scanEdit && scanEdit.items.length === 0) closeScanEditor();   // 一張都讀不進來
}

function closeScanEditor() {
    if (scanEdit) scanEdit.open = false;
    scanEdit = null;
    const el = document.getElementById('scan-edit-modal');
    if (el) el.classList.remove('active', 'closing');
}

async function addScanEditorFiles(files) {
    if (!scanEdit) return;
    let list = Array.from(files || []);
    const room = SCAN_EDIT_MAX_IMAGES - scanEdit.items.length;
    if (list.length > room) {
        alert(`一次最多 ${SCAN_EDIT_MAX_IMAGES} 張照片，只會加入前 ${Math.max(room, 0)} 張。`);
        list = list.slice(0, Math.max(room, 0));
    }
    for (const file of list) {
        try {
            const item = await loadScanImage(file);
            if (!scanEdit) return;
            scanEdit.items.push(item);
            scanEdit.index = scanEdit.items.length - 1;
        } catch (e) {
            alert('有一張照片讀不進來，已略過：' + ((e && e.message) || e));
        }
    }
    renderScanEditor();
}

// 讀照片並縮到最長邊 1600px
function loadScanImage(file) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            try {
                const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
                const k = Math.min(1, SCAN_EDIT_BASE_SIDE / Math.max(W, H));
                const base = document.createElement('canvas');
                base.width = Math.max(1, Math.round(W * k));
                base.height = Math.max(1, Math.round(H * k));
                const ctx = base.getContext('2d');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, base.width, base.height);
                ctx.drawImage(img, 0, 0, base.width, base.height);
                resolve({ base: base, strokes: [], crop: null, history: [] });
            } catch (e) {
                reject(e);
            } finally {
                URL.revokeObjectURL(url);
            }
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('無法讀取這張圖片（格式不支援？）')); };
        img.src = url;
    });
}

// ---------- 繪製 ----------
function scanUnit(item) {
    return Math.max(item.base.width, item.base.height) / 1000;   // 筆劃粗細的基準：照片最長邊 1000px 時為 1
}

function scanFullView(item) {
    return { x: 0, y: 0, w: item.base.width, h: item.base.height };
}

function drawScanStroke(ctx, s, X, Y, k, u) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (s.type === 'check') {
        const sz = 46 * u * k, cx = X(s.pts[0][0]), cy = Y(s.pts[0][1]);
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 6 * u * k;
        ctx.beginPath();
        ctx.moveTo(cx - 0.5 * sz, cy + 0.02 * sz);
        ctx.lineTo(cx - 0.15 * sz, cy + 0.38 * sz);
        ctx.lineTo(cx + 0.55 * sz, cy - 0.5 * sz);
        ctx.stroke();
    } else {
        if (s.type === 'hl') {
            ctx.globalCompositeOperation = 'multiply';   // 像真的螢光筆：蓋在字上字還看得到
            ctx.globalAlpha = 0.6;
            ctx.lineWidth = 30 * u * k;
        } else {
            ctx.lineWidth = 5 * u * k;
        }
        ctx.strokeStyle = s.color;
        ctx.beginPath();
        s.pts.forEach((p, i) => { if (i === 0) ctx.moveTo(X(p[0]), Y(p[1])); else ctx.lineTo(X(p[0]), Y(p[1])); });
        if (s.pts.length === 1) ctx.lineTo(X(s.pts[0][0]) + 0.01, Y(s.pts[0][1]));   // 只點一下也畫出一個圓點
        ctx.stroke();
    }
    ctx.restore();
}

// 把 item 的 view 範圍畫到 ctx（outW × outH），withMarks 決定要不要畫標記
function paintScanItem(ctx, item, view, outW, outH, withMarks) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(item.base, view.x, view.y, view.w, view.h, 0, 0, outW, outH);
    if (!withMarks) return;
    const k = outW / view.w, u = scanUnit(item);
    const X = x => (x - view.x) * k, Y = y => (y - view.y) * k;
    item.strokes.forEach(s => drawScanStroke(ctx, s, X, Y, k, u));
}

function currentScanView(item) {
    return (scanEdit.tool === 'crop' || !item.crop) ? scanFullView(item) : item.crop;   // 裁切工具時顯示整張，才拉得出範圍
}

function renderScanEditor() {
    if (!scanEdit) return;
    const item = scanEdit.items[scanEdit.index];
    const canvas = document.getElementById('scan-edit-canvas');
    const count = document.getElementById('scan-edit-count');
    if (count) count.textContent = scanEdit.items.length ? `第 ${scanEdit.index + 1}/${scanEdit.items.length} 張` : '尚無照片';

    // 工具列狀態
    document.querySelectorAll('#scan-edit-tools [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === scanEdit.tool));
    renderScanColors();

    const hint = document.getElementById('scan-edit-hint');
    if (hint) {
        const hints = {
            hl: '用手指在要抓的單字上塗一下（螢光筆）',
            pen: '用手指圈起要抓的單字（畫筆）',
            check: '點一下要抓的單字旁邊，蓋上打勾',
            eraser: '碰到哪一筆就擦掉哪一筆',
            crop: item && item.crop ? '拖曳選出新的裁切範圍（按「復原」可取消目前的裁切）' : '拖曳選出要保留的範圍，放開後裁切'
        };
        hint.textContent = hints[scanEdit.tool] || '';
    }
    renderScanThumbs();
    if (!item || !canvas) {
        if (canvas) { canvas.width = 1; canvas.height = 1; }
        return;
    }

    const view = currentScanView(item);
    const scale = Math.min(1, 1400 / Math.max(view.w, view.h));
    canvas.width = Math.max(1, Math.round(view.w * scale));
    canvas.height = Math.max(1, Math.round(view.h * scale));
    const ctx = canvas.getContext('2d');
    paintScanItem(ctx, item, view, canvas.width, canvas.height, true);

    // 裁切預覽：框外變暗
    if (scanEdit.tool === 'crop' && scanEdit.cropDrag) {
        const r = scanCropRect(scanEdit.cropDrag);
        const k = canvas.width / view.w;
        const x = (r.x - view.x) * k, y = (r.y - view.y) * k, w = r.w * k, h = r.h * k;
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.fillRect(0, 0, canvas.width, y);
        ctx.fillRect(0, y + h, canvas.width, canvas.height - y - h);
        ctx.fillRect(0, y, x, h);
        ctx.fillRect(x + w, y, canvas.width - x - w, h);
        ctx.strokeStyle = '#ffffff';
        ctx.setLineDash([10, 6]);
        ctx.lineWidth = 3;
        ctx.strokeRect(x, y, w, h);
        ctx.restore();
    }
}

function renderScanColors() {
    const box = document.getElementById('scan-edit-colors');
    if (!box) return;
    const choices = SCAN_COLOR_CHOICES[scanEdit.tool];
    box.innerHTML = '';
    if (!choices) { box.style.visibility = 'hidden'; return; }
    box.style.visibility = 'visible';
    choices.forEach(c => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'scan-swatch' + (scanEdit.colors[scanEdit.tool] === c ? ' on' : '');
        b.style.background = c;
        b.setAttribute('aria-label', '選擇顏色');
        b.onclick = () => { scanEdit.colors[scanEdit.tool] = c; renderScanColors(); };
        box.appendChild(b);
    });
}

function renderScanThumbs() {
    const box = document.getElementById('scan-edit-thumbs');
    if (!box) return;
    box.innerHTML = '';
    scanEdit.items.forEach((item, i) => {
        const c = document.createElement('canvas');
        const view = item.crop || scanFullView(item);
        const s = 56 / Math.max(view.w, view.h);
        c.width = Math.max(1, Math.round(view.w * s));
        c.height = Math.max(1, Math.round(view.h * s));
        paintScanItem(c.getContext('2d'), item, view, c.width, c.height, true);
        const wrap = document.createElement('button');
        wrap.type = 'button';
        wrap.className = 'scan-thumb' + (i === scanEdit.index ? ' on' : '');
        wrap.setAttribute('aria-label', `第 ${i + 1} 張`);
        wrap.onclick = () => { scanEdit.index = i; scanEdit.cropDrag = null; renderScanEditor(); };
        wrap.appendChild(c);
        box.appendChild(wrap);
    });
}

// ---------- 工具列動作 ----------
function setScanTool(tool) {
    if (!scanEdit) return;
    scanEdit.tool = tool;
    scanEdit.cropDrag = null;
    renderScanEditor();
}

function pushScanHistory(item) {
    item.history.push({ strokes: item.strokes.slice(), crop: item.crop ? Object.assign({}, item.crop) : null });
    if (item.history.length > 50) item.history.shift();
}

function scanEditUndo() {
    if (!scanEdit) return;
    const item = scanEdit.items[scanEdit.index];
    if (!item || item.history.length === 0) return;
    const prev = item.history.pop();
    item.strokes = prev.strokes;
    item.crop = prev.crop;
    renderScanEditor();
}

function scanEditClear() {
    if (!scanEdit) return;
    const item = scanEdit.items[scanEdit.index];
    if (!item || (item.strokes.length === 0 && !item.crop)) return;
    if (!confirm('要清除這張照片上所有的標記與裁切嗎？')) return;
    pushScanHistory(item);
    item.strokes = [];
    item.crop = null;
    renderScanEditor();
}

function scanEditNav(dir) {
    if (!scanEdit || scanEdit.items.length === 0) return;
    const n = scanEdit.items.length;
    scanEdit.index = (scanEdit.index + dir + n) % n;
    scanEdit.cropDrag = null;
    renderScanEditor();
}

function scanEditRemove() {
    if (!scanEdit || scanEdit.items.length === 0) return;
    if (!confirm('要移除這張照片嗎？')) return;
    scanEdit.items.splice(scanEdit.index, 1);
    scanEdit.index = Math.max(0, Math.min(scanEdit.index, scanEdit.items.length - 1));
    renderScanEditor();
}

// 在編輯視窗裡再加照片（拍照 1 張、相簿可多選）
function scanEditAdd(source) {
    if (!scanEdit) return;
    if (scanEdit.items.length >= SCAN_EDIT_MAX_IMAGES) return alert(`一次最多 ${SCAN_EDIT_MAX_IMAGES} 張照片。`);
    const input = document.getElementById(source === 'gallery' ? 'vocab-scan-file-gallery' : 'vocab-scan-file');
    if (!input) return;
    input.value = '';
    input.click();
}

// ---------- 手指 / 滑鼠在畫布上的動作 ----------
function scanPointerToImage(e) {
    const item = scanEdit.items[scanEdit.index];
    const canvas = document.getElementById('scan-edit-canvas');
    const rect = canvas.getBoundingClientRect();
    const view = currentScanView(item);
    const fx = rect.width ? (e.clientX - rect.left) / rect.width : 0;
    const fy = rect.height ? (e.clientY - rect.top) / rect.height : 0;
    return [view.x + Math.min(1, Math.max(0, fx)) * view.w, view.y + Math.min(1, Math.max(0, fy)) * view.h];
}

function scanDist2(a, b) { const dx = a[0] - b[0], dy = a[1] - b[1]; return dx * dx + dy * dy; }

// 橡皮擦：把碰到的整筆標記刪掉，回傳有沒有擦到東西
function eraseScanAt(item, pt) {
    const u = scanUnit(item);
    const r2 = Math.pow(28 * u, 2);
    const before = item.strokes.length;
    item.strokes = item.strokes.filter(s => {
        if (s.type === 'check') return scanDist2(s.pts[0], pt) > Math.pow(46 * u, 2) * 0.5;
        return !s.pts.some(p => scanDist2(p, pt) <= r2);
    });
    return item.strokes.length !== before;
}

function scanCropRect(drag) {
    const x1 = Math.min(drag.start[0], drag.cur[0]), x2 = Math.max(drag.start[0], drag.cur[0]);
    const y1 = Math.min(drag.start[1], drag.cur[1]), y2 = Math.max(drag.start[1], drag.cur[1]);
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

function onScanPointerDown(e) {
    if (!scanEdit || scanEdit.items.length === 0) return;
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    const canvas = e.currentTarget;
    if (canvas.setPointerCapture && e.pointerId !== undefined) { try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 模擬環境沒有 */ } }
    const item = scanEdit.items[scanEdit.index];
    const pt = scanPointerToImage(e);
    const tool = scanEdit.tool;

    if (tool === 'hl' || tool === 'pen') {
        pushScanHistory(item);
        const stroke = { type: tool, color: scanEdit.colors[tool], pts: [pt] };
        item.strokes.push(stroke);
        scanEdit.drawing = { kind: 'stroke', stroke: stroke };
    } else if (tool === 'check') {
        pushScanHistory(item);
        item.strokes.push({ type: 'check', color: scanEdit.colors.check, pts: [pt] });
        scanEdit.drawing = { kind: 'check' };
    } else if (tool === 'eraser') {
        const snapshot = { strokes: item.strokes.slice(), crop: item.crop };
        scanEdit.drawing = { kind: 'erase', snapshot: snapshot, pushed: false };
        if (eraseScanAt(item, pt)) { item.history.push(snapshot); scanEdit.drawing.pushed = true; }
    } else if (tool === 'crop') {
        scanEdit.cropDrag = { start: pt, cur: pt };
        scanEdit.drawing = { kind: 'crop' };
    }
    renderScanEditor();
}

function onScanPointerMove(e) {
    if (!scanEdit || !scanEdit.drawing) return;
    e.preventDefault();
    const item = scanEdit.items[scanEdit.index];
    const pt = scanPointerToImage(e);
    const d = scanEdit.drawing;
    if (d.kind === 'stroke') {
        const last = d.stroke.pts[d.stroke.pts.length - 1];
        if (scanDist2(last, pt) >= 4) d.stroke.pts.push(pt);
    } else if (d.kind === 'erase') {
        if (eraseScanAt(item, pt) && !d.pushed) { item.history.push(d.snapshot); d.pushed = true; }
    } else if (d.kind === 'crop' && scanEdit.cropDrag) {
        scanEdit.cropDrag.cur = pt;
    }
    renderScanEditor();
}

function onScanPointerUp(e) {
    if (!scanEdit || !scanEdit.drawing) return;
    const item = scanEdit.items[scanEdit.index];
    const d = scanEdit.drawing;
    scanEdit.drawing = null;
    if (d.kind === 'crop' && scanEdit.cropDrag) {
        const r = scanCropRect(scanEdit.cropDrag);
        scanEdit.cropDrag = null;
        const W = item.base.width, H = item.base.height;
        if (r.w >= W * 0.1 && r.h >= H * 0.1) {   // 太小的框當成誤觸，不裁切
            pushScanHistory(item);
            item.crop = { x: Math.max(0, r.x), y: Math.max(0, r.y), w: Math.min(W - Math.max(0, r.x), r.w), h: Math.min(H - Math.max(0, r.y), r.h) };
            scanEdit.tool = 'hl';   // 裁完回到螢光筆
        }
    }
    renderScanEditor();
}

// ---------- 輸出與送出 ----------
// 依裁切範圍輸出成最長邊 1200px 的 JPEG（品質 0.8）的 Base64；withMarks = false 時不畫標記
function exportScanItem(item, withMarks) {
    const view = item.crop || scanFullView(item);
    const k = Math.min(1, SCAN_MAX_SIDE / Math.max(view.w, view.h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(view.w * k));
    canvas.height = Math.max(1, Math.round(view.h * k));
    paintScanItem(canvas.getContext('2d'), item, view, canvas.width, canvas.height, withMarks);
    const dataUrl = canvas.toDataURL('image/jpeg', SCAN_JPEG_QUALITY);
    return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

// mode: 'marked' = 完成標記（只抓劃記處）｜'full' = 跳過標記（解析整頁）
// 送出前不關閉編輯視窗：辨識失敗時照片和標記都會留著，可以重試或修改後再送出
async function finishScanEditor(mode) {
    if (!scanEdit || scanBusy) return;
    if (scanEdit.items.length === 0) return alert('請先加入至少一張照片。');
    const withMarks = mode === 'marked';
    const payload = { images: scanEdit.items.map(item => exportScanItem(item, withMarks)), mode: withMarks ? 'marked' : 'full' };
    const ok = await runScanJob(async () => payload, { keepEditorOnFail: true });
    if (ok) closeScanEditor();
}

// ---------- 事件綁定 ----------
(function setupScanEditor() {
    const canvas = document.getElementById('scan-edit-canvas');
    if (!canvas) return;
    canvas.addEventListener('pointerdown', onScanPointerDown);
    canvas.addEventListener('pointermove', onScanPointerMove);
    canvas.addEventListener('pointerup', onScanPointerUp);
    canvas.addEventListener('pointercancel', onScanPointerUp);

    // 左右滑動切換照片：在標題列與縮圖列上橫向滑動（畫布上是畫畫，不拿來切換）
    let sx = null, sy = null;
    ['scan-edit-head', 'scan-edit-thumbs'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('touchstart', (e) => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; }, { passive: true });
        el.addEventListener('touchend', (e) => {
            if (sx === null) return;
            const t = e.changedTouches[0];
            const dx = t.clientX - sx, dy = t.clientY - sy;
            sx = sy = null;
            if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.5) scanEditNav(dx < 0 ? 1 : -1);
        }, { passive: true });
    });
})();
