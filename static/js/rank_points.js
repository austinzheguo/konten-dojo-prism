// Four-player Mahjong Soul ranked tables, checked December 2026.
// Starting points and uma: https://mahjongsoul.com/news/46/
// Placement bonuses, room eligibility and Celestial orbs: https://game8.jp/jantama/631616
// Rounding: https://riichikit.com/zh-cn/blog/mahjong-soul-rank-points
const RankPoints = (() => {
  // Each pair is [East, South]. The numbers already include the placement uma.
  const topTwo = {
    铜: [[25, 10], [35, 15]],
    银: [[35, 15], [55, 25]],
    金: [[55, 25], [95, 45]],
    玉: [[70, 35], [125, 60]],
    王座: [[75, 35], [135, 65]],
  };
  const tiers = {
    初心: {rooms: ["铜"], last: [[-15, -15], [-15, -15], [-15, -15]]},
    雀士: {rooms: ["铜", "银"], last: [[-25, -35], [-35, -55], [-45, -75]]},
    雀杰: {rooms: ["银", "金"], last: [[-55, -95], [-65, -115], [-75, -135]]},
    雀豪: {rooms: ["金", "玉"], last: [[-95, -180], [-105, -195], [-115, -210]]},
    雀圣: {rooms: ["玉", "王座"], last: [[-125, -225], [-135, -240], [-145, -255]]},
  };
  const ranks = new Map();
  for (const [tier, config] of Object.entries(tiers)) {
    config.last.forEach((last, i) => ranks.set(tier + (i + 1), {rooms: config.rooms, last}));
  }
  ranks.set("魂天", {rooms: ["王座"]});
  const levels = Object.freeze([...ranks.keys()]);

  function rooms(level) {
    return ranks.get(level)?.rooms.slice() ?? [];
  }

  function table(level, room, east, allCelestial = false) {
    const rank = ranks.get(level);
    if (!rank?.rooms.includes(room) || typeof east !== "boolean" ||
        typeof allCelestial !== "boolean") return null;
    if (level === "魂天") {
      const orbs = east ? [0.3, 0.1, -0.1, -0.3] : [0.5, 0.2, -0.2, -0.5];
      return allCelestial ? orbs.map(n => n * 2) : orbs;
    }
    if (allCelestial) return null;
    const format = east ? 0 : 1;
    return [...topTwo[room][format], -5, rank.last[format]];
  }

  // Match delta before promotion/demotion resets or account balance floors.
  // 初心1–3 and 雀士1 can lose points but cannot drop a level. Applying the
  // zero floor would require the player's pre-match balance.
  // https://riichikit.com/zh-tw/blog/mahjong-soul-rank-loss-reset
  function estimate(level, room, east, place, score, allCelestial = false) {
    if (!Number.isInteger(place) || place < 1 || place > 4 ||
        !Number.isSafeInteger(score) || score % 100 !== 0) return null;
    const base = table(level, room, east, allCelestial);
    if (!base) return null;
    if (level === "魂天") return base[place - 1];
    return base[place - 1] + Math.ceil((score - 25000) / 1000);
  }

  return Object.freeze({levels, rooms, table, estimate});
})();

if (typeof module !== "undefined" && module.exports) module.exports = RankPoints;
