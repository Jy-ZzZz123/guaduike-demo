'use strict';

/**
 * src/agent/nlu.js
 * V5.1 挂对科零依赖适老领域中文 NLU 引擎（纯原生 Node.js）。
 *
 * 能力覆盖：
 *  1. 口语填充词清洗与日常时间归一化（timeHint）。
 *  2. 运行时动态绑定本户在服药名、历史就诊医院/科室，结合无锡新吴社区医院别名库
 *     与高频适老口语药名映射，支持 2-gram 相似度与编辑距离 1–2 字模糊容错。
 *  3. 复合长句切分、多意图识别与否定改口解析（排除旧科室/医院，锁定新目标）。
 *  4. 急症口语最高优先级识别（0 违禁词，直达呼叫家人或 120）。
 *  5. 按实际槽位动态生成温和自然的双端回执文本（老人端 0 剩余天数与库存敏感词）。
 */

const { performance } = require('node:perf_hooks');

const EMERGENCY_NLU_RE = /胸口闷得慌|胸痛|剧烈胸闷|呼吸困难|喘不上气|半边身子麻|眼前发黑|站不稳|头晕得厉害|意识不清|晕倒|大出血|口齿不清|抽搐|昏迷|偏瘫/;
const FILLER_RE = /(?:那个|帮我|麻烦|一下下|一下子|一下|请问|麻烦您|顺手|[啊呢吧呀哦嘛呗哈啦哇嘞])/g;

const NEGATION_RE = /(?:别去|别挂|别选|不要|不用|不挂|不去|取消|算了|不是|别)/;
const REPLACEMENT_SPLIT_RE = /(?=换成|改挂|改成|改去|换到|换去|改为|换|而是|不过|顺便|还要|再帮我|另外)/;
const REPLACEMENT_HEAD_RE = /^(?:换成|改挂|改成|改去|换到|换去|改为|换|而是|不过)/;
const ADDITIVE_HEAD_RE = /^(?:顺便|还要|再帮我|另外)/;

const ROUTE_CUE_RE = /怎么走|路线|带我走|几楼|科室在哪|导航|问路|迷路|到院|走一遍|怎么去/;
const BOOKING_STRONG_RE = /挂号|挂个|预约|复诊|开药|配药|拿药|续方|开[一二两三四五六七八九十\d]+盒|换.*挂|改挂|看病|门诊|首诊|复查|快见底|快没了|快没|快吃完|快用完|见底/;
const BOOKING_SOFT_RE = /社区医院|附近医院|哪个医院|那边看看|那家|近点|就近/;
const NEAREST_CUE_RE = /近点|就近|离得近|最近|附近|家门口|周边/;
const MED_OCR_RE = /拍.*药盒|拍处方|识药|录药|药盒识别|拍张药|拍照识药|相册识药/;
const MED_CHECK_RE = /药盒|处方|吃药|用药|识药|录药|拍照|相册|核对药|怎么吃/;
const EXAM_REVIEW_RE = /化验单|检查单|检验单|检查报告|体检报告|哪几项偏高|指标偏高|指标偏低|血常规|偏高|偏低|报告出来/;
const PRODUCT_GUIDE_RE = /怎么用|怎么操作|如何使用|不会用|在哪里|点哪里|功能介绍|使用指南|怎么挂号|怎么识药|怎么拍药|怎么问路|怎么看检查|怎么打电话|怎么给.*打电话|如何打电话|怎么联系/;
const CALL_FAMILY_RE = /打电话|打个电话|联系(?:家人|闺女|女儿|儿子|老伴|孩子|他们)|给(?:闺女|女儿|儿子|老伴|孩子|家人)打|找(?:闺女|女儿|儿子|老伴|家人)|呼叫家人/;
const CHECKIN_RE = /报平安|平安|到了|帮帮我|不舒服|头晕|疼|痛|想家人|陪我|发闷|难受|找家人|打电话|托付/;

const ANCHOR_RE = /(?:医院|社区|那家|那边|街道|去|换|挂|科|药)/;

const HOSPITAL_ALIASES = Object.freeze([
  {
    id: 'hosp_xw_wangzhuang',
    name: '无锡新吴区旺庄街道社区卫生服务中心（示范）',
    shortName: '旺庄社区医院',
    exact: ['旺庄街道社区卫生服务中心', '旺庄社区卫生服务中心', '旺庄社区医院', '旺庄医院', '旺庄社区', '旺庄那边', '旺庄那家', '旺庄'],
    homophones: ['忘庄', '网庄', '望庄', '王庄', '忘庄那家', '忘庄那边', '网庄那边', '望庄那边'],
  },
  {
    id: 'hosp_xw_jiangxi',
    name: '无锡新吴区江溪街道社区卫生服务中心（示范）',
    shortName: '江溪社区医院',
    exact: ['江溪街道社区卫生服务中心', '江溪社区卫生服务中心', '江溪社区医院', '江溪医院', '江溪社区', '江溪那边', '江溪那家', '江溪'],
    homophones: ['江西', '姜溪', '江希', '江惜', '将溪', '江西那家', '姜溪那家', '江西那边', '姜溪那边'],
  },
  {
    id: 'hosp_xw_shuofang',
    name: '无锡新吴区硕放街道社区卫生服务中心（示范）',
    shortName: '硕放社区医院',
    exact: ['硕放街道社区卫生服务中心', '硕放社区卫生服务中心', '硕放社区医院', '硕放医院', '硕放社区', '硕放那边', '硕放那家', '硕放'],
    homophones: ['说放', '朔放', '硕房', '说房', '说放那家', '朔放那边', '说放那边'],
  },
  {
    id: 'hosp_xw_xinan',
    name: '无锡新吴区新安街道社区卫生服务中心（示范）',
    shortName: '新安社区医院',
    exact: ['新安街道社区卫生服务中心', '新安社区卫生服务中心', '新安社区医院', '新安医院', '新安社区', '新安那边', '新安那家', '新安'],
    homophones: ['心安医院', '心安社区', '心安那边', '心安那家', '辛安'],
  },
  {
    id: 'hosp_xw_meicun',
    name: '无锡新吴区梅村街道社区卫生服务中心（示范）',
    shortName: '梅村社区医院',
    exact: ['梅村街道社区卫生服务中心', '梅村社区卫生服务中心', '梅村社区医院', '梅村医院', '梅村社区', '梅村那边', '梅村那家', '梅村'],
    homophones: ['美村', '梅春', '美村那边', '美村那家'],
  },
  {
    id: 'hosp_xw_hongshan',
    name: '无锡新吴区鸿山街道社区卫生服务中心（示范）',
    shortName: '鸿山社区医院',
    exact: ['鸿山街道社区卫生服务中心', '鸿山社区卫生服务中心', '鸿山社区医院', '鸿山医院', '鸿山社区', '鸿山那边', '鸿山那家', '鸿山'],
    homophones: ['红山', '宏山', '红山那边', '宏山那边'],
  },
  {
    id: 'hosp_xw_xinrui',
    name: '无锡新吴区示范综合院区（心脑血管专科）',
    shortName: '新吴专科院区',
    exact: ['示范综合院区', '心脑血管专科', '综合院区', '专科院区', '示范综合', '新瑞医院', '新瑞'],
    homophones: ['新锐', '心脑专科', '辛瑞'],
  },
  {
    id: 'hosp_xw_demo_main',
    name: '演示医院（无锡新吴示范院区）',
    shortName: '新吴示范院区',
    exact: ['演示医院（无锡新吴示范院区）', '无锡新吴示范院区', '示范院区', '演示医院'],
    homophones: ['示范医院'],
  },
]);

const DEPT_ALIASES = Object.freeze([
  { canonical: '心内科', exact: ['心内科', '心血管内科', '心血管科', '心血管', '心脏科', '心内'], homophones: ['新内科', '辛内科', '星内科', '心内课'] },
  { canonical: '全科医学', exact: ['全科医学科', '全科医学', '全科门诊', '慢病门诊', '慢病科', '全科'], homophones: ['权科', '泉科', '全课'] },
  { canonical: '内分泌科', exact: ['内分泌科', '内分泌', '血糖科', '糖尿病科'], homophones: ['内分秘', '内分秘科', '内分米'] },
  { canonical: '神经内科', exact: ['神经内科', '神经科', '神内'], homophones: ['神精内科', '神精科'] },
  { canonical: '呼吸科', exact: ['呼吸内科', '呼吸科', '肺科'], homophones: ['呼西科', '呼吸课'] },
  { canonical: '消化科', exact: ['消化内科', '消化科', '胃肠科', '肠胃科'], homophones: ['消画科', '消化课'] },
  { canonical: '骨科', exact: ['骨伤科', '骨科'], homophones: ['股科'] },
  { canonical: '眼科', exact: ['眼科'], homophones: ['眼课'] },
  { canonical: '检验科', exact: ['检验科', '化验科'], homophones: ['减验科'] },
  { canonical: '急诊', exact: ['急诊科', '急诊'], homophones: ['级诊', '急振'] },
]);

const DRUG_ALIAS_GROUPS = Object.freeze([
  {
    matchKey: '氨氯地平',
    fallbackName: '氨氯地平片',
    oral: ['吃血压的那个药', '吃血压的药', '降压的那个药', '治血压的药', '血压的药', '降压药', '血压药', '高压药', '络活喜'],
    homophones: ['安陆地平', '安氯地平', '氨绿地平', '安绿地平', '按路地平', '氨陆地平', '安路地平', '安律地平', '氨路地平', '氨吕地平', '硝苯地平', '消苯地平', '厄贝沙坦', '额贝沙坦', '美托洛尔', '缬沙坦'],
  },
  {
    matchKey: '二甲双胍',
    fallbackName: '二甲双胍片',
    oral: ['吃血糖的那个药', '吃血糖的药', '降糖的那个药', '治血糖的药', '血糖的药', '降糖药', '血糖药', '控糖药'],
    homophones: ['二甲双瓜', '二假双胍', '二钾双胍', '二家双胍', '二价双胍', '阿卡波糖', '格列美脲'],
  },
  {
    matchKey: '阿托伐他汀',
    fallbackName: '阿托伐他汀钙片',
    oral: ['护心的那个药', '护心药', '吃心脏的药', '心脏药', '降脂的那个药', '降脂药', '血脂药', '他汀'],
    homophones: ['阿托法他汀', '阿拖伐他汀', '阿托伐他丁', '阿托发他汀', '阿托伐踏汀', '他丁', '瑞舒伐他汀', '阿司匹林', '阿斯匹林'],
  },
]);

const TWO_CHAR_NEAR_PAIRS = Object.freeze({
  旺: '忘网望王往',
  庄: '装壮状',
  江: '姜将僵',
  溪: '西希惜析',
  硕: '说朔数',
  放: '房防访',
  新: '心欣辛',
  安: '案按',
  梅: '美每眉',
  村: '春存寸',
  鸿: '红宏洪',
  山: '衫珊',
  全: '权泉',
  科: '课颗',
  心: '新辛星',
  内: '纳奈',
});

const RELATIVE_ALIASES = Object.freeze([
  { terms: ['闺女', '女儿', '丫头', '小闺女'], matchRe: /女|闺女/ },
  { terms: ['儿子', '小子', '大儿子'], matchRe: /子|儿/ },
  { terms: ['老伴', '爱人', '配偶'], matchRe: /伴|配偶|爱人/ },
  { terms: ['家人', '孩子', '家属'], matchRe: /./ },
]);

const DRUG_SUFFIX_RE = /(?:缓释|控释|肠溶|分散|咀嚼)?(?:软胶囊|胶囊|片|颗粒|口服液|散|丸|剂)$/;

function stripDrugSuffix(name) {
  return String(name || '').replace(DRUG_SUFFIX_RE, '').trim();
}

function shortHospitalDisplay(name) {
  const s = String(name || '').trim();
  if (!s) return '示范社区医院';
  const hit = HOSPITAL_ALIASES.find((h) => s === h.name || (h.id && s.includes(h.shortName.replace('社区医院', ''))));
  if (hit) return hit.shortName;
  return s
    .replace(/（(?:演示|示范|无锡新吴示范院区)）/g, '')
    .replace(/^无锡(?:市)?新吴区/, '')
    .replace(/街道社区卫生服务中心$/, '社区医院')
    .trim() || s;
}

function cleanSpokenText(rawText) {
  return String(rawText || '')
    .replace(/\s+/g, '')
    .replace(FILLER_RE, '')
    .trim();
}

function extractTimeHint(rawText) {
  const text = String(rawText || '');
  if (/明早|明天早上|明天一早|明天上午|明上午/.test(text)) return '明天上午';
  if (/明天下午|明下午|明儿下午/.test(text)) return '明天下午';
  if (/明天|明儿/.test(text)) return '明天';
  if (/后天上午|后天早上|后天一早/.test(text)) return '后天上午';
  if (/后天下午/.test(text)) return '后天下午';
  if (/后天/.test(text)) return '后天';
  if (/今早|今天早上|今天上午|今上午/.test(text)) return '今天上午';
  if (/今天下午|今下午/.test(text)) return '今天下午';
  if (/这两天|这几天|近期|最近几天/.test(text)) return '这两天';
  const weekMatch = /((?:周|星期)[一二三四五六日天])(上午|早上|下午)?/.exec(text);
  if (weekMatch) {
    const day = weekMatch[1].replace(/^星期/, '周');
    const period = weekMatch[2] ? (weekMatch[2] === '早上' ? '上午' : weekMatch[2]) : '';
    return `${day}${period}`;
  }
  if (/上午|早上/.test(text)) return '上午';
  if (/下午/.test(text)) return '下午';
  return null;
}

function levenshtein(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  const m = s.length;
  const n = t.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = new Array(n + 1);
  for (let j = 0; j <= n; j += 1) dp[j] = j;
  for (let i = 1; i <= m; i += 1) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const temp = dp[j];
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

function bigrams(str) {
  const s = String(str || '');
  const set = new Set();
  for (let i = 0; i < s.length - 1; i += 1) set.add(s.slice(i, i + 2));
  return set;
}

function bigramSimilarity(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return 0;
  const b1 = bigrams(s1);
  const b2 = bigrams(s2);
  if (!b1.size || !b2.size) return 0;
  let inter = 0;
  for (const g of b1) if (b2.has(g)) inter += 1;
  return (2 * inter) / (b1.size + b2.size);
}

function commonCharCount(a, b) {
  const pool = new Map();
  for (const ch of String(b || '')) pool.set(ch, (pool.get(ch) || 0) + 1);
  let count = 0;
  for (const ch of String(a || '')) {
    const left = pool.get(ch) || 0;
    if (left > 0) {
      count += 1;
      pool.set(ch, left - 1);
    }
  }
  return count;
}

function isNearTwoChar(windowStr, targetStr) {
  if (windowStr.length !== 2 || targetStr.length !== 2) return false;
  let diffs = 0;
  for (let i = 0; i < 2; i += 1) {
    if (windowStr[i] === targetStr[i]) continue;
    diffs += 1;
    const allowed = TWO_CHAR_NEAR_PAIRS[targetStr[i]] || '';
    if (!allowed.includes(windowStr[i])) return false;
  }
  return diffs === 1;
}

function fuzzyFindTerm(text, target, { requireAnchor = false, maxDist = null, minSim = 0.35 } = {}) {
  const source = String(text || '');
  const stem = String(target || '').trim();
  const len = stem.length;
  if (!source || len < 2) return null;

  if (len >= 4) {
    const allowedDist = maxDist != null ? maxDist : (len >= 5 ? 2 : 2);
    const minWin = Math.max(3, len - 1);
    const maxWin = len + 1;
    let best = null;
    for (let w = minWin; w <= maxWin; w += 1) {
      for (let i = 0; i <= source.length - w; i += 1) {
        const sub = source.slice(i, i + w);
        const dist = levenshtein(sub, stem);
        if (dist > allowedDist) continue;
        const sim = bigramSimilarity(sub, stem);
        const common = commonCharCount(sub, stem);
        if (common >= Math.ceil(len / 2) && (dist <= 1 || sim >= minSim)) {
          if (!best || dist < best.distance || (dist === best.distance && sim > best.similarity)) {
            best = { matchedText: sub, matchType: 'fuzzy', distance: dist, similarity: Number(sim.toFixed(2)) };
          }
        }
      }
    }
    return best;
  }

  if (len === 3) {
    let best = null;
    for (let i = 0; i <= source.length - 3; i += 1) {
      const sub = source.slice(i, i + 3);
      const dist = levenshtein(sub, stem);
      if (dist <= 1 && commonCharCount(sub, stem) >= 2) {
        const sim = bigramSimilarity(sub, stem);
        if (!best || dist < best.distance || sim > best.similarity) {
          best = { matchedText: sub, matchType: 'fuzzy', distance: dist, similarity: Number(sim.toFixed(2)) };
        }
      }
    }
    return best;
  }

  if (len === 2 && (!requireAnchor || ANCHOR_RE.test(source))) {
    for (let i = 0; i <= source.length - 2; i += 1) {
      const sub = source.slice(i, i + 2);
      if (isNearTwoChar(sub, stem)) {
        return { matchedText: sub, matchType: 'fuzzy', distance: 1, similarity: 0.5 };
      }
    }
  }
  return null;
}

function splitClauses(rawText) {
  const majorParts = String(rawText || '')
    .split(/[，,。；;！!？?、]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const clauses = [];
  for (const part of majorParts) {
    const subParts = part.split(REPLACEMENT_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
    for (const sub of subParts) {
      if (sub) clauses.push(sub);
    }
  }
  return clauses.length ? clauses : [String(rawText || '').trim()].filter(Boolean);
}

function buildDrugDictionary(family, sense) {
  const meds = (family?.meds || []).filter((m) => m && m.status !== 'stopped');
  const seen = new Set();
  const entries = [];
  for (const med of meds) {
    const fullName = String(med.drugName || '').trim();
    if (!fullName || seen.has(fullName)) continue;
    seen.add(fullName);
    entries.push({ canonical: fullName, stem: stripDrugSuffix(fullName), dynamic: true });
  }
  if (sense?.primaryDueMed?.drugName) {
    const name = String(sense.primaryDueMed.drugName).trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      entries.push({ canonical: name, stem: stripDrugSuffix(name), dynamic: true });
    }
  }
  return entries;
}

function matchDrugsInClause(clause, drugDict, family) {
  const hits = [];
  const added = new Set();
  const pushHit = (canonical, matchedText, matchType, meta = {}) => {
    if (!canonical || added.has(canonical)) return;
    added.add(canonical);
    hits.push({ kind: 'drug', canonical, matchedText, matchType, ...meta });
  };

  // 1) 动态家庭药典精确与模糊匹配
  for (const entry of drugDict) {
    if (entry.canonical && clause.includes(entry.canonical)) {
      pushHit(entry.canonical, entry.canonical, 'dynamic');
    } else if (entry.stem.length >= 2 && clause.includes(entry.stem)) {
      pushHit(entry.canonical, entry.stem, 'dynamic');
    }
  }
  // 2) 高频适老口语与同音错字映射（优先绑定本户真实药名）
  const activeMeds = (family?.meds || []).filter((m) => m && m.status !== 'stopped');
  for (const group of DRUG_ALIAS_GROUPS) {
    const resolveCanonical = () => {
      const hit = activeMeds.find((m) => String(m.drugName || '').includes(group.matchKey));
      return hit ? String(hit.drugName).trim() : group.fallbackName;
    };
    const exactOral = group.oral.find((term) => clause.includes(term));
    if (exactOral) {
      pushHit(resolveCanonical(), exactOral, 'alias');
      continue;
    }
    const homophone = group.homophones.find((term) => clause.includes(term));
    if (homophone) {
      pushHit(resolveCanonical(), homophone, 'homophone');
    }
  }
  // 3) 若尚未命中，再做字符级模糊容错（药名别名 + 动态药典词干）
  if (!hits.length) {
    for (const group of DRUG_ALIAS_GROUPS) {
      const fuzzy = fuzzyFindTerm(clause, group.matchKey, { maxDist: group.matchKey.length >= 4 ? 2 : 1, minSim: 0.35 });
      if (fuzzy) {
        const hit = activeMeds.find((m) => String(m.drugName || '').includes(group.matchKey));
        pushHit(hit ? String(hit.drugName).trim() : group.fallbackName, fuzzy.matchedText, 'fuzzy', { distance: fuzzy.distance, similarity: fuzzy.similarity });
        break;
      }
    }
  }
  if (!hits.length) {
    for (const entry of drugDict) {
      if (entry.stem.length < 3) continue;
      const fuzzy = fuzzyFindTerm(clause, entry.stem, { maxDist: entry.stem.length >= 4 ? 2 : 1, minSim: 0.35 });
      if (fuzzy) {
        pushHit(entry.canonical, fuzzy.matchedText, 'fuzzy', { distance: fuzzy.distance, similarity: fuzzy.similarity });
        break;
      }
    }
  }
  return hits;
}

function buildHospitalDictionary(family, sense, hospitals = []) {
  const dynamic = [];
  const seenNames = new Set();
  const addDynamic = (rawName, source) => {
    const name = String(rawName || '').trim();
    if (!name || seenNames.has(name)) return;
    seenNames.add(name);
    dynamic.push({ name, source });
  };
  for (const custom of family?.customHospitals || []) addDynamic(custom?.name, 'custom');
  if (family?.nextVisit?.hospitalName) addDynamic(family.nextVisit.hospitalName, 'history');
  for (const visit of family?.visits || []) addDynamic(visit?.hospitalName, 'history');
  for (const h of sense?.recommendedHospitals || []) addDynamic(h?.name, 'nearby');
  for (const h of hospitals || []) addDynamic(h?.name, 'catalog');
  return dynamic;
}

function matchHospitalsInClause(clause, hospDict) {
  const hits = [];
  const added = new Set();
  const pushHit = (canonical, matchedText, matchType, meta = {}) => {
    if (!canonical || added.has(canonical)) return;
    added.add(canonical);
    hits.push({ kind: 'hospital', canonical, matchedText, matchType, ...meta });
  };

  // 1) 自定义与历史院区完整匹配
  for (const item of hospDict) {
    if (item.source === 'custom' && clause.includes(item.name)) {
      pushHit(item.name, item.name, 'dynamic');
    }
  }
  // 2) 无锡新吴社区医院别名与同音词库
  for (const h of HOSPITAL_ALIASES) {
    const exactTerm = h.exact.find((term) => clause.includes(term));
    if (exactTerm) {
      pushHit(h.name, exactTerm, exactTerm === h.name ? 'exact' : 'alias');
      continue;
    }
    const homoTerm = h.homophones.find((term) => clause.includes(term));
    if (homoTerm) {
      pushHit(h.name, homoTerm, 'homophone');
    }
  }
  // 3) 若未命中，尝试 2 字带锚点模糊匹配
  if (!hits.length) {
    for (const h of HOSPITAL_ALIASES) {
      const twoCharStem = h.exact.find((term) => term.length === 2);
      if (!twoCharStem) continue;
      const fuzzy = fuzzyFindTerm(clause, twoCharStem, { requireAnchor: true });
      if (fuzzy) {
        pushHit(h.name, fuzzy.matchedText, 'fuzzy', { distance: fuzzy.distance, similarity: fuzzy.similarity });
        break;
      }
    }
  }
  // 4) 兜底全名包含（来自目录）
  if (!hits.length) {
    for (const item of hospDict) {
      if (clause.includes(item.name)) {
        pushHit(item.name, item.name, 'exact');
        break;
      }
    }
  }
  return hits;
}

function matchDepartmentsInClause(clause, family) {
  const hits = [];
  const added = new Set();
  const pushHit = (canonical, matchedText, matchType, meta = {}) => {
    if (!canonical || added.has(canonical)) return;
    added.add(canonical);
    hits.push({ kind: 'department', canonical, matchedText, matchType, ...meta });
  };

  // 1) 精确、简称与精选同音词典匹配
  for (const dept of DEPT_ALIASES) {
    const exactTerm = dept.exact.find((term) => clause.includes(term));
    if (exactTerm) {
      pushHit(dept.canonical, exactTerm, exactTerm === dept.canonical ? 'exact' : 'alias');
      continue;
    }
    const homoTerm = dept.homophones.find((term) => clause.includes(term));
    if (homoTerm) {
      pushHit(dept.canonical, homoTerm, 'homophone');
    }
  }

  // 2) 动态补充历史就诊出现过的科室
  if (!hits.length) {
    const histDepts = new Set();
    if (family?.nextVisit?.dept) histDepts.add(String(family.nextVisit.dept).trim());
    for (const v of family?.visits || []) if (v?.dept) histDepts.add(String(v.dept).trim());
    for (const d of histDepts) {
      if (d && clause.includes(d)) pushHit(d, d, 'dynamic');
    }
  }

  // 3) 若仍未命中，对长度 ≥3 的科室名执行 1 字容错模糊匹配
  if (!hits.length) {
    for (const dept of DEPT_ALIASES) {
      if (dept.canonical.length < 3) continue;
      const fuzzy = fuzzyFindTerm(clause, dept.canonical, { maxDist: 1, minSim: 0.45 });
      if (fuzzy) {
        pushHit(dept.canonical, fuzzy.matchedText, 'fuzzy', { distance: fuzzy.distance, similarity: fuzzy.similarity });
        break;
      }
    }
  }
  return hits;
}

function matchContact(rawText, family) {
  const contacts = Array.isArray(family?.emergencyContacts) ? family.emergencyContacts : [];
  for (const group of RELATIVE_ALIASES) {
    const term = group.terms.find((t) => rawText.includes(t));
    if (!term) continue;
    const found = contacts.find((c) => c && group.matchRe.test(String(c.relation || '') + String(c.name || ''))) || contacts[0] || null;
    if (found) return { spoken: term, name: found.name || '家人', relation: found.relation || '家属' };
    return { spoken: term, name: term === '家人' ? '家人' : term, relation: term };
  }
  if (contacts.length) return { spoken: '家人', name: contacts[0].name || '家人', relation: contacts[0].relation || '家属' };
  return null;
}

function uniquePush(list, value) {
  if (value && !list.includes(value)) list.push(value);
}

function buildTraceSummary({ role, hits, excludedDepartments, excludedHospitals, timeHint, secondaryIntents, durationMs }) {
  const isElder = role === 'elder';
  const tags = [];
  const hasDynamic = hits.some((h) => h.matchType === 'dynamic' || h.kind === 'drug');
  const hasCorrection = hits.some((h) => h.matchType === 'homophone' || h.matchType === 'fuzzy');
  const hasNegation = excludedDepartments.length > 0 || excludedHospitals.length > 0;
  const hasCompound = secondaryIntents.length > 0;

  if (hasDynamic) tags.push('动态药典');
  if (hasCorrection) tags.push('同音/模糊纠偏');
  if (hasNegation) tags.push('否定改口');
  if (hasCompound) tags.push('复合意图');
  if (timeHint) tags.push(`时间=${timeHint}`);

  const detailBits = [];
  for (const h of hits.slice(0, 4)) {
    if (h.matchType === 'homophone' || h.matchType === 'fuzzy') {
      detailBits.push(`${h.matchedText}→${h.kind === 'hospital' ? shortHospitalDisplay(h.canonical) : h.canonical}`);
    } else if (h.kind === 'drug') {
      detailBits.push(`药=${h.canonical}`);
    } else if (h.kind === 'hospital') {
      detailBits.push(`医院=${shortHospitalDisplay(h.canonical)}`);
    } else if (h.kind === 'department') {
      detailBits.push(`科室=${h.canonical}`);
    }
  }
  if (excludedDepartments.length) detailBits.push(`排除科室=${excludedDepartments.join('/')}`);
  if (excludedHospitals.length) detailBits.push(`排除医院=${excludedHospitals.map(shortHospitalDisplay).join('/')}`);

  const tagText = tags.length ? tags.join('、') : '规则词典匹配';
  const extra = detailBits.length ? `；${detailBits.join('，')}` : '';
  const prefix = isElder ? '挂对科本地中文语义整理' : '挂对科本地中文 NLU';
  return `${prefix}（${tagText}，耗时 ${durationMs.toFixed(1)}ms）${extra}`;
}

function analyzeUtterance({ text, family, role = 'family', intentHint = null, sense = {}, context = {}, hospitals = [] } = {}) {
  const started = performance.now();
  const rawText = String(text || '').trim();
  const cleanedText = cleanSpokenText(rawText);
  const timeHint = extractTimeHint(rawText);
  const clauses = splitClauses(rawText);
  const drugDict = buildDrugDictionary(family, sense);
  const hospDict = buildHospitalDictionary(family, sense, hospitals);

  const hits = [];
  const excludedDepartments = [];
  const excludedHospitals = [];
  const excludedDrugs = [];
  let chosenDrug = context.drugName || null;
  let chosenHospital = context.hospitalHint || null;
  let chosenDepartment = context.departmentHint || null;
  let drugMentioned = Boolean(chosenDrug);

  for (const clause of clauses) {
    const cleanClause = cleanSpokenText(clause) || clause;
    const isReplaceClause = REPLACEMENT_HEAD_RE.test(clause);
    const isAdditiveClause = ADDITIVE_HEAD_RE.test(clause);
    const isNegated = !isReplaceClause && !isAdditiveClause && NEGATION_RE.test(clause);

    const cDrugs = matchDrugsInClause(cleanClause, drugDict, family);
    const cHosps = matchHospitalsInClause(cleanClause, hospDict);
    const cDepts = matchDepartmentsInClause(cleanClause, family);

    for (const h of [...cDrugs, ...cHosps, ...cDepts]) hits.push(h);

    if (isNegated) {
      for (const h of cDepts) uniquePush(excludedDepartments, h.canonical);
      for (const h of cHosps) uniquePush(excludedHospitals, h.canonical);
      for (const h of cDrugs) uniquePush(excludedDrugs, h.canonical);
      continue;
    }

    if (cDrugs.length) {
      chosenDrug = cDrugs[cDrugs.length - 1].canonical;
      drugMentioned = true;
    }
    if (cHosps.length) {
      chosenHospital = cHosps[cHosps.length - 1].canonical;
    }
    if (cDepts.length) {
      chosenDepartment = cDepts[cDepts.length - 1].canonical;
    }
  }

  // 确保排除项不覆盖同实体目标
  if (chosenDepartment && excludedDepartments.includes(chosenDepartment)) chosenDepartment = null;
  if (chosenHospital && excludedHospitals.includes(chosenHospital)) chosenHospital = null;
  if (chosenDrug && excludedDrugs.includes(chosenDrug)) chosenDrug = null;

  const isEmergency = EMERGENCY_NLU_RE.test(rawText);
  const hasRoute = ROUTE_CUE_RE.test(rawText);
  const hasBookingStrong = BOOKING_STRONG_RE.test(rawText);
  const hasBookingSoft = BOOKING_SOFT_RE.test(rawText);
  const hasMedOcr = MED_OCR_RE.test(rawText);
  const hasMedCheck = MED_CHECK_RE.test(rawText);
  const hasExamReview = EXAM_REVIEW_RE.test(rawText);
  const hasProductGuide = PRODUCT_GUIDE_RE.test(rawText);
  const hasCallFamily = !hasProductGuide && CALL_FAMILY_RE.test(rawText);
  const hasCheckin = CHECKIN_RE.test(rawText);
  const preferNearest = NEAREST_CUE_RE.test(rawText);

  const hasVisitAction = hasBookingStrong || hasBookingSoft || (Boolean(chosenHospital || chosenDepartment) && /去|看|换|改|挂/.test(rawText));

  let intent;
  let taskHint = null;
  if (isEmergency) {
    intent = 'emergency';
  } else if (intentHint) {
    intent = intentHint;
  } else if (hasRoute && !hasBookingStrong) {
    intent = 'route_sync';
  } else if (hasVisitAction) {
    intent = 'booking_sync';
  } else if (hasMedOcr) {
    intent = 'med_check';
    taskHint = 'med_ocr';
  } else if (hasExamReview) {
    intent = 'general_care';
    taskHint = 'exam_review';
  } else if (hasMedCheck || (drugMentioned && !hasCallFamily && !hasRoute)) {
    intent = 'med_check';
  } else if (hasProductGuide) {
    intent = 'product_guide';
  } else if (hasCallFamily) {
    intent = 'care_checkin';
    taskHint = 'call_family';
  } else if (hasCheckin) {
    intent = 'care_checkin';
  } else {
    intent = 'general_care';
  }

  // 未显式提及药名，但属于续方/复诊类无特定跨科改挂时，可关联家庭临期药物
  const switchedToOtherDept = Boolean(
    chosenDepartment && sense?.nextVisit?.dept && chosenDepartment !== sense.nextVisit.dept,
  );
  if (!chosenDrug && intent === 'booking_sync' && sense?.primaryDueMed?.drugName && !switchedToOtherDept && !excludedDepartments.length) {
    chosenDrug = String(sense.primaryDueMed.drugName).trim();
  }

  const secondaryIntents = [];
  if (hasRoute && intent !== 'route_sync') uniquePush(secondaryIntents, 'route_sync');
  if (hasMedOcr && intent !== 'med_check') uniquePush(secondaryIntents, 'med_check');
  if (hasExamReview && taskHint !== 'exam_review') taskHint = 'exam_review';

  const contactMatch = taskHint === 'call_family' ? matchContact(rawText, family) : null;
  const urgency = isEmergency ? 'urgent' : (intent === 'booking_sync' || intent === 'care_checkin' ? 'soon' : 'normal');
  const needRoute = hasRoute || intent === 'route_sync' || intent === 'booking_sync';

  const durationMs = Number(Math.max(0, performance.now() - started).toFixed(3));
  const traceSummary = buildTraceSummary({
    role,
    hits,
    excludedDepartments,
    excludedHospitals,
    timeHint,
    secondaryIntents,
    durationMs,
  });

  return {
    rawText,
    cleanedText,
    timeHint,
    intent,
    secondaryIntents,
    taskHint,
    targetDrug: chosenDrug || null,
    hospitalHint: chosenHospital || null,
    departmentHint: chosenDepartment || null,
    excludedDepartments,
    excludedHospitals,
    excludedDrugs,
    preferNearest,
    urgency,
    needRoute,
    contactMatch,
    hits,
    durationMs,
    traceSummary,
  };
}

function trimShort(text, max = 105) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const sliced = clean.slice(0, max);
  const lastPunct = Math.max(sliced.lastIndexOf('。'), sliced.lastIndexOf('；'), sliced.lastIndexOf('！'));
  return lastPunct >= 20 ? sliced.slice(0, lastPunct + 1) : `${sliced.slice(0, max - 1)}。`;
}

function buildNaturalReply({ role, slots, nlu = {}, sense = {}, resolved = {} }) {
  const isElder = role === 'elder';
  const hospital = resolved.hospital || '示范社区医院';
  const hShort = shortHospitalDisplay(hospital);
  const department = resolved.department || '全科医学';
  const floor = resolved.floor || '1楼';
  const visitTypeLabel = resolved.visitType === 'first' ? '首诊' : '复诊';
  const distanceKm = resolved.distanceKm;
  const drug = slots.targetDrug || null;
  const timeHint = slots.timeHint || nlu.timeHint || null;
  const excludedDepts = Array.isArray(slots.excludedDepartments) ? slots.excludedDepartments : (nlu.excludedDepartments || []);
  const secondary = Array.isArray(slots.secondaryIntents) ? slots.secondaryIntents : (nlu.secondaryIntents || []);
  const taskHint = slots.taskHint || nlu.taskHint || null;
  const contact = slots.contactMatch || nlu.contactMatch || null;

  if (isElder) {
    if (slots.intent === 'emergency') {
      return {
        receiptText: '听到您不太舒服，遇到胸闷、喘不上气或头晕站不稳等急症情况，请立即拨打 120 或点下方按钮叫家人。我已先帮您通知家人马上联系您。',
        ttsText: '请注意，遇到急症请立即拨打120，或马上点击呼叫家人。我已通知家人联系您。',
      };
    }
    if (taskHint === 'call_family') {
      const who = contact?.name || '家人';
      return {
        receiptText: `好哒，我帮您准备好了联系${who}的入口。点一下下方大按钮就能立刻呼叫${who}，也已经给家人留了言。`,
        ttsText: trimShort(`好哒，点一下下方按钮就能联系${who}，也已经通知家人啦。`, 95),
      };
    }
    if (taskHint === 'exam_review') {
      return {
        receiptText: '收到啦，化验单和检查结果已经同步给家人看。您不用自己盯着数字操心，等家人陪您问医生就好。',
        ttsText: '收到啦，化验单已经发给家人看啦，您不用操心，让家人陪您问医生就好。',
      };
    }
    if (slots.intent === 'route_sync') {
      const guideText = sense.routeGuide?.routeText || `本次前往${hShort}${department}，在${floor}。请在一楼导医台核对后再按标识前行。`;
      return {
        receiptText: guideText,
        ttsText: trimShort(guideText, 110),
      };
    }
    if (slots.intent === 'booking_sync') {
      const timePart = timeHint ? `${timeHint}` : '';
      const drugPart = drug ? `「${drug}」` : '';
      const nearPart = nlu.preferNearest ? '就近' : '';
      const avoidPart = excludedDepts.length ? `已按您的意思避开${excludedDepts.join('、')}，` : '';
      const routePart = secondary.includes('route_sync') ? '路线也一并帮您记好啦，' : '';
      return {
        receiptText: `收到啦，${avoidPart}已替您把${timePart}${drugPart}${nearPart}到「${hShort}」${department}（${floor}）的${visitTypeLabel}托付整理给家人。${routePart}家人确认后再通知您，请安心休息。`,
        ttsText: trimShort(`收到啦，已把${timePart}${drugPart}去${hShort}${department}的事托付给家人，确认后再告诉您。`, 105),
      };
    }
    if (slots.intent === 'med_check') {
      return {
        receiptText: `收到啦，已通知家人帮您核对${drug ? `「${drug}」` : '当前用药卡'}。请按药盒和医生交代来，不清楚随时联系家人。`,
        ttsText: trimShort(`收到啦，已通知家人帮您核对${drug || '用药卡'}，请按药盒和医生交代来。`, 100),
      };
    }
    if (slots.intent === 'product_guide') {
      return {
        receiptText: '找家人请连点三次打电话按钮。看路线请点问路按钮。核对用药请点听一遍。平时说一句也能托付家人。',
        ttsText: '找家人连点三次打电话。看路线点问路。核对用药点听一遍。',
      };
    }
    if (slots.intent === 'care_checkin') {
      return {
        receiptText: '收到啦，已经帮您通知家人了。请安心休息，有紧急情况请直接拨打 120。',
        ttsText: '收到啦，已经帮您通知家人了，请安心休息。',
      };
    }
    return {
      receiptText: '您好，我是挂对科暖心管家。不舒服请随时告诉家人或去社区医院看看，平时多喝温水注意休息。',
      ttsText: '您好，我是挂对科暖心管家。不舒服请随时告诉家人，多喝温水注意休息。',
    };
  }

  // 家属端语境化回执
  if (slots.intent === 'emergency') {
    return {
      receiptText: `已识别急症口语，请立即拨打 120 或前往就近急诊${distanceKm != null ? `（最近院区「${hShort}」约 ${distanceKm}km）` : ''}。已同步置顶紧急联系协同提案。`,
      ttsText: '已识别急症口语，请立即拨打120或马上联系老人确认安全。',
    };
  }
  if (taskHint === 'exam_review') {
    const ex = sense.memorySummary?.exams;
    if (ex) {
      const flagged = (ex.items || []).filter((i) => i.flag !== 'normal').map((i) => `${i.name}${i.flag === 'high' ? '偏高' : '偏低'}`);
      const detail = flagged.length ? `客观标注 ${flagged.length} 项：${flagged.join('、')}` : `共 ${ex.itemCount} 项指标，当前均在参考区间内`;
      return {
        receiptText: `已为您调取最新检查单「${ex.title}」，${detail}。具体意义请结合原报告告知医生，可点击下方按钮查看三列对照表。`,
        ttsText: trimShort(`最新检查单共${ex.itemCount}项，客观标注${ex.flaggedCount}项，请告知医生核对。`, 105),
      };
    }
    return {
      receiptText: '当前暂无已出结果的检查单，可点击下方按钮前往检查单面板查看或拍照上传原件，具体解读请交医生确认。',
      ttsText: '当前暂无已出结果的检查单，可前往检查单面板查看。',
    };
  }
  if (taskHint === 'call_family') {
    const who = contact?.name || '家属';
    return {
      receiptText: `已为您整理联系「${who}」的照护托付提案，请尽快回电确认老人近况。`,
      ttsText: trimShort(`已生成联系${who}的照护托付提案，请尽快回电确认。`, 95),
    };
  }
  if (slots.intent === 'booking_sync') {
    const parts = [];
    if (excludedDepts.length) parts.push(`已排除「${excludedDepts.join('、')}」`);
    const targetDesc = [
      timeHint ? `时间偏好：${timeHint}` : null,
      drug ? `关联用药：${drug}` : null,
      distanceKm != null ? `距定位 ${distanceKm}km` : null,
    ].filter(Boolean).join(' · ');
    parts.push(`已装配「${hShort}」${department}（${floor}，${visitTypeLabel}）协同提案${targetDesc ? `（${targetDesc}）` : ''}`);
    if (secondary.includes('route_sync')) parts.push('已同步附带院内分步路线指引');
    return {
      receiptText: `${parts.join('，')}。请点击一键批复同步老人端。`,
      ttsText: trimShort(`${excludedDepts.length ? `已避开${excludedDepts.join('、')}，` : ''}已装配${hShort}${department}${visitTypeLabel}提案，请确认同步。`, 110),
    };
  }
  if (slots.intent === 'med_check') {
    const ocrNote = taskHint === 'med_ocr' ? '已附带「拍照/相册识药」入口，识别后须经 2 步核对生效。' : '请对照药盒核对后回执老人端。';
    return {
      receiptText: `已生成${drug ? `「${drug}」` : '用药'}核对提案，${ocrNote}`,
      ttsText: trimShort(`已生成${drug || '用药'}核对提案，请对照药盒确认。`, 95),
    };
  }
  if (slots.intent === 'route_sync') {
    return {
      receiptText: `已装配前往「${hShort}」${department}（${floor}）的路线同步提案，确认后与老人端 4 步实景导航同源一致。`,
      ttsText: trimShort(`已装配${hShort}${department}路线提案，确认后双端同源同步。`, 100),
    };
  }
  if (slots.intent === 'product_guide') {
    return {
      receiptText: '挂对科支持免 Key 本地中文语义理解与 4 步确定性协同：主动感知生成待批复提案、接收老人托付原地合并升级、家属一键批复原子落盘挂号并同步老人端路线与语音。',
      ttsText: '您可以使用一键批复、模拟挂号、拍照识药和院内路线等功能。',
    };
  }
  return {
    receiptText: `挂对科已同步家庭状态${sense.nearestHospital ? `，最近社区医院「${shortHospitalDisplay(sense.nearestHospital.name)}」约 ${sense.nearestHospital.distanceKm}km` : ''}。如需改挂科室、查检查单或核对用药，请直接告知。`,
    ttsText: trimShort(`挂对科已同步家庭状态，如需改挂科室或核对用药请直接告知。`, 100),
  };
}

module.exports = {
  EMERGENCY_NLU_RE,
  HOSPITAL_ALIASES,
  DEPT_ALIASES,
  DRUG_ALIAS_GROUPS,
  cleanSpokenText,
  extractTimeHint,
  levenshtein,
  bigramSimilarity,
  shortHospitalDisplay,
  analyzeUtterance,
  buildNaturalReply,
};
