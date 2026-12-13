// Turn a live hand's legal actions into click handlers without a network or browser.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function renderHand(hand, legal, drawn = true) {
  const clicks = [];
  const ctx = vm.createContext({
    busy: false,
    document: {
      addEventListener() {},
      getElementById: () => ({ classList: { remove() {} } }),
    },
    playPanels: { hint: false },
    gState: {
      difficulties: [], human_hand: hand, has_drawn_gap: drawn,
      legal_actions: legal.map(a => ({ kind: "discard", ...a })),
    },
    renderSharedTable() {},
    syncRevealHandsBtn() {},
    tileHtml(pai, size, css, handler) { clicks.push(handler); return ""; },
  });
  const src = fs.readFileSync(path.join(__dirname, "../static/js/play.js"), "utf8");
  vm.runInContext(src, ctx, { filename: "play.js" });
  ctx.renderLiveEvalPanel = ctx.renderHintPanel = ctx.renderUkeirePanel = () => {};
  ctx.render();
  return clicks;
}

test("hand and drawn copies use their own actions even if listed in reverse", () => {
  const moves = [
    { tile: "9s", idx: 13, tsumogiri: true },
    { tile: "9s", idx: 8, tsumogiri: false },
  ];
  for (const legal of [moves, moves.slice().reverse()]) {
    assert.deepEqual(renderHand(["9s", "9s", "9s"], legal), ["doAction(8)", "doAction(8)", "doAction(13)"]);
  }
});

test("a forced draw discard cannot be applied by clicking a concealed copy", () => {
  assert.deepEqual(renderHand(["F", "F"], [{ tile: "F", idx: 0, tsumogiri: true }]), ["", "doAction(0)"]);
});

test("post-call hand discards and pre-update action lists remain playable", () => {
  assert.deepEqual(renderHand(["5m", "5mr"], [
    { tile: "5m", idx: 3, tsumogiri: false }, { tile: "5mr", idx: 7, tsumogiri: false },
  ], false), ["doAction(3)", "doAction(7)"]);
  assert.deepEqual(renderHand(["F", "F"], [{ tile: "F", idx: 5 }]), ["doAction(5)", "doAction(5)"]);
});
