// ==========================================
// vocab-quiz.js：單字庫的「選擇題 / 聽寫 / 拼寫」測驗
//
// 學習模式是四個分段控制器（每個單字庫一份，在「單字」畫面設定，見 vocab-manage.js）。
// 單字卡沒開時，三個測驗類型各自依檔位產生題目，再全部打散成一個序列。
//
// n = 該題型「可出題的單字數」（選擇題與拼單字需要有意思；拼讀音與聽寫讀音需要有讀音；
//     聽寫拼單字不需要意思），m = 這些單字的意思總數。
// 「部分」（1 檔）預設出一半的題數，再受「最大題數」限制；2、3 檔不受最大題數限制。
//
//   選擇題  1 部分：n 題（一半「單字選意思 w2m」、一半「意思選單字 m2w」，每個單字最多一題）
//           2 全部：2n 題（每個單字挑一個意思，w2m 與 m2w 各一題，單字與意思一對一）
//           3 所有：n + m 題（每個單字一題 w2m，每個意思再一題 m2w，單字與意思一對多）
//   聽寫    1 部分：n 的一半（無條件進位）｜2 全部：n 題｜3 與 2 相同（保留給之後的功能）
//   拼寫    拼單字（看意思輸入單字）：
//             1 部分：n 的一半，每個單字只挑一個意思（一對一）｜2 全部：n 題（一對一）｜3 所有：m 題（每個意思一題）
//           拼讀音（看單字輸入讀音）：每個單字一題；1 部分是一半，2、3 都是全部
//
// 選擇題：三個選項由上到下排列；干擾選項取自同一個單字庫底下的所有單字，
//   選項不足三個時，最下方留空，正確答案的位置仍然隨機。
// 拼寫答案比對：忽略前後空白與英文大小寫、全形半形視為相同；
//   拼讀音時平假名與片假名視為相同，讀音可用 / 、 , ; 或換行分隔多個可接受的答案。
//   輸入的單字若是「另一個也有同樣意思」的單字（近義詞），拼單字同樣算對（聽寫不接受）。
// 共通規則
//   - 題目順序完全隨機。
//   - 答錯：該單字記入 FSRS（會提早複習），同一題會再插回題目序列
//     （位置在目前題目之後第 5 題到最後一題之後，隨機）。
//   - 作答後：對的變綠、錯的變紅（選擇題會同時把正確選項標成綠色，
//     拼寫會顯示正確答案）。題目卡（不可翻面）漸變成一般單字卡
//     （預設停在正面，也就是單字），再按「下一題」。
// ==========================================

let activeQuizSession = null;

const QUIZ_FLASHCARD_IDS = {
    word: 'quiz-word-text',
    meaning: 'quiz-meaning-text',
    reading: 'quiz-reading-text',
    note: 'quiz-note-text',
    card: 'quiz-flashcard'
};

const QUIZ_OPTION_COUNT = 3;      // 選項數（上、中、下）
const QUIZ_RETRY_MIN_GAP = 5;     // 答錯的題目最早出現在目前題目之後的第幾題

// ------------------------------------------
// 小工具
// ------------------------------------------
function shuffleArray(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

// 比對用：去頭尾空白、全形半形統一、英文不分大小寫
function quizNorm(text) {
    // 彎撇號（iOS 的智慧標點會把 ' 自動換成 ’）與反引號一律當成 '，答案與輸入才不會因為撇號的樣子不同而判錯
    return String(text ?? '').normalize('NFKC').replace(/[\u2018\u2019\u02BC\u00B4`]/g, "'").trim().toLowerCase();
}

function uniqueByNorm(list) {
    const seen = new Set();
    return list.filter(t => {
        const k = quizNorm(t);
        if (!k || seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

// ------------------------------------------
// 設定與題目
// ------------------------------------------

// 依單字庫的學習模式（四個分段控制器），決定這次要出哪些題型與題數
function getQuizSettings(task) {
    const group = findGroupByUnitId(task.vocabBankId);
    return {
        levels: getGroupLevels(group),                 // { card, choice, dictation, spelling }
        maxQuestions: getGroupMaxQuestions(group),     // 0 = 不限制；只限制 1 檔
        capExempt: isUncappedTask(task),               // 待複習單字 / FSRS 複習任務不砍題數
        spellTarget: getGroupSpellTarget(group),
        spellDifficulty: getGroupSpellDifficulty(group),
        autoFlip: !!(group && group.autoFlip),         // 答題後單字卡自動翻到背面
        autoPlay: !!(group && group.autoPlay),         // 答完一題自動播放發音
        readingFirst: !!(group && group.readingFirst)  // 優先念讀音
    };
}

// 干擾選項的來源：同一個單字庫（主題）底下所有單元的單字；找不到主題時只用題目本身的單字
function getQuizPool(task, entries) {
    if (task.poolWords) return ensureUpgradedWords(task.poolWords).filter(e => e.word);   // 錯題本複習：自備選項來源
    const group = findGroupByUnitId(task.vocabBankId);
    let pool = [];
    if (group) {
        (group.units || []).forEach(unit => {
            pool = pool.concat(ensureUpgradedWords(unit.words || []));
        });
    } else {
        pool = entries.slice();
    }
    return pool.filter(e => e.word);
}

function pickRandom(list) {
    return list[Math.floor(Math.random() * list.length)];
}

// 「部分」（1 檔）的題數：預設一半的題數，再受最大題數限制
function partialCount(fullCount, settings) {
    let n = Math.ceil(fullCount / 2);
    if (settings.maxQuestions > 0 && !settings.capExempt) n = Math.min(n, settings.maxQuestions);
    return n;
}

// 選擇題：只出有填意思的單字
function buildChoiceQuestions(entries, level, settings) {
    const list = entries.filter(e => e.word && uniqueByNorm(e.meanings).length > 0);
    const out = [];
    if (level === 3) {
        // 所有：每個單字一題 w2m、每個意思一題 m2w（一對多）
        list.forEach(entry => {
            const meanings = uniqueByNorm(entry.meanings);
            out.push({ type: 'w2m', entry: entry, meaning: pickRandom(meanings) });
            meanings.forEach(meaning => out.push({ type: 'm2w', entry: entry, meaning: meaning }));
        });
    } else if (level === 2) {
        // 全部：每個單字挑一個意思，w2m 與 m2w 各一題（一對一）
        list.forEach(entry => {
            const meaning = pickRandom(uniqueByNorm(entry.meanings));
            out.push({ type: 'w2m', entry: entry, meaning: meaning });
            out.push({ type: 'm2w', entry: entry, meaning: meaning });
        });
    } else if (level === 1) {
        // 部分：題數 = n（受最大題數限制），一半 w2m、一半 m2w，每個單字最多一題
        const total = Math.min(list.length, (settings.maxQuestions > 0 && !settings.capExempt) ? settings.maxQuestions : list.length);
        shuffleArray(list).slice(0, total).forEach((entry, i) => {
            out.push({ type: i % 2 === 0 ? 'w2m' : 'm2w', entry: entry, meaning: pickRandom(uniqueByNorm(entry.meanings)) });
        });
    }
    return out;
}

// 聽寫：每個單字一題；聽寫讀音需要有讀音，聽寫單字不需要意思
function buildDictationQuestions(entries, level, settings) {
    const list = entries.filter(e => e.word && (settings.spellTarget !== 'reading' || quizNorm(e.reading) !== ''));
    const count = (level === 1) ? partialCount(list.length, settings) : list.length;
    return shuffleArray(list).slice(0, count).map(entry => ({
        type: 'spell', target: settings.spellTarget, entry: entry, meaning: null, dictation: true
    }));
}

// 拼寫：拼單字需要有意思；拼讀音需要有讀音
function buildSpellingQuestions(entries, level, settings) {
    if (settings.spellTarget === 'reading') {
        const list = entries.filter(e => e.word && quizNorm(e.reading) !== '');
        const count = (level === 1) ? partialCount(list.length, settings) : list.length;
        return shuffleArray(list).slice(0, count).map(entry => ({ type: 'spell', target: 'reading', entry: entry, meaning: null }));
    }

    const list = entries.filter(e => e.word && uniqueByNorm(e.meanings).length > 0);
    if (level === 3) {
        // 所有：每個意思各一題
        const out = [];
        list.forEach(entry => uniqueByNorm(entry.meanings).forEach(meaning => {
            out.push({ type: 'spell', target: 'word', entry: entry, meaning: meaning });
        }));
        return out;
    }
    // 1 部分 / 2 全部：每個單字只挑一個意思（一對一）
    const count = (level === 1) ? partialCount(list.length, settings) : list.length;
    return shuffleArray(list).slice(0, count).map(entry => ({
        type: 'spell', target: 'word', entry: entry, meaning: pickRandom(uniqueByNorm(entry.meanings))
    }));
}

// 題目序列：三種題型各自依檔位出題，再完全打散
function buildQuizQueue(entries, settings) {
    const lv = settings.levels;
    let queue = [];
    if (lv.choice > 0) queue = queue.concat(buildChoiceQuestions(entries, lv.choice, settings));
    if (lv.dictation > 0) queue = queue.concat(buildDictationQuestions(entries, lv.dictation, settings));
    if (lv.spelling > 0) queue = queue.concat(buildSpellingQuestions(entries, lv.spelling, settings));
    return shuffleArray(queue);
}

// 單字考意思：干擾選項是「別的單字」的單一個意思。
// 排除這個單字自己的任何意思（否則會有兩個正確答案）。
function pickMeaningDistractors(q, pool, need) {
    const ownMeanings = new Set(q.entry.meanings.map(quizNorm));
    const ownWord = quizNorm(q.entry.word);

    const lists = [];
    pool.forEach(e => {
        if (quizNorm(e.word) === ownWord) return;
        const usable = uniqueByNorm(e.meanings).filter(m => !ownMeanings.has(quizNorm(m)));
        if (usable.length > 0) lists.push(shuffleArray(usable));
    });
    shuffleArray(lists);

    const chosen = [];
    const seen = new Set(ownMeanings);
    const take = (m) => { chosen.push(m); seen.add(quizNorm(m)); };

    // 第一輪：每個單字最多取一個意思，讓干擾選項來源多樣
    for (const list of lists) {
        if (chosen.length >= need) break;
        const m = list.find(x => !seen.has(quizNorm(x)));
        if (m !== undefined) take(m);
    }
    // 第二輪：還不夠就從剩下的意思補
    for (const list of lists) {
        for (const m of list) {
            if (chosen.length >= need) break;
            if (!seen.has(quizNorm(m))) take(m);
        }
    }
    return chosen;
}

// 意思考單字：干擾選項是「別的單字」。
// 排除同樣也有這個意思的單字（近義詞），避免出現兩個正確答案。
function pickWordDistractors(q, pool, need) {
    const shown = quizNorm(q.meaning);
    const seen = new Set([quizNorm(q.entry.word)]);
    const chosen = [];

    shuffleArray(pool).forEach(e => {
        if (chosen.length >= need) return;
        const w = quizNorm(e.word);
        if (!w || seen.has(w)) return;
        if (e.meanings.some(m => quizNorm(m) === shown)) return;
        seen.add(w);
        chosen.push(e.word);
    });
    return chosen;
}

// 回傳已隨機排序的選項陣列（1 到 3 個）：[{ text, correct }]
function buildQuizOptions(q, pool) {
    const need = QUIZ_OPTION_COUNT - 1;
    const correctText = (q.type === 'w2m') ? q.meaning : q.entry.word;
    const distractors = (q.type === 'w2m')
        ? pickMeaningDistractors(q, pool, need)
        : pickWordDistractors(q, pool, need);

    return shuffleArray([
        { text: correctText, correct: true },
        ...distractors.map(text => ({ text: text, correct: false }))
    ]);
}

// 答錯的題目重新插回序列：位置在目前題目之後的第 5 題到最後一題之後（隨機）；
// 剩下的題目不到 5 題時就放到最後。回傳插入的位置。
function insertQuizRetry(queue, currentIndex, question) {
    const earliest = Math.min(currentIndex + QUIZ_RETRY_MIN_GAP, queue.length);
    const position = earliest + Math.floor(Math.random() * (queue.length - earliest + 1));
    queue.splice(position, 0, question);
    return position;
}

// ------------------------------------------
// 拼寫答案比對
// ------------------------------------------
function katakanaToHiragana(text) {
    return text.replace(/[\u30A1-\u30F6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

// 拼單字：忽略前後空白與大小寫，中間連續空白視為一個。
// 拼讀音：忽略所有空白，並把片假名視為平假名。
function normalizeSpellText(text, target) {
    const t = String(text ?? '').normalize('NFKC').trim().toLowerCase();
    if (target === 'reading') return katakanaToHiragana(t.replace(/\s+/g, ''));
    return t.replace(/\s+/g, ' ');
}

// 讀音欄可以用 / 、 , ; 或換行分隔多個都可接受的讀音
function splitReadingAlternatives(reading) {
    return String(reading ?? '').split(/[\/／、,，;；\n]/).map(x => x.trim()).filter(x => x !== '');
}

// 判斷拼寫答案。回傳 { correct, expected }，expected 為答錯時要顯示的正確答案。
function judgeSpelling(q, typed, pool) {
    if (q.target === 'reading') {
        const expected = q.entry.reading;
        const accepted = [expected].concat(splitReadingAlternatives(expected));
        const t = normalizeSpellText(typed, 'reading');
        return {
            correct: t !== '' && accepted.some(a => normalizeSpellText(a, 'reading') === t),
            expected: expected
        };
    }

    // 拼單字：另一個「也有同樣意思」的單字（近義詞）也算對（聽寫只聽發音，不接受近義詞）
    const accepted = [q.entry.word];
    if (!q.dictation) pool.forEach(e => {
        if (quizNorm(e.word) === quizNorm(q.entry.word)) return;
        if (e.meanings.some(m => quizNorm(m) === quizNorm(q.meaning))) accepted.push(e.word);
    });
    const t = normalizeSpellText(typed, 'word');
    return {
        correct: t !== '' && accepted.some(a => normalizeSpellText(a, 'word') === t),
        expected: q.entry.word
    };
}

// ------------------------------------------
// 開始 / 結束
// ------------------------------------------
function quizEmptyMessage(settings) {
    const lv = settings.levels;
    const reading = settings.spellTarget === 'reading';
    const needMeaning = lv.choice > 0 || (lv.spelling > 0 && !reading);
    const needReading = reading && (lv.spelling > 0 || lv.dictation > 0);
    let need = '';
    if (needMeaning && needReading) need = '（選擇題與拼單字需要填寫意思，拼讀音與聽寫讀音需要填寫讀音）';
    else if (needMeaning) need = '（單字需要填寫意思）';
    else if (needReading) need = '（單字需要填寫讀音）';
    return `這個單字庫目前沒有可以出題的單字${need}。\n請先補上，或到「單字」畫面更改學習模式。`;
}

function startQuizSession(task) {
    const settings = getQuizSettings(task);
    const entries = ensureUpgradedWords(getWordsForTask(task));
    const queue = buildQuizQueue(entries, settings);

    if (queue.length === 0) {
        alert(quizEmptyMessage(settings));
        return;
    }

    const bank = getVocabWordbankForTask(task);
    if (typeof resetPathSessionCompleted === 'function') resetPathSessionCompleted();
    activeQuizSession = {
        taskId: task.id,
        practice: !!task.isPractice,
        noFsrs: !!task.noFsrs,
        pathUnit: !!task.pathUnit,
        autoFlip: settings.autoFlip,
        autoPlay: settings.autoPlay,
        readingFirst: settings.readingFirst,
        vocabFont: task.vocabFont || (bank && bank.vocabFont) || 'default',
        settings: settings,
        pool: getQuizPool(task, entries),
        queue: queue,
        index: 0,
        answeredCount: 0,
        correctCount: 0,
        wrongWords: [],   // 答錯過的單字（每個單字只記一次）
        current: null
    };

    openModal('vocab-quiz-modal');
    showQuizQuestion();
}

function exitQuizSession() {
    if (typeof fsrsFlush === 'function') fsrsFlush();
    const input = document.getElementById('quiz-spell-input');
    if (input) input.blur();
    activeQuizSession = null;
    closeModal('vocab-quiz-modal');
}

function finishQuizSession() {
    if (typeof fsrsFlush === 'function') fsrsFlush();
    closeModal('vocab-quiz-modal');
    const session = activeQuizSession;
    activeQuizSession = null;
    if (!session) return;
    if (session.pathUnit && typeof markPathSessionCompleted === 'function') markPathSessionCompleted();

    // 從單字庫直接開始的練習：沒有對應計畫，顯示結算畫面
    if (session.practice) {
        const total = session.answeredCount || 0;
        const correct = session.correctCount || 0;
        const wrong = session.wrongWords.length;
        showVocabComplete({
            title: wrong > 0 ? '測驗完成' : '太棒了，全部答對',
            sub: '單字測驗',
            stats: [
                { label: '作答題數', value: total },
                { label: '答對', value: correct, tone: 'good' },
                { label: '答錯過', value: wrong, tone: wrong > 0 ? 'warn' : '' }
            ],
            note: wrong > 0 ? '答錯的單字已加入錯題本，會更早再出現。' : '全部答對，做得很好。'
        });
        return;
    }

    completeVocabTask(session.taskId, session.wrongWords, {
        withMiss: `測驗完成！有 ${session.wrongWords.length} 個單字答錯過，會在單字複習中提早再出現。`,
        allGood: '太棒了！所有題目都答對了。'
    });
}

// ------------------------------------------
// 畫面
// ------------------------------------------
function updateQuizProgress() {
    const s = activeQuizSession;
    const el = document.getElementById('quiz-progress');
    if (s && el) el.innerText = `${Math.min(s.index + 1, s.queue.length)} / ${s.queue.length}`;
}

function quizOptionHtml(option, question, vocabFont) {
    if (question.type === 'w2m') {
        return parseMixedFontText(option.text, vocabFont);                         // 意思選項
    }
    return `<span class="${getCustomFontClass(vocabFont)}">${escapeHtml(option.text)}</span>`;  // 單字選項
}

// 題目卡的標題與內容
// 拼單字的提示（顯示在題目文字的下一行）：
//   只有「字母」會變成底線；數字、空格、符號全部保留（所以片語也能用）。
//   頭尾提示依整個片語的字母數與位置計算：字母數 <= 3：第一個字母；<= 6：前後各一個；其餘：前後各兩個。
//   困難：只顯示首尾各一個字母；字母數 <= 3 只顯示第一個。
//   連續的底線之間插一個極細空格，才數得出有幾個字母。後面括號標示字母數。
//   例如 look forward to → lo_ _ _ _ _ _ _ _ _ to (13)
function buildSpellHint(word, difficulty) {
    const chars = Array.from(String(word ?? ''));
    const isLetter = (c) => /\p{L}/u.test(c);
    const letterIdx = [];
    chars.forEach((c, i) => { if (isLetter(c)) letterIdx.push(i); });
    const len = letterIdx.length;
    if (len === 0) return chars.join('');
    const hard = (difficulty === 'hard');
    const head = (hard || len <= 6) ? 1 : 2;
    const tail = len <= 3 ? 0 : ((hard || len <= 6) ? 1 : 2);
    if (len <= head + tail) return `${chars.join('')} (${len})`;   // 沒有可隱藏的字母
    const shown = new Set(letterIdx.slice(0, head).concat(tail > 0 ? letterIdx.slice(len - tail) : []));
    let out = '';
    chars.forEach((c, i) => {
        if (!isLetter(c) || shown.has(i)) { out += c; return; }
        out += (out.endsWith('_') ? '\u200A' : '') + '_';
    });
    return `${out} (${len})`;
}

function renderQuizCard(q, vocabFont) {
    const labelEl = document.getElementById('quiz-card-label');
    const textEl = document.getElementById('quiz-card-text');

    const showWord = () => {
        textEl.className = `flashcard-word ${getCustomFontClass(vocabFont)}`;
        textEl.innerText = q.entry.word;
        fitTextToWidth(textEl, '2.2rem');
    };
    const showMeaning = () => {
        textEl.className = 'quiz-card-meaning';
        textEl.innerHTML = parseMixedFontText(q.meaning, vocabFont);
        fitTextToWidth(textEl, '1.6rem');
    };

    if (q.dictation) {
        labelEl.innerText = (q.target === 'reading') ? '聽發音，輸入讀音' : '聽發音，輸入單字';
        textEl.className = 'quiz-card-meaning';
        textEl.style.fontSize = '';
        textEl.innerHTML = '<button type="button" class="dictation-btn" onclick="playDictation(event)">🔊 播放</button>';
        renderSpellHint(q, textEl, vocabFont);
        return;
    }

    if (q.type === 'w2m') {
        labelEl.innerText = '選出正確的意思';
        showWord();
    } else if (q.type === 'm2w') {
        labelEl.innerText = '選出正確的單字';
        showMeaning();
    } else if (q.target === 'reading') {
        labelEl.innerText = '輸入這個單字的讀音';
        showWord();
    } else {
        labelEl.innerText = '拼出這個意思的單字';
        showMeaning();
    }

    renderSpellHint(q, textEl, vocabFont);
}

// 拼單字的提示列：放在題目文字的下一行，字型與字級跟題目文字一致。
// 其他題型（選擇題、拼讀音）不顯示。
function renderSpellHint(q, textEl, vocabFont) {
    let hintEl = document.getElementById('quiz-card-hint');
    if (!hintEl) {
        hintEl = document.createElement('div');
        hintEl.id = 'quiz-card-hint';
        hintEl.style.marginTop = '10px';
        textEl.insertAdjacentElement('afterend', hintEl);
    }

    const isSpellWord = (q.type === 'spell' && q.target !== 'reading');
    if (!isSpellWord) {
        hintEl.style.display = 'none';
        hintEl.innerHTML = '';
        return;
    }

    hintEl.className = textEl.className;                 // 與題目相同的樣式（字型、粗細、斷行）
    const difficulty = (activeQuizSession && activeQuizSession.settings) ? activeQuizSession.settings.spellDifficulty : 'easy';
    hintEl.innerHTML = parseMixedFontText(buildSpellHint(q.entry.word, difficulty), vocabFont);
    hintEl.style.display = '';
    hintEl.style.fontSize = textEl.style.fontSize;       // 與題目縮放後的字級一致
}

// 聽寫：播放這題單字的發音（一律念單字本身，不念讀音，免得直接洩漏答案）
function playDictation(event) {
    if (event) event.stopPropagation();
    const s = activeQuizSession;
    if (!s || !s.current) return;
    if (!('speechSynthesis' in window)) {
        alert('這個瀏覽器不支援語音播放，無法聽寫。');
        return;
    }
    speakText(s.current.question.entry.word, s.vocabFont);
}

function resetSpellArea(q) {
    const input = document.getElementById('quiz-spell-input');
    input.value = '';
    input.readOnly = false;
    input.className = 'quiz-spell-input';
    input.placeholder = (q.target === 'reading') ? '輸入讀音' : '輸入單字';
    const result = document.getElementById('quiz-spell-result');
    result.textContent = '';
    result.classList.add('hidden');
    document.getElementById('quiz-spell-submit').classList.remove('hidden');
}

function showQuizQuestion() {
    const s = activeQuizSession;
    if (!s) return;

    if (s.index >= s.queue.length) {
        finishQuizSession();
        return;
    }

    const q = s.queue[s.index];
    const isSpell = (q.type === 'spell');
    const options = isSpell ? [] : buildQuizOptions(q, s.pool);
    s.current = { question: q, options: options, answered: false };

    const body = document.getElementById('quiz-body');
    const stage = document.getElementById('quiz-stage');

    // 換題：瞬間重置畫面，不播放漸變動畫
    body.classList.add('no-anim');
    stage.classList.remove('answered');

    renderQuizCard(q, s.vocabFont);

    // 選擇題：三個選項（不足三個時最下方留空）；拼寫題：輸入框
    const optionsEl = document.getElementById('quiz-options');
    optionsEl.classList.toggle('hidden', isSpell);
    optionsEl.classList.remove('answered');
    document.getElementById('quiz-spell').classList.toggle('hidden', !isSpell);

    if (isSpell) {
        resetSpellArea(q);
    } else {
        for (let i = 0; i < QUIZ_OPTION_COUNT; i++) {
            const btn = document.getElementById(`quiz-opt-${i}`);
            const option = options[i];
            if (option) {
                btn.className = 'quiz-option ' + (q.type === 'w2m' ? 'kind-meaning' : 'kind-word');
                btn.innerHTML = quizOptionHtml(option, q, s.vocabFont);
                btn.disabled = false;
                fitTextToWidth(btn, q.type === 'w2m' ? '0.95rem' : '1.1rem', { self: true });
            } else {
                btn.className = 'quiz-option blank';
                btn.innerHTML = '';
                btn.style.fontSize = '';
                btn.disabled = true;
            }
        }
    }

    // 答題後才會出現的一般單字卡：預設翻在正面（單字）
    document.getElementById('quiz-flashcard').classList.toggle('is-flipped', !!s.autoFlip);
    renderFlashcardContent(q.entry, s.vocabFont, QUIZ_FLASHCARD_IDS, !!s.readingFirst);

    document.getElementById('quiz-next-btn').classList.add('hidden');
    updateQuizProgress();

    void body.offsetWidth;   // 強制 reflow，讓上面的重置立刻生效
    body.classList.remove('no-anim');

    if (isSpell) document.getElementById('quiz-spell-input').focus({ preventScroll: true });
    if (q.dictation) playDictation();   // 聽寫：換題就自動播放一次（從按鈕操作進來，手機瀏覽器才允許出聲）
}

// 作答後的共通處理（選擇題與拼寫題共用）
function finishQuizAnswer(q, isCorrect) {
    const s = activeQuizSession;

    recordWordResult(q.entry, isCorrect, undefined, s.noFsrs);   // 錯題本：答錯累計、連續答對後移出
    s.answeredCount = (s.answeredCount || 0) + 1;
    if (isCorrect) s.correctCount = (s.correctCount || 0) + 1;

    if (!isCorrect) {
        // 單字加入待複習（每個單字只記一次）
        if (!s.wrongWords.some(w => quizNorm(w.word) === quizNorm(q.entry.word))) {
            s.wrongWords.push(q.entry);
        }
        // 同一題稍後再考一次（題目總數 +1）
        insertQuizRetry(s.queue, s.index, q);
    }

    // 題目卡漸變成一般單字卡
    document.getElementById('quiz-stage').classList.add('answered');

    // 自動播放：答完一題就念（在按下選項 / 送出答案的操作裡呼叫，手機瀏覽器才允許出聲）
    if (s.autoPlay) speakText(getSpeakTarget(q.entry, s.readingFirst), s.vocabFont);

    const isLast = (s.index >= s.queue.length - 1);
    const nextBtn = document.getElementById('quiz-next-btn');
    nextBtn.innerText = isLast ? '完成' : '下一題';
    nextBtn.classList.remove('hidden');
    updateQuizProgress();
}

// 按下選項（選擇題）
function answerQuiz(slot) {
    const s = activeQuizSession;
    if (!s || !s.current || s.current.answered) return;
    if (s.current.question.type === 'spell') return;

    const picked = s.current.options[slot];
    if (!picked) return;
    s.current.answered = true;

    const q = s.current.question;
    const correctSlot = s.current.options.findIndex(o => o.correct);

    // 選對：自己變綠。選錯：自己變紅，正確選項變綠。
    document.getElementById(`quiz-opt-${correctSlot}`).classList.add('correct');
    if (!picked.correct) {
        document.getElementById(`quiz-opt-${slot}`).classList.add('wrong');
    }
    document.getElementById('quiz-options').classList.add('answered');

    finishQuizAnswer(q, picked.correct);
}

// 按下「確認」或 Enter（拼寫題）
function submitSpelling() {
    const s = activeQuizSession;
    if (!s || !s.current || s.current.answered) return;
    const q = s.current.question;
    if (q.type !== 'spell') return;

    const input = document.getElementById('quiz-spell-input');
    const verdict = judgeSpelling(q, input.value, s.pool);
    s.current.answered = true;
    s.current.typed = input.value;
    s.current.correct = verdict.correct;

    input.readOnly = true;
    input.classList.add(verdict.correct ? 'correct' : 'wrong');
    input.blur();
    document.getElementById('quiz-spell-submit').classList.add('hidden');

    if (!verdict.correct) {
        const result = document.getElementById('quiz-spell-result');
        result.textContent = `正確答案：${verdict.expected}`;
        result.classList.remove('hidden');
    }

    finishQuizAnswer(q, verdict.correct);
}

function nextQuizQuestion() {
    const s = activeQuizSession;
    if (!s || !s.current || !s.current.answered) return;

    s.index++;
    if (s.index >= s.queue.length) {
        finishQuizSession();
        return;
    }
    showQuizQuestion();
}

// Enter 送出答案。輸入法選字時的 Enter（isComposing）不能算送出，否則日文讀音打到一半就會被判分。
(function bindSpellInput() {
    const input = document.getElementById('quiz-spell-input');
    if (!input) return;
    input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        submitSpelling();
    });
})();
