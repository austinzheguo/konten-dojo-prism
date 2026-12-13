const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {levels, rooms, table, estimate} = require("../static/js/rank_points.js");

test("all four-player ranks expose their eligible rooms in order", () => {
  const allowed = [["铜"], ["铜", "银"], ["银", "金"], ["金", "玉"], ["玉", "王座"], ["王座"]];
  assert.deepEqual(levels, [
    "初心1", "初心2", "初心3", "雀士1", "雀士2", "雀士3", "雀杰1", "雀杰2",
    "雀杰3", "雀豪1", "雀豪2", "雀豪3", "雀圣1", "雀圣2", "雀圣3", "魂天",
  ]);
  levels.forEach((level, i) => {
    const expected = allowed[Math.floor(i / 3)];
    assert.deepEqual(rooms(level), expected);
    for (const room of ["铜", "银", "金", "玉", "王座"]) {
      if (!expected.includes(room)) assert.equal(table(level, room, false), null);
    }
  });
});

test("ordinary placement totals equal uma plus room bonuses and level penalties", () => {
  // Independent room bonuses and rank penalties before adding [+15,+5,-5,-15].
  const byRoom = ["铜", "银", "金", "玉", "王座"];
  for (const east of [true, false]) {
    const first = east ? [10, 20, 40, 55, 60] : [20, 40, 80, 110, 120];
    const second = east ? [5, 10, 20, 30, 30] : [10, 20, 40, 55, 60];
    const penalty = east
      ? [0, 0, 0, 10, 20, 30, 40, 50, 60, 80, 90, 100, 110, 120, 130]
      : [0, 0, 0, 20, 40, 60, 80, 100, 120, 165, 180, 195, 210, 225, 240];
    levels.slice(0, -1).forEach((level, i) => {
      for (const room of rooms(level)) {
        const j = byRoom.indexOf(room);
        const expected = [15 + first[j], 5 + second[j], -5, -15 - penalty[i]];
        assert.deepEqual(table(level, room, east), expected);
        expected.forEach((base, k) => {
          assert.equal(estimate(level, room, east, k + 1, 25000), base);
        });
      }
    });
  }
});

test("raw scores round toward positive infinity, including negative final scores", () => {
  assert.equal(estimate("雀圣3", "玉", false, 1, 32200), 133);
  assert.equal(estimate("雀圣3", "玉", false, 3, 24100), -5);
  assert.equal(estimate("雀圣3", "玉", false, 3, 24000), -6);
  assert.equal(estimate("雀豪1", "金", false, 4, -1200), -206);
  assert.equal(estimate("雀豪1", "玉", false, 4, 0), -205);
});

test("no-demotion protection does not erase an individual match loss", () => {
  assert.equal(estimate("初心3", "铜", true, 4, 15000), -25);
  assert.equal(estimate("雀士1", "银", false, 4, 15000), -45);
});

test("Celestial orbs depend only on placement, length and all-Celestial status", () => {
  for (const east of [true, false]) {
    assert.deepEqual(table("魂天", "王座", east), east
      ? [0.3, 0.1, -0.1, -0.3] : [0.5, 0.2, -0.2, -0.5]);
    assert.deepEqual(table("魂天", "王座", east, true), east
      ? [0.6, 0.2, -0.2, -0.6] : [1, 0.4, -0.4, -1]);
  }
  assert.equal(estimate("魂天", "王座", false, 1, 70200), 0.5);
  assert.equal(estimate("魂天", "王座", true, 4, -8000, true), -0.6);
});

test("invalid level, room, format and score inputs cannot silently change rules", () => {
  for (const bad of ["雀圣", "雀豪4", "constructor", {}, undefined]) {
    assert.deepEqual(rooms(bad), []);
    assert.equal(table(bad, "玉", false), null);
  }
  for (const bad of ["false", 1, null, undefined]) {
    assert.equal(table("雀圣1", "玉", bad), null);
  }
  for (const bad of [0, 5, 1.5, "2", NaN, null]) {
    assert.equal(estimate("雀豪1", "金", true, bad, 30000), null);
  }
  for (const bad of [NaN, Infinity, null, undefined, "24000", 250.5, 15701]) {
    assert.equal(estimate("雀豪1", "金", true, 4, bad), null);
  }
  assert.equal(estimate("雀杰1", "王座", true, 1, 31000), null);
  assert.equal(table("雀圣1", "王座", true, true), null);
  assert.equal(table("魂天", "王座", false, "0"), null);
});

test("browser script works independently and returned arrays cannot corrupt the lookup", () => {
  const ctx = vm.createContext({});
  const src = fs.readFileSync(path.join(__dirname, "../static/js/rank_points.js"), "utf8");
  vm.runInContext(src, ctx);
  assert.equal(vm.runInContext('RankPoints.estimate("雀豪1", "玉", false, 4, 9000)', ctx), -196);
  rooms("雀豪1").push("王座");
  table("雀豪1", "玉", false)[0] = 0;
  assert.deepEqual(rooms("雀豪1"), ["金", "玉"]);
  assert.deepEqual(table("雀豪1", "玉", false), [125, 60, -5, -180]);
});
