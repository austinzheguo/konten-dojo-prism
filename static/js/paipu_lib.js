/* ===== Unified Right-Dock Paipu Manager ===== */
let paipuLibFilter = "all";
let paipuLibEntries = [];
let paipuLibExpandedId = null;
let paipuLibSeatByEntry = Object.create(null);
let paipuPendingRefreshOnFocus = false;
const PRISM_REVIEW_MODEL = "Epsilon-Prism v760";
const paipuRescoring = new Set();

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

async function importPaipuFromUrl() {
  const input = document.getElementById("plUrlInput");
  const btn = document.getElementById("plUrlBtn");
  const raw = (input ? input.value : "").trim();
  if (!raw) {
    showToast("请先粘贴天凤或雀魂牌谱链接");
    return;
  }

  // 1) Majsoul replay URL -> open in new tab so Tampermonkey passively captures & archives it
  if (/maj-soul|mahjongsoul/i.test(raw) && /paipu=/i.test(raw)) {
    const targetUrl = /^https?:\/\//i.test(raw) ? raw : ("https://" + raw);
    paipuPendingRefreshOnFocus = true;
    window.open(targetUrl, "_blank", "noopener");
    if (input) input.value = "";
    showToast("已打开雀魂回放（需在当前浏览器登录一次并关闭无痕模式），加载后自动入库");
    return;
  }

  // 2) Tenhou replay URL or raw log ID -> fetch & review directly on backend
  const isTenhou = /tenhou\.net/i.test(raw) || /\d{10}gm-[0-9a-f]{4}-[0-9a-f]{4,}-[0-9a-f]{8}/i.test(raw);
  if (!isTenhou) {
    showToast("请粘贴天凤（tenhou.net）或雀魂牌谱链接");
    return;
  }

  if (btn) { btn.disabled = true; btn.textContent = "解析中..."; }
  try {
    const res = await fetch("/api/paipu/import_url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: raw }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.detail || `HTTP ${res.status}`);
    if (input) input.value = "";
    await refreshPaipuLibrary();
    if (d.entry && d.entry.id) {
      paipuLibExpandedId = d.entry.id;
      renderPaipuLibrary();
    }
    showToast(`天凤复盘完成：操作分 ${d.entry?.overall_play ?? "-"} · 恶手 ${d.entry?.bad_count ?? 0}`);
  } catch (e) {
    console.error("importPaipuFromUrl failed:", e);
    showToast(e.message || "拉取天凤牌谱失败");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "复盘"; }
  }
}

async function refreshPaipuLibrary() {
  try {
    const res = await fetch("/api/paipu/list?category=all");
    if (!res.ok) return;
    const d = await res.json();
    paipuLibEntries = Array.isArray(d.entries) ? d.entries : [];
    renderPaipuLibrary();
  } catch (e) {
    console.error("refreshPaipuLibrary failed:", e);
  }
}

async function rescorePaipuEntry(entryId) {
  const current = paipuLibEntries.find(e => e.id === entryId);
  if (current?.category !== "majsoul" || current.model_tag === PRISM_REVIEW_MODEL || paipuRescoring.has(entryId)) return;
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
  try {
    const res = await fetch(`/api/paipu/file/${encodeURIComponent(entryId)}`);
    if (!res.ok) throw new Error(await res.text());
    const { payload } = await res.json();
    const tgt = targetTab === "play" ? "play" : "puzzle";
    switchTab(tgt);
    await applyImportedJson(payload, tgt);
  } catch (e) {
    console.error(e);
    showToast("打开牌谱失败：" + (e.message || e));
  }
}

async function openSavedMajsoulEntry(entryId, mode, povSeat = null, itemIndex = null) {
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
    if (mode === "play") {
      await loadMajsoulPlayTurn(job.job_id, 0, "original");
      return;
    }
    await startMajsoulMistakeJob(job);
  } catch (e) {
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
      const isOpen = paipuLibExpandedId === e.id;
      const seats = e.seats || [];
      const activeSeat = (paipuLibSeatByEntry[e.id] !== undefined)
        ? paipuLibSeatByEntry[e.id]
        : (e.pov_seat || 0);
      const sObj = seats.find(s => s.seat === activeSeat) || seats[0] || { seat: 0, bads: [], bad_count: 0 };
      const bads = sObj.bads || [];
      let badsHtml = "";
      if (isOpen) {
        const rescore = e.model_tag === PRISM_REVIEW_MODEL ? "" : `
          <div class="pl-bad-row" title="当前评分模型 · ${paipuHtml(scoreModel)}">
            <span aria-live="polite">${busy ? "正在计算四家评分…" : "重评前沿用旧版评分"}</span>
            <button class="pl-mini-btn green" data-action="rescore" ${disabled}
              title="使用 ${PRISM_REVIEW_MODEL} 更新四家评分和错题">${busy ? "评分中…" : "用 Prism 重新评分"}</button>
          </div>`;
        const seatPills = seats.map(s =>
          `<button class="pl-seat-pill ${s.seat === sObj.seat ? "active" : ""}" data-action="seat" data-seat="${Number(s.seat)}">${paipuHtml(s.rank)}位 ${paipuHtml(String(s.name || ("席" + s.seat)).slice(0, 5))}(${paipuHtml(s.bad_count)})</button>`
        ).join("");
        const rows = bads.length
          ? bads.map((b, bi) => `
              <div class="pl-bad-row">
                <span class="pl-bad-txt" title="${paipuHtml(b.label)} ${paipuHtml(b.turn)}巡：实打 ${paipuHtml(b.actual)} → AI ${paipuHtml(b.best)}">
                  <b>${paipuHtml(b.label)} ${paipuHtml(b.turn)}巡</b> ${paipuHtml(b.actual)}→${paipuHtml(b.best)} <span style="color:#f87171;" title="存档中该手与首选的评价差">差 ${Number(b.q_loss).toFixed(2)}</span>
                </span>
                <button class="pl-mini-btn gold" data-action="puzzle" data-seat="${Number(sObj.seat)}" data-index="${bi}" ${disabled}>何切</button>
                <button class="pl-mini-btn green" data-action="play" data-seat="${Number(sObj.seat)}" data-index="${bi}" ${disabled}>接管</button>
              </div>`).join("")
          : `<div style="font-size:11px;color:#7fa699;padding:4px 2px;">该视角本场无恶手</div>`;
        badsHtml = `<div class="pl-bads-box">${rescore}<div class="pl-seat-pills">${seatPills}</div>${rows}</div>`;
      }
      const isTenhou = _isTenhouEntry(e);
      const isDojo = _isDojoReviewEntry(e);
      const badgeCls = isDojo ? "pl" : (isTenhou ? "th" : "ms");
      const badgeTxt = isDojo ? "全局" : (isTenhou ? "天凤" : "雀魂");
      const fullTip = `${e.room || badgeTxt} · ${e.rank}位 ${e.score} · 操作 ${e.overall_play} · 恶手 ${e.bad_count} · ${e.time_str || ""} · ${scoreModel}`;
      return `<div class="pl-item pl-item-row${paipuCleanMode ? " clean-mode" : ""}" data-entry-id="${paipuHtml(e.id)}">
        <div class="pl-row-main">
          <span class="pl-badge ${badgeCls}">${badgeTxt}</span>
          <span class="pl-row-info" title="${paipuHtml(fullTip)}">
            ${dtStr ? `<span class="pl-row-date">${dtStr}</span><span class="pl-row-dot">·</span>` : ""}<b>${paipuHtml(e.rank)}位 ${paipuHtml(e.score)}</b><span class="pl-row-dot">·</span><b style="color:#fde68a;">${paipuHtml(e.overall_play)}分</b>
          </span>
          <span class="pl-item-btns">
            ${sObj.bad_count > 0 ? `<button class="pl-mini-btn gold" data-action="mistakes" data-seat="${Number(sObj.seat)}" ${disabled}>错题(${paipuHtml(sObj.bad_count)})</button>` : ""}
            <button class="pl-mini-btn" data-action="expand">${isOpen ? "收起▴" : "详情▾"}</button>
            ${delBtn}
          </span>
        </div>
        ${badsHtml}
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
}
