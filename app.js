/* ==========================================================================
   八上历史手账 · 递进式翻页 + 间隔重复（SM-2简化） + 交错练习引擎
   纯本地离线运行 · localStorage 自动保存进度、复习排期与错题
   ========================================================================== */

(function () {
  const DATA = window.HISTORY_DATA;
  const STORAGE_KEY = "lishi_8a_srs_v2";
  const MIN = 60 * 1000;
  const DAY = 24 * 60 * MIN;

  /* ---------------- Persistent State ---------------- */
  function defaultProgress() {
    return {
      currentLessonIdx: 0,
      srs: {},       // { [lessonId]: { dueAt, intervalDays, reps, lastQuality } }
      wrongMcqs: [], // question ids missed
      seenLessons: []
    };
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          currentLessonIdx: Number.isInteger(p.currentLessonIdx) ? p.currentLessonIdx : 0,
          srs: p.srs && typeof p.srs === "object" ? p.srs : {},
          wrongMcqs: Array.isArray(p.wrongMcqs) ? p.wrongMcqs : [],
          seenLessons: Array.isArray(p.seenLessons) ? p.seenLessons : []
        };
      }
    } catch (e) { /* ignore */ }
    return defaultProgress();
  }

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.progress));
    } catch (e) { /* ignore */ }
  }

  /* ---------------- Spaced Repetition Scheduler (SM-2 inspired) ---------------- */
  function computeNextInterval(prev, quality) {
    // quality: 1=忘了(10m), 2=模糊(1d), 3=记住了(3d+), 4=很稳(7d+)
    const reps = prev ? prev.reps : 0;
    const prevDays = prev ? prev.intervalDays : 0;

    if (quality === 1) {
      return { dueAt: Date.now() + 10 * MIN, intervalDays: 0, reps: 0, label: "10 分钟后" };
    }
    if (quality === 2) {
      const days = Math.max(1, prevDays > 1 ? Math.round(prevDays * 0.8) : 1);
      return { dueAt: Date.now() + days * DAY, intervalDays: days, reps: Math.max(1, reps), label: `${days} 天后` };
    }
    if (quality === 3) {
      const days = reps === 0 ? 3 : Math.min(30, Math.round(Math.max(3, prevDays) * 2));
      return { dueAt: Date.now() + days * DAY, intervalDays: days, reps: reps + 1, label: `${days} 天后` };
    }
    // quality === 4
    const days = reps === 0 ? 7 : Math.min(60, Math.round(Math.max(7, prevDays) * 2.5));
    return { dueAt: Date.now() + days * DAY, intervalDays: days, reps: reps + 1, label: `${days} 天后` };
  }

  function getDueLessonIds() {
    const now = Date.now();
    return DATA.lessons
      .filter(l => {
        const rec = state.progress.srs[l.id];
        return rec && rec.dueAt <= now;
      })
      .map(l => l.id);
  }

  function getLessonStatus(lessonId) {
    const rec = state.progress.srs[lessonId];
    if (!rec) return "new";
    if (rec.dueAt <= Date.now()) return "due";
    if (rec.intervalDays >= 7) return "mastered";
    return "learned";
  }

  function formatDueHint(rec) {
    if (!rec) return "未学习";
    const diff = rec.dueAt - Date.now();
    if (diff <= 0) return "待复习";
    if (diff < DAY) return `${Math.max(1, Math.ceil(diff / (60 * MIN)))}小时后`;
    return `${Math.ceil(diff / DAY)}天后`;
  }

  /* ---------------- UI State ---------------- */
  const state = {
    view: "today",          // today | lesson | practice | science
    lessonSub: "card",      // card | toc | era
    lessonIdx: 0,
    step: 0,                // 0..5 (6 micro-cards per lesson)
    reviewQueue: [],        // non-empty when reviewing due cards
    pretestPick: null,
    whyRevealed: false,
    kwExpanded: false,
    notesExpanded: false,
    recallRevealed: false,
    eraIdx: 0,              // 0..6 unit eras
    practiceSub: "mcq",     // mcq | pair | order
    mcqDeck: [],
    mcqPos: 0,
    mcqPick: null,
    pairIdx: 0,
    pairRevealed: false,
    orderIdx: 0,
    orderPool: [],
    orderPicked: [],
    orderChecked: false,
    progress: loadProgress()
  };

  state.lessonIdx = Math.min(DATA.lessons.length - 1, Math.max(0, state.progress.currentLessonIdx));

  /* ---------------- Helpers ---------------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  function esc(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2000);
  }

  function resetCardFlags() {
    state.pretestPick = null;
    state.whyRevealed = false;
    state.kwExpanded = false;
    state.notesExpanded = false;
    state.recallRevealed = false;
  }

  function openLesson(idx, startStep = 0) {
    state.view = "lesson";
    state.lessonSub = "card";
    state.lessonIdx = Math.min(DATA.lessons.length - 1, Math.max(0, idx));
    state.step = startStep;
    state.progress.currentLessonIdx = state.lessonIdx;
    saveProgress();
    resetCardFlags();
    syncNav();
    render();
  }

  function buildInterleavedMcqDeck() {
    // Rohrer (2012): Prioritize missed items + interleave across all 7 units
    const missed = DATA.mcqs.filter(q => state.progress.wrongMcqs.includes(q.id));
    const others = DATA.mcqs.filter(q => !state.progress.wrongMcqs.includes(q.id));
    state.mcqDeck = [...shuffle(missed), ...shuffle(others)];
    state.mcqPos = 0;
    state.mcqPick = null;
  }

  function initOrder(idx) {
    state.orderIdx = idx % DATA.orderingSets.length;
    state.orderPool = shuffle(DATA.orderingSets[state.orderIdx].items);
    state.orderPicked = [];
    state.orderChecked = false;
  }

  function syncNav() {
    $$(".nav-btn").forEach(b => b.classList.toggle("active", b.dataset.view === state.view));
  }

  function setView(view) {
    state.view = view;
    if (view === "practice" && state.mcqDeck.length === 0) buildInterleavedMcqDeck();
    if (view === "practice" && state.practiceSub === "order" && state.orderPool.length === 0 && state.orderPicked.length === 0) {
      initOrder(state.orderIdx);
    }
    syncNav();
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /* ---------------- View: 今日 (Calm Entry) ---------------- */
  function renderToday() {
    const dueIds = getDueLessonIds();
    const learnedCount = Object.keys(state.progress.srs).length;
    const curLesson = DATA.lessons[state.lessonIdx];
    const hasDue = dueIds.length > 0;

    const beadsHtml = DATA.lessons.map((l, i) => {
      const st = getLessonStatus(l.id);
      return `<button class="lesson-bead ${st}" data-jump-lesson="${i}" title="${esc(l.no + ' ' + l.title)}（${formatDueHint(state.progress.srs[l.id])}）"></button>`;
    }).join("");

    const primaryAction = hasDue
      ? `<button class="btn btn-primary" id="btn-start-review">复习到期卡片（${dueIds.length}）</button>
         <button class="btn" id="btn-continue-lesson">继续 ${esc(curLesson.no)}</button>`
      : `<button class="btn btn-primary" id="btn-continue-lesson">${learnedCount === 0 ? "开始第 1 课 →" : `继续翻页：${esc(curLesson.no)} →`}</button>
         <button class="btn" id="btn-open-toc">浏览 22 课目录</button>`;

    const desc = hasDue
      ? `科学排期提醒：今天有 <strong>${dueIds.length} 课</strong> 恰好到了遗忘临界点。花 3 分钟主动回想一遍，记忆留存效果最好。`
      : learnedCount === 0
        ? `不堆长笔记，每课只拆成 <strong>6 张极简翻页卡</strong>：先猜 → 听故事 → 问为什么 → 记3词 → 防踩坑 → 自测排期。`
        : `当前已学 <strong>${learnedCount} / ${DATA.lessons.length}</strong> 课，今天没有到期复习。随时可以继续往后翻，或去「辨析」混练易错点。`;

    return `
      <section class="card-sheet narrow today-hero">
        <div class="today-eyebrow">2024审定新版 · 已精校全部 143 页 PDF 彩框笔记</div>
        <h1 class="today-title">${hasDue ? "今天该复习这几课了" : esc(curLesson.no + "　" + curLesson.title)}</h1>
        <p class="today-desc">${desc}</p>
        <div class="today-actions">${primaryAction}</div>

        <div class="today-beads">
          <div class="bead-row">${beadsHtml}</div>
          <div class="bead-legend">
            <span>○ 未学</span>
            <span style="color:var(--teal);">● 已排期</span>
            <span style="color:var(--red);">● 待复习</span>
            <span style="color:var(--sage);">● 已很稳</span>
          </div>
        </div>
      </section>
    `;
  }

  /* ---------------- View: 翻页课 (6-Step Progressive Deck) ---------------- */
  function renderLesson() {
    const subTabs = `
      <div class="sub-tabs">
        <button class="sub-tab ${state.lessonSub === "card" ? "active" : ""}" data-lsub="card">递进翻页</button>
        <button class="sub-tab ${state.lessonSub === "toc" ? "active" : ""}" data-lsub="toc">22课目录</button>
        <button class="sub-tab ${state.lessonSub === "era" ? "active" : ""}" data-lsub="era">分期年表</button>
        <button class="sub-tab ${state.lessonSub === "errata" ? "active" : ""}" data-lsub="errata">原书勘误(${DATA.pdfErrata.length})</button>
      </div>
    `;

    if (state.lessonSub === "errata") {
      return `
        ${subTabs}
        <section class="card-sheet narrow">
          <div class="kicker">
            <span class="tag">全书 143 页精校副产品</span>
            <span>避开教辅自身陷阱</span>
          </div>
          <h2 class="sub-headline">原 PDF 批注印误 / 时序差异清单</h2>
          <p style="margin:0 0 10px;font-size:13.8px;color:var(--ink-3);">逐页通读 133 页正文后核查出以下 ${DATA.pdfErrata.length} 处瑕疵，考试务必按教材标准口径作答：</p>
          ${DATA.pdfErrata.map(item => `
            <div class="errata-item">
              <div class="errata-where">${esc(item.where)}</div>
              <div class="errata-issue">${esc(item.issue)}</div>
              <div class="errata-fix"><strong>校正：</strong>${esc(item.fix)}</div>
            </div>
          `).join("")}
        </section>
      `;
    }

    if (state.lessonSub === "toc") {
      const unitsHtml = DATA.units.map(u => {
        const ls = DATA.lessons.filter(l => l.unitId === u.id);
        return `
          <div class="dir-unit">
            <h4 class="dir-unit-title">${esc(u.no)} · ${esc(u.fullTitle)}（${esc(u.span)}）</h4>
            <div class="dir-list">
              ${ls.map(l => {
                const idx = DATA.lessons.findIndex(x => x.id === l.id);
                const st = getLessonStatus(l.id);
                const cls = st === "due" ? "due" : st === "mastered" ? "ok" : "";
                return `
                  <button class="dir-item" data-jump-lesson="${idx}">
                    <span><strong>${esc(l.no)}</strong>　${esc(l.title)}</span>
                    <span class="dir-status ${cls}">${formatDueHint(state.progress.srs[l.id])}</span>
                  </button>
                `;
              }).join("")}
            </div>
          </div>
        `;
      }).join("");

      return `${subTabs}<section class="card-sheet">${unitsHtml}</section>`;
    }

    if (state.lessonSub === "era") {
      const u = DATA.units[state.eraIdx];
      const rows = DATA.appendixTimeline.filter(r => r.unit === u.id);
      return `
        ${subTabs}
        <section class="card-sheet narrow">
          <div class="kicker">
            <span class="tag-brass">附录大事年表 · 第 ${state.eraIdx + 1} / ${DATA.units.length} 期</span>
            <span>${esc(u.span)}</span>
          </div>
          <h2 class="sub-headline">${esc(u.no)} · ${esc(u.fullTitle)}</h2>
          <div style="margin-top:12px;">
            ${rows.map(r => `
              <div class="era-row">
                <div class="era-year">${esc(r.year)}</div>
                <div>
                  <div class="era-event">${esc(r.event)}</div>
                  <div class="era-note">${esc(r.note)}</div>
                </div>
              </div>
            `).join("")}
          </div>
          <div class="pager">
            <button class="btn" id="btn-era-prev" ${state.eraIdx === 0 ? "disabled" : ""}>← 上一时期</button>
            <span class="page-counter">${state.eraIdx + 1} / ${DATA.units.length}</span>
            <button class="btn" id="btn-era-next" ${state.eraIdx === DATA.units.length - 1 ? "disabled" : ""}>下一时期 →</button>
          </div>
        </section>
      `;
    }

    // Main 6-step micro-card reader
    const lesson = DATA.lessons[state.lessonIdx];
    const unit = DATA.units.find(u => u.id === lesson.unitId);
    const inReview = state.reviewQueue.length > 0;
    const totalSteps = 6;

    const dots = Array.from({ length: totalSteps }, (_, i) => {
      const cls = i === state.step ? "active" : i < state.step ? "done" : "";
      return `<button class="step-dot ${cls}" data-step="${i}" aria-label="第${i + 1}步"></button>`;
    }).join("");

    let cardInner = "";

    if (state.step === 0) {
      // Step 1: Pretesting (Richland et al. 2009)
      const pt = lesson.pretest;
      const answered = state.pretestPick !== null;
      const isRight = state.pretestPick === pt.answer;
      cardInner = `
        <div class="kicker">
          <span class="tag">第 1 步 · 先猜一下</span>
          <span>${esc(lesson.year)}</span>
        </div>
        <h2 class="headline">${esc(pt.q)}</h2>
        <div class="choice-list">
          ${pt.options.map((opt, idx) => {
            let c = "";
            if (answered) {
              if (idx === pt.answer) c = "correct";
              else if (idx === state.pretestPick) c = "wrong";
            }
            return `<button class="choice-btn ${c}" data-pretest-opt="${idx}" ${answered ? "disabled" : ""}>${esc(opt)}</button>`;
          }).join("")}
        </div>
        ${answered ? `
          <div class="feedback-note ${isRight ? "" : "is-wrong"}">
            <strong>${isRight ? "猜对了！" : "猜错也没关系，大脑反而记得更牢！"}</strong> ${esc(pt.hint)}
          </div>
        ` : `<p style="margin:18px 0 0;font-size:13px;color:var(--ink-3);">先猜一次，再翻页听答案（前测效应）。</p>`}
      `;
    } else if (state.step === 1) {
      // Step 2: Micro Narrative (Segmenting Principle)
      cardInner = `
        <div class="kicker">
          <span class="tag-teal">第 2 步 · 发生了什么</span>
          <span>${esc(lesson.no)} · ${esc(lesson.year)}</span>
        </div>
        <div class="anchor-line">← ${esc(lesson.prevLink)}</div>
        <h2 class="sub-headline">${esc(lesson.title)}</h2>
        <p class="body-copy">${esc(lesson.storyShort)}</p>
      `;
    } else if (state.step === 2) {
      // Step 3: Elaborative Interrogation (Pressley et al. 1988)
      const wp = lesson.whyPrompt;
      cardInner = `
        <div class="kicker">
          <span class="tag-brass">第 3 步 · 追问一句「为什么」</span>
          <span>因果连接</span>
        </div>
        <h2 class="headline">${esc(wp.q)}</h2>
        ${state.whyRevealed
          ? `<div class="reveal-answer">${esc(wp.reveal)}</div>`
          : `<button class="reveal-box" id="btn-reveal-why">先在心里想 3 秒，再点这里揭晓逻辑（或按空格）</button>`
        }
      `;
    } else if (state.step === 3) {
      // Step 4: 3 Core Anchors + Optional PDF keywords drawer
      cardInner = `
        <div class="kicker">
          <span class="tag-brass">第 4 步 · 只记这 3 句话</span>
          <span>考场得分锚点</span>
        </div>
        <ul class="core3-list">
          ${lesson.core3.map(line => `<li>${esc(line)}</li>`).join("")}
        </ul>
        <div class="kw-toggle">
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            <button class="btn btn-quiet" id="btn-toggle-notes">
              ${state.notesExpanded ? "收起原书彩框精校笔记 ▴" : `展开：原书彩框精校笔记（${lesson.pdfNotes ? lesson.pdfNotes.length : 0}条）▾`}
            </button>
            <button class="btn btn-quiet" id="btn-toggle-kw">
              ${state.kwExpanded ? "收起红字关键词 ▴" : `红字关键词（${lesson.keywords.length}）▾`}
            </button>
          </div>
          ${state.notesExpanded ? `
            <div class="notes-drawer">
              <div class="notes-meta">来源：${esc(lesson.pdfPages || "2024新版 PDF")}</div>
              <ul class="notes-list">
                ${(lesson.pdfNotes || []).map(n => `<li>${esc(n)}</li>`).join("")}
              </ul>
              ${lesson.pdfCorrection ? `<div class="notes-fix"><strong>⚠ 原书批注勘误：</strong>${esc(lesson.pdfCorrection)}</div>` : ""}
            </div>
          ` : ""}
          ${state.kwExpanded ? `<div class="kw-drawer">${lesson.keywords.map(k => `<span class="kw-pill">${esc(k)}</span>`).join("")}</div>` : ""}
        </div>
      `;
    } else if (state.step === 4) {
      // Step 5: Contrast / Pitfall Slip (Rohrer 2012 discriminative contrast)
      const pf = lesson.pitfallCard;
      cardInner = `
        <div class="kicker">
          <span class="tag">第 5 步 · 别踩这个坑</span>
          <span>高频易混对照</span>
        </div>
        <div class="pair-grid">
          <div class="pair-box is-bad">
            <div class="pair-label">${esc(pf.leftLabel)}</div>
            <div class="pair-text">${esc(pf.leftText)}</div>
          </div>
          <div class="pair-box is-good">
            <div class="pair-label">${esc(pf.rightLabel)}</div>
            <div class="pair-text">${esc(pf.rightText)}</div>
          </div>
        </div>
        <div class="tip-strip">${esc(pf.tip)}</div>
      `;
    } else {
      // Step 6: Active Recall + Spaced Repetition Rating (Roediger & Karpicke 2006 + Cepeda et al. 2006)
      const rc = lesson.recallCard;
      const curRec = state.progress.srs[lesson.id];
      const next1 = computeNextInterval(curRec, 1).label;
      const next2 = computeNextInterval(curRec, 2).label;
      const next3 = computeNextInterval(curRec, 3).label;
      const next4 = computeNextInterval(curRec, 4).label;

      cardInner = `
        <div class="kicker">
          <span class="tag-sage">第 6 步 · 闭卷回想 & 排期</span>
          <span>${inReview ? `复习队列剩余 ${state.reviewQueue.length} 课` : "提取练习"}</span>
        </div>
        <h2 class="sub-headline">${esc(rc.prompt)}</h2>
        ${state.recallRevealed ? `
          <div class="reveal-answer">${esc(rc.answer)}</div>
          <div class="srs-wrap">
            <div class="srs-label">刚才回想得怎么样？选一个，我会自动安排下次复习时间：</div>
            <div class="srs-grid">
              <button class="srs-btn" data-srs-q="1"><strong>忘了</strong><span>${next1}</span></button>
              <button class="srs-btn" data-srs-q="2"><strong>模糊</strong><span>${next2}</span></button>
              <button class="srs-btn" data-srs-q="3"><strong>记住了</strong><span>${next3}</span></button>
              <button class="srs-btn" data-srs-q="4"><strong>很稳</strong><span>${next4}</span></button>
            </div>
          </div>
        ` : `<button class="reveal-box" id="btn-reveal-recall">先试着自己说出来，再点击翻看答案（或按空格）</button>`}
      `;
    }

    const canNext = state.step < totalSteps - 1;
    const isLastLesson = state.lessonIdx >= DATA.lessons.length - 1;

    return `
      ${subTabs}
      <div class="lesson-top-bar">
        <span>${unit ? esc(unit.no) : ""} · <strong>${esc(lesson.no)} ${esc(lesson.title)}</strong></span>
        <div class="step-dots">${dots}</div>
      </div>
      <section class="card-sheet narrow">
        ${cardInner}
      </section>
      <div class="pager">
        <button class="btn" id="btn-step-prev" ${state.step === 0 ? "disabled" : ""}>← 上一页</button>
        <span class="page-counter">${state.step + 1} / ${totalSteps}</span>
        ${canNext
          ? `<button class="btn btn-primary" id="btn-step-next">下一页 →</button>`
          : `<button class="btn btn-teal" id="btn-next-lesson" ${isLastLesson && !inReview ? "disabled" : ""}>${inReview ? "跳过，下一待复习 →" : "进入下一课 →"}</button>`
        }
      </div>
    `;
  }

  /* ---------------- View: 辨析 (Interleaved Practice) ---------------- */
  function renderPractice() {
    const subTabs = `
      <div class="sub-tabs">
        <button class="sub-tab ${state.practiceSub === "mcq" ? "active" : ""}" data-psub="mcq">交错快测</button>
        <button class="sub-tab ${state.practiceSub === "pair" ? "active" : ""}" data-psub="pair">两两辨析卡</button>
        <button class="sub-tab ${state.practiceSub === "order" ? "active" : ""}" data-psub="order">时间排序</button>
      </div>
    `;

    if (state.practiceSub === "mcq") {
      if (state.mcqDeck.length === 0) buildInterleavedMcqDeck();
      const q = state.mcqDeck[state.mcqPos];
      const u = DATA.units.find(x => x.id === q.unit);
      const answered = state.mcqPick !== null;
      const isRight = state.mcqPick === q.answer;
      const wasWrong = state.progress.wrongMcqs.includes(q.id);

      return `
        ${subTabs}
        <section class="card-sheet narrow">
          <div class="kicker">
            <span class="tag-teal">跨单元交错混练 ${wasWrong ? "· 错题重测" : ""}</span>
            <span>${u ? esc(u.no) : ""} · ${esc(q.lesson)}</span>
          </div>
          <h2 class="sub-headline">${esc(q.q)}</h2>
          <div class="choice-list">
            ${q.options.map((opt, idx) => {
              let c = "";
              if (answered) {
                if (idx === q.answer) c = "correct";
                else if (idx === state.mcqPick) c = "wrong";
              }
              return `<button class="choice-btn ${c}" data-mcq-opt="${idx}" ${answered ? "disabled" : ""}>${esc(opt)}</button>`;
            }).join("")}
          </div>
          ${answered ? `
            <div class="feedback-note ${isRight ? "" : "is-wrong"}">
              <strong>${isRight ? "答对了！" : "记反啦，看这里："}</strong>${esc(q.explain)}
            </div>
          ` : ""}
        </section>
        <div class="pager">
          <button class="btn" id="btn-mcq-reshuffle">重新打乱</button>
          <span class="page-counter">${state.mcqPos + 1} / ${state.mcqDeck.length}</span>
          <button class="btn btn-primary" id="btn-mcq-next">下一题 →</button>
        </div>
      `;
    }

    if (state.practiceSub === "pair") {
      const p = DATA.contrastPairs[state.pairIdx];
      return `
        ${subTabs}
        <section class="card-sheet narrow">
          <div class="kicker">
            <span class="tag">${esc(p.tag)} · 辨析卡</span>
            <span>${state.pairIdx + 1} / ${DATA.contrastPairs.length}</span>
          </div>
          <h2 class="headline">${esc(p.q)}</h2>
          ${state.pairRevealed ? `
            <div class="pair-grid" style="animation:pageTurn .2s ease;">
              <div class="pair-box is-neutral">
                <div class="pair-label">${esc(p.left.title)}</div>
                <div class="pair-text">${esc(p.left.body)}</div>
              </div>
              <div class="pair-box is-bad">
                <div class="pair-label">${esc(p.right.title)}</div>
                <div class="pair-text">${esc(p.right.body)}</div>
              </div>
            </div>
            <div class="tip-strip">${esc(p.tip)}</div>
          ` : `<button class="reveal-box" id="btn-reveal-pair">先试着自己区分一下，再点这里揭晓对照（或按空格）</button>`}
        </section>
        <div class="pager">
          <button class="btn" id="btn-pair-prev" ${state.pairIdx === 0 ? "disabled" : ""}>← 上一对</button>
          <span class="page-counter">${state.pairIdx + 1} / ${DATA.contrastPairs.length}</span>
          <button class="btn btn-primary" id="btn-pair-next" ${state.pairIdx === DATA.contrastPairs.length - 1 ? "disabled" : ""}>下一对 →</button>
        </div>
      `;
    }

    // Ordering mini-game (1 set per screen)
    if (state.orderPool.length === 0 && state.orderPicked.length === 0) initOrder(state.orderIdx);
    const set = DATA.orderingSets[state.orderIdx];
    const allPicked = state.orderPicked.length === set.items.length;

    return `
      ${subTabs}
      <section class="card-sheet narrow">
        <div class="kicker">
          <span class="tag-brass">时间顺序微关</span>
          <span>${state.orderIdx + 1} / ${DATA.orderingSets.length}</span>
        </div>
        <h2 class="sub-headline">${esc(set.title)}</h2>
        <p style="margin:0;font-size:13.5px;color:var(--ink-3);">按从早到晚依次点击下面事件：</p>
        <div class="ord-stack">
          ${state.orderPicked.map((it, i) => {
            const cls = state.orderChecked ? (set.items[i].id === it.id ? "ok" : "bad") : "picked";
            return `<button class="ord-btn ${cls}" data-ord-unpick="${it.id}">
              <span><strong>${i + 1}.</strong> ${esc(it.text)}</span>
              <span style="font-size:12.5px;opacity:.75;">${state.orderChecked ? esc(it.year) : "撤回"}</span>
            </button>`;
          }).join("")}
          ${state.orderPool.map(it => `
            <button class="ord-btn" data-ord-pick="${it.id}">
              <span>${esc(it.text)}</span>
              <span style="opacity:.45;">＋</span>
            </button>
          `).join("")}
        </div>
        <div style="margin-top:18px;display:flex;gap:10px;flex-wrap:wrap;">
          <button class="btn btn-primary" id="btn-ord-check" ${!allPicked || state.orderChecked ? "disabled" : ""}>核对顺序</button>
          <button class="btn" id="btn-ord-reset">打乱重来</button>
        </div>
        ${state.orderChecked ? `<div class="feedback-note">${esc(set.explain)}</div>` : ""}
      </section>
      <div class="pager">
        <button class="btn" id="btn-ord-prev" ${state.orderIdx === 0 ? "disabled" : ""}>← 上一关</button>
        <span class="page-counter">${state.orderIdx + 1} / ${DATA.orderingSets.length}</span>
        <button class="btn btn-teal" id="btn-ord-next" ${state.orderIdx === DATA.orderingSets.length - 1 ? "disabled" : ""}>下一关 →</button>
      </div>
    `;
  }

  /* ---------------- View: 方法 (Peer-Reviewed Science Basis) ---------------- */
  function renderScience() {
    return `
      <section class="card-sheet narrow">
        <div class="kicker">
          <span class="tag-teal">科学依据 · 同行评审论文</span>
          <span>非玄学 / 非野鸡方法</span>
        </div>
        <h2 class="headline">这个程序为什么这样设计？</h2>
        <p style="margin:0 0 12px;font-size:14.5px;color:var(--ink-2);">
          每一项交互都对应认知心理学中反复验证过的学习规律：
        </p>
        ${DATA.sciencePapers.map(p => `
          <div class="paper-item">
            <div class="paper-head">
              <span class="paper-name">${esc(p.name)}</span>
              <span class="paper-tag">${esc(p.tag)}</span>
            </div>
            <p class="paper-body">${esc(p.effect)}<br/><strong>本程序做法：</strong>${esc(p.howUsed)}</p>
            <div class="paper-cite">${esc(p.citation)}</div>
          </div>
        `).join("")}
        <div class="myth-note">
          <strong>为什么老师光让「画笔记」效果差？</strong><br/>
          Dunlosky 等人 (2013, <em>Psychological Science in the Public Interest</em>) 系统评估了 10 种常见学习方法后发现：<strong>划线高亮（Highlighting）</strong>与<strong>反复重读（Rereading）</strong>均被评为<strong>低实用度（Low Utility）</strong>，因为它们容易制造「看过了就会了」的错觉；真正拿高评级的是<strong>提取练习</strong>与<strong>间隔重复</strong>。
        </div>
      </section>
    `;
  }

  /* ---------------- Render & Navigation Actions ---------------- */
  function render() {
    const stage = $("#stage");
    if (state.view === "today") stage.innerHTML = renderToday();
    else if (state.view === "lesson") stage.innerHTML = renderLesson();
    else if (state.view === "practice") stage.innerHTML = renderPractice();
    else if (state.view === "science") stage.innerHTML = renderScience();
  }

  function advanceStep() {
    if (state.view === "lesson" && state.lessonSub === "card") {
      if (state.step < 5) {
        state.step += 1;
        render();
      }
    } else if (state.view === "practice" && state.practiceSub === "pair") {
      if (state.pairIdx < DATA.contrastPairs.length - 1) {
        state.pairIdx += 1;
        state.pairRevealed = false;
        render();
      }
    } else if (state.view === "practice" && state.practiceSub === "mcq") {
      state.mcqPos = (state.mcqPos + 1) % state.mcqDeck.length;
      state.mcqPick = null;
      render();
    }
  }

  function prevStep() {
    if (state.view === "lesson" && state.lessonSub === "card") {
      if (state.step > 0) {
        state.step -= 1;
        render();
      }
    } else if (state.view === "practice" && state.practiceSub === "pair") {
      if (state.pairIdx > 0) {
        state.pairIdx -= 1;
        state.pairRevealed = false;
        render();
      }
    }
  }

  function triggerReveal() {
    if (state.view === "lesson" && state.lessonSub === "card") {
      if (state.step === 2 && !state.whyRevealed) { state.whyRevealed = true; render(); return true; }
      if (state.step === 5 && !state.recallRevealed) { state.recallRevealed = true; render(); return true; }
    } else if (state.view === "practice" && state.practiceSub === "pair" && !state.pairRevealed) {
      state.pairRevealed = true; render(); return true;
    }
    return false;
  }

  /* ---------------- Event Delegation ---------------- */
  document.addEventListener("click", (e) => {
    const t = e.target;

    if (t.closest("#btn-home")) { setView("today"); return; }
    const navBtn = t.closest(".nav-btn");
    if (navBtn) { setView(navBtn.dataset.view); return; }

    if (t.closest("#btn-reset")) {
      if (confirm("确定清空所有学习进度、复习排期和错题记录吗？")) {
        state.progress = defaultProgress();
        state.reviewQueue = [];
        state.lessonIdx = 0;
        state.step = 0;
        resetCardFlags();
        saveProgress();
        buildInterleavedMcqDeck();
        render();
        toast("已重置进度。");
      }
      return;
    }

    // Today screen actions
    if (t.closest("#btn-start-review")) {
      state.reviewQueue = getDueLessonIds();
      if (state.reviewQueue.length > 0) {
        const firstIdx = DATA.lessons.findIndex(l => l.id === state.reviewQueue[0]);
        openLesson(firstIdx, 5); // jump directly to recall check!
      }
      return;
    }
    if (t.closest("#btn-continue-lesson")) {
      state.reviewQueue = [];
      openLesson(state.lessonIdx, 0);
      return;
    }
    if (t.closest("#btn-open-toc")) {
      state.view = "lesson";
      state.lessonSub = "toc";
      syncNav();
      render();
      return;
    }

    const jumpLesson = t.closest("[data-jump-lesson]");
    if (jumpLesson) {
      state.reviewQueue = [];
      openLesson(Number(jumpLesson.dataset.jumpLesson), 0);
      return;
    }

    // Lesson sub-tabs
    const lsub = t.closest("[data-lsub]");
    if (lsub) {
      state.lessonSub = lsub.dataset.lsub;
      render();
      return;
    }

    // Era timeline pager
    if (t.closest("#btn-era-prev")) { state.eraIdx = Math.max(0, state.eraIdx - 1); render(); return; }
    if (t.closest("#btn-era-next")) { state.eraIdx = Math.min(DATA.units.length - 1, state.eraIdx + 1); render(); return; }

    // Step dots & pager
    const dot = t.closest("[data-step]");
    if (dot) { state.step = Number(dot.dataset.step); render(); return; }
    if (t.closest("#btn-step-prev")) { prevStep(); return; }
    if (t.closest("#btn-step-next")) { advanceStep(); return; }

    // Pretest choice
    const ptBtn = t.closest("[data-pretest-opt]");
    if (ptBtn && state.pretestPick === null) {
      state.pretestPick = Number(ptBtn.dataset.pretestOpt);
      render();
      return;
    }

    // Reveals
    if (t.closest("#btn-reveal-why")) { state.whyRevealed = true; render(); return; }
    if (t.closest("#btn-toggle-notes")) { state.notesExpanded = !state.notesExpanded; render(); return; }
    if (t.closest("#btn-toggle-kw")) { state.kwExpanded = !state.kwExpanded; render(); return; }
    if (t.closest("#btn-reveal-recall")) { state.recallRevealed = true; render(); return; }

    // SRS rating
    const srsBtn = t.closest("[data-srs-q]");
    if (srsBtn) {
      const q = Number(srsBtn.dataset.srsQ);
      const lesson = DATA.lessons[state.lessonIdx];
      const next = computeNextInterval(state.progress.srs[lesson.id], q);
      state.progress.srs[lesson.id] = {
        dueAt: next.dueAt,
        intervalDays: next.intervalDays,
        reps: next.reps,
        lastQuality: q
      };
      if (!state.progress.seenLessons.includes(lesson.id)) state.progress.seenLessons.push(lesson.id);

      // Remove from active review queue if present
      state.reviewQueue = state.reviewQueue.filter(id => id !== lesson.id);
      saveProgress();
      toast(`已排期：${lesson.no} 将在 ${next.label} 复习`);

      if (state.reviewQueue.length > 0) {
        const nextIdx = DATA.lessons.findIndex(l => l.id === state.reviewQueue[0]);
        openLesson(nextIdx, 5);
      } else if (state.lessonIdx < DATA.lessons.length - 1) {
        openLesson(state.lessonIdx + 1, 0);
      } else {
        setView("today");
      }
      return;
    }

    if (t.closest("#btn-next-lesson")) {
      if (state.reviewQueue.length > 0) {
        const curId = DATA.lessons[state.lessonIdx].id;
        state.reviewQueue = state.reviewQueue.filter(id => id !== curId);
        if (state.reviewQueue.length > 0) {
          openLesson(DATA.lessons.findIndex(l => l.id === state.reviewQueue[0]), 5);
        } else {
          setView("today");
        }
      } else if (state.lessonIdx < DATA.lessons.length - 1) {
        openLesson(state.lessonIdx + 1, 0);
      }
      return;
    }

    // Practice sub-tabs
    const psub = t.closest("[data-psub]");
    if (psub) {
      state.practiceSub = psub.dataset.psub;
      if (state.practiceSub === "order" && state.orderPool.length === 0 && state.orderPicked.length === 0) initOrder(0);
      render();
      return;
    }

    // Interleaved MCQ
    const mcqOpt = t.closest("[data-mcq-opt]");
    if (mcqOpt && state.mcqPick === null) {
      const q = state.mcqDeck[state.mcqPos];
      const pick = Number(mcqOpt.dataset.mcqOpt);
      state.mcqPick = pick;
      if (pick === q.answer) {
        state.progress.wrongMcqs = state.progress.wrongMcqs.filter(id => id !== q.id);
      } else if (!state.progress.wrongMcqs.includes(q.id)) {
        state.progress.wrongMcqs.push(q.id);
      }
      saveProgress();
      render();
      return;
    }
    if (t.closest("#btn-mcq-next")) { advanceStep(); return; }
    if (t.closest("#btn-mcq-reshuffle")) { buildInterleavedMcqDeck(); render(); toast("已跨单元重新洗牌！"); return; }

    // Contrast pairs
    if (t.closest("#btn-reveal-pair")) { state.pairRevealed = true; render(); return; }
    if (t.closest("#btn-pair-prev")) { prevStep(); return; }
    if (t.closest("#btn-pair-next")) { advanceStep(); return; }

    // Ordering micro-game
    const op = t.closest("[data-ord-pick]");
    if (op && !state.orderChecked) {
      const idx = state.orderPool.findIndex(x => x.id === op.dataset.ordPick);
      if (idx !== -1) {
        const [item] = state.orderPool.splice(idx, 1);
        state.orderPicked.push(item);
        render();
      }
      return;
    }
    const ou = t.closest("[data-ord-unpick]");
    if (ou && !state.orderChecked) {
      const idx = state.orderPicked.findIndex(x => x.id === ou.dataset.ordUnpick);
      if (idx !== -1) {
        const [item] = state.orderPicked.splice(idx, 1);
        state.orderPool.push(item);
        render();
      }
      return;
    }
    if (t.closest("#btn-ord-check")) {
      state.orderChecked = true;
      const set = DATA.orderingSets[state.orderIdx];
      const ok = set.items.every((it, i) => state.orderPicked[i] && state.orderPicked[i].id === it.id);
      toast(ok ? "顺序全对！" : "有几处反了，看年份再记一次。");
      render();
      return;
    }
    if (t.closest("#btn-ord-reset")) { initOrder(state.orderIdx); render(); return; }
    if (t.closest("#btn-ord-prev")) { initOrder(Math.max(0, state.orderIdx - 1)); render(); return; }
    if (t.closest("#btn-ord-next")) { initOrder(Math.min(DATA.orderingSets.length - 1, state.orderIdx + 1)); render(); return; }
  });

  // Keyboard Navigation (← / → / Space)
  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      advanceStep();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      prevStep();
    } else if (e.key === " ") {
      if (triggerReveal()) e.preventDefault();
    }
  });

  // Boot
  render();
})();
