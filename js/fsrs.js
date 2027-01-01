/**
 * fsrs.js - 零依賴 FSRS-6 間隔重複排程核心
 * 適用純前端離線 PWA，可直接掛載到 window.FSRS
 */
const FSRS = (() => {
  // FSRS-6 官方預設 21 個權重參數 (w0 ~ w20)
  const DEFAULT_WEIGHTS = [
    0.212, 1.2931, 2.3065, 8.2956,   // w0-w3: 新單字首次評分初始穩定度 (Again, Hard, Good, Easy)
    6.4133, 0.8334,                  // w4-w5: 初始難度
    3.0194, 0.001,                   // w6-w7: 難度變化幅度與均值回歸
    1.8722, 0.1666, 0.796,           // w8-w10: 成功回想後的穩定度成長
    1.4835, 0.0614, 0.2629, 1.6483,  // w11-w14: 忘記 (Again) 後的穩定度重算
    0.6014, 1.8729,                  // w15-w16: Hard 懲罰、Easy 加成
    0.5425, 0.0912, 0.0658,          // w17-w19: 同日短期複習調整
    0.1542                           // w20: 遺忘曲線衰減形狀
  ];

  const Rating = Object.freeze({
    Again: 1, // 忘記 / 答錯
    Hard: 2,  // 困難 / 模糊
    Good: 3,  // 記得 / 答對
    Easy: 4   // 非常熟
  });

  const MS_PER_DAY = 86400000;
  const clamp = (val, min, max) => Math.min(Math.max(val, min), max);

  function getFactor(w) {
    return Math.pow(0.9, -1 / w[20]) - 1;
  }

  /** 計算經過 elapsedDays 天後的預估回想機率 R (0~1) */
  function retrievability(elapsedDays, stability, w = DEFAULT_WEIGHTS) {
    if (!stability || stability <= 0 || elapsedDays <= 0) return 1;
    const factor = getFactor(w);
    return Math.pow(1 + (factor * elapsedDays) / stability, -w[20]);
  }

  /** 依穩定度 S 與目標保留率反推下次間隔天數 */
  function nextInterval(stability, desiredRetention = 0.9, maxInterval = 365, w = DEFAULT_WEIGHTS) {
    const factor = getFactor(w);
    const raw = (stability / factor) * (Math.pow(desiredRetention, -1 / w[20]) - 1);
    return clamp(Math.round(raw), 1, maxInterval);
  }

  function initDifficulty(grade, w) {
    return clamp(w[4] - Math.exp(w[5] * (grade - 1)) + 1, 1, 10);
  }

  function nextDifficulty(d, grade, w) {
    const deltaD = -w[6] * (grade - 3);
    const nextD = d + (deltaD * (10 - d)) / 9;
    const reverted = w[7] * initDifficulty(Rating.Easy, w) + (1 - w[7]) * nextD;
    return clamp(reverted, 1, 10);
  }

  /** 建立全新的 FSRS 狀態物件 */
  function createCard(now = Date.now()) {
    return {
      s: 0,           // Stability（穩定度：保留率從 100% 降到 90% 的天數）
      d: 0,           // Difficulty（難度 1~10）
      reps: 0,        // 累計複習次數
      lapses: 0,      // 遺忘次數
      lastReview: 0,  // 上次複習時間戳 (ms)
      due: now        // 下次到期時間戳 (ms)
    };
  }

  /**
   * 根據評分更新單字的 FSRS 狀態
   * @param {object|null|undefined} card - 舊的 word.fsrs（沒有會自動視為新字）
   * @param {number} grade - FSRS.Rating.Again/Hard/Good/Easy (1~4)
   * @param {object} [options] - { now, desiredRetention, maxInterval, w }
   * @returns {{ fsrs: object, intervalDays: number }}
   */
  function reviewCard(card, grade, options = {}) {
    const {
      now = Date.now(),
      desiredRetention = 0.9,
      maxInterval = 365,
      w = DEFAULT_WEIGHTS
    } = options;

    if (grade < 1 || grade > 4) {
      throw new RangeError(`Invalid FSRS rating: ${grade}. Expected 1..4.`);
    }

    const c = card && typeof card === 'object' ? { ...createCard(now), ...card } : createCard(now);
    const isNew = c.reps === 0 || !c.lastReview;
    const elapsedDays = isNew ? 0 : Math.max(0, (now - c.lastReview) / MS_PER_DAY);

    let newS = c.s;
    let newD = c.d;

    if (isNew) {
      newS = w[grade - 1];
      newD = initDifficulty(grade, w);
    } else if (elapsedDays < 1) {
      // 同日內再次複習：套用短期記憶調整公式
      const safeS = Math.max(0.01, c.s);
      newS = safeS * Math.exp(w[17] * (grade - 3 + w[18])) * Math.pow(safeS, -w[19]);
      newD = nextDifficulty(c.d, grade, w);
    } else {
      const r = retrievability(elapsedDays, c.s, w);
      newD = nextDifficulty(c.d, grade, w);

      if (grade === Rating.Again) {
        // 遺忘 (Lapse) 後穩定度重算
        const f =
          w[11] *
          Math.pow(c.d, -w[12]) *
          (Math.pow(c.s + 1, w[13]) - 1) *
          Math.exp(w[14] * (1 - r));
        newS = Math.min(f, c.s);
      } else {
        // 成功回想 (Hard / Good / Easy)
        const hardPenalty = grade === Rating.Hard ? w[15] : 1;
        const easyBonus = grade === Rating.Easy ? w[16] : 1;
        const growth =
          Math.exp(w[8]) *
          (11 - c.d) *
          Math.pow(c.s, -w[9]) *
          (Math.exp(w[10] * (1 - r)) - 1) *
          hardPenalty *
          easyBonus;
        newS = c.s * (1 + growth);
      }
    }

    newS = Math.max(0.1, newS);
    const intervalDays = grade === Rating.Again && !isNew
      ? 1
      : nextInterval(newS, desiredRetention, maxInterval, w);

    return {
      fsrs: {
        s: Number(newS.toFixed(4)),
        d: Number(newD.toFixed(4)),
        reps: c.reps + 1,
        lapses: c.lapses + (grade === Rating.Again && !isNew ? 1 : 0),
        lastReview: now,
        due: now + intervalDays * MS_PER_DAY
      },
      intervalDays
    };
  }

  /** 一次預覽 4 顆按鈕按下後的間隔天數，方便直接顯示在按鈕上 */
  function previewIntervals(card, options = {}) {
    return {
      [Rating.Again]: reviewCard(card, Rating.Again, options).intervalDays,
      [Rating.Hard]: reviewCard(card, Rating.Hard, options).intervalDays,
      [Rating.Good]: reviewCard(card, Rating.Good, options).intervalDays,
      [Rating.Easy]: reviewCard(card, Rating.Easy, options).intervalDays
    };
  }

  /**
   * 從單字陣列中撈出「今日到期」的單字（依最逾期優先排序）
   * @param {Array<object>} words - 單字陣列
   * @param {object} [options] - { now, limit, includeNew }
   */
  function getDueWords(words, options = {}) {
    const { now = Date.now(), limit = 50, includeNew = false } = options;

    const due = [];
    const fresh = [];

    for (const word of words) {
      if (!word.fsrs || !word.fsrs.reps) {
        if (includeNew) fresh.push(word);
      } else if (word.fsrs.due <= now) {
        due.push(word);
      }
    }

    due.sort((a, b) => a.fsrs.due - b.fsrs.due);
    return [...due, ...fresh].slice(0, limit);
  }

  return {
    Rating,
    DEFAULT_WEIGHTS,
    createCard,
    reviewCard,
    retrievability,
    nextInterval,
    previewIntervals,
    getDueWords
  };
})();

if (typeof window !== 'undefined') window.FSRS = FSRS;
