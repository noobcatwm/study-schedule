// 靜態網站建置：把整個專案複製到 dist/，並為每一份內建單字庫產生
// 只有「單字、詞義」的 brief JSON（供搜尋與唯讀清單先用；原始大檔只在查看單字細節時讀取）。
// Level 7–8 的校訂資料在 data/builtin-vocab/en-level-7-8-repair.tsv，
// 建置時併入 dist 的單字庫，讓程式讀到的是校訂後的詞義、搭配、辨析、語法與例句。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = process.cwd();
const dist = path.join(root, 'dist');
const skipTop = new Set(['dist', 'node_modules', '.git', 'scripts', 'package.json', 'package-lock.json']);

// 建置時先檢查瀏覽器端 JS 的語法，避免把有語法錯誤的版本發佈出去
function validateBrowserScripts() {
    const files = [];
    const jsDir = path.join(root, 'js');
    if (fs.existsSync(jsDir)) {
        for (const name of fs.readdirSync(jsDir)) {
            if (name.endsWith('.js')) files.push(path.join('js', name));
        }
    }
    // english-phrases.js 是 module script（含 top-level await），不在此檢查
    for (const rel of files) {
        try {
            new vm.Script(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel });
        } catch (e) {
            throw new Error('瀏覽器程式語法錯誤：' + rel + '：' + (e && e.message ? e.message : e));
        }
    }
}

// [AI-AGENT-RELEASE-SYNC] 版本與更新紀錄的同步檢查。
// 改 js/version.js 的 APP_VERSION 時，js/release-info.js 最上面必須有同一版本的一筆紀錄；
// 這裡會驗證版本、日期排序、欄位與內容，不同步就讓建置失敗，不要把檢查移除或放寬。
function readAppVersion() {
    const file = path.join(root, 'js', 'version.js');
    const source = fs.readFileSync(file, 'utf8');
    const match = /const\s+APP_VERSION\s*=\s*"([^"]+)"/.exec(source);
    if (!match) throw new Error('js/version.js 找不到 APP_VERSION。');
    return match[1];
}

function readReleaseInfo() {
    const file = path.join(root, 'js', 'release-info.js');
    const source = fs.readFileSync(file, 'utf8');
    const sandbox = {};
    vm.runInNewContext(source + '\n;globalThis.__RELEASES = RELEASE_INFO;', sandbox, { filename: 'js/release-info.js' });
    return { source, entries: sandbox.__RELEASES };
}

function validateReleaseInfo() {
    const appVersion = readAppVersion();
    const { entries, source } = readReleaseInfo();
    const fail = (why) => {
        throw new Error('更新紀錄與版本不同步：' + why
            + '。請在 js/release-info.js 最上面新增 ' + appVersion + ' 的紀錄（版本字串要完全相同）。');
    };
    if (!Array.isArray(entries) || entries.length === 0) fail('RELEASE_INFO 是空的');
    if (entries[0].version !== appVersion) fail('第一筆是 ' + entries[0].version + '，APP_VERSION 是 ' + appVersion);
    const seen = new Set();
    let previousDate = '';
    entries.forEach((entry, index) => {
        const where = '第 ' + (index + 1) + ' 筆';
        if (!entry || typeof entry !== 'object') fail(where + '不是物件');
        if (typeof entry.version !== 'string' || !/^v\d+\.\d+(\.\d+)?$/.test(entry.version)) fail(where + '版本格式不對');
        if (seen.has(entry.version)) fail(where + '版本重複：' + entry.version);
        seen.add(entry.version);
        if (typeof entry.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) fail(where + '日期格式不是 YYYY-MM-DD');
        if (previousDate && entry.date > previousDate) fail(where + '日期沒有由新到舊');
        previousDate = entry.date;
        if (typeof entry.title !== 'string' || !entry.title.trim()) fail(where + '缺少標題');
        if (!Array.isArray(entry.items) || entry.items.length === 0) fail(where + '沒有更新內容');
        entry.items.forEach(text => {
            if (typeof text !== 'string' || !text.trim()) fail(where + '有空白或非文字的更新內容');
        });
    });
    return { appVersion, source: source };
}

function writeReleaseInfo() {
    const { appVersion, source } = validateReleaseInfo();
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const target = path.join(dist, 'js', 'release-info.js');
    fs.writeFileSync(target, source
        + '\n// 由 scripts/build.mjs 寫入：這次建置的版本與時間（App 的更新紀錄頁會顯示）。\n'
        + `const RELEASE_BUILD_AT = "${appVersion} · ${stamp}";\n`);
}

function copyDir(src, dest, isRoot) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        if (isRoot && skipTop.has(entry.name)) continue;
        if (entry.name === '.git') continue;
        const from = path.join(src, entry.name);
        const to = path.join(dest, entry.name);
        if (entry.isDirectory()) copyDir(from, to, false);
        else if (entry.isFile()) fs.copyFileSync(from, to);
    }
}

function readRepairRows() {
    const file = path.join(root, 'data', 'builtin-vocab', 'en-level-7-8-repair.tsv');
    if (!fs.existsSync(file)) return new Map();
    const map = new Map();
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        if (!line.trim() || line.startsWith('#')) continue;
        const cols = line.split('\t');
        const level = String(cols[0] || '').trim();
        const word = String(cols[1] || '').trim();
        if (!/^(7|8)$/.test(level) || !word) continue;
        map.set(`${level}:${word.trim().toLowerCase()}`, {
            pos: String(cols[2] || '').trim(),
            anti: String(cols[3] || '').trim(),
            collocation: String(cols[4] || '').trim(),
            note: String(cols[5] || '').trim(),
            grammar: String(cols[6] || '').trim(),
            exampleEn: String(cols[7] || '').trim(),
            exampleZh: String(cols[8] || '').trim(),
            ipa: String(cols[9] || '').trim(),
            meaning: String(cols[10] || '').trim()
        });
    }
    return map;
}

const POS_MARKER_RE = /(?:^|[；;。]\s*)((?:n|v|vt|vi|adj|adv|prep|conj|pron|num|art|det|interj|aux|int)\.)\s*/gi;
const KNOWN_POS = new Set(['n', 'v', 'vt', 'vi', 'adj', 'adv', 'prep', 'conj', 'pron', 'num', 'art', 'det', 'interj', 'aux', 'int']);

function normalizeMeanings(raw, posCsv, override) {
    if (override) {
        return override.split(/\s*(?:__|\|\|)\s*/).map(line => line.trim()).filter(Boolean);
    }
    const text = String(raw || '').replace(/\r/g, '').trim();
    if (!text) return [];
    const posList = String(posCsv || '').split(',').map(pos => pos.trim().toLowerCase()).filter(pos => KNOWN_POS.has(pos));
    const markers = [...text.matchAll(POS_MARKER_RE)];
    if (markers.length) {
        const lines = [];
        for (let i = 0; i < markers.length; i++) {
            const marker = markers[i];
            const pos = marker[1].slice(0, -1).toLowerCase();
            const start = marker.index + marker[0].length;
            const end = i + 1 < markers.length ? markers[i + 1].index : text.length;
            const body = text.slice(start, end).replace(/^[；;。\s]+|[；;。\s]+$/g, '');
            body.split(/[；;]/).map(part => part.trim()).filter(Boolean).forEach(part => {
                lines.push(`${pos}.${part.replace(/^[；;。\s]+|[；;。\s]+$/g, '')}`);
            });
        }
        if (lines.length) return lines;
    }
    const segments = text.split(/[；;]/).map(part => part.trim().replace(/^[；;。\s]+|[；;。\s]+$/g, '')).filter(Boolean);
    return segments.map((part, index) => `${posList[index] || posList[posList.length - 1] || 'n'}.${part}`);
}

function normalizeCollocation(raw, override) {
    const items = String(override || raw || '')
        .split(override ? '|' : /[；;]/)
        .map(item => String(item).trim())
        .filter(Boolean);
    return items.map(item => {
        if (/易混字形/.test(item)) return '';
        return item
            .replace(/[（(][^（）()]*[\u3400-\u9fff][^（）()]*[）)]/g, '')
            .replace(/^[0-9]+\s*[.、]\s*/, '')
            .replace(/\s*\+\s*/g, ' ')
            .replace(/\bsomeone\b/gi, 'sb')
            .replace(/\bsomebody\b/gi, 'sb')
            .replace(/\bsomething\b/gi, 'sth')
            .replace(/\bsomewhere\b/gi, '[place]')
            .replace(/\s+/g, ' ')
            .replace(/[。]$/, '')
            .trim();
    }).filter(Boolean).map((item, index) => `${index + 1}. ${item}`).join('\n');
}

function normalizeDistinction(raw, note, anti) {
    let base = String(note || raw || '').trim();
    if (!base.includes('反義')) {
        const antiText = anti && anti !== '-' ? `反義：${anti.replace(/[。]$/, '')}` : '反義：無直接反義詞／不適用';
        base = base ? `${base.replace(/[。\s]+$/, '')}。${antiText}。` : `${antiText}。`;
    }
    return base;
}

function defaultGrammar(posCsv) {
    const pos = String(posCsv || '').split(',')[0].trim().toLowerCase();
    if (pos === 'n') return '名詞；注意可數性、單複數與常見搭配。';
    if (pos === 'v' || pos === 'vt' || pos === 'vi') return '動詞；注意及物性、時態變化與搭配介系詞。';
    if (pos === 'adj') return '形容詞；可置於名詞前或作表語。';
    if (pos === 'adv') return '副詞；修飾動詞、形容詞或整句。';
    return '依詞性與上下文使用；注意搭配與語氣。';
}

// LV5–6：整理「單字、詞義、搭配」，並補強辨析與例句；讀音、語法原樣保留。
const LEVEL56_POS = ['n', 'v', 'adj', 'adv', 'prep', 'conj', 'pron', 'num', 'art', 'det', 'interj', 'aux', 'int'];
const LEVEL56_POS_RE = new RegExp(`(^|[；;。\\n])\\s*(${LEVEL56_POS.join('|')}|vt|vi)\\.\\s*`, 'gi');
const LEVEL56_LY_ADJECTIVES = new Set([
    'costly', 'cowardly', 'daily', 'deadly', 'elderly', 'friendly', 'likely', 'lively',
    'lonely', 'lovely', 'monthly', 'orderly', 'scholarly', 'scholarly', 'timely', 'weekly', 'yearly'
]);

function cleanMeaningPart(value) {
    return String(value || '')
        .replace(/^\s*(?:[①②③④⑤⑥⑦⑧⑨⑩]|[0-9]+[.、)])\s*/, '')
        .replace(/^[；;。：:\s]+|[；;。：:\s]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function splitTopLevel(text, delimiters) {
    const parts = [];
    let buffer = '';
    let depth = 0;
    for (const char of String(text || '')) {
        if (char === '（' || char === '(') depth += 1;
        else if ((char === '）' || char === ')') && depth > 0) depth -= 1;
        if (depth === 0 && delimiters.includes(char)) {
            if (buffer.trim()) parts.push(buffer);
            buffer = '';
        } else {
            buffer += char;
        }
    }
    if (buffer.trim()) parts.push(buffer);
    return parts;
}

function normalizeLevel56Pos(pos) {
    const value = String(pos || '').toLowerCase();
    return value === 'vt' || value === 'vi' ? 'v' : value;
}

function inferLevel56Pos(record) {
    const word = String(record['單字'] || '').trim().toLowerCase();
    const grammar = String(record['語法'] || '');
    const score = Object.fromEntries(LEVEL56_POS.map(pos => [pos, 0]));
    const add = (pos, points) => { score[pos] += points; };

    // 語法欄中的派生詞常以「副詞 xxx」「名詞 xxx」出現，先移除，避免把它們當成詞頭的詞性。
    const mainGrammar = grammar.replace(/(?:名詞|動詞|形容詞|副詞|介系詞|介詞|連接詞|代名詞|感嘆詞|助動詞|限定詞|數詞)\s+[A-Za-z][A-Za-z-]*/g, '');
    if (/(?:^|[；;。])\s*形容詞/.test(mainGrammar)) add('adj', 6);
    else if (/形容詞/.test(mainGrammar)) add('adj', 2);
    if (/(?:^|[；;。])\s*(?:及物動詞|不及物動詞|可作.*動詞|常作.*動詞|動詞|主要作動詞)/.test(mainGrammar)) add('v', 6);
    else if (/(及物動詞|不及物動詞|可作.*動詞|常作.*動詞|動詞用法|動詞義|接受詞|接 that 子句|被動式|過去式|現在分詞)/.test(mainGrammar)) add('v', 3);
    if (/(?:^|[；;。])\s*(?:可數名詞|不可數名詞|通常作.*名詞|名詞|複數.*名詞|集合名詞)/.test(mainGrammar)) add('n', 6);
    else if (/(可數名詞|不可數名詞|集合名詞|名詞複數|名詞用法|名詞義|名詞形式)/.test(mainGrammar)) add('n', 3);
    if (/(?:^|[；;。])\s*副詞/.test(mainGrammar)) add('adv', 5);
    else if (/副詞/.test(mainGrammar)) add('adv', 1);
    if (/(?:^|[；;。])\s*(?:介系詞|介詞)/.test(mainGrammar) || /介系詞片語/.test(mainGrammar)) add('prep', 5);
    if (/(?:^|[；;。])\s*連接詞/.test(mainGrammar)) add('conj', 5);
    if (/(?:^|[；;。])\s*代名詞/.test(mainGrammar)) add('pron', 5);

    if (/(不可數|可數|複數|單數形式|集合名詞)/.test(grammar)) add('n', 1);
    if (/(過去式|過去分詞|現在分詞|被動式|接受詞)/.test(grammar)) add('v', 1);

    if (/-ly$/.test(word) && !LEVEL56_LY_ADJECTIVES.has(word)) add('adv', 4);
    if (/(?:ous|ful|less|ive|able|ible|ic|ical|ish|ant|ent)$/.test(word)) add('adj', 3);
    if (/(?:ic|ical)$/.test(word)) add('adj', 1);
    if (/(?:ize|ise|ify|fy)$/.test(word)) add('v', 4);
    if (/(?:tion|sion|ment|ness|ity|ance|ence|ship|hood|ism|ist|ee|ure|dom)$/.test(word)) add('n', 3);
    if (/(?:cy|age|er|or|ry)$/.test(word)) add('n', 1);
    if (/ate$/.test(word)) add('v', 1);

    const order = ['adj', 'v', 'n', 'adv', 'prep', 'conj', 'pron', 'num', 'art', 'det', 'interj', 'aux', 'int'];
    let best = 'n';
    let bestScore = -1;
    for (const pos of order) {
        if (score[pos] > bestScore) {
            best = pos;
            bestScore = score[pos];
        }
    }
    return best;
}

const headPOS = new Map();
for (const [pos, words] of Object.entries({
 v:`abolish accelerate accommodate acknowledge acquaint adore allocate alter amend anticipate arouse assert assess astonish attribute authorize betray beware browse characterize cite cling commute compel compensate comply comprehend comprise conceal concede conceive condemn confine conform confront contaminate contemplate contend deceive dedicate defy depict deploy depress derive descend diagnose diminish disapprove disclose disconnect discriminate disrupt dissolve distract donate endorse entitle envision erupt evolve exceed exclaim exclude execute facilitate fascinate forge generate grieve incorporate indulge infect inherit initiate inject integrate intensify justify kidnap manipulate merge minimize modify nominate notify opt oversee overturn overwhelm penetrate perceive persist plead prescribe presume prevail proclaim prohibit prolong provoke qualify reassure recite recommend reinforce render repay shatter snatch sneak soak soar soften specialize specify speculate startle steer stimulate straighten stumble submit supervise suspend sustain tempt terrify testify thrive uncover undergo underline undermine undertake undo unfold unlock utilize wither yield
 abbreviate abide abound accumulate accustom administer administrate affirm alienate align allege amplify applaud ascend aspire assassinate attain avert beautify broaden cater certify civilize compile compute computerize condense conserve contradict convene cram cultivate dazzle deafen deduct deem deplete deprive despise detach detain deter devour differentiate disable discard dispense dispose diversify divert dwell elevate emigrate enhance enlighten enrich enroll equalize equate evacuate evoke excel exert expire falter flourish flunk formulate forsake fortify graze grumble harass harden haunt heighten hijack hospitalize hover humiliate illuminate imprison incur induce industrialize infer inflict inhabit inquire intervene intimidate intrude irritate kindle lessen liberate lighten linger magnify mar mediate meditate mingle mobilize modernize mourn mow nag narrate navigate nourish oblige obsess oppress orient originate outnumber overdo overhear paralyze perish persevere ponder populate preach precede preside privatize propel prosecute publicize purify radiate ratify reap reckon reconcile refine refresh refute rehabilitate rehearse rejoice reproduce resent reside restrain retrieve revive revolve roam rotate seduce sharpen simplify skim slay smuggle socialize soothe stabilize strangle stun subscribe subsidize suffocate summon suppress surpass symbolize sympathize transmit tuck underestimate unify unveil vibrate wag withhold wrestle yearn`,
 adj:`abnormal abrupt absurd abundant accessible acute administrative adverse agricultural allergic ample anonymous apt arrogant barren beneficial biological bizarre cautious chronic civic clinical cognitive coherent colonial comparable compassionate compatible competent compulsory confidential consecutive constitutional contagious continental controversial corporate courteous crucial crude decent descriptive destructive diplomatic distinctive dreadful ecological eligible eloquent enthusiastic envious eternal ethical exceptional excessive exclusive exotic explicit extensive external extinct extraordinary fabulous federal fiscal genetic gloomy gorgeous grim honorable horizontal hostile immense immune indifferent indigenous indispensable inevitable infinite inherent innovative insane intact judicial legendary legislative legitimate massive metropolitan minimal municipal muscular naive nasty nonprofit noticeable operational optional passionate pathetic petty photographic poetic premature presidential prior profound prone ragged random rational residential ridiculous rigid risky sacred sentimental sheer sober sophisticated spacious spectacular spicy statistical straightforward strategic striking structural sturdy subsequent substantial subtle suburban superb supreme sustainable symbolic theoretical toxic transparent trivial unprecedented vague valid verbal vertical viable vicious virtual vocal vulnerable wary weird widespread witty worthwhile worthy
 accountable advisory aesthetic affectionate airtight analytical applicable awesome bilateral blunt bulky carefree cellular charitable colloquial communicative comprehensive concise conscientious cowardly cozy credible cumulative customary cynical decisive definitive dental destined disastrous disciplinary discreet dispensable disposable drastic dual dubious edible extracurricular feasible feeble feminine finite formidable forthcoming fragrant frantic geographical glamorous hearty heroic hoarse honorary hospitable imminent imperial implicit imposing inclusive indignant infectious innumerable instinctive invaluable ironic irritable joyous knowledgeable lengthy lethal liable lifelong literal lofty lonesome lucrative lunar lush majestic marginal martial medieval miraculous miscellaneous mischievous monetary monstrous moody mournful notorious obstinate outgoing outrageous orthodox patriotic permissible persistent polar potent prehistoric preventive priceless prospective provincial provisional punctual radioactive reckless recreational reflective relentless reliant reminiscent renowned resistant respective rigorous robust rugged ruthless scenic selective serene shabby shortsighted simultaneous skeptical sloppy sly sneaky sociable solemn solitary sorrowful spontaneous stationary stylish subjective successive superficial superstitious surgical synthetic tedious tentative tiresome unanimous unconditional underway versatile vigorous vocational waterproof weary wholesome`,
 adv:'hence likewise nowhere partly presumably regardless supposedly thereby undoubtedly accordingly astray beforehand downwards invariably outwards thereafter upwards',
 prep:'via versus amid amidst',conj:'lest whereas',det:'whatsoever',num:'trillion'
})) for (const word of words.split(/\s+/)) headPOS.set(word,pos);

const revised = {
 abnormal:'adj. 異常的、不符合常態的',abortion:'n. 人工流產|n. 自然流產（醫學用語）',
 accounting:'n. 會計學|n. 會計工作',attribute:'v. 把…歸因於|v. 認為作品出自某人之手|n. 特性、屬性',
 commute:'v. 通勤|v. 減刑|n. 通勤路程',mint:'n. 薄荷|n. 薄荷糖|n. 造幣廠|v. 鑄造硬幣|adj. 完好如新的',
 recommend:'v. 推薦、介紹|v. 建議、勸告',nonprofit:'adj. 非營利的|n. 非營利組織',
 clockwise:'adv. 順時針地|adj. 順時針方向的',curry:'n. 咖哩料理|v. 梳刷馬毛',
 advisory:'adj. 提供諮詢的|n. 公告、警示',affiliate:'n. 附屬機構、關係企業|v. 使隸屬、加入組織',
 yield:'v. 生產、產生|v. 讓步、屈服|v. 讓路|n. 產量|n. 收益率',
 abide:'v. 遵守、信守（abide by）|v. 忍受（常用於否定句）',astray:'adv. 偏離正路地|adv. 誤入歧途地',
 alongside:'prep. 在…旁邊|prep. 與…一起|adv. 在旁邊',
 whereabouts:'adv. 在哪裡|n. 下落、行蹤',whatsoever:'adv. 絲毫、任何（用於否定句中加強語氣）'
};
const patterns = {
 abide:`abide by the rules=comply with the rules=follow the rules|can't abide Ving`,
 abound:'abound in N=abound with N|opportunities abound',
 abbreviate:'abbreviate sth to …|an abbreviated version of sth',
 accordingly:'act accordingly|plan accordingly',abnormal:'abnormal behavior|an abnormal result|abnormal growth',
 abolish:'abolish a law|abolish slavery',absurd:'it is absurd to Vr|an absurd amount of N',
 acknowledge:'acknowledge Ving|acknowledge that N V…|acknowledge receipt of sth',
 advocate:'advocate Ving|advocate that N (should) Vr…|an advocate for sth',
 acquaint:'acquaint sb with sth|be acquainted with sb',authorize:'authorize sb to Vr|be authorized to Vr',
 anticipate:'anticipate Ving|anticipate that N V…',ban:'ban sb from Ving|impose a ban on sth',
 behalf:'on behalf of sb=on one’s behalf',bound:'be bound to Vr|be bound for [place]|be bound by law',
 compel:'compel sb to Vr=force sb to Vr|feel compelled to Vr',comply:'comply with N=abide by N',
 contemplate:'contemplate Ving=consider Ving',dedicate:'dedicate sth to sb|dedicate oneself to Ving',
 eligible:'be eligible for sth|be eligible to Vr',entitle:'entitle sb to sth|be entitled to Vr',
 recommend:'recommend sth to sb|recommend Ving|recommend that N (should) Vr…',
 prohibit:'prohibit sb from Ving=forbid sb to Vr|strictly prohibit sth',
 submit:'submit sth to sb|submit to pressure=yield to pressure=give in to pressure',
 yield:'yield to pressure=give in to pressure|yield results|a high crop yield',
 accustom:'accustom oneself to Ving|be accustomed to Ving=be used to Ving',
 aspire:'aspire to Vr|aspire to greatness',deter:'deter sb from Ving=discourage sb from Ving',
 dwell:'dwell on sth|dwell in [place]',expire:'expire at [time]|expire on [date]',
 imperative:'it is imperative that N (should) Vr…|a moral imperative',
 insistence:'insistence on Ving|at one’s insistence',yearn:'yearn for sth=long for sth|yearn to Vr=long to Vr'
};
function splitLevel56Meanings(record) {
    if (revised[record.單字]) return revised[record.單字].split('|');
    const text = String(record['詞義'] || '').replace(/\r/g, '').trim();
    if (!text) return [];
    const fallbackPos = headPOS.get(record.單字) || (/^(形容詞|副詞|及物動詞|不及物動詞|動詞)/.test(record.語法) ? ({形容詞:'adj',副詞:'adv'}[record.語法.match(/^(形容詞|副詞)/)?.[0]] || 'v') : 'n');
    const markerRe = new RegExp(`(^|[；;。\\n])\\s*(${LEVEL56_POS.join('|')}|vt|vi)\\.\\s*`, 'gi');
    const matches = [...text.matchAll(markerRe)];
    const blocks = [];
    if (!matches.length) {
        blocks.push({ pos: fallbackPos, text });
    } else {
        let currentPos = fallbackPos;
        let cursor = 0;
        for (const match of matches) {
            const before = text.slice(cursor, match.index).trim();
            if (before) blocks.push({ pos: currentPos, text: before });
            currentPos = normalizeLevel56Pos(match[2]);
            cursor = match.index + match[0].length;
        }
        const tail = text.slice(cursor).trim();
        if (tail) blocks.push({ pos: currentPos, text: tail });
    }

    const metaRe = /^(?:討論時|使用時|此字|此詞|本字|名詞和動詞|注意|這兩者|兩者|勿與|不要與|與.*不同|此用法|這個用法|此名詞用法|此形容詞|此動詞)/;
    const lines = [];
    for (const block of blocks) {
        for (const rawPart of splitTopLevel(block.text, '；;。\n')) {
            const part = cleanMeaningPart(rawPart);
            if (!part || metaRe.test(part)) continue;
            if (/重音.*不同/.test(part) && part.length < 30) continue;
            if (lines.length && /^(?:常用|常見|主要出現|常出現|主要用|此義|後者|前者|亦見於|用法|可用來|通常用|也常見|拼字|複數為)/.test(part)) continue;
            const line = `${block.pos}. ${part}`;
            if (!lines.includes(line)) lines.push(line);
        }
    }
    if (!lines.length) {
        const part = cleanMeaningPart(text);
        if (part) lines.push(`${fallbackPos}. ${part}`);
    }
    return lines;
}

function normalizeLevel56Markers(value) {
    return String(value || '')
        .replace(/\(someone\)'s|\(somebody\)'s/gi, "one's")
        .replace(/\b(?:someone|somebody)'s\b/gi, "one's")
        .replace(/\b(?:someone|somebody)\b/gi, 'sb')
        .replace(/\bsomething\b/gi, 'sth')
        .replace(/\bsomewhere\b/gi, '[place]')
        .replace(/\+\s*V[\s-]?ing\b/gi, 'Ving')
        .replace(/\+\s*V[\s-]?ed\b/gi, 'Ved')
        .replace(/\+\s*V[\s-]?pp\b/gi, 'Vpp')
        .replace(/\+\s*(?:V\s*原形|V原形|V原|原形動詞|原形)\b/g, 'Vr')
        .replace(/\+\s*V\b/gi, 'Vr')
        .replace(/\bV[\s-]?ing\b/gi, 'Ving')
        .replace(/\bV[\s-]?ed\b/gi, 'Ved')
        .replace(/\bV[\s-]?pp\b/gi, 'Vpp')
        .replace(/\bp\.\s*p\.(?=\s|$)/gi, 'Vpp')
        .replace(/\b(?:one|sb|someone|somebody)['’]s\b/gi, 'one’s')
        .replace(/\bto V\b/g, 'to Vr')
        .replace(/\bV\s*原形\b|\bV原形\b|\bV原\b|原形動詞/g, 'Vr')
        .replace(/\+\s*N\b/g, 'N')
        .replace(/\+\s*sb\b/gi, 'sb')
        .replace(/\+\s*sth\b/gi, 'sth')
        .replace(/[+＋]/g, ' ');
}

function normalizeLevel56Collocation(record) {
    const custom = patterns[record.單字];
    if (custom) {
        let index = 0;
        return custom.split('|').map(part => part.trim()).filter(Boolean).map(part => {
            if (part.startsWith('=')) return `=${part.slice(1)}`;
            index += 1;
            return `${index}. ${part}`;
        }).join('\n');
    }
    const raw = String(record['搭配'] || '').replace(/\r?\n/g, '；').trim();
    if (!raw) return '';
    const withoutChineseNotes = raw.replace(/[（(][^（）()]*[\u3400-\u9fff][^（）()]*[）)]/g, '');
    const items = [];
    const seen = new Set();
    for (const rawPart of splitTopLevel(withoutChineseNotes, '；;。')) {
        let part = String(rawPart || '')
            .replace(/^\s*(?:[①②③④⑤⑥⑦⑧⑨⑩]|[0-9]+[.、)]|[-•*])\s*/, '')
            .trim();
        if (!part) continue;
        part = normalizeLevel56Markers(part)
            .replace(/^[;；。：:\s]+|[;；。：:\s]+$/g, '')
            .replace(/\s+/g, ' ')
            .replace(/\s+([,.;:!?])/g, '$1')
            .trim();
        if (!part) continue;
        if (/[\u3400-\u9fff]/.test(part)) continue;
        if (!/[A-Za-z]/.test(part)) continue;
        if (/(^|\s)[+＋](\s|$)/.test(part)) continue;
        if (part.length > 72) continue;
        const wordCount = part.split(/\s+/).length;
        if (wordCount < 2) continue;
        if (/^(?:I|You|He|She|It|We|They|This|That|These|Those|The|My|Our|His|Her|Their)\b/.test(part)) continue;
        if (/\s(?:is|are|was|were|has|have|had|will|would|could|should|must|may|might|does|do|did)\s/i.test(part)) continue;
        if (/[,;]/.test(part) && wordCount > 7) continue;
        const key = part.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(part);
    }
    return items.map((item, index) => `${index + 1}. ${item}`).join('\n');
}

const LEVEL56_ANTONYMS = {
    abnormal: 'normal（正常的）', abolish: 'establish（建立、設立）', abrupt: 'gradual（漸進的）',
    absurd: 'reasonable（合理的）', abundant: 'scarce（稀少的）', accessible: 'inaccessible（無法到達或理解的）',
    acute: 'chronic（慢性的）', adverse: 'favorable（有利的）', ample: 'meager（微薄的）',
    arrogant: 'humble（謙遜的）', barren: 'fertile（肥沃的）', beneficial: 'harmful（有害的）',
    bizarre: 'ordinary（普通的）', bound: 'free（不受拘束的）', cautious: 'reckless（魯莽的）',
    certainty: 'uncertainty（不確定）', chronic: 'acute（急性的）', coherent: 'incoherent（不連貫的）',
    comparable: 'incomparable（無法相比的）', competent: 'incompetent（不勝任的）',
    complexity: 'simplicity（單純）', compliance: 'noncompliance（不遵守）', conceal: 'reveal（揭露）',
    confine: 'release（釋放）', conform: 'deviate（偏離）', confront: 'avoid（迴避）',
    consent: 'refuse（拒絕）', constitutional: 'unconstitutional（違憲的）', contaminate: 'purify（淨化）',
    contradiction: 'consistency（一致）', controversial: 'uncontroversial（無爭議的）', corrupt: 'honest（誠實的）',
    courteous: 'rude（無禮的）', crucial: 'trivial（瑣碎的）', crude: 'refined（精煉的）',
    decent: 'indecent（不體面的）', decline: 'increase（增加）、accept（接受）', defendant: 'plaintiff（原告）',
    deliberate: 'accidental（偶然的）', denial: 'admission（承認）', descend: 'ascend（上升）',
    despair: 'hope（希望）', destructive: 'constructive（建設性的）', diminish: 'increase（增加）',
    disapprove: 'approve（贊成）', disconnect: 'connect（連接）', eligible: 'ineligible（不符合資格的）',
    enthusiastic: 'indifferent（冷淡的）', equity: 'inequity（不公平）', ethical: 'unethical（不道德的）',
    exaggeration: 'understatement（保守陳述）', excessive: 'moderate（適度的）', exclude: 'include（包括）',
    exclusive: 'inclusive（包含的）', explicit: 'implicit（含蓄的）', extension: 'contraction（收縮）',
    exterior: 'interior（內部）', external: 'internal（內部的）', extinct: 'extant（仍存在的）',
    extraordinary: 'ordinary（普通的）', flexibility: 'rigidity（僵硬）', foul: 'fair（公平的）、clean（乾淨的）',
    grant: 'deny（拒絕）', honorable: 'dishonorable（不名譽的）', horizontal: 'vertical（垂直的）',
    hostile: 'friendly（友善的）', immense: 'tiny（微小的）', immune: 'vulnerable（易受影響的）',
    indifferent: 'interested（關心的）', indispensable: 'dispensable（可有可無的）',
    inevitable: 'avoidable（可避免的）', infinite: 'finite（有限的）', inherent: 'acquired（後天習得的）',
    intact: 'damaged（受損的）', integrate: 'separate（分離）', intensify: 'weaken（減弱）',
    interior: 'exterior（外部）', legitimate: 'illegitimate（不合法的）', masculinity: 'femininity（女性特質）',
    minimal: 'maximal（最大的）', minimize: 'maximize（最大化）', morality: 'immorality（不道德）',
    mortality: 'immortality（不朽）', naive: 'sophisticated（老練的）', nasty: 'pleasant（令人愉快的）',
    noticeable: 'unnoticeable（不顯眼的）', obscure: 'clear（清楚的）', optimism: 'pessimism（悲觀）',
    optional: 'compulsory（強制的）', originality: 'conventionality（因襲）', passionate: 'apathetic（冷漠的）',
    pessimism: 'optimism（樂觀）', plural: 'singular（單數）', profound: 'superficial（膚淺的）',
    progressive: 'regressive（倒退的）', prohibit: 'permit（允許）', purchase: 'sell（賣出）',
    rational: 'irrational（不理性的）', rear: 'front（前方）', resident: 'nonresident（非居民）',
    retail: 'wholesale（批發）', reverse: 'forward（向前）', sacred: 'profane（褻瀆的）',
    sensitivity: 'insensitivity（不敏感）', sober: 'intoxicated（醉的）', soften: 'harden（變硬）',
    specialize: 'generalize（概括）', stability: 'instability（不穩定）', stimulate: 'calm（使平靜）',
    subsequent: 'preceding（先前的）', substantial: 'insubstantial（微不足道的）', theoretical: 'practical（實際的）',
    toxic: 'nontoxic（無毒的）', unemployment: 'employment（就業）', upgrade: 'downgrade（降級）',
    vague: 'precise（精確的）', valid: 'invalid（無效的）', variable: 'invariable（不變的）',
    verbal: 'nonverbal（非語言的）', vertical: 'horizontal（水平的）', vocal: 'instrumental（器樂的）',
    vulnerable: 'invulnerable（不受傷害的）', worthy: 'unworthy（不值得的）',
    accountable: 'unaccountable（無須交代的）', accurate: 'inaccurate（不準確的）', affectionate: 'cold（冷淡的）',
    affirm: 'deny（否認）', airtight: 'leaky（會漏的）', alienate: 'unite（團結）', amplify: 'diminish（減弱）',
    animate: 'inanimate（無生命的）', antonym: 'synonym（同義詞）', applaud: 'criticize（批評）',
    audible: 'inaudible（聽不見的）', beneficial: 'harmful（有害的）', blunt: 'sharp（尖銳的）',
    bilateral: 'unilateral（單方面的）', broaden: 'narrow（使變窄）', bulky: 'compact（小巧的）',
    carefree: 'anxious（焦慮的）', clockwise: 'counterclockwise（逆時針方向的）', colloquial: 'formal（正式的）',
    commonplace: 'extraordinary（非凡的）', communicative: 'reserved（寡言的）', comprehensive: 'partial（部分的）',
    concise: 'verbose（冗長的）', condense: 'expand（擴充）', conscientious: 'negligent（疏忽的）',
    consonant: 'vowel（母音）', contagious: 'noncontagious（不傳染的）', continuity: 'discontinuity（中斷）',
    contradict: 'confirm（證實）', convene: 'adjourn（休會）', cowardly: 'brave（勇敢的）',
    cozy: 'uncomfortable（不舒適的）', credible: 'implausible（難以置信的）', cynical: 'optimistic（樂觀的）',
    decisive: 'indecisive（優柔寡斷的）', deduct: 'add（加上）', defiance: 'obedience（服從）',
    definitive: 'tentative（暫定的）', deplete: 'replenish（補充）', deprive: 'provide（提供）',
    descent: 'ascent（上升）', despise: 'admire（敬佩）', detach: 'attach（附著）',
    deter: 'encourage（鼓勵）', dictate: 'follow（聽從）', disable: 'enable（啟用）',
    discard: 'keep（保留）', discreet: 'indiscreet（不謹慎的）', disposable: 'reusable（可重複使用的）',
    dissent: 'agree（同意）', downward: 'upward（向上的）', edible: 'inedible（不可食用的）',
    elevate: 'lower（降低）', emigrant: 'immigrant（移民入境者）', emigrate: 'immigrate（移入）',
    endurance: 'weakness（虛弱）', enlighten: 'confuse（使困惑）', enrich: 'impoverish（使貧困）',
    enroll: 'withdraw（退出）', evergreen: 'deciduous（落葉的）', examinee: 'examiner（主考者）',
    excel: 'fail（失敗）', exclusion: 'inclusion（納入）', exempt: 'liable（應負責任的）',
    extracurricular: 'curricular（課程內的）', falter: 'persevere（堅持）', familiarity: 'unfamiliarity（陌生）',
    fascination: 'boredom（厭倦）', feasible: 'infeasible（不可行的）', feminine: 'masculine（男性化的）',
    fertility: 'infertility（不孕）', flaw: 'perfection（完美）', flourish: 'wilt（枯萎）',
    flunk: 'pass（及格）', foe: 'friend（朋友）', fragrant: 'foul-smelling（臭的）',
    frantic: 'calm（冷靜的）', fury: 'calm（平靜）', glamorous: 'plain（樸素的）',
    gloom: 'brightness（明亮）', gloomy: 'cheerful（開朗的）', gorgeous: 'ugly（醜陋的）',
    hamper: 'facilitate（促進）', handicap: 'advantage（優勢）', harden: 'soften（軟化）',
    hedged: 'guarantee（保證）', heroic: 'cowardly（懦弱的）', hospitable: 'inhospitable（不好客的）',
    hospitality: 'hostility（敵意）', humiliate: 'honor（尊重）', hygienic: 'unsanitary（不衛生的）',
    illuminate: 'darken（使變暗）', implicit: 'explicit（明確的）', imprison: 'release（釋放）',
    inclusive: 'exclusive（排他的）', incur: 'avoid（避免）', induce: 'deter（阻止）',
    infectious: 'noninfectious（不傳染的）', injustice: 'justice（正義）', inland: 'coastal（沿海的）',
    innumerable: 'few（少數的）', insistence: 'compromise（妥協）', instinctive: 'deliberate（刻意的）',
    intake: 'output（輸出）', intervene: 'abstain（不介入）', intimacy: 'distance（距離）',
    intimidate: 'encourage（鼓勵）', intrude: 'withdraw（退出）', intruder: 'visitor（訪客）',
    invaluable: 'worthless（毫無價值的）', invariably: 'variably（多變地）', irritable: 'calm（平靜的）',
    irritate: 'soothe（安撫）', jolly: 'gloomy（陰鬱的）', joyous: 'sorrowful（悲傷的）',
    kindle: 'extinguish（熄滅）', lengthy: 'brief（短暫的）', lessen: 'increase（增加）',
    lethal: 'harmless（無害的）', liberate: 'imprison（監禁）', liberation: 'oppression（壓迫）',
    lifelong: 'temporary（暫時的）', lighten: 'darken（使變暗）', limp: 'stiff（僵硬的）',
    linger: 'leave（離開）', literacy: 'illiteracy（文盲）', literal: 'figurative（比喻的）',
    literate: 'illiterate（不識字的）', lofty: 'low（低的）', lonesome: 'accompanied（有人陪伴的）',
    longitude: 'latitude（緯度）', lucrative: 'unprofitable（無利可圖的）', lunar: 'solar（太陽的）',
    lush: 'barren（貧瘠的）', mainland: 'island（島嶼）', magnify: 'minimize（縮小）',
    majestic: 'humble（卑微的）', mar: 'repair（修復）', mastery: 'incompetence（無能）',
    medieval: 'modern（現代的）', melancholy: 'cheerful（開朗的）', mermaid: 'merman（人魚男性）',
    mingle: 'separate（分離）', miraculous: 'ordinary（平凡的）', mischievous: 'well-behaved（守規矩的）',
    mistress: 'master（主人）', mobilize: 'demobilize（復員）', moody: 'even-tempered（性情平和的）',
    mortal: 'immortal（不朽的）', motherhood: 'fatherhood（父親身分）', mound: 'hollow（凹陷）',
    mourn: 'rejoice（歡喜）', mournful: 'joyful（喜悅的）', mute: 'speak（說話）',
    nag: 'praise（讚美）', nocturnal: 'diurnal（晝行的）', notable: 'insignificant（微不足道的）',
    notorious: 'reputable（名聲好的）', nourish: 'starve（使挨餓）', nude: 'clothed（穿衣的）',
    nurture: 'neglect（忽視）', obstinate: 'flexible（通融的）', odor: 'fragrance（香氣）',
    offshore: 'inshore（近岸的）', offspring: 'parent（親代）', operative: 'inoperative（失效的）',
    oppress: 'liberate（解放）', oppression: 'liberation（解放）', orderly: 'disorderly（凌亂的）',
    oriental: 'occidental（西方的）', orthodox: 'unorthodox（非正統的）', outgoing: 'reserved（內向的）',
    outrage: 'delight（欣喜）', outset: 'end（結束）', outskirts: 'center（中心）',
    outward: 'inward（向內的）', overwork: 'rest（休息）', paperback: 'hardcover（精裝本）',
    paralyze: 'energize（使充滿活力）', pastime: 'work（工作）', patriot: 'traitor（叛國者）',
    patriotic: 'unpatriotic（不愛國的）', pebble: 'boulder（巨石）', pending: 'resolved（已解決的）',
    peril: 'safety（安全）', perish: 'survive（存活）', permissible: 'prohibited（被禁止的）',
    persevere: 'surrender（放棄）', persistent: 'intermittent（間歇的）', polar: 'equatorial（赤道的）',
    populate: 'depopulate（使人口減少）', potent: 'impotent（無力的）', precede: 'follow（跟隨）',
    precision: 'imprecision（不精確）', predecessor: 'successor（繼任者）', prestige: 'disrepute（壞名聲）',
    priceless: 'worthless（毫無價值的）', privatize: 'nationalize（國有化）', proficiency: 'incompetence（不勝任）',
    prohibition: 'permission（許可）', prose: 'poetry（詩歌）', prosecute: 'defend（辯護）',
    prospective: 'retrospective（回顧的）', provincial: 'central（中央的）', provisional: 'permanent（永久的）',
    publicize: 'conceal（隱藏）', punctual: 'late（遲到的）', purify: 'pollute（汙染）',
    purity: 'impurity（不純）', radiate: 'absorb（吸收）', radioactive: 'stable（穩定的）',
    rash: 'cautious（謹慎的）', ratify: 'reject（拒絕）', reap: 'sow（播種）',
    reckless: 'careful（小心的）', reconcile: 'alienate（離間）', refine: 'coarsen（使粗糙）',
    refusal: 'acceptance（接受）', refute: 'confirm（證實）', rehabilitate: 'worsen（使惡化）',
    rehearse: 'improvise（即興）', rejoice: 'mourn（哀悼）', relentless: 'merciful（仁慈的）',
    reliance: 'independence（獨立）', reliant: 'independent（獨立的）', renowned: 'unknown（不知名的）',
    resent: 'appreciate（感激）', resentment: 'gratitude（感激）', resistant: 'susceptible（易受影響的）',
    restoration: 'destruction（破壞）', restrain: 'release（釋放）', restraint: 'freedom（自由）',
    retrieve: 'lose（失去）', revelation: 'concealment（隱瞞）', revival: 'decline（衰退）',
    revolt: 'obey（服從）', rigorous: 'lax（鬆散的）', rivalry: 'cooperation（合作）',
    roam: 'stay（停留）', robust: 'fragile（易碎的）', rugged: 'smooth（平滑的）',
    ruthless: 'merciful（仁慈的）', salvage: 'destroy（破壞）', sanitation: 'unsanitary conditions（不衛生的環境）',
    savage: 'civilized（文明的）', scenic: 'unsightly（難看的）', scorn: 'admire（敬佩）',
    scrutiny: 'neglect（忽視）', seduce: 'repel（排斥）', selective: 'indiscriminate（不加選擇的）',
    serene: 'turbulent（動盪的）', setback: 'progress（進展）', shabby: 'smart（整潔體面的）',
    sharpen: 'blunt（使變鈍）', shortcoming: 'strength（優點）', shortsighted: 'farsighted（有遠見的）',
    simplicity: 'complexity（複雜）', simplify: 'complicate（使複雜）', simultaneous: 'sequential（依次的）',
    skeptical: 'credulous（輕信的）', sloppy: 'tidy（整潔的）', slum: 'affluent area（富裕地區）',
    slump: 'rise（上升）', sly: 'artless（單純的）', sneaky: 'open（坦率的）',
    sociable: 'unsociable（不合群的）', socialism: 'capitalism（資本主義）', socialist: 'capitalist（資本主義者）',
    solemn: 'cheerful（開朗的）', solidarity: 'division（分裂）', solitude: 'company（陪伴）',
    soothe: 'irritate（刺激）', sorrowful: 'joyful（喜悅的）', sovereign: 'subordinate（從屬的）',
    splendor: 'squalor（骯髒）', spontaneous: 'planned（預先安排的）', spotlight: 'downplay（淡化）',
    spur: 'deter（阻止）', stabilize: 'destabilize（使不穩）', starvation: 'abundance（充足）',
    stationary: 'moving（移動的）', stimulation: 'depression（抑鬱）', stylish: 'unfashionable（過時的）',
    subjective: 'objective（客觀的）', subordinate: 'superior（上級的）', subscribe: 'cancel（取消）',
    successive: 'intermittent（間歇的）', summon: 'dismiss（解散）', superficial: 'profound（深刻的）',
    superintendent: 'subordinate（下屬）', superiority: 'inferiority（自卑）', superstitious: 'skeptical（懷疑的）',
    suppress: 'encourage（鼓勵）', surge: 'decline（下降）', surpass: 'fail（未達成）',
    suspense: 'certainty（確定）', suspension: 'resumption（恢復）', symmetry: 'asymmetry（不對稱）',
    synonym: 'antonym（反義詞）', synthetic: 'natural（天然的）', tedious: 'interesting（有趣的）',
    tenant: 'landlord（房東）', tentative: 'definite（明確的）', tiresome: 'interesting（有趣的）',
    torrent: 'trickle（細流）', transmit: 'receive（接收）', turmoil: 'calm（平靜）',
    twilight: 'dawn（黎明）', unanimous: 'divided（分歧的）', unconditional: 'conditional（有條件的）',
    underestimate: 'overestimate（高估）', underpass: 'overpass（天橋）', underway: 'halted（停滯的）',
    unification: 'division（分裂）', unify: 'divide（分裂）', unveil: 'conceal（隱藏）',
    upright: 'crooked（歪斜的）', upward: 'downward（向下的）',
    urgency: 'deliberation（從容商議）', vanity: 'modesty（謙遜）',
    versatile: 'limited（用途有限的）', veto: 'approve（批准）', vice: 'virtue（美德）',
    victor: 'loser（敗者）', vigor: 'weakness（虛弱）', vigorous: 'feeble（虛弱的）',
    villain: 'hero（英雄）', vitality: 'weakness（虛弱）', vocational: 'academic（學術的）',
    vowel: 'consonant（子音）', waterproof: 'permeable（可滲透的）', weary: 'refreshed（精神恢復的）',
    wholesome: 'harmful（有害的）', widow: 'widower（鰥夫）', widower: 'widow（寡婦）',
    withhold: 'grant（給予）', woe: 'joy（喜悅）',
    yearn: 'spurn（摒棄）', zoom: 'crawl（緩慢移動）'
};
const LEVEL56_EXAMPLE_FIXES = {
    ally: 'The neighborhood group found an ally in a council member who supported safer crossings.（社區團體找到了一位盟友：一名支持改善行人穿越安全的議員。）',
    acre: 'The family planted a small orchard on an acre of land behind the house.（這家人在屋後一英畝的土地上開闢了一片小果園。）',
    amidst: 'Amidst the celebrations, the organizers paused to thank the volunteers.（慶祝活動進行期間，主辦單位暫停活動，向志工致謝。）',
    optional: 'The final project is optional, but students who complete it can earn extra credit.（期末專題是選做的；完成的學生可以獲得額外加分。）'
};

function extractLevel56Antonym(distinction, word) {
    const patterns = [
        /(?:與|和|可與|可和)\s*([A-Za-z][A-Za-z'’-]{1,30})\s*(?:對照|相反|相對)/,
        /([A-Za-z][A-Za-z'’-]{1,30})\s*(?:可作|可用作|可作為)\s*對照/,
        /(?:可用|可用來|可改用|以)\s*([A-Za-z][A-Za-z'’-]{1,30})\s*對照/,
        /(?:反義詞|反義概念|反義)\s*(?:可依語境用|可用|為|是|：|:)?\s*([A-Za-z][A-Za-z'’-]{1,30})/
    ];
    for (const pattern of patterns) {
        const match = pattern.exec(distinction);
        if (match && match[1].toLowerCase() !== word.toLowerCase()) return match[1];
    }
    return '';
}

function enhanceLevel56Distinction(record) {
    const word = String(record['單字'] || '').trim().replace(/’/g, "'");
    const original = String(record['辨析'] || '').trim();
    if (!original) {
        return '辨析：此詞的用法差異較依語境而定，使用前應確認義項與搭配。 反義：沒有單一固定的直接反義詞，需依語境改寫。';
    }
    if (/反義/.test(original)) return original;
    const base = original.replace(/[。\s]+$/, '');
    const direct = LEVEL56_ANTONYMS[word] || extractLevel56Antonym(original, word);
    if (direct) {
        return `${base}。反義：${direct}；使用時著眼於與本詞相反的一端，仍須依義項選擇搭配。`;
    }
    return original;
}

function fixLevel56Example(record) {
    const word = String(record['單字'] || '').trim();
    return LEVEL56_EXAMPLE_FIXES[word] || String(record['例句'] || '').trim();
}

function normalizeLevel56Record(record) {
    const word = String((record && record['單字']) || '').trim().replace(/’/g, "'");
    const meanings = splitLevel56Meanings(record);
    const collocation = normalizeLevel56Collocation(record);
    return {
        ...record,
        '單字': word,
        '詞義': meanings.join('\n'),
        '搭配': collocation,
        '辨析': enhanceLevel56Distinction(record),
        '例句': fixLevel56Example(record)
    };
}

function validateLevel56Record(record, level) {
    const word = String(record['單字'] || '');
    const meaning = String(record['詞義'] || '');
    const collocation = String(record['搭配'] || '');
    const posLineRe = new RegExp(`^(${LEVEL56_POS.join('|')})\\. \\S`, 'i');
    const problem = message => {
        throw new Error(`LV${level} ${word || '(empty word)'}: ${message}`);
    };
    const allowedWords = new Set(['fiancé', 'fiance', 'ma’am']);
    if (!/^[A-Za-z][A-Za-z' .-]*$/.test(word) && !allowedWords.has(word)) problem('invalid word');
    const lines = meaning ? meaning.split('\n') : [];
    if (!lines.length) problem('empty meaning');
    for (const line of lines) {
        if (!posLineRe.test(line)) problem(`meaning missing lowercase POS: ${line}`);
        if (/^[A-Z]+\./.test(line)) problem(`meaning POS must be lowercase: ${line}`);
    }
    if (collocation) {
        for (const line of collocation.split('\n')) {
            if (!/^(?:[0-9]+\. |=\S)/.test(line)) problem(`bad collocation format: ${line}`);
            if (line.includes('+') || line.includes('＋')) problem(`collocation contains plus: ${line}`);
            if (/\b(?:someone|somebody|something|somewhere)\b/i.test(line)) problem(`collocation uses unwrapped placeholder: ${line}`);
            if (/[\u3400-\u9fff]/.test(line)) problem(`collocation contains Chinese: ${line}`);
        }
    }
    const distinction = String(record['辨析'] || '').trim();
    if (!distinction) problem('empty distinction');
    const example = String(record['例句'] || '').trim();
    const bilingual = example.match(/^(.+?)[.!?][\"'”’)]?\s*（([\s\S]+)）$/);
    if (!bilingual) problem(`bad example format: ${example}`);
    if (!/[\u3400-\u9fff]/.test(bilingual[2])) problem(`example translation missing Chinese: ${example}`);
}


const LEVEL78_MEANING_FIXES = {
    blind: ['adj. 失明的、看不見的', 'adj. 未察覺的', 'v. 使失明', 'v. 使看不清或無法判斷'],
    cashier: ['n. 收銀員，或負責收取付款、處理交易與現金的人', 'n. 銀行出納（部分英語用法）'],
    doc: ['n. doctor 的口語縮寫，可指醫生或博士', 'n. document（文件）的縮寫，依語境判斷'],
    fork: ['n. 叉子', 'n. 分岔處、岔路', 'v. 分叉', 'v. 用叉子叉取', 'v. 分支（電腦程式）'],
    ham: ['n. 火腿（豬後腿肉製品）', 'n. 業餘無線電（ham radio）', 'n. 演得誇張的人或誇張表演（口語）'],
    lemon: ['n. 檸檬（酸味水果）', 'n. 品質很差或常出問題的車或產品（口語）'],
    maneuver: ['n. 策略性操作、巧妙動作', 'v. 設法周旋', 'v. 以技巧移動或處理'],
    nearsighted: ['adj. 近視的、眼睛看近處清楚而看遠處模糊的', 'adj. 目光短淺的（比喻）']
};

function applyRepair(record, repair) {
    if (!record || !repair) return record;
    const word = String(record['單字'] || '').trim();
    const meanings = LEVEL78_MEANING_FIXES[word] || normalizeMeanings(record['詞義'], repair.pos, repair.meaning);
    const collocation = normalizeCollocation(record['搭配'], repair.collocation);
    let example = String(record['例句'] || '').trim();
    if (repair.exampleEn) example = repair.exampleZh ? `${repair.exampleEn}（${repair.exampleZh}）` : repair.exampleEn;
    return {
        '單字': word,
        '詞義': meanings.join('\n'),
        '讀音': repair.ipa || String(record['讀音'] || '').trim(),
        '搭配': collocation,
        '辨析': normalizeDistinction(record['辨析'], repair.note, repair.anti),
        '語法': repair.grammar || String(record['語法'] || '').trim() || defaultGrammar(repair.pos),
        '例句': example
    };
}

validateBrowserScripts();
validateReleaseInfo();

fs.rmSync(dist, { recursive: true, force: true });
copyDir(root, dist, true);
writeReleaseInfo();

const repairs = readRepairRows();
const vocabDir = path.join(dist, 'data', 'builtin-vocab');
if (fs.existsSync(vocabDir)) {
    for (const name of fs.readdirSync(vocabDir)) {
        const match = /^(en|ja)-level-(\d+)\.json$/.exec(name);
        if (!match) continue;
        const level = parseInt(match[2], 10);
        const source = path.join(vocabDir, name);
        const records = JSON.parse(fs.readFileSync(source, 'utf8'));
        if (!Array.isArray(records)) continue;
        let output = records;
        if (match[1] === 'en' && (level === 7 || level === 8)) {
            output = records.map(record => {
                const key = `${level}:${String((record && record['單字']) || '').trim().toLowerCase()}`;
                return applyRepair(record, repairs.get(key));
            });
            fs.writeFileSync(source, JSON.stringify(output));
        } else if (match[1] === 'en' && (level === 5 || level === 6)) {
            output = records.map(normalizeLevel56Record);
            output.forEach(record => validateLevel56Record(record, level));
            fs.writeFileSync(source, JSON.stringify(output));
        }
        const brief = output.map(record => ({
            '單字': String((record && record['單字']) ?? '').trim(),
            '詞義': String((record && record['詞義']) ?? '').trim()
        }));
        fs.writeFileSync(path.join(vocabDir, `${match[1]}-level-${level}-brief.json`), JSON.stringify(brief));
    }
}
