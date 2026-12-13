const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../static/js/placement.js");

function context(scores, {pov=0, wind="南", hand=4, east=false, honba=0, pot=0}={}) {
  return P.situation({
    round_label: wind + hand + "局", scores, oya:(hand - 1 - pov + 4)%4, honba, kyotaku:pot,
  }, {pov_seat:pov, game_mode:east ? "4p-red-east" : "4p-red-half"});
}

function win(ctx, winner, payer, label, deposit=false) {
  const pay = P.sheet(ctx,winner,payer).find(p=>p.label === String(label));
  assert.ok(pay, "missing payment " + label);
  return P.settle(ctx,winner,payer,pay,deposit);
}

test("standard ron and tsumo tiers keep 7700/11600 and round each payer independently", () => {
  const ctx = context([25000,25000,25000,25000]);
  // Distinct amounts in hundreds of points, through one yakuman.
  const childRon = [10,13,16,20,23,26,29,32,36,39,45,52,58,64,71,77,80,120,160,240,320];
  const dealerRon = [15,20,24,29,34,39,44,48,53,58,68,77,87,96,106,116,120,180,240,360,480];
  const small = [3,4,4,5,6,7,8,8,10,12,13,15,16,18,20,20,30,40,60,80];
  const big = [5,7,8,10,12,13,15,16,20,23,26,29,32,36,39,40,60,80,120,160];
  for (const [winner,ron] of [[0,childRon],[3,dealerRon]]) {
    assert.deepEqual(P.sheet(ctx,winner,1).map(p=>p.points), ron.map(x=>100*x));
    const draws = P.sheet(ctx,winner,winner);
    assert.deepEqual(draws.map(p=>p.big), big.map(x=>100*x));
    assert.deepEqual(draws.map(p=>p.small), (winner===3 ? big : small).map(x=>100*x));
    assert.deepEqual(draws.map(p=>p.points),big.map((x,i)=>100*(winner===3 ? 3*x : x+2*small[i])));
  }
});

test("all four POVs break ties by starting seat, including old boards without replay metadata", () => {
  const scores = [25000,25000,25000,25000];
  for (let pov=0; pov<4; pov++) {
    const expected = [0,1,2,3].map(s=>(s+4-pov)%4);
    const ctx = context(scores,{pov});
    assert.deepEqual(ctx.byRank,expected);
    assert.equal(ctx.rank,pov+1);
    const board = {scores,round_label:"南4局",oya:3-pov,honba:0,kyotaku:0};
    assert.deepEqual(P.situation(board),ctx);
    assert.equal(P.situation(board,{pov_seat:(pov+1)%4}),null);
  }
  assert.deepEqual(P.order([15000,35000,35000,15000],2),[2,1,3,0]);
});

test("unusable boards do not generate placement advice", () => {
  const board = {scores:[25000,25000,25000,25000],round_label:"东4局",oya:3,honba:0,kyotaku:0};
  for (const patch of [
    {scores:[25000,25000,25000]}, {scores:[25000,25000,25000,25001]},
    {scores:[25000,25000,25000,"25000"]}, {scores:[NaN,25000,25000,25000]},
    {round_label:"南5局"}, {round_label:""}, {oya:4}, {oya:-1}, {honba:-1}, {kyotaku:1.1},
  ]) assert.equal(P.situation({...board,...patch}),null);
  assert.equal(P.situation(null),null);
  assert.equal(P.situation(board,{pov_seat:"0"}),null);
  assert.equal(P.situation({...board,game_mode:"4p-red-east"}).last,4);
});

test("a 4000 point deficit has different direct, indirect and tsumo thresholds", () => {
  const ctx = context([18000,22000,34000,26000]);
  const t = P.thresholds(ctx,3);
  assert.equal(t.tsumo.label,"800/1600"); // 3200 gained and 800 paid by third
  assert.deepEqual(t.opponents.map(o=>[o.seat,o.rank,o.ron.points,o.danger]),
    [[2,1,4500,null],[3,2,4500,null],[1,3,2000,null]]);
  // Third is now the dealer and pays the bigger share on a self-draw.
  assert.equal(P.thresholds(context([18000,34000,26000,22000]),3).tsumo.label,"700/1300");
  // Third is starting East. A tied score no longer passes that seat.
  const late = P.thresholds(context([18000,34000,26000,22000],{pov:1}),3);
  assert.equal(late.opponents[2].ron.points,2300);
  assert.equal(late.tsumo.label,"1000/2000");
});

test("hitting second may be enough to leave fourth even without passing third", () => {
  const ctx = context([20000,21500,21600,36900]);
  assert.equal(P.minimum(ctx,0,2,3).points,1000);
  assert.equal(P.minimum(ctx,0,2,2).points,1600);
  assert.deepEqual(win(ctx,0,2,1000).scores,[21000,21500,20600,36900]);
  const large = context([1000,1800,1900,95300]);
  assert.equal(P.minimum(large,0,3,1),null);
  assert.equal(P.minimum(large,0,0,1),null);
});

test("honba and table sticks are counted once, and a winner recovers their new stick", () => {
  const ctx = context([18000,22000,33000,26000],{honba:2,pot:1});
  const t = P.thresholds(ctx,3);
  // Direct 1000 moves the gap by 2*(1000+600)+1000 = 4200.
  assert.deepEqual(t.opponents.map(o=>o.ron.points),[2600,2600,1000]);
  assert.equal(t.tsumo.label,"500/1000");
  for (const deposit of [true,false]) {
    assert.deepEqual(win(ctx,0,1,1300,deposit).scores,[20900,20100,33000,26000]);
    assert.deepEqual(win(ctx,0,0,"500/1000",deposit).scores,[21600,21300,32300,24800]);
  }
  assert.deepEqual(win(ctx,3,3,"3900 全",true).scores,[12900,17900,28900,40300]);
  assert.deepEqual(ctx.scores,[18000,22000,33000,26000]);
});

test("defending third changes with the payee, the pot and a successful riichi declaration", () => {
  const ctx = context([22000,18000,34000,26000]);
  const danger = deposit=>P.thresholds(ctx,2,deposit).opponents.map(o=>[o.seat,o.danger.points]);
  assert.deepEqual(danger(false),[[2,4500],[3,4400],[1,2300]]);
  assert.deepEqual(danger(true),[[2,3200],[3,3400],[1,1300]]);
  assert.equal(win(ctx,1,0,2000).rank,3);
  assert.equal(win(ctx,1,0,2300).rank,4);
  assert.deepEqual(win(ctx,1,0,1300,true).scores,[19700,20300,34000,26000]);
  assert.equal(P.afterStick(context([20400,19400,33000,27200])),3);
  assert.equal(P.afterStick(context([20400,33000,27200,19400],{pov:1})),4);
});

test("normal exhaustive draw considers all eight tenpai patterns for each POV choice", () => {
  const tied = [25000,25000,25000,25000];
  assert.deepEqual(P.drawRanks(context(tied),true),[1]);
  assert.deepEqual(P.drawRanks(context(tied),false),[1,2,3,4]);
  assert.deepEqual(P.drawRanks(context(tied,{pov:3}),true),[1,2,3,4]);
  assert.deepEqual(P.drawRanks(context(tied,{pov:3}),false),[4]);
  const gap = [18000,22000,34000,26000];
  assert.deepEqual(P.drawRanks(context(gap),true),[3,4]);
  assert.deepEqual(P.drawRanks(context(gap,{pov:3}),true),[4]);
  assert.deepEqual(P.drawRanks(context(gap),false),[4]);
});

test("negative scores end the match, exact zero and a leader above 30000 do not stop an early hand", () => {
  const early = {wind:"东",hand:2};
  const ctx = context([31000,28000,1000,40000],early);
  assert.equal(win(ctx,0,2,1000).next,"下一局");
  assert.equal(win(ctx,1,3,1500).next,"庄家连庄");
  const bust = win(ctx,0,2,1300);
  assert.equal(bust.next,"击飞终局");
  assert.equal(bust.final,true);
});

test("single wins distinguish all-last, sudden death and the final extension hand", () => {
  for (const east of [true,false]) {
    const last = {east,wind:east?"东":"南"};
    const ext = {east,wind:east?"南":"西"};
    const tied = [25000,25000,25000,25000];
    const end = context(tied,last);
    assert.equal(win(end,0,1,1000).next,east?"南入":"西入");
    assert.equal(win(end,3,1,1500).next,"庄家连庄");
    assert.equal(win(end,3,1,5800).next,"庄家和止");
    assert.equal(win(context([29000,24000,24000,23000],last),0,1,1000).next,"终局");
    // Dealer ties original East on 30000. Losing the tiebreak prevents agari-yame.
    assert.equal(win(context([30000,21000,20500,28500],last),3,1,1500).next,"庄家连庄");
    const extended = context(tied,{...ext,hand:1});
    assert.equal(win(extended,1,2,1000).next,"延长继续");
    assert.equal(win(extended,0,1,1500).next,"庄家连庄");
    assert.equal(win(extended,0,1,5800).next,"终局");
    const cap = context(tied,ext);
    assert.equal(win(cap,0,1,1000).final,true);
    assert.equal(win(cap,3,1,1500).final,false);
  }
});

test("a late 1000-point win can finish third or fourth depending on who pays", () => {
  const ctx=context([8600,31200,49200,11000],{pov:2,honba:2});
  const hit=win(ctx,0,3,1000), side=win(ctx,0,2,1000);
  assert.deepEqual([hit.rank,side.rank,hit.scores[0],side.scores[0]],[3,4,10200,10200]);
  assert.ok(hit.final && side.final);
  assert.equal(P.minimum(ctx,0,0,3).label,"400/700");
  assert.equal(P.minimum(ctx,0,1,3).points,2000);
  assert.equal(P.minimum(ctx,0,3,3).points,1000);
  ctx.riichi[3]=true;
  assert.deepEqual(P.drawRanks(ctx,true),[4]); // Third is guaranteed tenpai too.
  assert.deepEqual(P.drawRanks(ctx,false,true),[]);
});

test("every single-win settlement conserves points and matches pairwise gaps in all orientations", () => {
  for (const pov of [0,1,2,3]) {
    const ctx = context([20000,22000,24000,32000],{pov,pot:2,honba:1});
    for (const w of [0,1,2,3]) for (const p of [0,1,2,3]) {
      for (const pay of P.sheet(ctx,w,p)) for (const stake of [false,true]) {
        const settled = P.settle(ctx,w,p,pay,stake);
        const deltas = [0,0,0,0];
        deltas[0] -= 1000*stake;
        deltas[w] += pay.points + 300 + 2000 + 1000*stake;
        if (p!==w) deltas[p] -= pay.points + 300;
        else for (const s of [0,1,2,3]) if (s!==w) {
          deltas[s] -= 100 + (s===ctx.dealer ? pay.big : pay.small);
        }
        const after = ctx.scores.map((n,s)=>n+deltas[s]);
        const ahead = [1,2,3].filter(s=>after[s]>after[0] || (after[s]===after[0] && pov+s>=4));
        assert.deepEqual(settled.scores,after);
        assert.equal(after.reduce((a,b)=>a+b),100000);
        assert.equal(settled.rank,1+ahead.length);
      }
    }
  }
});

function row(action_idx,counts,paired) {
  return {action_idx, perspective:"public", n_rollouts:counts.reduce((a,b)=>a+b),
    placement:{counts,paired}};
}

test("paired samples support current, empty and legacy archives without inventing missing ranks", () => {
  const a=row(0,[1,2,1,6],{107:[4,2]}), b=row(107,[2,2,2,4],{0:[2,4]});
  assert.deepEqual(P.paired(a,b),{x:4,y:2,n:10});
  assert.deepEqual(P.paired(b,a),{x:2,y:4,n:10});
  assert.doesNotThrow(()=>P.validateArchive({0:a,107:b}));
  assert.throws(()=>P.validateArchive({0:row(0,[1,2,1,6],{}),107:row(107,[2,2,2,4],{})}),/顺位/);
  const c=row(0,[0,0,0,0],{107:[0,0]}), d=row(107,[0,0,0,0],{0:[0,0]});
  assert.deepEqual(P.counts(c),[0,0,0,0]);
  assert.doesNotThrow(()=>P.validateArchive({0:c,107:d}));
  const legacy={action_idx:2,n_rollouts:10};
  assert.equal(P.counts(legacy),null);
  assert.equal(P.paired(a,legacy),null);
  assert.doesNotThrow(()=>P.validateArchive({2:legacy}));
});

test("malformed ranks and impossible paired observations cannot be imported", () => {
  const a = row(0,[1,2,1,6],{107:[4,2]}), b = row(107,[2,2,2,4],{0:[2,4]});
  for (const counts of [[1,2,1],[1,2,1,5],[1,-1,4,6],[1.5,1.5,1,6],["1",2,1,6],null]) {
    assert.equal(P.counts({...a,placement:{counts}}),null);
  }
  for (const bad of [
    {...b,perspective:"original"}, {...b,n_rollouts:9}, row(107,[2,2,2,5],{0:[2,4]}),
    row(107,[2,2,2,4],{}), row(107,[2,2,2,4],{0:[4,2]}),
    row(107,[2,2,2,4],{0:[2,4],107:[0,0]}), row(107,[2,2,2,4],{0:[2,4],999:[0,0]}),
    row(107,[2,2,1,5],{0:[2,4]}),
  ]) assert.throws(()=>P.validateArchive({0:a,107:bad}),/顺位/);
  for (const pair of [[-1,-3],[3.5,1.5],[7,5],[3,1,0]]) {
    const first=row(0,[1,2,1,6],{107:pair});
    const second=row(107,[2,2,2,4],{0:[...pair].reverse()});
    assert.equal(P.paired(first,second),null);
  }
  // Each option is fourth in 9/10 worlds. Two unique fourths on each
  // side would require 11 distinct worlds even though both totals match.
  const left=row(0,[1,0,0,9],{1:[2,2]}), right=row(1,[1,0,0,9],{0:[2,2]});
  assert.equal(P.paired(left,right),null);
});
