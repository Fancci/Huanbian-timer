/* ============================================================
 * 环辩计时 · 赛制预设数据
 * 原创自配：按公开辩论规则自行设定时间，不复制任何商业产品数据包。
 * 所有环节参数均可在网页内编辑，编辑结果保存在 localStorage。
 * ============================================================ */

/*
 * 环节（segment）字段说明：
 *   name     环节名
 *   side     发言方：'正方' | '反方' | '双方' | ''（无）
 *   duration 时长（秒）
 *   mode     'down' 倒计时 | 'up' 正计时
 *   notifyAt 剩余该秒数时「数字变橙 + 响一声单音提示」（默认 30；0 = 不提示也不变色）
 *   bellAt   剩余该秒数时响一声双音提示（默认 10，0 = 不提示）
 *   bell     是否启用本环节的提示音（含到时铃；关闭则本环节完全不发声）
 *   dual     是否双边计时（自由辩：双方各一条独立倒计时）
 *   sub      是否带答辩副计时（质询环节：副计时从 0 正计）
 *   marks    可选文字提示 [{ at: 剩余秒数, label: '提示文字' }]
 *
 * 提示音只在跨过提示点时响一次，不会每秒持续响。
 */

const FORMATS = [
  {
    id: 'xin-guo-bian',
    name: '新国辩',
    short: '4v4 完整赛制',
    desc: '立论·驳论·质询·自由辩·总结陈词，共 9 环节',
    tone: 'pro',
    segments: [
      { name: '正方一辩立论',   side: '正方', duration: 180, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: false,
        marks: [{ at: 60, label: '立论还剩 1 分钟' }] },
      { name: '反方一辩立论',   side: '反方', duration: 180, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: false,
        marks: [{ at: 60, label: '立论还剩 1 分钟' }] },
      { name: '正方二辩驳论',   side: '正方', duration: 120, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: false, marks: [] },
      { name: '反方二辩驳论',   side: '反方', duration: 120, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: false, marks: [] },
      { name: '正方三辩质询',   side: '正方', duration: 120, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: true, marks: [] },
      { name: '反方三辩质询',   side: '反方', duration: 120, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: true, marks: [] },
      { name: '自由辩论',       side: '双方', duration: 240, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: true,  sub: false,
        marks: [{ at: 60, label: '自由辩各剩 1 分钟' }] },
      { name: '反方四辩总结陈词', side: '反方', duration: 180, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: false,
        marks: [{ at: 60, label: '总结还剩 1 分钟' }] },
      { name: '正方四辩总结陈词', side: '正方', duration: 180, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: false,
        marks: [{ at: 60, label: '总结还剩 1 分钟' }] },
    ],
  },
  {
    id: 'free',
    name: '自由辩',
    short: '5 环节练习赛',
    desc: '立论·自由辩·总结，适合日常训练',
    tone: 'con',
    segments: [
      { name: '正方立论',     side: '正方', duration: 180, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: false,
        marks: [{ at: 60, label: '还剩 1 分钟' }] },
      { name: '反方立论',     side: '反方', duration: 180, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: false,
        marks: [{ at: 60, label: '还剩 1 分钟' }] },
      { name: '自由辩论',     side: '双方', duration: 240, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: true,  sub: false,
        marks: [{ at: 60, label: '自由辩各剩 1 分钟' }] },
      { name: '反方总结',     side: '反方', duration: 180, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: false,
        marks: [{ at: 60, label: '还剩 1 分钟' }] },
      { name: '正方总结',     side: '正方', duration: 180, mode: 'down', notifyAt: 30, bellAt: 10, bell: true, dual: false, sub: false,
        marks: [{ at: 60, label: '还剩 1 分钟' }] },
    ],
  },
  {
    id: 'custom',
    name: '自定义',
    short: '空白模板',
    desc: '从零搭建专属赛制，自由增删环节',
    tone: 'neutral',
    segments: [],
  },
];

/* 深拷贝一份赛制的环节数组（避免编辑时污染内置数据） */
function cloneSegments(segments) {
  return JSON.parse(JSON.stringify(segments));
}

/* 读取某赛制的环节（优先使用用户编辑版） */
function loadFormatSegments(formatId) {
  const edited = localStorage.getItem('hb_format_' + formatId);
  if (edited) {
    try {
      const parsed = JSON.parse(edited);
      if (Array.isArray(parsed)) return parsed;
    } catch (e) {
      /* 数据损坏则回退内置预设 */
    }
  }
  const fmt = FORMATS.find(function (f) { return f.id === formatId; });
  return fmt ? cloneSegments(fmt.segments) : [];
}

/* 保存某赛制的编辑版 */
function saveFormatSegments(formatId, segments) {
  localStorage.setItem('hb_format_' + formatId, JSON.stringify(segments));
}
