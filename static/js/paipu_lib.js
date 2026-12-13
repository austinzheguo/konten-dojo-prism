/* ===== Unified Right-Dock Paipu Manager ===== */
let paipuLibFilter = "all";
let paipuLibEntries = [];
let paipuLibExpandedId = null;
let paipuLibSeatByEntry = Object.create(null);
let paipuPendingRefreshOnFocus = false;
const PRISM_REVIEW_MODEL = "Epsilon-Prism v760";
const paipuRescoring = new Set();

function currentReplayScores(entry) {
  return entry?.model_tag === PRISM_REVIEW_MODEL && entry.score_version === PRISM_SCORE_VERSION;
}

function currentReplayLedger(entry) {
  if (!currentReplayScores(entry) || entry.ledger_version!=="ledger-v2" ||
      !entry.ruleset || !Array.isArray(entry.seats)) return false;
  const seat=entry.seats.find(s=>s?.seat===entry.pov_seat);
  return typeof StudyPlan==="undefined" ? !!seat?.by_topic : StudyPlan.hasLedger(seat);
}

function replayScoreLabel(entry) {
  const score = formatPracticeScore(entry.overall_play);
  return currentReplayScores(entry) ? score : "旧算法 " + score;
}

// Old library entries contain each seat's luck score without its label.
function replayLuckLabel(seat) {
  const n = seat?.overall_luck;
  if (!Number.isFinite(n)) return "—";
  // Same thresholds as board_utils.luck_tag_for, also for pre-Prism archives.
  const tag = n >= 90 ? "天选" : n >= 75 ? "好调" : n >= 60 ? "平常"
    : n >= 45 ? "小背" : n >= 30 ? "恶调" : "天谴";
  return `${n} · ${tag}`;
}

function renderScorePair(seat, current) {
  return `<div class="pl-score-pair">
    <span>操作分 <b>${formatPracticeScore(seat.overall_play)}</b>${current ? "" : "（旧算法）"}</span>
    <span title="按配牌、摸牌及和牌等情况估算，独立于操作分">运气分 <b>${replayLuckLabel(seat)}</b></span>
  </div>`;
}

function categoryReport(groups) {
  if (!groups) return "";
  const labels = {dahai:"切牌",reach:"立直",call:"吃碰杠",pass:"跳过",kan:"暗杠/加杠",hora:"和牌",kyushu:"九种九牌"};
  const rows = Object.entries(labels).flatMap(([kind,label])=>{
    const row=groups[kind];
    if(!Number.isInteger(row?.decisions) || row.decisions<1) return [];
    return ['<tr><th>'+label+'</th><td>'+row.decisions+'</td><td>'+formatPracticeScore(row.overall_play)+
      '</td><td>'+formatPracticeRate(row.good_rate)+'</td><td>'+formatPracticeRate(row.mistake_rate)+'</td></tr>'];
  });
  if (!rows.length) return "";
  return '<details class="rk-panel pl-categories"><summary>分项成绩 · '+rows.length+' 类决策</summary>'+
    '<table><thead><tr><th>动作</th><th>手数</th><th>操作分</th><th>妙手</th><th>恶手</th></tr></thead><tbody>'+
    rows.join("")+'</tbody></table><small>按实际动作分类。立直与宣言切牌合计一手，能鸣而不鸣计入跳过。样本少时优先看具体错题。总分由全部有效决策的平均损失换算。</small></details>';
}

function renderSeatStats(seat, current, regrade="") {
  const pair = renderScorePair(seat, current);
  if (!current) return pair;
  const count = Number.isInteger(seat.decisions) ? seat.decisions : 0;
  return `${pair}${categoryReport(seat.by_kind)}<div class="pl-bad-row" style="display:block;line-height:1.7;" title="${PRACTICE_HELP} ${GAP_HELP}">
    ${count} 手有效决策 · 平均损失 ${formatMeanLoss(seat.mean_loss)}<br>
    一致率 ${formatPracticeRate(seat.match_rate)} · 妙手率 ${formatPracticeRate(seat.good_rate)} · 恶手率 ${formatPracticeRate(seat.mistake_rate)}
    <details style="color:#9ec4b6;">
      <summary style="cursor:pointer;">评分说明</summary>
      ${GAP_HELP} ${PRACTICE_HELP} 平均损失按原始价值差计算。运气分由道场按配牌、摸牌及和牌等情况估算，不计入操作分。${PRISM_MODE_NOTE}
      ${regrade}
    </details>
  </div>`;
}

function paipuHtml(value) {
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value ?? "").replace(/[&<>"']/g, ch => entities[ch]);
}

window.addEventListener("focus", () => {
  if (paipuPendingRefreshOnFocus) {
    paipuPendingRefreshOnFocus = false;
    refreshPaipuLibrary();
  }
});

function setReplayProvider() {
  const mode = document.getElementById("plProvider").value;
  document.getElementById("plPrivacy").hidden = mode !== "studio";
  document.getElementById("plProviderNote").textContent = mode === "studio"
    ? "点击复盘会把未入库的雀魂链接发给牌谱工房。Prism 在本机评分。"
    : "在已登录的网页版雀魂打开回放。需要复盘脚本，可获取完整牌山。";
  try { localStorage.setItem("dojo-replay-provider", mode); } catch (_) {}
  replayStatus("");
}

function replayStatus(text, failed = false, recovery = false) {
  const el = document.getElementById("plImportStatus");
  el.hidden = !text;
  el.textContent = text;
  el.classList.toggle("failure", failed);
  document.getElementById("plRecovery").hidden = !recovery;
}

function setReplayBusy(busy) {
  document.getElementById("plUrlInput").disabled = busy;
  document.getElementById("plProvider").disabled = busy;
  const btn = document.getElementById("plUrlBtn");
  btn.disabled = busy;
  btn.textContent = busy ? "处理中…" : "复盘";
}

async function replayRequest(path, options) {
  const res = await fetch(path, { method: "POST", ...options });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.ok) throw new Error(typeof out.detail === "string"
    ? out.detail : "导入失败，请检查链接或文件格式。");
  return out;
}

async function openImportedReplay(data) {
  const entry = data.entry;
  if (!entry?.id) throw new Error("没有生成牌谱记录，请检查本地目录。");
  if(typeof ReviewDesk!=="undefined") ReviewDesk.close();
  paipuLibExpandedId = entry.id;
  paipuLibSeatByEntry[entry.id] = entry.pov_seat;
  setPaipuLibFilter(_isTenhouEntry(entry) ? "tenhou" : _isDojoReviewEntry(entry) ? "play" : "majsoul");
  await refreshPaipuLibrary();
  const label = data.cached ? "已打开本地记录" : "Prism 复盘完成";
  const pov = Array.isArray(entry.seats) && entry.seats.find(s => s?.seat === entry.pov_seat);
  replayStatus(label + " · 操作分 " + replayScoreLabel(entry) + " · 运气分 " + replayLuckLabel(pov)
    + " · 恶手 " + entry.bad_count);
  const row = Array.from(document.querySelectorAll("#paipuLibList [data-entry-id]"))
    .find(el => el.dataset.entryId === entry.id);
  if (row) {
    const container = document.getElementById("paipuSideBody");
    const list = document.getElementById("paipuLibList");
    container.scrollTop = row === list.firstElementChild ? 0 :
      Math.max(0, row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 6);
  }
}

async function associateReport(entryId) {
  const input = document.getElementById("plUrlInput");
  if (input.disabled) return;
  const link = input.value.trim();
  if (!/paipu=/i.test(link)) {
    input.focus();
    replayStatus("请在上方粘贴同一局的雀魂链接，然后点报告内的「关联链接」。只修改本地索引。");
    return;
  }
  setReplayBusy(true);
  try {
    const result = await replayRequest("/api/paipu/associate_report", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entry_id: entryId, url: link }),
    });
    input.value = "";
    await openImportedReplay(result);
    replayStatus("已关联本机存档。再次粘贴同一雀魂链接即可直接打开。");
  } catch (e) {
    replayStatus(e.message || "未能关联链接", true);
  } finally {
    setReplayBusy(false);
  }
}

async function importReportFile(file) {
  if (document.getElementById("plUrlBtn").disabled) return;
  onMainModeChange("paipu");
  setReplayBusy(true);
  replayStatus("正在本机读取牌谱并用 Prism 复盘…");
  try {
    const data = await replayRequest("/api/paipu/import_report", {
      headers: { "Content-Type": "application/octet-stream" }, body: file,
    });
    await openImportedReplay(data);
  } catch (e) {
    replayStatus(e.message || "本地文件导入失败", true);
  } finally {
    setReplayBusy(false);
  }
}

async function importPaipuFromUrl() {
  const input = document.getElementById("plUrlInput");
  if (input.disabled) return;
  const raw = input.value.trim();
  if (!raw) {
    replayStatus("请粘贴雀魂分享文字、天凤牌谱或 mjai 检讨报告链接。", true);
    return;
  }
  const report = /mjai\.ekyu\.moe\//i.test(raw);
  const majsoul = !report && /maj-soul|mahjongsoul|雀魂牌[谱譜]|paipu=/i.test(raw);
  const mode = document.getElementById("plProvider").value;
  const online = majsoul && mode === "studio";
  const provider = report ? "report" : (online ? "studio" : "local");
  setReplayBusy(true);
  replayStatus(report ? "正在下载检讨报告并用 Prism 复盘…"
    : online ? "正在查找本地记录，缺失时由牌谱工房取谱并交给本机 Prism 评分…"
    : majsoul ? "正在检查本地记录…" : "正在获取天凤牌谱并用 Prism 复盘…");
  try {
    const data = await replayRequest("/api/paipu/import_url", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: raw, provider }),
    });
    if (data.needs_provider) {
      paipuPendingRefreshOnFocus = true;
      const a = document.createElement("a");
      a.href = data.web_url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = "打开雀魂回放";
      replayStatus("载入后由脚本归档。如未自动打开，请点击 ");
      document.getElementById("plImportStatus").append(a);
      a.click();
      return;
    }
    input.value = "";
    await openImportedReplay(data);
  } catch (e) {
    replayStatus(e instanceof TypeError ? "无法连接本机道场，请检查启动窗口。" : e.message, true, online);
  } finally {
    setReplayBusy(false);
  }
}

try {
  if (localStorage.getItem("dojo-replay-provider") === "web") {
    document.getElementById("plProvider").value = "web";
    setReplayProvider();
  }
} catch (_) {}

let libraryGeneration = 0;
async function refreshPaipuLibrary() {
  const seq=++libraryGeneration;
  const version=typeof ReviewDesk==="undefined"?null:ReviewDesk.current();
  try {
    const res = await fetch("/api/paipu/list?category=all"+(version===null?"":"&study=true"));
    const d = await res.json().catch(()=>null);
    if(seq!==libraryGeneration)return;
    if(!res.ok || !Array.isArray(d?.entries)) {
      throw new Error(typeof d?.detail==="string" ? d.detail : "牌谱库读取失败，请检查本机服务后重试。");
    }
    if(version!==null)ReviewDesk.sync(d,version);
    paipuLibEntries = d.entries.filter(e=>e?.id);
    renderPaipuLibrary();
  } catch (e) {
    if(seq!==libraryGeneration)return;
    // Keep the last good library visible. Never start a session with stale progress.
    const msg=e instanceof TypeError ? "未能连接本机道场，请检查启动窗口后重试。" : e.message;
    if(version!==null){
      ReviewDesk.sync({study_error:msg},version);
      ReviewDesk.refresh();
    }
    if(typeof showToast==="function")showToast(msg);
    console.error("refreshPaipuLibrary failed:", e);
  }
}

async function rescorePaipuEntry(entryId) {
  const current = paipuLibEntries.find(e => e.id === entryId);
  if (current?.category !== "majsoul" || paipuRescoring.has(entryId)) return;
  if (gState?.live_eval && gState.live_eval.score_version !== PRISM_SCORE_VERSION) {
    showToast("请在对局结束后重启道场，再使用新算法重评");
    return;
  }
  paipuRescoring.add(entryId);
  renderPaipuLibrary();
  try {
    const res = await fetch("/api/paipu/rescore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entry_id: entryId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.entry) {
      throw new Error(typeof data.detail === "string" ? data.detail : "请稍后重试");
    }
    // Keep the updated scores visible even if the follow-up refresh goes offline.
    paipuLibEntries = paipuLibEntries.map(e => e.id === entryId ? data.entry : e);
    await refreshPaipuLibrary();
    showToast("Prism 已更新四家评分和错题");
  } catch (err) {
    showToast("重新评分失败，" + (err instanceof TypeError ? "请检查本地服务是否已启动" : err.message));
  } finally {
    paipuRescoring.delete(entryId);
    renderPaipuLibrary();
  }
}

// Keep imported strings in HTML data/text only, never inside JavaScript handlers.
function handlePaipuClick(event) {
  const btn = event.target.closest("button[data-action]");
  if (!btn || btn.disabled) return;
  const entryId = btn.closest("[data-entry-id]").dataset.entryId;
  const { action, seat, index } = btn.dataset;
  switch (action) {
    case "expand": return togglePaipuExpand(entryId);
    case "seat": return setPaipuSeat(entryId, Number(seat));
    case "rescore": return rescorePaipuEntry(entryId);
    case "associate": return associateReport(entryId);
    case "delete": return deletePaipuEntry(entryId);
    case "mistakes":
    case "play":
    case "puzzle":
      if (seat === undefined) return openSavedDojoEntry(entryId, action);
      return openSavedMajsoulEntry(entryId, action, Number(seat), index === undefined ? null : Number(index));
  }
}

let paipuCleanMode = false;

function setPaipuCleanMode(flag) {
  const next = !!flag;
  if (paipuCleanMode === next) return;
  paipuCleanMode = next;
  renderPaipuLibrary();
}

function togglePaipuCleanMode() {
  paipuCleanMode = !paipuCleanMode;
  renderPaipuLibrary();
}

function setPaipuLibFilter(cat) {
  paipuLibFilter = cat;
  const sel = document.getElementById("plFilterSel");
  if (sel && sel.value !== cat) sel.value = cat;
  renderPaipuLibrary();
}

function togglePaipuExpand(entryId) {
  paipuLibExpandedId = (paipuLibExpandedId === entryId) ? null : entryId;
  renderPaipuLibrary();
}

function setPaipuSeat(entryId, seat) {
  paipuLibSeatByEntry[entryId] = seat;
  renderPaipuLibrary();
}

async function saveCurrentToLibrary() {
  const built = (typeof buildCurrentExportPayload === "function") ? buildCurrentExportPayload() : null;
  if (!built || !built.payload) {
    showToast("当前局面尚未就绪，稍后再存局");
    return;
  }
  const cat = activeTab === "puzzle" ? "puzzle" : "play";
  try {
    const res = await fetch("/api/paipu/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category: cat, payload: built.payload }),
    });
    if (!res.ok) throw new Error(await res.text());
    const d = await res.json();
    showToast(`已存局：${d.entry.title}`);
    await refreshPaipuLibrary();
  } catch (e) {
    console.error(e);
    showToast("存局失败：" + (e.message || e));
  }
}

async function deletePaipuEntry(entryId) {
  try {
    const res = await fetch(`/api/paipu/${encodeURIComponent(entryId)}`, { method: "DELETE" });
    if (!res.ok) throw new Error(await res.text());
    paipuLibEntries = paipuLibEntries.filter(e => e.id !== entryId);
    if (paipuLibExpandedId === entryId) paipuLibExpandedId = null;
    renderPaipuLibrary();
    showToast("已删除该牌谱");
  } catch (e) {
    showToast("删除失败：" + (e.message || e));
  }
}

async function openSavedDojoEntry(entryId, targetTab) {
  const ticket = beginSavedPuzzleOpen();
  let opening = false;
  try {
    const res = await fetch(`/api/paipu/file/${encodeURIComponent(entryId)}`);
    if (!res.ok) throw new Error(await res.text());
    const { payload } = await res.json();
    if (!savedPuzzleOpenCurrent(ticket)) return;
    // From here the import owns its generation and any conversion errors.
    opening = true;
    const tgt = targetTab === "play" ? "play" : "puzzle";
    switchTab(tgt, false);
    await applyImportedJson(payload, tgt);
  } catch (e) {
    if (!opening && !savedPuzzleOpenCurrent(ticket)) return;
    console.error(e);
    showToast("打开牌谱失败：" + (e.message || e));
  }
}

async function openSavedMajsoulEntry(entryId, mode, povSeat = null, itemIndex = null) {
  const ticket = beginSavedPuzzleOpen();
  try {
    const res = await fetch("/api/paipu/open_majsoul", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entry_id: entryId,
        mode,
        pov_seat: povSeat,
        item_index: itemIndex,
        wall_mode: "original",
      }),
    });
    if (!res.ok) throw new Error(await res.text());
    const job = await res.json();
    if (!savedPuzzleOpenCurrent(ticket)) return;
    if (mode === "play") {
      const saved=paipuLibEntries.find(e=>e.id===entryId);
      const bad=Array.isArray(saved?.seats) && saved.seats.find(s=>s?.seat===job.pov_seat)?.bads?.[itemIndex??0];
      await loadMajsoulPlayTurn(job.job_id, 0, "original",bad?.study_key);
      return;
    }
    await startMajsoulMistakeJob(job);
  } catch (e) {
    if (!savedPuzzleOpenCurrent(ticket)) return;
    console.error(e);
    showToast("打开雀魂牌谱失败：" + (e.message || e));
  }
}

function _isTenhouEntry(e) {
  return e.category === "majsoul" && (e.source === "tenhou" || String(e.room || "").startsWith("天凤"));
}

function _isDojoReviewEntry(e) {
  return e.category === "majsoul" && (e.source === "dojo" || String(e.room || "").startsWith("道场"));
}

function _shortDate(timeStr) {
  const s = String(timeStr || "").trim();
  const m = s.match(/(\d{2}-\d{2})/);
  return m ? m[1] : s;
}

function _shortKyokuTitle(title) {
  return String(title || "")
    .replace(/局/g, "")
    .replace(/\s*[·•]\s*第/g, " ")
    .replace(/第(\d+巡)/g, "$1")
    .trim();
}

function renderPaipuLibrary() {
  const listEl = document.getElementById("paipuLibList");
  if (!listEl) return;
  listEl.onclick = handlePaipuClick;
  if(typeof ReviewDesk!=="undefined")ReviewDesk.refresh();

  const cleanBtn = document.getElementById("plCleanBtn");
  if (cleanBtn) {
    cleanBtn.className = "fab-clean" + (paipuCleanMode ? " active" : "");
    cleanBtn.textContent = paipuCleanMode ? "完成" : "清理";
    cleanBtn.title = paipuCleanMode ? "退出清理模式" : "进入清理模式删除不需要的牌谱";
  }

  const cntAll = paipuLibEntries.length;
  const cntMs = paipuLibEntries.filter(e => e.category === "majsoul" && !_isTenhouEntry(e) && !_isDojoReviewEntry(e)).length;
  const cntTh = paipuLibEntries.filter(e => _isTenhouEntry(e)).length;
  const cntPz = paipuLibEntries.filter(e => e.category === "puzzle").length;
  const cntPl = paipuLibEntries.filter(e => e.category === "play" || _isDojoReviewEntry(e)).length;

  const sel = document.getElementById("plFilterSel");
  if (sel && sel.options.length === 5) {
    sel.options[0].text = `全部 (${cntAll})`;
    sel.options[1].text = `雀魂 (${cntMs})`;
    sel.options[2].text = `天凤 (${cntTh})`;
    sel.options[3].text = `何切 (${cntPz})`;
    sel.options[4].text = `全局 (${cntPl})`;
  }

  const shown = paipuLibFilter === "all"
    ? paipuLibEntries
    : paipuLibFilter === "tenhou"
      ? paipuLibEntries.filter(e => _isTenhouEntry(e))
      : paipuLibFilter === "majsoul"
        ? paipuLibEntries.filter(e => e.category === "majsoul" && !_isTenhouEntry(e) && !_isDojoReviewEntry(e))
        : paipuLibFilter === "play"
          ? paipuLibEntries.filter(e => e.category === "play" || _isDojoReviewEntry(e))
          : paipuLibEntries.filter(e => e.category === paipuLibFilter);

  if (!shown.length) {
    listEl.innerHTML = `<div class="pl-empty">
      暂无此类牌谱。<br>
      · 点击右下角 <b>存局</b> 可保存当前何切或全局进度<br>
      · 雀魂 / 天凤复盘牌谱时会自动归档至此<br>
      · 支持直接拖入 JSON 文件导入
    </div>`;
    return;
  }

  listEl.innerHTML = shown.map(e => {
    const dtStr = paipuHtml(_shortDate(e.time_str));
    const busy = paipuRescoring.has(e.id);
    const disabled = busy ? "disabled" : "";
    const delBtn = paipuCleanMode
      ? `<button class="pl-del-x" data-action="delete" title="删除该牌谱" ${disabled}>×</button>`
      : "";

    if (e.category === "majsoul") {
      const scoreModel = e.model_tag || "旧版存档（未标记模型）";
      const current = currentReplayScores(e);
      const isOpen = paipuLibExpandedId === e.id;
      const seats = Array.isArray(e.seats) ? e.seats.filter(s=>Number.isInteger(s?.seat)) : [];
      // The list always represents the saved point of view. Seat switches
      // affect the expanded score and mistake list together.
      const pov = seats.find(s => s.seat === e.pov_seat) || e;
      const activeSeat = isOpen ? (paipuLibSeatByEntry[e.id] ?? e.pov_seat) : e.pov_seat;
      const sObj = seats.find(s => s.seat === activeSeat) || seats[0] || { seat: e.pov_seat ?? 0, bads: [], bad_count: 0 };
      const bads = Array.isArray(sObj.bads) ? sObj.bads : [];
      let badsHtml = "";
      if (isOpen) {
        const updated = currentReplayLedger(e);
        const button = `<button class="pl-mini-btn green" data-action="rescore" ${disabled}
          title="使用 ${PRISM_REVIEW_MODEL} 更新四家评分和错题，保留原始牌谱">${busy ? "评分中…" : "用 Prism 重新评分"}</button>`;
        const rescore = updated && !busy ? "" : `
          <div class="pl-bad-row" title="当前评分模型 · ${paipuHtml(scoreModel)}">
            <span aria-live="polite">${busy ? "正在计算四家评分…" : current ? "旧版记录，重评可更新结算与复习分类" : "手动重评会更新四家操作分和错题"}</span>
            ${button}
          </div>`;
        const seatPills = seats.map(s =>
          `<button class="pl-seat-pill ${s.seat === sObj.seat ? "active" : ""}" data-action="seat" data-seat="${Number(s.seat)}">${paipuHtml(s.rank)}位 ${paipuHtml(String(s.name || ("席" + s.seat)).slice(0, 5))}(${paipuHtml(s.bad_count)})</button>`
        ).join("");
        const rows = bads.length
          ? bads.map((b, bi) => {
            if(!b || typeof b!=="object") return "";
            // Only the gap is archived. Its scale is known for tagged Prism records,
            // even if the older match score used a different aggregation.
            const prism = e.model_tag === PRISM_REVIEW_MODEL;
            const rating = candidateRating(b.q_loss, 0, !prism);
            return `
              <div class="pl-bad-row">
                <span class="pl-bad-txt" title="${paipuHtml(b.label)} ${paipuHtml(b.turn)}巡：实打 ${paipuHtml(b.actual)} → AI ${paipuHtml(b.best)}">
                  <b>${paipuHtml(b.label)} ${paipuHtml(b.turn)}巡</b> ${paipuHtml(b.actual)}→${paipuHtml(b.best)}
                </span>
                <span style="color:#f87171;white-space:nowrap;" title="${paipuHtml(rating.tip)}">${prism ? "单手分 " : ""}${paipuHtml(rating.text)}</span>
                <button class="pl-mini-btn gold" data-action="puzzle" data-seat="${Number(sObj.seat)}" data-index="${bi}" ${disabled}>何切</button>
                <button class="pl-mini-btn green" data-action="play" data-seat="${Number(sObj.seat)}" data-index="${bi}" ${disabled}>接管</button>
              </div>`;
          }).join("")
          : `<div style="font-size:11px;color:#7fa699;padding:4px 2px;">${current && !sObj.decisions ? "该视角暂无可评分的决策" : "该视角本场无恶手"}</div>`;
        const associate = e.converted && (e.report_key || String(e.ms_uuid).startsWith("review-"))
          ? '<button class="pl-mini-btn" data-action="associate" title="在上方粘贴同一局的分享地址，再点这里。仅保存在本机。">' +
            (e.report_key ? "更改关联" : "关联链接") + "</button>" : "";
        const sourceNote = e.converted
          ? '<div class="pl-converted">' + (e.seat_detected ? "" : "未识别视角，请选择座位。") +
            "转换牌谱仅重建已知摸牌，未知牌山由本机补全。" + associate + "</div>" : "";
        const standing = _isTenhouEntry(e) || _isDojoReviewEntry(e) ? "" :
          `<details class="rk-history" data-seat="${Number(sObj.seat)}"><summary>顺位回顾</summary></details>`;
        badsHtml = `<div class="pl-bads-box">${sourceNote}${rescore}<div class="pl-seat-pills">${seatPills}</div>${renderSeatStats(sObj, current, updated && !busy ? button : "")}${standing}${rows}</div>`;
      }
      const isTenhou = _isTenhouEntry(e);
      const isDojo = _isDojoReviewEntry(e);
      const badgeCls = isDojo ? "pl" : (isTenhou ? "th" : "ms");
      const badgeTxt = isDojo ? "全局" : (isTenhou ? "天凤" : "雀魂");
      const fullTip = `${e.room || badgeTxt} · ${e.rank ?? "—"}位 ${e.score ?? "—"} · 操作 ${replayScoreLabel(e)} · 运气分 ${replayLuckLabel(pov)} · 恶手 ${e.bad_count ?? "—"} · ${e.time_str || ""} · ${scoreModel}`;
      return `<div class="pl-item pl-item-row${paipuCleanMode ? " clean-mode" : ""}" data-entry-id="${paipuHtml(e.id)}">
        <div class="pl-row-main">
          <span class="pl-badge ${badgeCls}">${badgeTxt}</span>
          <span class="pl-row-info" title="${paipuHtml(fullTip)}">
            ${dtStr ? `<span class="pl-row-date">${dtStr}</span><span class="pl-row-dot">·</span>` : ""}<b>${paipuHtml(e.rank ?? "—")}位 ${paipuHtml(e.score ?? "—")}</b>
          </span>
          <span class="pl-item-btns">
            ${sObj.bad_count > 0 ? `<button class="pl-mini-btn gold" data-action="mistakes" data-seat="${Number(sObj.seat)}" ${disabled}>错题(${paipuHtml(sObj.bad_count)})</button>` : ""}
            <button class="pl-mini-btn" data-action="expand">${isOpen ? "收起▴" : "详情▾"}</button>
            ${delBtn}
          </span>
        </div>
        ${isOpen ? badsHtml : renderScorePair(pov, current)}
      </div>`;
    }

    const isPz = e.category === "puzzle";
    const shortT = paipuHtml(_shortKyokuTitle(e.title || e.filename));
    const subTxt = String(e.subtitle || "").trim();
    const fullTip = `${e.title || e.filename}${subTxt ? " · " + subTxt : ""} · ${e.time_str || ""}`;
    return `<div class="pl-item pl-item-row${paipuCleanMode ? " clean-mode" : ""}" data-entry-id="${paipuHtml(e.id)}">
      <div class="pl-row-main">
        <span class="pl-badge ${isPz ? "pz" : "pl"}">${isPz ? "何切" : "全局"}</span>
        <span class="pl-row-info" title="${paipuHtml(fullTip)}">
          ${dtStr ? `<span class="pl-row-date">${dtStr}</span><span class="pl-row-dot">·</span>` : ""}<b>${shortT}</b>${subTxt ? `<span class="pl-row-dot">·</span><span class="pl-row-sub">${paipuHtml(subTxt)}</span>` : ""}
        </span>
        <span class="pl-item-btns">
          ${isPz
            ? `<button class="pl-mini-btn gold" data-action="puzzle">重做</button>
               <button class="pl-mini-btn green" data-action="play">接管</button>`
            : `<button class="pl-mini-btn green" data-action="play">续局</button>
               <button class="pl-mini-btn gold" data-action="puzzle">何切</button>`}
          ${delBtn}
        </span>
      </div>
    </div>`;
  }).join("");
  if (typeof RankPanel !== "undefined") RankPanel.attachHistory(listEl);
}
