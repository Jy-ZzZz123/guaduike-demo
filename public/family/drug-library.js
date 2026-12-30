/*
 * public/family/drug-library.js
 * 纯本地常见慢病与基础口服药库（28 种，零依赖、零外链、离线可用）。
 * 字段与说明严格保持中性，仅说明分类、常见保存方式与核对提示，不包含剂量或诊疗结论。
 */
(function (global) {
  'use strict';

  var ENTRIES = [
    // 血压管理（7）
    {
      name: '氨氯地平片',
      category: '血压管理',
      aliases: ['降压药', '地平', '络活喜', '血压药'],
      pinyin: 'anludipingpian',
      initials: 'aldp',
      typos: ['安氯地平', '氨绿地平', '安绿地平', '氨路地平', '安陆地平'],
      form: '片',
      note: '常见血压管理口服片剂，日常需避光、密封干燥保存。具体用法与提醒时间请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '缬沙坦胶囊',
      category: '血压管理',
      aliases: ['降压药', '沙坦', '代文', '血压药'],
      pinyin: 'xieshatanjiaonang',
      initials: 'xst',
      typos: ['谢沙坦', '斜沙坦', '谐沙坦', '协沙坦'],
      form: '胶囊',
      note: '常见血压管理口服胶囊，请置于阴凉干燥处密封保存，留意盒面有效期。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '硝苯地平控释片',
      category: '血压管理',
      aliases: ['降压药', '地平', '拜新同', '控释片'],
      pinyin: 'xiaobendipingkongshipian',
      initials: 'xbdp',
      typos: ['消苯地平', '硝本地平', '小苯地平'],
      form: '片',
      note: '常见血压管理控释片剂，保存时避免受潮挤压，取药后请旋紧瓶盖或封好铝塑板。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '厄贝沙坦片',
      category: '血压管理',
      aliases: ['降压药', '沙坦', '安博维', '血压药'],
      pinyin: 'ebeishatanpian',
      initials: 'ebst',
      typos: ['额贝沙坦', '俄贝沙坦', '厄被沙坦'],
      form: '片',
      note: '常见血压管理口服片剂，请存放在儿童不易触及的干燥避光处。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '氯沙坦钾片',
      category: '血压管理',
      aliases: ['降压药', '沙坦', '科素亚', '血压药'],
      pinyin: 'lvshatanjiapian',
      initials: 'lstj',
      typos: ['绿沙坦钾', '驴沙坦', '吕沙坦'],
      form: '片',
      note: '常见血压管理口服片剂，日常按原包装密封存放于常温干燥处。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '替米沙坦片',
      category: '血压管理',
      aliases: ['降压药', '沙坦', '美卡素', '血压药'],
      pinyin: 'timishatanpian',
      initials: 'tmst',
      typos: ['提米沙坦', '体米沙坦', '替迷沙坦'],
      form: '片',
      note: '常见血压管理口服片剂，受潮易影响性状，取出后及时合好包装。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '培哚普利片',
      category: '血压管理',
      aliases: ['降压药', '普利', '雅施达', '血压药'],
      pinyin: 'peiduopulipian',
      initials: 'pdpl',
      typos: ['赔哚普利', '培多普利', '培朵普利'],
      form: '片',
      note: '常见血压管理口服片剂，日常注意避光、防潮、密封保存。请以实物药盒说明书及医嘱为准。'
    },

    // 血糖管理（6）
    {
      name: '二甲双胍片',
      category: '血糖管理',
      aliases: ['降糖药', '血糖药', '格华止', '双胍'],
      pinyin: 'erjiashuangguapian',
      initials: 'ejsg',
      typos: ['二甲双瓜', '二假双胍', '二钾双胍', '二家双胍'],
      form: '片',
      note: '常见血糖管理口服片剂，建议常温密封、干燥避光保存，并保留原药盒便于核对规格。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '二甲双胍缓释片',
      category: '血糖管理',
      aliases: ['降糖药', '血糖药', '双胍缓释', '缓释片'],
      pinyin: 'erjiashuangguahuanshipian',
      initials: 'ejsghs',
      typos: ['二甲双瓜缓释', '二甲双胍环释'],
      form: '片',
      note: '常见血糖管理缓释片剂，保存时保持包装完整干燥。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '阿卡波糖片',
      category: '血糖管理',
      aliases: ['降糖药', '血糖药', '拜唐苹', '波糖'],
      pinyin: 'akabotangpian',
      initials: 'akbt',
      typos: ['阿卡波堂', '阿卡博糖', '阿卡剥糖'],
      form: '片',
      note: '常见血糖管理口服片剂，易吸湿，请放在干燥处并保持铝塑板密封。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '格列美脲片',
      category: '血糖管理',
      aliases: ['降糖药', '血糖药', '亚莫利', '格列'],
      pinyin: 'geliemeiniaopian',
      initials: 'glmn',
      typos: ['格列美尿', '哥列美脲', '格烈美脲'],
      form: '片',
      note: '常见血糖管理口服片剂，请避光、常温干燥保存，定期核对有效期。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '达格列净片',
      category: '血糖管理',
      aliases: ['降糖药', '血糖药', '安达唐', '列净'],
      pinyin: 'dageliejingpian',
      initials: 'dglj',
      typos: ['大格列净', '达格烈净', '达格列静'],
      form: '片',
      note: '常见血糖管理口服片剂，常温密封存放即可，避免高温潮湿环境。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '西格列汀片',
      category: '血糖管理',
      aliases: ['降糖药', '血糖药', '捷诺维', '列汀'],
      pinyin: 'xigelietingpian',
      initials: 'xglt',
      typos: ['希格列汀', '西格烈汀', '西格列庭'],
      form: '片',
      note: '常见血糖管理口服片剂，请按原药盒密封、避光保存。请以实物药盒说明书及医嘱为准。'
    },

    // 血脂管理（3）
    {
      name: '阿托伐他汀钙片',
      category: '血脂管理',
      aliases: ['降脂药', '他汀', '立普妥', '血脂药'],
      pinyin: 'atuofatatinggaipian',
      initials: 'atftt',
      typos: ['阿托伐他丁', '阿托法他汀', '阿拖伐他汀', '阿托发他汀'],
      form: '片',
      note: '常见血脂管理口服片剂，请密闭存放于阴凉干燥处，注意区分不同规格包装。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '瑞舒伐他汀钙片',
      category: '血脂管理',
      aliases: ['降脂药', '他汀', '可定', '血脂药'],
      pinyin: 'ruishufatatinggaipian',
      initials: 'rsftt',
      typos: ['瑞舒伐他丁', '瑞书伐他汀', '瑞舒发他汀'],
      form: '片',
      note: '常见血脂管理口服片剂，请置于干燥避光处，保持包装完整。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '依折麦布片',
      category: '血脂管理',
      aliases: ['降脂药', '益适纯', '血脂药'],
      pinyin: 'yizhemaibupian',
      initials: 'yzmb',
      typos: ['衣折麦布', '依哲麦布', '依折买布'],
      form: '片',
      note: '常见血脂管理口服片剂，常温密封保存，避免受潮。请以实物药盒说明书及医嘱为准。'
    },

    // 心率与抗血小板管理（5）
    {
      name: '阿司匹林肠溶片',
      category: '心率与抗血小板管理',
      aliases: ['肠溶片', '拜阿司匹灵', '抗血小板'],
      pinyin: 'asipilinchangrongpian',
      initials: 'aspl',
      typos: ['阿斯匹林', '啊司匹林', '阿司皮林'],
      form: '片',
      note: '常见抗血小板管理肠溶片剂，需密封保存并留意有效期；就诊时请主动告知医生正在使用。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '氯吡格雷片',
      category: '心率与抗血小板管理',
      aliases: ['波立维', '泰嘉', '抗血小板'],
      pinyin: 'lvbigeleipian',
      initials: 'lbgl',
      typos: ['绿吡格雷', '氯比格雷', '氯吡哥雷'],
      form: '片',
      note: '常见抗血小板管理口服片剂，请防潮避光存放；就诊时请告知医生在用清单。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '美托洛尔缓释片',
      category: '心率与抗血小板管理',
      aliases: ['倍他乐克', '洛尔', '心率药'],
      pinyin: 'meituoluoerhuanshipian',
      initials: 'mtle',
      typos: ['美拖洛尔', '每托洛尔', '美托落尔'],
      form: '片',
      note: '常见心率与血压管理缓释片剂，日常常温密封干燥保存。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '比索洛尔片',
      category: '心率与抗血小板管理',
      aliases: ['康忻', '洛尔', '心率药'],
      pinyin: 'bisuoluoerpian',
      initials: 'bsle',
      typos: ['必索洛尔', '比所洛尔', '比索落尔'],
      form: '片',
      note: '常见心率管理口服片剂，请避光、防潮密封存放。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '单硝酸异山梨酯缓释片',
      category: '心率与抗血小板管理',
      aliases: ['依姆多', '欣康', '异山梨酯'],
      pinyin: 'danxiaosuanyishanlizhihuanshipian',
      initials: 'dxsyslz',
      typos: ['单消酸异山梨酯', '单硝酸一山梨酯'],
      form: '片',
      note: '常见心血管日常管理缓释片剂，请存放在常温干燥处并保留原盒标签。请以实物药盒说明书及医嘱为准。'
    },

    // 胃肠管理（3）
    {
      name: '奥美拉唑肠溶胶囊',
      category: '胃肠管理',
      aliases: ['胃药', '拉唑', '洛赛克', '护胃药'],
      pinyin: 'aomeilazuochangrongjiaonang',
      initials: 'amlz',
      typos: ['奥美拉坐', '澳美拉唑', '奥妹拉唑'],
      form: '胶囊',
      note: '常见胃肠管理肠溶胶囊，受潮易黏连，请置于阴凉干燥处密封保存。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '雷贝拉唑钠肠溶片',
      category: '胃肠管理',
      aliases: ['胃药', '拉唑', '波利特', '护胃药'],
      pinyin: 'leibeilazuonachangrongpian',
      initials: 'lblz',
      typos: ['雷倍拉唑', '雷贝拉坐', '类贝拉唑'],
      form: '片',
      note: '常见胃肠管理肠溶片剂，日常防潮密封存放，留意原盒有效期。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '铝碳酸镁咀嚼片',
      category: '胃肠管理',
      aliases: ['胃药', '达喜', '咀嚼片'],
      pinyin: 'lvtansuanmeijujuepian',
      initials: 'ltsm',
      typos: ['旅碳酸镁', '铝碳算镁', '铝碳酸美'],
      form: '片',
      note: '常见胃肠管理咀嚼片剂，取用后请及时封好铝塑板防潮。请以实物药盒说明书及医嘱为准。'
    },

    // 钙与营养补充（4）
    {
      name: '碳酸钙D3片',
      category: '钙与营养补充',
      aliases: ['钙片', '钙尔奇', '补钙', '维D钙'],
      pinyin: 'tansuangaid3pian',
      initials: 'tsgd3',
      typos: ['碳算钙', '碳酸盖', '碳酸钙d三'],
      form: '片',
      note: '常见钙与维生素 D 补充片剂，开瓶后请拧紧瓶盖避光干燥存放。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '骨化三醇软胶囊',
      category: '钙与营养补充',
      aliases: ['维生素D', '罗盖全', '营养补充'],
      pinyin: 'guhuasanchunruanjiaonang',
      initials: 'ghsc',
      typos: ['古化三醇', '骨化三纯', '股化三醇'],
      form: '胶囊',
      note: '常见维生素 D 相关补充软胶囊，请避光密封、防高温存放。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '甲钴胺片',
      category: '钙与营养补充',
      aliases: ['弥可保', '维生素B12', '营养补充'],
      pinyin: 'jiaguanpian',
      initials: 'jga',
      typos: ['甲古胺', '假钴胺', '甲鼓胺'],
      form: '片',
      note: '常见 B 族维生素补充片剂，易见光分解，请保存在原避光包装内。请以实物药盒说明书及医嘱为准。'
    },
    {
      name: '叶酸片',
      category: '钙与营养补充',
      aliases: ['维生素B9', '斯利安', '营养补充'],
      pinyin: 'yesuanpian',
      initials: 'ys',
      typos: ['夜酸', '业酸', '叶算'],
      form: '片',
      note: '常见营养补充片剂，请遮光、密封置于干燥处存放。请以实物药盒说明书及医嘱为准。'
    }
  ];

  function normalizeQuery(raw) {
    return String(raw || '')
      .toLowerCase()
      .replace(/[\s\u3000\-_.,，。；;、()（）\[\]'"“”‘’]+/g, '')
      .trim();
  }

  function stripSuffix(name) {
    return String(name || '').replace(/(?:缓释|控释|肠溶|分散|咀嚼)?(?:软胶囊|胶囊|片|颗粒|口服液|散|丸|剂)$/, '').trim();
  }

  function editDistance(a, b) {
    var m = a.length;
    var n = b.length;
    if (!m) return n;
    if (!n) return m;
    var dp = new Array(n + 1);
    for (var j = 0; j <= n; j++) dp[j] = j;
    for (var i = 1; i <= m; i++) {
      var prev = dp[0];
      dp[0] = i;
      for (var k = 1; k <= n; k++) {
        var tmp = dp[k];
        var cost = a.charAt(i - 1) === b.charAt(k - 1) ? 0 : 1;
        dp[k] = Math.min(dp[k] + 1, dp[k - 1] + 1, prev + cost);
        prev = tmp;
      }
    }
    return dp[n];
  }

  function scoreEntry(entry, nq) {
    if (!nq) return { score: 0, layer: null };
    var nName = normalizeQuery(entry.name);
    var nStem = normalizeQuery(stripSuffix(entry.name));

    // Layer 1: Exact / substring match on generic drug name
    if (nName === nq || (nStem && nStem === nq)) return { score: 100, layer: 'exact' };
    if (nName.indexOf(nq) >= 0) return { score: nName.indexOf(nq) === 0 ? 94 : 90, layer: 'substring' };

    // Layer 2: Aliases / common names
    var aliases = entry.aliases || [];
    for (var i = 0; i < aliases.length; i++) {
      var na = normalizeQuery(aliases[i]);
      if (!na) continue;
      if (na === nq) return { score: 84, layer: 'alias' };
      if (na.indexOf(nq) >= 0 || (nq.length >= 2 && nq.indexOf(na) >= 0)) return { score: 80, layer: 'alias' };
    }
    var nCat = normalizeQuery(entry.category);
    if (nCat && nq.length >= 2 && nCat.indexOf(nq) >= 0) return { score: 78, layer: 'alias' };

    // Layer 3: Full pinyin & initials
    var nPinyin = normalizeQuery(entry.pinyin);
    var nInit = normalizeQuery(entry.initials);
    if (nInit && nq.length >= 2 && nInit.indexOf(nq) >= 0) return { score: nInit === nq ? 76 : 72, layer: 'pinyin' };
    if (nPinyin && nq.length >= 2 && nPinyin.indexOf(nq) >= 0) return { score: nPinyin.indexOf(nq) === 0 ? 74 : 70, layer: 'pinyin' };

    // Layer 4: Homophones / common typos & 1-char fuzzy fallback
    var typos = entry.typos || [];
    for (var t = 0; t < typos.length; t++) {
      var nt = normalizeQuery(typos[t]);
      if (!nt) continue;
      if (nt === nq || nt.indexOf(nq) >= 0 || (nq.length >= 2 && nq.indexOf(nt) >= 0)) {
        return { score: 66, layer: 'typo' };
      }
    }
    if (/[\u4e00-\u9fa5]{3,}/.test(nq) && nStem.length >= 3) {
      var minWin = Math.max(3, nq.length - 1);
      var maxWin = Math.min(nStem.length, nq.length + 1);
      if (Math.abs(nStem.length - nq.length) <= 1 && editDistance(nq, nStem) <= 1) {
        return { score: 60, layer: 'typo' };
      }
      for (var w = minWin; w <= maxWin; w++) {
        for (var pos = 0; pos <= nStem.length - w; pos++) {
          if (editDistance(nq, nStem.slice(pos, pos + w)) <= 1) {
            return { score: 58, layer: 'typo' };
          }
        }
      }
    }
    return { score: 0, layer: null };
  }

  function matchDrugs(query, options) {
    var nq = normalizeQuery(query);
    if (!nq) return [];
    var limit = (options && options.limit) || 12;
    var hits = [];
    for (var i = 0; i < ENTRIES.length; i++) {
      var res = scoreEntry(ENTRIES[i], nq);
      if (res.score > 0) {
        hits.push({
          entry: ENTRIES[i],
          score: res.score,
          layer: res.layer
        });
      }
    }
    hits.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return a.entry.name.localeCompare(b.entry.name, 'zh-CN');
    });
    return hits.slice(0, limit).map(function (h) {
      return Object.assign({}, h.entry, { matchScore: h.score, matchLayer: h.layer });
    });
  }

  function filterUnadded(libraryHits, existingMeds) {
    var meds = Array.isArray(existingMeds) ? existingMeds : [];
    var existingNames = {};
    var existingStems = {};
    for (var i = 0; i < meds.length; i++) {
      var m = meds[i];
      if (!m || m.status === 'stopped') continue;
      var nn = normalizeQuery(m.drugName);
      var ns = normalizeQuery(stripSuffix(m.drugName));
      if (nn) existingNames[nn] = true;
      if (ns) existingStems[ns] = true;
    }
    return (Array.isArray(libraryHits) ? libraryHits : []).filter(function (entry) {
      var en = normalizeQuery(entry && entry.name);
      var es = normalizeQuery(stripSuffix(entry && entry.name));
      return !(en && existingNames[en]) && !(es && existingStems[es]);
    });
  }

  function matchExistingMeds(existingMeds, query) {
    var meds = (Array.isArray(existingMeds) ? existingMeds : []).filter(function (m) {
      return m && m.status !== 'stopped';
    });
    var nq = normalizeQuery(query);
    if (!nq) return meds.slice();

    var libHits = matchDrugs(query, { limit: ENTRIES.length });
    var libScoreByName = {};
    var libScoreByStem = {};
    for (var i = 0; i < libHits.length; i++) {
      var lh = libHits[i];
      var ln = normalizeQuery(lh.name);
      var ls = normalizeQuery(stripSuffix(lh.name));
      if (ln) libScoreByName[ln] = Math.max(libScoreByName[ln] || 0, lh.matchScore);
      if (ls) libScoreByStem[ls] = Math.max(libScoreByStem[ls] || 0, lh.matchScore);
    }

    var matched = [];
    for (var j = 0; j < meds.length; j++) {
      var m = meds[j];
      var mn = normalizeQuery(m.drugName);
      var ms = normalizeQuery(stripSuffix(m.drugName));
      var best = 0;
      if (mn === nq || (ms && ms === nq)) best = 100;
      else if (mn.indexOf(nq) >= 0) best = 92;
      else if (libScoreByName[mn]) best = libScoreByName[mn];
      else if (ms && libScoreByStem[ms]) best = libScoreByStem[ms];
      else if (/[\u4e00-\u9fa5]{3,}/.test(nq) && ms.length >= 3 && Math.abs(ms.length - nq.length) <= 1 && editDistance(nq, ms) <= 1) {
        best = 56;
      }
      if (best > 0) matched.push({ med: m, score: best });
    }

    matched.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return Date.parse(b.med.filledAt || 0) - Date.parse(a.med.filledAt || 0);
    });
    return matched.map(function (x) { return x.med; });
  }

  function findByName(name) {
    var nn = normalizeQuery(name);
    var ns = normalizeQuery(stripSuffix(name));
    for (var i = 0; i < ENTRIES.length; i++) {
      var e = ENTRIES[i];
      if (normalizeQuery(e.name) === nn || (ns && normalizeQuery(stripSuffix(e.name)) === ns)) return e;
    }
    return null;
  }

  var api = {
    entries: ENTRIES,
    normalizeQuery: normalizeQuery,
    stripSuffix: stripSuffix,
    matchDrugs: matchDrugs,
    filterUnadded: filterUnadded,
    matchExistingMeds: matchExistingMeds,
    findByName: findByName
  };

  if (global) global.ElderLinkDrugLibrary = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
