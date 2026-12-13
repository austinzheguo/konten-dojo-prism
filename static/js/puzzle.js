let pzStage = "all";
let pzNumChoices = 4;
let pzData = null;
let pzBestPick = null;      // letter ("A"~"D") in choice mode, or action_idx (number) in free mode
let pzWorstPick = null;
let pzRevealed = false;
let pzShowHiddenHands = false;
let pzLoading = false;
let pzLoadGeneration = 0;
// Resolving a saved entry can take a second request before its puzzle job
// exists. Reserve the selection now, without blocking another library click.
let pzSavedOpen = null;
function beginSavedPuzzleOpen() {
  pzSavedOpen = { generation:pzLoadGeneration };
  return pzSavedOpen;
}
function savedPuzzleOpenCurrent(token) {
  return !!token && token === pzSavedOpen && token.generation === pzLoadGeneration;
}
function invalidateSavedPuzzleOpen() {
  pzSavedOpen = null;
}

const PZ_HISTORY_MAX = 20;
let pzHistory = [];
let pzHistIdx = -1;
// Older model and v1 practice records remain in their original storage keys.
const PZ_STATS_KEY = "konten_dojo_prism_v760_pz_stats_v2";
const PZ_WIN_STATS_KEY = PZ_STATS_KEY + "_win";
const PRACTICE_WINDOW_SIZE = 50;

function loadPuzzleHistory(key = PZ_STATS_KEY) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (saved?.score_version !== PRISM_SCORE_VERSION || !Array.isArray(saved.history)) return [];
    return saved.history.filter(r => Number.isFinite(r?.qLoss) && r.qLoss >= 0
      && (r.modeN === 0 || r.modeN >= 4)).slice(-PRACTICE_WINDOW_SIZE);
  } catch (e) {
    console.warn("loadPuzzleHistory failed:", e);
    return [];
  }
}

let puzzlePractice = loadPuzzleHistory();
let winPractice = loadPuzzleHistory(PZ_WIN_STATS_KEY);

function resetPuzzleStats() {
  if (!puzzlePractice.length && !winPractice.length) {
    showToast("当前暂无计分记录");
    return;
  }
  if (!confirm("确定重置当前算法的何切练习与和牌取舍统计吗？旧版记录会保留。")) return;
  puzzlePractice = [];
  winPractice = [];
  try {
    localStorage.removeItem(PZ_STATS_KEY);
    localStorage.removeItem(PZ_WIN_STATS_KEY);
  } catch (e) {}
  renderPuzzleStats();
  showToast("已重置何切练习统计");
}

function summarizePractice(history) {
  let loss = 0, hits = 0, good = 0, bad = 0;
  for (const { qLoss } of history) {
    loss += qLoss / 200;
    if (qLoss === 0) hits++;
    if (qLoss < Q_BEST_MAX) good++;
    if (qLoss >= Q_BAD_MIN) bad++;
  }
  const count = history.length;
  const meanLoss = count ? loss / count : null;
  return {
    count, score: practiceScore(meanLoss), meanLoss,
    hitCount: hits, goodCount: good, badCount: bad,
  };
}

function isFreePuzzle() {
  return !!(pzData && pzData.mode === "free");
}

function isBestWorstPuzzle() {
  return false;
}

function resetPuzzlePicks() {
  pzBestPick = null;
  pzWorstPick = null;
  pzRevealed = false;
  pzShowHiddenHands = false;
}

function togglePuzzleHiddenHands() {
  if (pzLoading || !pzData || !pzData.hidden_hands) return;
  pzShowHiddenHands = !pzShowHiddenHands;
  if (pzShowHiddenHands && !pzRevealed && !pzData.assisted) {
    pzData.assisted = true;
    if(pzData._study) ReviewDesk.answer(pzData);
    showToast(pzData._study?"本题记为辅助，明天再练":"答题前查看了暗牌，本题不计入何切练习分");
  }
  renderPuzzle();
}

function setPuzzleStage(st) {
  if (pzLoading || (msJob && exitMajsoulQueue(true)===false)) {
    document.getElementById("pzScenarioSel").value = pzStage;
    return;
  }
  pzStage = st;
  const sel = document.getElementById("pzScenarioSel");
  if (sel && sel.value !== st) sel.value = st;
  loadPuzzle(true);
}

function setPuzzleChoices(n) {
  if (pzLoading || msJob?.study) {
    document.getElementById("pzChoiceSel").value = String(pzNumChoices);
    return;
  }
  pzNumChoices = n;
  const sel = document.getElementById("pzChoiceSel");
  if (sel && parseInt(sel.value, 10) !== n) sel.value = String(n);
  renderPuzzleStats();
  if (msJob) {
    loadMajsoulMistakeItem(msJobIdx);
    return;
  }
  loadPuzzle(true);
}

let pzPollTimer = null;

let pzDeepJobId = null;
let pzDeepTargetN = 0;
let pzDeepPollTimer = null;
let pzDeepRequest = 0;

function getDeepRolloutTarget() {
  return (pzData && pzData.deep_rollouts) || window.SERVER_DEEP_ROLLOUTS || 500;
}

function stopPuzzlePoll() {
  if (pzPollTimer !== null) {
    clearTimeout(pzPollTimer);
    pzPollTimer = null;
  }
}

function stopDeepRolloutPoll(cancelServer = false) {
  if (typeof MatchStudy !== "undefined") MatchStudy.cancel();
  pzDeepRequest++;
  if (pzDeepPollTimer !== null) {
    clearTimeout(pzDeepPollTimer);
    pzDeepPollTimer = null;
  }
  const jobId = pzDeepJobId;
  pzDeepJobId = null;
  pzDeepTargetN = 0;
  if (pzData && (pzData.deep_status === "computing" || pzData.deep_status === "partial")) {
    pzData.deep_status = null;
    pzData.deep_progress = null;
    pzData.analysis_status = "cancelled";
  }
  if (cancelServer && jobId) {
    cancelDeepJob(jobId);
  }
}

function cancelDeepJob(jobId) {
  fetch("/api/puzzle_cancel_analysis?analysis_id=" + encodeURIComponent(jobId), { method: "POST" }).catch(() => {});
}

function pollDeepAnalysis(analysisId, targetPz, attempt = 0) {
  if (pzDeepPollTimer !== null) {
    clearTimeout(pzDeepPollTimer);
    pzDeepPollTimer = null;
  }
  if (!analysisId || pzDeepJobId !== analysisId || pzData !== targetPz) return;
  if (attempt > 1200) {
    stopDeepRolloutPoll(true);
    targetPz.analysis_status = "timeout";
    if (pzRevealed) renderPuzzle();
    return;
  }
  pzDeepPollTimer = setTimeout(async () => {
    pzDeepPollTimer = null;
    if (pzDeepJobId !== analysisId || pzData !== targetPz) return;
    try {
      const res = await fetch(`/api/puzzle_analysis/${encodeURIComponent(analysisId)}`);
      if (!res.ok) throw new Error("精算状态暂时不可用");
      const d = await res.json();
      if (pzDeepJobId !== analysisId || pzData !== targetPz) return;
      if (d.status === "ready" && d.data) {
        targetPz.analysis = d.data;
        targetPz.analysis_status = "ready";
        targetPz.analysis_progress = null;
        targetPz.n_rollouts = pzDeepTargetN || targetPz.n_rollouts;
        targetPz.deep_status = "ready";
        targetPz.deep_progress = null;
        pzDeepJobId = null;
        if (pzRevealed) renderPuzzle();
        return;
      }
      if (d.status === "partial" && d.data) {
        targetPz.analysis = d.data;
        targetPz.deep_status = "partial";
        targetPz.deep_progress = d.progress || null;
        if (pzRevealed) renderPuzzle();
      } else if (d.status === "computing" && d.progress) {
        targetPz.deep_progress = d.progress;
        if (pzRevealed) renderPuzzle();
      }
      if (["error", "not_found", "cancelled"].includes(d.status)) {
        targetPz.deep_status = null;
        targetPz.analysis_status = d.status;
        targetPz.deep_progress = null;
        pzDeepJobId = null;
        if (pzRevealed) renderPuzzle();
        return;
      }
    } catch (e) {
      console.error(e);
    }
    if (pzDeepJobId === analysisId) pollDeepAnalysis(analysisId, targetPz, attempt + 1);
  }, 450);
}

function displayCandidates() {
  const list = [...(pzData.ranked || [])];
  const chosen = isFreePuzzle() && getPickedOptionObj();
  if (chosen && !list.some(o => o.action_idx === chosen.action_idx)) list.push(chosen);
  return list.sort((a, b) => b.q - a.q);
}

// A saved sample without perspective metadata must never be presented as a new public sample.
function currentPerspective(pz) {
  const rows = Object.values(pz.analysis || {});
  if (rows.length) {
    const mode = rows[0].perspective;
    return ["original", "public"].includes(mode) && rows.every(row => row.perspective === mode) ? mode : "archive";
  }
  return pz.perspective || "public";
}

async function triggerDeepRollout(perspective = null) {
  if (typeof MatchStudy !== "undefined" && MatchStudy.running(pzData)) {
    showToast("终局推演进行中，可在「终局推演」中停止。");
    return;
  }
  if (pzLoading || !pzData || !pzRevealed) return;
  if (pzDeepJobId !== null || pzData.deep_status === "computing") {
    stopDeepRolloutPoll(true);
    renderPuzzle();
    return;
  }
  const canDeep = !!(pzData.puzzle_id || (pzData.replay && pzData.replay.seed !== undefined));
  if (!canDeep) {
    if (typeof showToast === "function") showToast("当前题目缺少读档信息，无法运行深度精算");
    return;
  }
  stopPuzzlePoll();
  const targetPz = pzData;
  const request = ++pzDeepRequest;
  const picked = isFreePuzzle() ? getPickedOptionObj() : null;
  const ranked = displayCandidates();
  const comparison = typeof decisionReview !== "undefined" &&
    decisionReview.selected(targetPz,getPickedOptionObj())?.other;
  if (comparison && !ranked.some(o=>o.action_idx===comparison.action_idx)) ranked.push(comparison);
  const current = currentPerspective(targetPz);
  const desired = (perspective || current) === "original" ? "original" : "public";
  const switching = desired !== current;
  if (switching) {
    targetPz._analyses ??= {};
    if (targetPz.analysis) targetPz._analyses[current] = targetPz.analysis;
    targetPz.analysis = targetPz._analyses[desired] || null;
    targetPz.perspective = desired;
    if (targetPz.analysis) {
      targetPz.analysis_status = "ready";
      targetPz.deep_status = null;
      renderPuzzle();
      return;
    }
  }
  const targetN = getDeepRolloutTarget();
  if (typeof invalidatePrewarm === "function") invalidatePrewarm();
  targetPz.deep_status = "computing";
  targetPz.analysis_status = "pending";
  targetPz.deep_progress = [0, targetN];
  renderPuzzle();
  try {
    const res = await fetch("/api/puzzle_deep_analysis", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        puzzle_id: targetPz.puzzle_id || null,
        replay: targetPz.replay || null,
        ranked,
        picked_option_key: picked?.option_key ?? picked?.action_idx ?? null,
        perspective: desired,
        n_rollouts: targetN,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "启动深度精算失败");
    }
    const d = await res.json();
    if (pzData !== targetPz || request !== pzDeepRequest) {
      if (d.analysis_id) cancelDeepJob(d.analysis_id);
      return;
    }
    pzDeepJobId = d.analysis_id;
    pzDeepTargetN = d.n_rollouts || targetN;
    targetPz.deep_progress = [0, pzDeepTargetN];
    renderPuzzle();
    pollDeepAnalysis(pzDeepJobId, targetPz);
  } catch (e) {
    if (pzData !== targetPz || request !== pzDeepRequest) return;
    console.error(e);
    targetPz.analysis_status = "error";
    targetPz.deep_status = null;
    targetPz.deep_progress = null;
    pzDeepJobId = null;
    if (typeof showToast === "function") showToast(e.message || "深度精算启动失败");
    if (pzData === targetPz) renderPuzzle();
  }
}

function pollPuzzleAnalysis(puzzleId, attempt = 0) {
  stopPuzzlePoll();
  const active = () => pzData?.puzzle_id === puzzleId && ["computing","partial"].includes(pzData.analysis_status);
  if (!puzzleId || !active()) return;
  if (attempt > 600) {
    pzData.analysis_status = "timeout";
    if (pzRevealed) renderPuzzle();
    return;
  }
  pzPollTimer = setTimeout(async () => {
    pzPollTimer = null;
    if (!active()) return;
    try {
      const res = await fetch(`/api/puzzle_analysis/${encodeURIComponent(puzzleId)}`);
      if (!res.ok) throw new Error("推演状态暂时不可用");
      const d = await res.json();
      if (!active()) return;
      if (d.status === "ready" && d.data) {
        pzData.analysis = d.data;
        pzData.analysis_status = "ready";
        pzData.analysis_progress = null;
        if (pzRevealed) renderPuzzle();
        return;
      }
      if (d.status === "partial" && d.data) {
        pzData.analysis = d.data;
        pzData.analysis_status = "partial";
        pzData.analysis_progress = d.progress || null;
        if (pzRevealed) renderPuzzle();
      }
      if (["error", "not_found", "cancelled"].includes(d.status)) {
        pzData.analysis_status = d.status;
        if (pzRevealed) renderPuzzle();
        return;
      }
    } catch (e) {
      console.error(e);
    }
    if (active()) pollPuzzleAnalysis(puzzleId, attempt + 1);
  }, 450);
}

function syncCurrentPuzzleHistory() {
  const entry = pzHistory[pzHistIdx];
  // The selectors or queue may already point at an incoming question.
  if (pzData && entry?.data === pzData) {
    Object.assign(entry, {
      bestPick: pzBestPick,
      worstPick: pzWorstPick,
      revealed: pzRevealed,
    });
  }
}

function pushPuzzleToHistory(job = null, itemIndex = 0) {
  if (!pzData) return;
  if (!job?.study && pzHistIdx < pzHistory.length - 1) {
    pzHistory = pzHistory.slice(0, pzHistIdx + 1);
  }
  const entry = {
    data: pzData,
    job, itemIndex,
    stage: pzStage,
    choices: pzNumChoices,
    bestPick: pzBestPick,
    worstPick: pzWorstPick,
    revealed: pzRevealed,
  };
  // A skipped question can load later. Inserting it must not discard
  // answers or pending tickets for the rest of this fixed review deck.
  const before = job?.study ? pzHistory.findIndex(e=>e.itemIndex>itemIndex) : -1;
  if(before>=0){
    pzHistory.splice(before,0,entry);
    pzHistIdx=before;
    return;
  }
  pzHistory.push(entry);
  if (pzHistory.length > PZ_HISTORY_MAX) {
    pzHistory.shift();
  }
  pzHistIdx = pzHistory.length - 1;
}

function syncPuzzleNavigation() {
  const next = document.getElementById("genPuzzleBtn");
  if (next && !pzLoading) {
    next.disabled = false;
    next.textContent = msJob?.study && msJobIdx+1===msJob.items.length ? "本轮小结" : msJob && msJobIdx + 1 < msJob.items.length ? "下一错题 →" : "下一题 →";
  }
  const prev = document.getElementById("prevPzBtn");
  if (prev) prev.disabled = pzLoading || pzHistIdx <= 0;
}

function restorePuzzleContext(entry) {
  if (!entry) return;
  msJob = entry.job;
  msJobIdx = entry.itemIndex;
  if(msJob?.study)msJob.loadError=null;
  pzStage = entry.stage;
  pzNumChoices = entry.choices;
  document.getElementById("pzScenarioSel").value = pzStage;
  document.getElementById("pzChoiceSel").value = String(pzNumChoices);
  syncPuzzleNavigation();
}

function restorePuzzleFromHistory(idx) {
  if (idx < 0 || idx >= pzHistory.length) return;
  invalidateSavedPuzzleOpen();
  stopPuzzlePoll();
  stopDeepRolloutPoll(true);
  pzHistIdx = idx;
  const entry = pzHistory[idx];
  restorePuzzleContext(entry);
  pzData = entry.data;
  pzBestPick = entry.bestPick;
  pzWorstPick = entry.worstPick;
  pzRevealed = entry.revealed;
  pzShowHiddenHands = false;
  renderPuzzle();
  if (pzData && pzData.puzzle_id && ["computing", "partial"].includes(pzData.analysis_status)) {
    pollPuzzleAnalysis(pzData.puzzle_id);
  }
}

function prevPuzzle() {
  if (pzLoading || pzHistIdx <= 0) return;
  syncCurrentPuzzleHistory();
  restorePuzzleFromHistory(pzHistIdx - 1);
}

function clearPuzzleAnswers() {
  if (typeof decisionReview !== "undefined") decisionReview.render(null);
  if (typeof RankPanel !== "undefined") RankPanel.puzzle(null,null);
  const verdict = document.getElementById("pzVerdictPill");
  if (verdict) { verdict.className = "verdict-pill"; verdict.textContent = ""; }
  const samples = document.getElementById("pzIntentHint");
  if (samples) samples.textContent = "";
  const deepBtn = document.getElementById("pzDeepBtn");
  if (deepBtn) deepBtn.style.display = "none";
  const answer = document.getElementById("pzAnswerPanel");
  if (answer) answer.innerHTML = "";
  const wrap = answer?.closest?.(".pz-scroll-wrap");
  if (wrap) wrap.scrollTop = 0;
}

async function loadPuzzle(forceNew = false) {
  if (pzLoading) return;
  syncCurrentPuzzleHistory();
  if (!forceNew && !msJob?.study && pzHistIdx >= 0 && pzHistIdx < pzHistory.length - 1) {
    restorePuzzleFromHistory(pzHistIdx + 1);
    return;
  }
  if (msJob && !forceNew) {
    if (msJobIdx + 1 < msJob.items.length) {
      await loadMajsoulMistakeItem(msJobIdx + 1);
      return;
    }
    if(msJob.study)return ReviewDesk.finish(msJob);
    showToast("本场雀魂错题已全部完成，已切回常规何切");
    exitMajsoulQueue(true);
  }
  stopPuzzlePoll();
  stopDeepRolloutPoll(true);
  const generation = ++pzLoadGeneration;
  clearPuzzleAnswers();
  pzLoading = true;
  const btn = document.getElementById("genPuzzleBtn");
  btn.textContent = "生成中…";
  btn.disabled = true;
  const prevBtn = document.getElementById("prevPzBtn");
  if (prevBtn) prevBtn.disabled = true;
  const pill = document.getElementById("pzStepPill");
  if (pill) pill.className = "pz-step-pill";
  const optsEl = document.getElementById("pzOptions");
  optsEl.className = "pz-options";
  optsEl.innerHTML = `<span style="grid-column:1/-1;color:#fde68a;font-size:12.5px;">正在抽取高质量何切局面…</span>`;
  try {
    const res = await fetch("/api/puzzle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stage: pzStage, num_choices: pzNumChoices }),
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(typeof error.detail === "string" ? error.detail : "生成失败，请点「下一题」重试");
    }
    const data = await res.json();
    if (generation !== pzLoadGeneration) return;
    pzData = data;
    resetPuzzlePicks();
    pushPuzzleToHistory();
    renderPuzzle();
    if (pzData.puzzle_id && ["computing", "partial"].includes(pzData.analysis_status)) {
      pollPuzzleAnalysis(pzData.puzzle_id);
    }
  } catch (e) {
    if (generation !== pzLoadGeneration) return;
    console.error(e);
    if (pzData) {
      restorePuzzleContext(pzHistory[pzHistIdx]);
      renderPuzzle();
      if (["computing","partial"].includes(pzData.analysis_status)) pollPuzzleAnalysis(pzData.puzzle_id);
      showToast(e.message + "。仍显示上一题。");
    } else {
      optsEl.textContent = e.message;
    }
  } finally {
    if (generation === pzLoadGeneration) {
      pzLoading = false;
      syncPuzzleNavigation();
    }
  }
}

function computePuzzleQLoss(bestOpt, worstOpt) {
  const bestQ = pzData.ranked[0].q;
  if (isBestWorstPuzzle()) {
    const worstQ = pzData.ranked[pzData.ranked.length - 1].q;
    return 0.5 * (Math.max(0, bestQ - bestOpt.q) + Math.max(0, worstOpt.q - worstQ));
  }
  return Math.max(0, bestQ - bestOpt.q);
}

function togglePuzzleStatsPop() {
  toggleDockPopover("pzStatsPop");
}

// Grade only actions the user could actually select. A single-choice
// preview can omit entirely legal discards that are offered in free mode.
function practiceProfile(question, choices) {
  const types = new Set(choices.map(o => o.mjai_type));
  const board = question.board || {};
  const pressure = board.riichi_declared?.slice(1).some(Boolean) ||
    board.melds?.slice(1).some(ms => ms.filter(m => m.type !== "ankan").length >= 2);
  const topic = types.has("hora") ? "win" : types.has("reach") ? "riichi" :
    types.has("none") ? "call" : pressure ? "pressure" : "discard";
  const qs = choices.map(o => o.q);
  if (qs.length < 2 || !qs.every(Number.isFinite)) return null;
  const best = Math.max(...qs);
  const good = qs.filter(q => best - q < Q_BEST_MAX).length;
  return {
    topic, multiple:good > 1, hasBad:best - Math.min(...qs) >= Q_BAD_MIN,
    allGood:good === choices.length,
  };
}

function practiceBreakdown(history, open) {
  // Records saved before the split still belong in the overall score. Do
  // not infer which choices were shown from the selected answer's loss.
  const rows = history.filter(r => typeof r.multiple === "boolean" && typeof r.hasBad === "boolean");
  if (!rows.length) return "";
  const line = (name, filter) => {
    const s = summarizePractice(rows.filter(filter));
    if (!s.count) return "";
    return `<tr><th scope="row">${name}</th><td>${s.count}</td>
      <td>${formatPracticeScore(s.score)}</td><td>${formatPracticeRate(100*s.goodCount/s.count)}</td>
      <td>${formatPracticeRate(100*s.badCount/s.count)}</td></tr>`;
  };
  const categories = [["discard","常规切牌"],["pressure","受压切牌"],["call","鸣牌取舍"],
    ["riichi","立直判断"]];
  return `<section class="rk-panel"><details class="rk-main" id="pzBreakdown"${open?" open":""}>
    <summary><b>按决策与选项分组</b><strong>${rows.length} 题</strong></summary>
    <div class="rk-body"><table><thead><tr><th>决策类型</th><th>题数</th><th>操作分</th>
      <th>妙手率</th><th>恶手率</th></tr></thead>
      <tbody>${categories.map(([k,name]) => line(name,r=>r.topic===k)).join("")}</tbody>
      <tbody class="rk-target">${line("唯一妙手", r=>!r.multiple)}${line("多种妙手", r=>r.multiple)}</tbody>
      <tbody>${line("含恶手选项", r=>r.hasBad)}${line("无恶手选项", r=>!r.hasBad)}</tbody>
      <tbody class="rk-target">${line("四选一", r=>r.modeN===4)}${line("自由切", r=>r.modeN===0)}</tbody>
    </table><small>同一题分别按决策、妙手数量、是否有恶手选项与题型统计。受压指他家立直或两组以上明副露。
      ${rows.length < history.length ? "旧题缺少分组信息，仍保留在总分中。" : ""}比较进步时，请看同类题和样本量。</small>
    </div></details></section>`;
}

function renderPuzzleStats() {
  const summary = summarizePractice(puzzlePractice);
  const wins = summarizePractice(winPractice);
  const recent10 = puzzlePractice.slice(-10).map(r => verdictFromQLoss(r.qLoss));
  renderRecentPipsPill("pzStatsPill", recent10, (ok, len) =>
    `练习分 ${formatPracticeScore(summary.score)} · 近 ${len} 道计分题妙手 ${ok} 题 · 和牌取舍另计 ${wins.count} 题 · 点击查看详情`
  );
  const stageLine = (k, shortName) => {
    const stage = puzzlePractice.filter(r => r.stage === k);
    const good = stage.filter(r => r.qLoss < Q_BEST_MAX).length;
    const p = formatPracticeRate(stage.length ? 100 * good / stage.length : null);
    return `<div class="stage-line" title="${shortName}妙手率"><span>${shortName}</span><span><b>${p}</b><small>${good}/${stage.length}</small></span></div>`;
  };
  const statsEl = document.getElementById("pzStageStats");
  if (statsEl) {
    statsEl.innerHTML = renderPracticeCardHtml({
      ...summary,
      heroTitle: "何切练习分",
      unit: "题",
      showReset: true,
      rightRowsHtml:
        stageLine("efficiency", "牌效")
        + stageLine("call", "鸣牌")
        + stageLine("riichi", "立直")
        + stageLine("defense", "避铳")
        + stageLine("all_last", "南四")
        + stageLine("avoid_four", "避四"),
      note: `常规练习取最近 ${PRACTICE_WINDOW_SIZE} 道四选一与自由切计分题。上表列出各场景的妙手率。导入、全妙手、同局重复、答前看暗牌或接管均不计分。<br>
        <b>和牌取舍单列</b> · ${wins.count} 题 · 妙手 ${wins.goodCount} 题 · 操作分 ${formatPracticeScore(wins.score)}。<br>
        和牌与见逃的价值差可能很大，单独统计最近 ${PRACTICE_WINDOW_SIZE} 题。`,
    }) + practiceBreakdown(puzzlePractice, statsEl.querySelector?.("#pzBreakdown")?.open);
  }
}

function getPickedOptionObj() {
  if (!pzData || pzBestPick === null) return null;
  if (isFreePuzzle()) {
    const pool = pzData.all_legal || pzData.ranked || [];
    return pool.find(o => o.action_idx === pzBestPick) || null;
  }
  return (pzData.options || []).find(o => o.letter === pzBestPick) || null;
}

const PZ_METRIC_KEY = "prism_candidate_metric";
const PZ_METRICS = { rating: "单手分", weight: "相对权重", gap: "评价差" };
let puzzleMetric = "rating";
try {
  const saved = localStorage.getItem(PZ_METRIC_KEY);
  if (Object.hasOwn(PZ_METRICS, saved)) puzzleMetric = saved;
} catch { /* In private windows the selection lasts until reload. */ }

function setPuzzleMetric(mode) {
  if (!Object.hasOwn(PZ_METRICS, mode)) return;
  puzzleMetric = mode;
  try { localStorage.setItem(PZ_METRIC_KEY, mode); } catch {}
  renderPuzzle();
}

function puzzleMetricControls(mode, legacy) {
  const buttons = Object.entries(PZ_METRICS).filter(([key]) => !(legacy && key === "rating"))
    .map(([key, label]) => `<button type="button" aria-pressed="${key === mode}"
      onclick="setPuzzleMetric('${key}')">${label}</button>`).join("");
  const hint = mode === "rating" ? "道场换算分，近似首选也算妙手。"
    : mode === "weight" ? "权重随选项变化，不代表概率。"
    : legacy ? "沿用旧存档的评价差。" : "原始价值差 × 200，越小越好。";
  return `<div class="pz-metric-switch" role="group" aria-label="候选评价显示方式">${buttons}</div>
    <details class="pz-metric-help"><summary>${hint} 推演说明</summary>
      ${legacy ? "" : "Prism 评价动作的顺位价值。道场按原始价值差 × 200 算出评价差，再换算单手分 = 100 ÷ (1 + 评价差)。按未舍入的差值判定，低于 0.40 算妙手，达到 1.00 算恶手。相对权重只比较列表内的动作。<br>"}
      收支按题面到本局结算的净增减取平均，含立直棒、本场和流局。和与铳分别为和牌、放铳的局数占已结算局数的比例。打点只平均和牌的手牌得点，含一发和里宝，扣除本场与供托。未和牌时显示「—」。<br>
      实战视角根据公开信息估计未知手牌与牌山，原局手牌固定三家暗牌再洗未知牌山。候选在相同样本中比较，本页统计只到本局结束。终局推演在「顺位与避四」单独运行，均不参与 Prism 评分。展开样本行可查看抽样误差，不包含推演假设带来的偏差。旧存档保留原值。
    </details>`;
}

function puzzleCandidateMetric(list, index, mode, weights, legacy) {
  const best = list[0].q, q = list[index].q;
  if (mode === "gap") return actionGap(best, q, legacy);
  if (mode !== "weight") return candidateRating(best, q, legacy);
  const w = weights[index];
  return {
    width: w ?? 0,
    text: w > 0 && w < 0.05 ? "<0.1%" : formatPracticeRate(w),
    tip: "在下列选项中的相对推荐权重，非和牌率。" + actionGap(best, q, legacy).text,
  };
}

function rolloutSummary(map, expected, options = null) {
  const rows = options ? options.map(o => map?.[o.action_idx]) : Object.values(map || {});
  const samples = rows.map(r => r?.n_rollouts).filter(Number.isFinite);
  const lo = samples.length ? Math.min(...samples) : expected;
  const hi = samples.length ? Math.max(...samples) : expected;
  const missing = rows.length - samples.length;
  return { min: missing ? 0 : lo, label: samples.length ? (lo === hi ? lo : lo + "–" + hi)
    + (missing ? " 盘 · 缺 " + missing + " 项" : " 盘/项") : "" };
}

// A zero observed rate is still uncertain, especially in the initial small batch.
function rateInterval95(count, n) {
  if (!Number.isInteger(n) || n < 1 || !Number.isInteger(count) || count < 0 || count > n) return "—";
  const z = 1.96;
  const p = count / n, denom = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denom;
  const radius = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom;
  return formatPracticeRate(100 * Math.max(0, center - radius)) + "–" +
    formatPracticeRate(100 * Math.min(1, center + radius));
}

function perspectiveControls(canDeep, running) {
  const current = currentPerspective(pzData);
  const names = { public: "实战视角", original: "原局手牌", archive: "旧存档" };
  const next = current === "public" ? "original" : "public";
  const switcher = canDeep && !running
    ? `<button type="button" onclick="triggerDeepRollout('${next}')">${pzData._analyses?.[next] ? "查看" : "精算"}${names[next]} →</button>` : "";
  const note = current === "public" ? "按可见信息估计未知牌"
    : current === "original" ? "固定三家暗牌，重洗未知牌山" : "原采样方式未标注";
  return `<div class="pz-perspective ${current}"><span><b>${names[current]}</b> · ${note}</span>${switcher}</div>`;
}

function freeActionOrder(options) {
  // Legal actions arrive sorted by value. Never use the score/rank as a tiebreaker.
  const order = ["hora", "reach", "pon", "chi", "daiminkan", "ankan", "kakan", "ryukyoku", "none"];
  const key = o => [o.mjai_type, o.pai, ...(o.consumed || []).slice().sort(), o.label].join("/");
  return options.filter(o => o.mjai_type !== "dahai").sort((a, b) =>
    order.indexOf(a.mjai_type) - order.indexOf(b.mjai_type) || key(a).localeCompare(key(b), "zh-CN"));
}

function renderRolloutMetrics(an) {
  const n = an.n_rollouts;
  if (n === 0) return '<div class="intent-metrics">暂无已结算样本，无法估计</div>';
  const settled = Object.hasOwn(an, "mean_delta");
  const delta = settled ? an.mean_delta : an.robust_ev;
  const points = settled ? an.mean_win_points : an.robust_win_pts;
  const showPts = Number.isFinite(points) && points > 0;
  const evText = Number.isFinite(delta) ? (delta > 0 ? "+" : "") + delta : "—";
  const evColor = delta > 0 ? "#4ade80" : delta < 0 ? "#f87171" : "#cbd5e1";
  const label = Number.isInteger(n) ? n + " 盘" : "样本数未知";
  const counts = settled && Number.isInteger(an.wins) && Number.isInteger(an.deal_ins)
    ? " · 和 " + an.wins + " 盘 · 铳 " + an.deal_ins + " 盘" : "";
  const skipped = Number.isInteger(an.n_attempted) && an.n_attempted > n ? " · 排除 " + (an.n_attempted - n) + " 盘" : "";
  const summary = (settled ? "已结算 " : "旧折算 ") + label + counts + skipped;
  const se = Number.isFinite(an.mean_delta_se) && an.mean_delta_se >= 0 && n > 1
    ? "收支标准误约 " + Math.round(an.mean_delta_se) + " 点。<br>" : "";
  const details = counts && n > 0
    ? `<details class="intent-samples" data-sample="${Number.isInteger(an.action_idx) ? an.action_idx : ""}"><summary>${summary}</summary>
      ${se}95% 抽样区间（Wilson）<br>和 ${rateInterval95(an.wins, n)} · 铳 ${rateInterval95(an.deal_ins, n)}</details>`
    : `<div class="intent-samples">${summary}</div>`;
  return `<div class="intent-metrics">
    <span title="${settled ? "每盘平均实际净收支" : "旧版满贯以上折算后的局收支"}">收支 <b style="color:${evColor};">${evText}</b></span>
    <span title="和牌局数 ÷ 已结算局数">和 <b class="m-win">${formatPracticeRate(an.win_rate)}</b></span>
    <span title="放铳局数 ÷ 已结算局数，一炮多响计一次">铳 <b class="m-deal${an.deal_in_rate >= 15 ? "" : " low"}">${formatPracticeRate(an.deal_in_rate)}</b></span>
    <span title="${settled ? "和牌平均打点，含一发及里宝，不含本场和供托" : "旧版去一发及里宝、满贯以上折算的参考值"}">打点 <b class="m-pts">${showPts ? points : "—"}</b></span>
  </div>${details}`;
}

function renderPuzzle() {
  if (!pzData) return;
  const b = pzData.board;
  const dt = b.dora_tiles;
  const freeMode = isFreePuzzle();

  const allPool = freeMode ? (pzData.all_legal || pzData.options || []) : (pzData.options || []);
  const pzCanWin = allPool.some(o => o.mjai_type === "hora");
  const revealHands = (pzShowHiddenHands && pzData.hidden_hands) ? pzData.hidden_hands : null;
  renderSharedTable("pz", b, pzData.shanten, pzData.waits, pzData.at_furiten, pzCanWin, revealHands);

  const pill = document.getElementById("pzStepPill");
  if (pill) {
    pill.className = "pz-step-pill";
    pill.innerHTML = "";
  }

  const pickedObj = pzRevealed ? getPickedOptionObj() : null;
  if (typeof decisionReview !== "undefined") decisionReview.render(pzData, pickedObj);
  if (typeof RankPanel !== "undefined") RankPanel.puzzle(pzData, pickedObj);

  // Map discard option pai -> option object
  const discardOptByPai = {};
  const sourceOpts = freeMode ? (pzData.all_legal || []) : (pzData.options || []);
  for (const opt of sourceOpts) {
    if (opt.mjai_type === "dahai" && opt.pai && !discardOptByPai[opt.pai]) {
      discardOptByPai[opt.pai] = opt;
    }
  }
  const best = pzData.ranked[0];
  const gradeOf = opt => candidateGrade(best.q - opt.q, opt.action_idx === best.action_idx, pzData._legacyScores);
  const taggedPais = new Set();

  // Render hand tiles
  const hand = b.human_hand || [];
  const ronSet = (pzShowHiddenHands && Array.isArray(pzData.ron_tiles))
    ? new Set(pzData.ron_tiles)
    : null;
  document.getElementById("pzHumanHand").innerHTML = hand.map((pai, i) => {
    const isLast = b.has_drawn_gap && i === hand.length - 1;
    let extra = isLast ? "drawn-gap " : "";
    let tagHtml = "";
    let clickJs = "";
    if (ronSet && ronSet.has(deakaPai(pai))) {
      extra += "ron-danger ";
    }

    if (freeMode) {
      const legalOpt = discardOptByPai[pai] || null;
      if (!pzRevealed) {
        if (legalOpt) {
          extra += "playable ";
          clickJs = `answerFreeAction(${legalOpt.action_idx})`;
        }
      } else if (!taggedPais.has(pai)) {
        const isUserPick = pickedObj && pickedObj.mjai_type === "dahai" && pickedObj.pai === pai;
        const grade = legalOpt && gradeOf(legalOpt);
        if (grade?.kind === "ok") {
          taggedPais.add(pai);
          extra += "hint-pick ";
          const tag = legalOpt.action_idx === best.action_idx ? "★" : "≈";
          tagHtml = `<span class="tile-opt-tag best">${tag}${isUserPick ? " 我" : ""}</span>`;
        } else if (isUserPick) {
          taggedPais.add(pai);
          tagHtml = `<span class="tile-opt-tag ${grade?.kind === "mid" ? "partial" : "wrong"}">我</span>`;
        }
      }
    } else {
      const opt = (!taggedPais.has(pai) && discardOptByPai[pai]) ? discardOptByPai[pai] : null;
      if (opt) {
        taggedPais.add(pai);
        let tagCls = "tile-opt-tag";
        let tagLabel = opt.letter;
        if (pzRevealed) {
          const grade = gradeOf(opt);
          if (grade.kind === "ok") {
            extra += "hint-pick "; tagCls += " best";
            tagLabel = `${opt.action_idx === best.action_idx ? "★" : "≈"} ${opt.letter}`;
          } else if (opt.letter === pzBestPick) { tagCls += grade.kind === "mid" ? " partial" : " wrong"; }
        } else {
          extra += "playable ";
          clickJs = `answerPuzzle('${opt.letter}')`;
        }
        tagHtml = `<span class="${tagCls}">${tagLabel}</span>`;
      }
    }
    return `<div class="hand-slot">${tagHtml}${tileHtmlForBoard(pai, dt, "lg", extra, clickJs)}</div>`;
  }).join("");

  // Hand-area action bar for non-discard options (立直/碰/吃/杠/跳过) & declared-riichi banner
  const pzActBar = document.getElementById("pzActionBar");
  if (pzActBar) {
    const parts = [];
    if (b.riichi_declared && b.riichi_declared[0]) {
      parts.push(`<span class="pz-riichi-banner"><span class="act-seal riichi">立</span>${b.pending_riichi === 0 ? "请选择立直宣言切牌" : "已立直"}</span>`);
    }
    if (!pzRevealed) {
      const actSource = freeMode ? freeActionOrder(allPool) : (pzData.options || []);
      for (const opt of actSource) {
        if (opt.mjai_type === "dahai") continue;
        const sm = actionSealMeta(opt.mjai_type);
        if (freeMode) {
          parts.push(`<button class="act-btn ${sm.cls}" onclick="answerFreeAction(${opt.action_idx})"><span class="act-seal ${sm.cls}">${sm.ch}</span><span>${paipuHtml(opt.label)}</span></button>`);
        } else {
          parts.push(`<button class="act-btn ${sm.cls}" onclick="answerPuzzle('${opt.letter}')"><span class="act-seal ${sm.cls}">${sm.ch}</span><span>${paipuHtml(opt.label)}</span><span class="pz-btn-let">${opt.letter}</span></button>`);
        }
      }
    }
    pzActBar.className = "pz-action-bar" + (parts.length ? " show" : "");
    pzActBar.innerHTML = parts.join("");
  }

  // Render Option Cards inside right sidebar (hidden in free mode & once revealed)
  const optsEl = document.getElementById("pzOptions");
  const cardTitleEl = document.getElementById("pzCardTitle");
  if (cardTitleEl) {
    const scLabel = pzData.stage_cn ? ` · ${pzData.stage_cn}` : "";
    cardTitleEl.textContent = pzRevealed
      ? `${pzData._legacyScores ? "存档" : "Prism"} 解析${scLabel}`
      : (freeMode ? `自由切${scLabel}` : `请选择最优打法${scLabel}`);
  }
  optsEl.className = "pz-options" + ((pzRevealed || freeMode) ? " hidden-opts" : "");
  optsEl.innerHTML = (pzRevealed || freeMode) ? "" : pzData.options.map((opt, idx) => {
    const isDiscard = opt.mjai_type === "dahai";
    const sm = isDiscard ? null : actionSealMeta(opt.mjai_type);
    const cls = "pz-card" + (sm ? ` act-${sm.cls}` : "");
    const visual = isDiscard
      ? (opt.pai ? tileHtmlForBoard(opt.pai, dt, "sm") : "")
      : (opt.pai && ["reach", "pon", "chi", "ankan", "kakan", "daiminkan"].includes(opt.mjai_type)
          ? `<span class="act-seal ${sm.cls}">${sm.ch}</span>${tileHtmlForBoard(opt.pai, dt, "sm")}`
          : `<span class="act-seal lg ${sm.cls}">${sm.ch}</span>`);
    const shortTitle = (isDiscard || opt.mjai_type === "reach" || opt.mjai_type === "ankan" || opt.mjai_type === "kakan" || opt.mjai_type === "daiminkan")
      ? opt.label.replace(/\s*\([^)]*\)$/, "")
      : opt.label;
    const subLine = `<div class="pz-card-sub">快捷键 ${idx + 1} / ${opt.letter}</div>`;
    return `<div class="${cls}" onclick="answerPuzzle('${opt.letter}')">
      <span class="pz-letter">${opt.letter}</span>
      ${visual}
      <div class="pz-card-body">
        <div class="pz-card-title">${paipuHtml(shortTitle)}</div>
        ${subLine}
      </div>
    </div>`;
  }).join("");

  // Answer panel & bottom-right verdict pill
  const ansEl = document.getElementById("pzAnswerPanel");
  const hintLbl = document.getElementById("pzIntentHint");
  const deepBtn = document.getElementById("pzDeepBtn");
  const verdictEl = document.getElementById("pzVerdictPill");
  const expectedRollouts = pzData.n_rollouts || (pzData.num_choices === 2 ? 50 : 40);
  syncRevealHandsBtn("pzRevealBtn", !!pzData.hidden_hands, pzShowHiddenHands);
  if (!pzRevealed) {
    if (hintLbl) hintLbl.textContent = "";
    if (deepBtn) deepBtn.style.display = "none";
    if (verdictEl) { verdictEl.className = "verdict-pill"; verdictEl.textContent = ""; }
    if (pzCanWin && pzData.stage === "avoid_four" && !pzData._imported) {
      const track = pzData.requested_num_choices === 2 ? "热身题" : "单列统计";
      ansEl.innerHTML = `<div class="pz-keys"><p>和牌取舍 · ${track}</p>
        先核对点差、和牌对象与供托，再决定是否和牌。考虑见逃时，记得检查振听和余巡。</div>`;
    } else if (freeMode) {
      ansEl.innerHTML = `<div style="color:#9cc2b4;line-height:1.65;padding:6px 2px;">
        <b style="color:#fde68a;">自由切模式（无选项剧透）</b><br>
        请像真实对局一样，直接点击手牌切牌或点击手牌上方的动作印章（立直 / 吃 / 碰 / 杠 / 跳过）作答。<br>
        <small style="color:#6d9487;">作答后显示 Prism 推荐和 ${expectedRollouts} 盘残局推演。按空格或回车进入下一题。</small>
      </div>`;
    } else {
      const maxNum = pzData.options.length;
      ansEl.innerHTML = `<div class="pz-keys">
        <p>点击选项或带字母的手牌作答。</p>
        <div><kbd>1–${maxNum}</kbd> / <kbd>A–${paipuHtml(pzData.options[maxNum - 1]?.letter || "D")}</kbd> 选择
        <span><kbd>空格</kbd> / <kbd>回车</kbd> 下一题</span></div>
      </div>`;
    }
  } else {
    const analysisMap = pzData.analysis || null;

    if (verdictEl && pickedObj) {
      const v = verdictFromQLoss(computePuzzleQLoss(pickedObj, null), pzData._legacyScores ? LEGACY_BEST_MAX : Q_BEST_MAX);
      verdictEl.className = "verdict-pill " + (v === "ok" ? "ok" : (v === "mid" ? "partial" : "no"));
      verdictEl.textContent = v === "ok" ? "妙手" : (v === "mid" ? "可改进" : "恶手");
    }
    const displayList = displayCandidates();
    const samples = rolloutSummary(analysisMap, expectedRollouts, displayList);
    const deepTarget = getDeepRolloutTarget();
    const matchRunning = typeof MatchStudy !== "undefined" && MatchStudy.running(pzData);
    const isDeepRunning = pzData.deep_status === "computing" || pzData.deep_status === "partial";
    const canDeep = !!(pzData.puzzle_id || (pzData.replay && pzData.replay.seed !== undefined));
    if (hintLbl) {
      if (isDeepRunning) {
        const dp = pzData.deep_progress;
        hintLbl.textContent = (Array.isArray(dp) && dp.length === 2) ? `精算 ${dp[0]}/${dp[1]}盘` : `精算中…`;
      } else {
        hintLbl.textContent = analysisMap ? samples.label : (pzData.analysis_status === "computing" ? `${expectedRollouts}盘推演中...` : "");
      }
    }
    if (deepBtn) {
      if (matchRunning) {
        deepBtn.style.display = "none";
      } else if (isDeepRunning) {
        deepBtn.style.display = "inline-flex";
        deepBtn.className = "pz-deep-btn fab-deep running";
        deepBtn.textContent = "取消精算";
        deepBtn.title = "中止当前深度推演";
      } else if (canDeep && (samples.min < deepTarget || currentPerspective(pzData) === "archive" ||
          displayList.some(o => !analysisMap?.[o.action_idx]?.placement))) {
        deepBtn.style.display = "inline-flex";
        deepBtn.className = "pz-deep-btn fab-deep";
        deepBtn.textContent = `${deepTarget}盘精算`;
        deepBtn.title = `运行 ${deepTarget} 盘推演，按相同样本量比较各选项`;
      } else {
        deepBtn.style.display = "none";
      }
    }
    const practiceNote = pzData.assisted ? (pzData._assistedByTakeover ? "答题前已接管该局" :
      pzData._imported ? "答题前已使用辅助" : "答题前查看了暗牌") :
      pzData._practiceResult === "allGood" ? "所有可选动作都达到妙手标准" :
      pzData._practiceResult === "repeat" ? "同局已计分" : "";
    let html = practiceNote ? `<div class="ms-origin-note">${practiceNote}，本题不计入何切练习分。</div>` : "";
    if (pzData._practiceResult === "win") {
      html += '<div class="ms-origin-note">已计入「和牌取舍」独立统计，本题不影响常规练习分。</div>';
    }
    if (pzData._imported && pzData.imported_prev_choice) {
      const pc = pzData.imported_prev_choice;
      const prevTxt = pc.best
        ? `最优 ${pc.best.letter}(${pc.best.label})`
        : (pc.letter ? `${pc.letter} · ${pc.label}` : pc.label);
      html += `<div style="font-size:11px;color:#c4b5fd;margin:0 0 8px;">存档记录曾选：${paipuHtml(prevTxt)}</div>`;
    }

    const legacy = !!pzData._legacyScores;
    const mode = legacy && puzzleMetric === "rating" ? "gap" : puzzleMetric;
    const weights = mode === "weight" ? candidateWeights(displayList, legacy) : [];
    html += puzzleMetricControls(mode, legacy);
    if (analysisMap || canDeep) html += perspectiveControls(canDeep, isDeepRunning || matchRunning);
    if (freeMode && (legacy || typeof decisionReview === "undefined")) {
      const otherGood = allPool.filter(opt => gradeOf(opt).kind === "ok" &&
        !displayList.some(shown => shown.action_idx === opt.action_idx));
      if (otherGood.length) html += `<div class="intent-samples">其他妙手 · ${otherGood.map(o => paipuHtml(o.label)).join("、")}</div>`;
    }
    if (typeof gState !== "undefined" && /^4\.2\./.test(gState?.app_version) && !pzData._legacyScores) {
      html += '<div class="intent-loading">旧版推演服务仍在运行。保存进度后重启道场即可启用新统计。</div>';
    }
    html += displayList.map((item, i) => {
      const letterObj = freeMode ? null : pzData.options.find(o => o.action_idx === item.action_idx);
      const letter = letterObj ? letterObj.letter : null;
      const lTag = letter ? `[${letter}] ` : "";
      const metric = puzzleCandidateMetric(displayList, i, mode, weights, legacy);
      const grade = gradeOf(item);
      const aiTag = `<span class="${i === 0 ? "ai-best-badge" : "decision-grade " + grade.kind}">${grade.label}</span>`;
      const isActualOpt = Boolean(item.is_actual || (letterObj && letterObj.is_actual));
      const actualTag = isActualOpt
        ? `<span class="pick-badge" style="background:rgba(245,158,11,0.22);color:#fbbf24;border:1px solid rgba(245,158,11,0.45);" title="原对局中实际打出的这一手">实战</span>`
        : "";

      let itemCls = "hint-item";
      let pickTag = "";
      const isPicked = pickedObj && item.action_idx === pickedObj.action_idx;
      if (isPicked) {
        itemCls += grade.kind === "ok" ? " picked-ok" : grade.kind === "mid" ? " picked-mid" : " picked-wrong";
        pickTag = `<span class="pick-badge decision-grade ${grade.kind}">你的选择</span>`;
      }

      const an = analysisMap ? analysisMap[String(item.action_idx)] : null;
      const shVal = an && an.shanten !== undefined ? an.shanten : item.shanten;
      const ukeVal = an && an.ukeire !== undefined ? an.ukeire : item.ukeire;

      let intentHtml = "";
      const ukeTag = (shVal !== undefined && ukeVal !== undefined)
        ? `<span class="uke-tag">${shVal === 0 ? "听牌" : paipuHtml(shVal) + "向听"} · 进张${paipuHtml(ukeVal)}枚</span>`
        : "";

      if (an) {
        let chips = ukeTag;
        if (an.n_rollouts !== 0) {
          if (Array.isArray(an.top_yaku) && an.top_yaku.length > 0) {
            chips += an.top_yaku.filter(Boolean).map(y => `<span class="yaku-chip">${paipuHtml(y.name)} ${paipuHtml(y.pct)}%</span>`).join("");
          }
          if (an.call_rate >= 25) {
            chips += `<span class="yaku-chip call">副露 ${Math.round(an.call_rate)}%</span>`;
          }
        }
        intentHtml = `<div class="intent-box">
          ${renderRolloutMetrics(an)}
          ${chips ? `<div class="yaku-row">${chips}</div>` : ""}
        </div>`;
      } else {
        const outside = !pzData.ranked.some(o => o.action_idx === item.action_idx);
        const waiting = isDeepRunning || (!outside && ["computing","partial"].includes(pzData.analysis_status));
        const note = waiting ? "推演中…" : canDeep ? "未推演 · 点精算补齐" : "未推演";
        intentHtml = `<div class="intent-box"><div class="intent-samples">${note}</div>${ukeTag}</div>`;
      }

      const barColor = i === 0 ? "background:#4ade80;" : "";
      return `<div class="${itemCls}">
        <div style="flex:1;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;flex-wrap:wrap;">
            <span class="hint-title-left"><span>${lTag}${paipuHtml(item.label)}</span>${aiTag}${actualTag}${pickTag}</span>
            <span style="color:#7dd3fc;white-space:nowrap;font-weight:700;" title="${paipuHtml(metric.tip)}">${paipuHtml(metric.text)}</span>
          </div>
          <div class="hint-bar-bg" title="${paipuHtml(metric.tip)}"><div class="hint-bar-fill" style="width:${metric.width}%;${barColor}"></div></div>
          ${intentHtml}
        </div>
      </div>`;
    }).join("");

    if (isDeepRunning) {
      const dp = pzData.deep_progress;
      const prTxt = (Array.isArray(dp) && dp.length === 2) ? `${dp[0]}/${dp[1]} 盘` : `${deepTarget} 盘`;
      html += `<div class="intent-loading">深度精算中（${prTxt}），可随时切题或取消…</div>`;
    } else if (["timeout", "error", "not_found", "cancelled"].includes(pzData.analysis_status)) {
      html += '<div class="intent-loading">推演未完成。已显示的样本为部分结果，可重新精算。</div>';
    } else if (!analysisMap && pzData.analysis_status === "computing") {
      html += `<div class="intent-loading">Prism 推演中…</div>`;
    } else if (pzData.analysis_status === "partial") {
      const pr = pzData.analysis_progress;
      const prTxt = (Array.isArray(pr) && pr.length === 2) ? `${pr[0]}/${pr[1]} 盘` : "初步结果";
      html += `<div class="intent-loading">推演中（${prTxt}），精算补全中…</div>`;
    }
    if (pzData.majsoul_meta?.actual && (legacy || typeof decisionReview === "undefined" || !displayList.some(o => o.is_actual))) {
      const m = pzData.majsoul_meta;
      const actual = displayList.find(o => o.is_actual);
      const qTxt = actual && !legacy && mode === "rating"
        ? "（本次单手分 " + candidateRating(displayList[0].q, actual.q).text + "）"
        : (Number.isFinite(m.q_loss) ? "（存档评价差 " + m.q_loss.toFixed(2) + "）" : "");
      const note = `<div class="ms-origin-note">雀魂原局（${paipuHtml(m.label || "")} 第${paipuHtml(m.turn || "?")}巡）实打：<b>${paipuHtml(m.actual)}</b>${qTxt}</div>`;
      html = note + html;
    }
    const helpOpen = ansEl.querySelector?.(".pz-metric-help")?.open;
    const expanded = new Set(Array.from(ansEl.querySelectorAll?.("details[data-sample][open]") || [], el => el.dataset.sample));
    ansEl.innerHTML = html;
    if (helpOpen) ansEl.querySelector(".pz-metric-help").open = true;
    for (const el of ansEl.querySelectorAll?.("details[data-sample]") || []) el.open = expanded.has(el.dataset.sample);
  }
  renderMajsoulQueueBar();
  const takeOverBtn = document.getElementById("takeOverPzBtn");
  if (takeOverBtn) {
    takeOverBtn.disabled = !(pzData && pzData.replay);
    takeOverBtn.title = pzData._study && !pzRevealed ? "答前接管会将本题记为辅助，明天再练。" : pzRevealed || pzData._imported || pzData.majsoul_meta
      ? "进入全局接管本局面手打" : "进入全局接管本局面手打。作答前接管将使本题退出练习计分。";
  }
  const prevBtn = document.getElementById("prevPzBtn");
  if (prevBtn) prevBtn.disabled = pzLoading || pzHistIdx <= 0;
  syncCurrentPuzzleHistory();
}

function recordPuzzleAnswer(qLoss) {
  // Keep warmups, archived questions and repeated imports out of the rolling window.
  if (!pzData || pzData._practiceResult || pzData.assisted || pzData._imported || pzData._legacyScores ||
      pzData.majsoul_meta || !Number.isFinite(qLoss)) return;
  const free = isFreePuzzle();
  // A four-choice call may have only two legal actions. For older questions
  // without the requested mode, retain the original minimum of four choices.
  const modeN = free ? 0 : (pzData.requested_num_choices ?? pzData.options.length);
  if (!free && (modeN < 4 || pzData.options.length < 2)) return;
  const choices = free ? (pzData.all_legal || pzData.ranked || []) : pzData.options;
  const profile = practiceProfile(pzData, choices);
  if (!profile) return;
  if (profile.allGood) {
    pzData._practiceResult = "allGood";
    return;
  }
  const seed = pzData.replay?.seed;
  const hand = Number.isSafeInteger(seed) ? seed : null;
  if (hand !== null && [puzzlePractice, winPractice].some(list => list.some(r=>r.hand===hand))) {
    pzData._practiceResult = "repeat";
    return;
  }
  const {topic, multiple, hasBad} = profile;
  // Keep endgame decisions with potentially huge win/pass gaps separate,
  // with the same score formula and their own rolling sample window.
  const separate = topic === "win";
  pzData._practiceResult = separate ? "win" : "scored";
  const history = separate ? winPractice : puzzlePractice;
  history.push({ stage: pzData.stage, modeN, qLoss: Math.max(0, qLoss), hand, topic, multiple, hasBad });
  if (history.length > PRACTICE_WINDOW_SIZE) history.shift();
  try {
    localStorage.setItem(separate ? PZ_WIN_STATS_KEY : PZ_STATS_KEY, JSON.stringify({
      score_version: PRISM_SCORE_VERSION, history,
    }));
  } catch (e) {
    console.warn("Could not save puzzle practice:", e);
  }
  renderPuzzleStats();
}

function answerFreeAction(actionIdx) {
  if (pzLoading || !pzData || pzRevealed || !isFreePuzzle() || !puzzleBoardActive()) return;
  const pool = pzData.all_legal || pzData.ranked || [];
  const opt = pool.find(o => o.action_idx === actionIdx);
  if (!opt) return;
  pzBestPick = actionIdx;
  pzRevealed = true;
  if(pzData._study)ReviewDesk.answer(pzData,opt);
  else recordPuzzleAnswer(computePuzzleQLoss(opt, null));
  renderPuzzle();
}

function puzzleBoardActive() {
  const idx = document.getElementById("modeSeg")?.dataset?.idx;
  return idx == null || idx === "0";
}

function answerPuzzle(letter) {
  if (pzLoading || !pzData || pzRevealed || isFreePuzzle() || !puzzleBoardActive()) return;
  const opt = pzData.options.find(o => o.letter === letter);
  if (!opt) return;

  pzBestPick = letter;
  pzRevealed = true;
  recordPuzzleAnswer(computePuzzleQLoss(opt, null));
  renderPuzzle();
}

