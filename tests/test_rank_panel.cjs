const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function panel(stored = null) {
  const ctx = vm.createContext({
    localStorage:{getItem:()=>JSON.stringify(stored)},
    paipuHtml:value=>String(value).replaceAll("<","&lt;").replaceAll(">","&gt;"),
  });
  for (const filename of ["placement.js","rank_points.js","rank_panel.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,"../static/js",filename),"utf8"),ctx,{filename});
  }
  return vm.runInContext("RankPanel",ctx);
}

const data = {
  final_scores:[21000,22000,23000,34000],
  levels:["雀豪2",null,"雀豪1","雀豪2"],
  grading:[-199,null,0,134],
  rounds:[{idx:6,label:"南3局",start:[24000,19000,23000,34000],end:[21000,22000,23000,34000],winners:[1],loser:0}],
};
const entry = {room:"玉之间 · 半庄"};

test("recorded grade, perspective and first mistake follow the selected player",()=>{
  const view=panel();
  const html=view.timeline(data,entry,{seat:0,bads:[{round_idx:3},{round_idx:6},{round_idx:6}]});
  assert.match(html,/牌谱记录 雀豪2 · -199 pt/);
  assert.match(html,/落四 1 次 · 脱四 0 次/);
  assert.match(html,/放铳.*-3000.*2→4/s);
  assert.match(html,/data-seat="0" data-index="1"/);
  const other=view.timeline(data,entry,{seat:1,bads:[]});
  assert.match(other,/按雀豪1估算 · -8 pt/);
  assert.match(other,/脱四 1 次/);
  assert.doesNotMatch(other,/data-action/);
  assert.match(view.timeline(data,entry,{seat:2}),/牌谱记录 雀豪1 · 0 pt/);
});

test("an unknown room, length or incompatible preset must not fabricate a grade",()=>{
  const view=panel();
  for (const room of ["友人场","玉之间","银之间·东风"]) {
    assert.doesNotMatch(view.timeline(data,{room},{seat:1}),/估算|牌谱记录/);
  }
  const record={...data,rounds:[{...data.rounds[0],label:"<script>"}]};
  assert.doesNotMatch(view.timeline(record,entry,{seat:0}),/<script>/);
});

test("live final uses the relative bottom seat and separates orbs from ordinary points",()=>{
  const game={game_mode:"4p-red-half",game_over:{standings:[{seat:3,rank:1,score:40500},{seat:0,rank:4,score:9700}]}};
  assert.match(panel().final(game),/-195 pt/);
  assert.match(panel({level:"魂天",room:"王座",all:true}).final(game),/-1 魂珠/);
  assert.match(panel({level:"<i>",room:"王座",all:false}).final(game),/雀豪1/);
  game.game_mode="4p-red-east";
  assert.match(panel().final(game),/-110 pt/);
  assert.equal(panel().final({}),"");
});
