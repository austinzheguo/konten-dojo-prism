// Exercise the actual answer panel and snapshot round trip with no browser or GPU.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const nodes = Object.create(null);
const storage = new Map();
const ui = vm.createContext({
  window: { addEventListener() {} },
  document: {
    addEventListener() {},
    getElementById: id => nodes[id] ??= { style: {}, addEventListener() {} },
  },
  localStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v) },
  activeTab: "puzzle", console,
});
const run = src => vm.runInContext(src, ui);
for (const file of ["table.js", "puzzle.js", "paipu_lib.js", "app.js"]) {
  const src = fs.readFileSync(path.join(__dirname, "../static/js", file), "utf8");
  // Omit table mounting and network startup. Exercise the actual renderer.
  run(src.split('mountTableStage("playTableWrap"')[0]);
}
run("renderSharedTable = () => {}; showToast = () => {}");

test("toggle a replay between per-action points, percentage and gap without changing grades", async () => {
  const intent = {
    n_rollouts: 40, n_attempted: 40, wins: 4, deal_ins: 2, mean_win_points: 8000,
    mean_delta: 650, robust_ev: 400, robust_win_pts: 7300, win_rate: 10, deal_in_rate: 5,
  };
  await ui.applyImportedJson({
    model: "Epsilon-Prism v760", mode: "single", turn: 3,
    mortal_options: [
      { action_idx: 45, mjai_type: "none", letter:"A", label:"跳过", q:1, intent },
      { action_idx: 41, mjai_type: "pon", letter:"B", label:"碰", q:-0.49, is_actual:true,
        intent:{ ...intent, wins:0, win_rate:0, mean_win_points:null, mean_delta:-330 } },
    ],
  }, "puzzle");
  run('pzBestPick = "B"; pzRevealed = true; renderPuzzle()');
  const html = () => nodes.pzAnswerPanel.innerHTML;
  assert.match(html(), /100\.0 \/ 100/);
  assert.match(html(), /40\.2 \/ 100/);
  assert.match(html(), />\+650</);
  assert.match(html(), />-330</);
  assert.match(html(), />8000</);
  assert.match(html(), /打点 <b class="m-pts">—/);
  assert.doesNotMatch(html(), />7300<|较一选|旧折算 40/);
  ui.setPuzzleMetric("weight");
  assert.match(html(), /97\.6%/);
  assert.match(html(), /2\.4%/);
  ui.setPuzzleMetric("gap");
  assert.match(html(), /差 1\.49/);
  assert.equal(nodes.pzVerdictPill.textContent, "恶手");
  assert.equal(run("puzzlePractice.length"), 0);
  const data = JSON.parse(JSON.stringify(ui.buildCurrentExportPayload().payload));
  assert.deepEqual(data.mortal_options[0].intent, intent);
  await ui.applyImportedJson(data, "puzzle");
  run('pzBestPick = "A"; pzRevealed = true; renderPuzzle()');
  assert.match(html(), /已结算 40 盘 · 和 4 盘 · 铳 2 盘/);
  assert.equal(nodes.pzVerdictPill.textContent, "妙手");
});

test("old adjusted results are identified and incomplete samples are never wins", () => {
  assert.match(ui.renderRolloutMetrics({n_rollouts:20, robust_win_pts:3900, robust_ev:20}), /旧折算 20 盘/);
  assert.match(ui.renderRolloutMetrics({n_rollouts:0}), /暂无已结算样本/);
  assert.match(ui.renderRolloutMetrics({n_rollouts:9, n_attempted:10, mean_delta:0}), /排除 1 盘/);
  assert.equal(ui.rolloutSummary({1:{n_rollouts:80},9:{n_rollouts:20}},80).label,"20–80 盘/项");
  assert.doesNotMatch(ui.puzzleMetricControls("gap",true), /单手分/);
});

function freeSnapshot() {
  return {
    model: "Epsilon-Prism v760", score_version: "prism-v2", mode: "free",
    self: { hand: ["1m", "2m", "3m", "4m", "5m", "6m", "7m"] },
    replay: { seed: 12 }, ranked_count: 5, ranked_keys: [1, 2, 3, 4, 7],
    round: { seat_ranks: [3, 4, 1, 2] },
    mortal_options: [0, 0, -0.10, -0.20, -0.21, -0.25, -1].map((q, i) => ({
      action_idx: i + 1, pai: (i + 1) + "m", mjai_type: "dahai", label: "切 " + (i + 1) + "m",
      q, is_actual: i === 6, letter: String(i + 1),
      intent: i === 4 || i === 5 ? null : {
        n_rollouts: 80, mean_delta: 20, mean_delta_se: 40, wins: 2, deal_ins: 0,
        perspective: "public", win_rate: 2.5, deal_in_rate: 0, mean_win_points: 2000,
      },
    })),
  };
}

test("a near-top free discard outside the preview stays green, and a distant actual survives export", async () => {
  await ui.applyImportedJson(freeSnapshot(), "puzzle");
  ui.answerFreeAction(6);
  assert.equal(nodes.pzVerdictPill.textContent, "妙手");
  assert.match(nodes.pzHumanHand.innerHTML, /tile-opt-tag best">≈ 我/);
  assert.doesNotMatch(nodes.pzHumanHand.innerHTML, /tile-opt-tag wrong/);
  const html = nodes.pzAnswerPanel.innerHTML;
  assert.match(html, /同值首选/);
  assert.match(html, /近似首选/);
  assert.match(html, /实战视角/);
  assert.match(html, /收支标准误约 40/);
  assert.match(html, /未推演 · 点精算补齐/);
  assert.match(html, /明显失误/);
  const saved = JSON.parse(JSON.stringify(ui.buildCurrentExportPayload().payload));
  assert.deepEqual(saved.ranked_keys, [1,2,3,4,7]);
  assert.deepEqual(saved.round.seat_ranks, [3,4,1,2]);
  assert.equal(saved.mortal_options[0].intent.perspective, "public");
  assert.equal(saved.mortal_options[0].intent.mean_delta_se, 40);
  await ui.applyImportedJson(saved, "puzzle");
  assert.deepEqual(Array.from(run("pzData.ranked"), o => o.action_idx), [1,2,3,4,7]);
  delete saved.ranked_keys;
  await ui.applyImportedJson(saved, "puzzle");
  assert.equal(run("pzData.ranked.some(o => o.action_idx === 7 && o.is_actual)"), true);
  await assert.rejects(ui.applyImportedJson({...saved, ranked_keys: [2,2,55]}, "puzzle"), /推演选项/);
});

test("free reaction buttons have no dependency on Prism ranking", async () => {
  const input = { model: "Epsilon-Prism v760", mode: "free", mortal_options: [
    {action_idx:45, mjai_type:"none", label:"跳过", q:1},
    {action_idx:39, mjai_type:"chi", label:"吃 5m", consumed:["4m","6m"], q:0.5},
    {action_idx:38, mjai_type:"chi", label:"吃 3m", consumed:["1m","2m"], q:0.2},
    {action_idx:41, mjai_type:"pon", label:"碰", q:0},
  ] };
  await ui.applyImportedJson(input, "puzzle");
  const before = nodes.pzActionBar.innerHTML;
  for (const o of input.mortal_options) o.q = 1 - o.q;
  await ui.applyImportedJson(input, "puzzle");
  assert.equal(nodes.pzActionBar.innerHTML, before);
  assert.ok(before.indexOf("碰") < before.indexOf("跳过"));
  ui.answerFreeAction(39);
  assert.equal(nodes.pzVerdictPill.textContent, "可改进");
  assert.match(nodes.pzAnswerPanel.innerHTML, /picked-mid/);
});

test("deep analysis includes key zero, keeps perspectives separate, and restores the previous samples", async () => {
  const input = freeSnapshot();
  input.mortal_options[5].action_idx = 0;
  await ui.applyImportedJson(input, "puzzle");
  ui.answerFreeAction(0);
  let requested, timer;
  ui.setTimeout = cb => { timer = cb; return 1; };
  ui.clearTimeout = () => {};
  ui.fetch = async (path, request) => {
    if (path === "/api/puzzle_deep_analysis") {
      requested = JSON.parse(request.body);
      return {ok:true, json:async () => ({analysis_id:"deep_test", n_rollouts:500})};
    }
    assert.equal(path, "/api/puzzle_analysis/deep_test");
    const data = Object.fromEntries(requested.ranked.map(o => [o.action_idx,
      {perspective:requested.perspective, mean_delta:-70, n_rollouts:500}]));
    return {ok:true, json:async () => ({status:"ready", data})};
  };
  await ui.triggerDeepRollout();
  assert.equal(requested.picked_option_key, 0);
  assert.equal(requested.perspective, "public");
  assert.deepEqual(requested.ranked.map(o => o.action_idx), [1,2,3,4,0,7]);
  await timer();
  assert.doesNotMatch(nodes.pzAnswerPanel.innerHTML, /未推演/);
  await ui.triggerDeepRollout("original");
  assert.equal(requested.perspective, "original");
  assert.equal(run("pzData.analysis"), null);
  await timer();
  assert.equal(run("currentPerspective(pzData)"), "original");
  await ui.triggerDeepRollout("public");
  assert.equal(run("pzData.analysis[0].perspective"), "public");
  assert.equal(run("pzData.analysis[0].n_rollouts"), 500);
});

test("uncertainty is visible even with zero wins and missing simulations are not treated as completed", () => {
  assert.equal(ui.rateInterval95(0, 40), "0.0%–8.8%");
  assert.equal(ui.rateInterval95(40, 40), "91.2%–100.0%");
  assert.equal(ui.rateInterval95(0, 0), "—");
  const sample = ui.rolloutSummary({2:{n_rollouts:500}}, 500, [{action_idx:0},{action_idx:2}]);
  assert.equal(sample.min, 0);
  assert.match(sample.label, /缺 1 项/);
});

test("practice uses the requested format even when a call offers only two actions", async () => {
  const call = { model: "Epsilon-Prism v760", score_version: "prism-v2", stage_key: "call",
    requested_num_choices: 4, mortal_options: [
      {action_idx:45, mjai_type:"none", label:"跳过", q:1, letter:"A"},
      {action_idx:41, mjai_type:"pon", label:"碰", q:0, letter:"B"},
    ] };
  await ui.applyImportedJson(call, "puzzle");
  run("puzzlePractice = []");
  ui.answerPuzzle("B");
  assert.equal(run("puzzlePractice.length"), 0, "imports stay outside the practice window");
  run("pzData._imported = false; resetPuzzlePicks()");
  ui.answerPuzzle("B");
  assert.equal(run("puzzlePractice.length"), 1);
  assert.equal(run("puzzlePractice[0].modeN"), 4);
  assert.equal(run("summarizePractice(puzzlePractice).score"), 50);
  run("pzData.requested_num_choices = 2; resetPuzzlePicks()");
  ui.answerPuzzle("A");
  run("delete pzData.requested_num_choices; resetPuzzlePicks()");
  ui.answerPuzzle("A");
  assert.equal(run("puzzlePractice.length"), 1, "warmups and old two-choice questions stay unscored");
});

test("a pre-answer reveal survives hiding, navigation and export, but a later reveal is harmless", async () => {
  const input = { ...freeSnapshot(), hidden_hands: [[], [], [], []], ron_tiles:["2m"] };
  await ui.applyImportedJson(input, "puzzle");
  run("puzzlePractice = []; pzData._imported = false");
  ui.togglePuzzleHiddenHands();
  assert.match(nodes.pzHumanHand.innerHTML, /ron-danger/);
  ui.togglePuzzleHiddenHands();
  await ui.applyImportedJson(input, "puzzle");
  ui.prevPuzzle();
  ui.answerFreeAction(2);
  assert.equal(run("puzzlePractice.length"), 0);
  assert.match(nodes.pzAnswerPanel.innerHTML, /查看了暗牌，本题不计入/);
  const saved = JSON.parse(JSON.stringify(ui.buildCurrentExportPayload().payload));
  assert.equal(saved.assisted, true);
  await ui.loadPuzzle();
  run("pzData._imported = false");
  ui.answerFreeAction(2);
  ui.togglePuzzleHiddenHands();
  assert.equal(run("puzzlePractice.length"), 1);
  assert.equal(ui.buildCurrentExportPayload().payload.assisted, false);
  await ui.applyImportedJson(saved, "puzzle");
  assert.equal(run("pzData.assisted"), true);
  ui.togglePuzzleHiddenHands();
  assert.match(nodes.pzHumanHand.innerHTML, /ron-danger/);
});

test("a saved pon and added kan keep the called tile positions, including zero", async () => {
  await ui.applyImportedJson(freeSnapshot(), "puzzle");
  run(`pzData.board.melds[0] = [
    {type:"pon", tiles:["E","E","E"], called:"E", called_idx:0},
    {type:"kakan", tiles:["5p","5p","5pr","5p"], called:"5p", called_idx:1, added_idx:2}
  ]`);
  const saved = JSON.parse(JSON.stringify(ui.buildCurrentExportPayload().payload));
  assert.equal(saved.self.melds[0].called_idx, 0);
  await ui.applyImportedJson(saved, "puzzle");
  assert.equal(run("pzData.board.melds[0][1].called_idx"), 1);
  assert.equal(run("pzData.board.melds[0][1].added_idx"), 2);
});

test("the mistake queue and regular history stay aligned when going back and forward", async () => {
  await ui.applyImportedJson(freeSnapshot(), "puzzle");
  const base = JSON.parse(JSON.stringify(run("pzData")));
  run(`msJob = {job_id:"test", items:[{label:"东1"},{label:"东2"},{label:"东3"}]};
    pzStage = "riichi"; pzNumChoices = 4;`);
  ui.fetch = async (url, req) => {
    assert.equal(url, "/api/majsoul_load_turn");
    const { item_index } = JSON.parse(req.body);
    return { ok:true, json:async () => ({...base, mode:"single", majsoul_meta:{job_id:"test", item_index}}) };
  };
  await ui.loadMajsoulMistakeItem(0);
  ui.answerPuzzle("1");
  await ui.loadPuzzle();
  assert.equal(nodes.prevPzBtn.disabled, false);
  ui.answerPuzzle("2");
  ui.prevPuzzle();
  assert.match(nodes.msQueueBar.innerHTML, /1\/3 · 东1/);
  assert.equal(run("pzBestPick"), "1");
  await ui.loadPuzzle();
  assert.match(nodes.msQueueBar.innerHTML, /2\/3 · 东2/);
  assert.equal(run("pzBestPick"), "2");
  await ui.loadMajsoulMistakeItem(0);
  assert.equal(run("msJobIdx"), 0);
  ui.prevPuzzle();
  assert.equal(run("msJob"), null);
  assert.equal(nodes.pzChoiceSel.value, "0");
  await ui.loadPuzzle();
  assert.equal(nodes.pzChoiceSel.value, "4");
  assert.equal(nodes.pzScenarioSel.value, "riichi");
  assert.equal(run("msJobIdx"), 0);
  await ui.applyImportedJson(freeSnapshot(), "puzzle");
  assert.equal(nodes.msQueueBar.style.display, "none");
});

test("late puzzle and mistake responses cannot overwrite a newly imported question", async () => {
  for (const queue of [false, true]) {
    let release;
    ui.fetch = () => new Promise(resolve => { release = resolve; });
    if (queue) run('msJob = {job_id:"late", items:[{label:"东1"}]}');
    const pending = queue ? ui.loadMajsoulMistakeItem(0) : ui.loadPuzzle(true);
    await ui.applyImportedJson(freeSnapshot(), "puzzle");
    release({ok:true, json:async () => ({mode:"stale"})});
    await pending;
    assert.equal(run("pzData.mode"), "free");
    assert.equal(run("msJob"), null);
    assert.equal(nodes.genPuzzleBtn.disabled, false);
  }
});
