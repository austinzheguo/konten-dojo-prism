// One four-player hand, viewed from the bottom seat. No unknown tiles,
// predicted hands, model logits or subsequent rounds enter these calculations.
const Placement = (() => {
  const seats = [0, 1, 2, 3];
  const isSeat = s => Number.isInteger(s) && s >= 0 && s < 4;
  const up = n => Math.ceil(n / 100) * 100;
  const validScores = scores => Array.isArray(scores) && scores.length === 4 &&
    scores.every(n => Number.isSafeInteger(n) && n % 100 === 0 && Math.abs(n) <= 1000000);
  function order(scores, pov = 0) {
    return [...seats].sort((a,b) => scores[b] - scores[a] || (a+pov)%4 - (b+pov)%4);
  }
  function situation(board, replay) {
    const match = /^([东南西])([1-4])局/.exec(board?.round_label);
    if (!match || !isSeat(board.oya) || !validScores(board.scores) ||
        board.scores.some(n=>n<0) ||
        ![board.honba,board.kyotaku].every(n=>Number.isInteger(n) && n>=0 && n<=100)) return null;
    const hand = Number(match[2]);
    // For standard four-player logs the East 1 dealer is original seat 0.
    const pov = replay?.pov_seat ?? ((hand - 1 - board.oya + 4) % 4);
    if (!isSeat(pov) || (pov + board.oya) % 4 !== hand - 1) return null;
    const scores = board.scores.slice();
    const byRank = order(scores,pov);
    const east = (replay?.game_mode ?? board.game_mode) === "4p-red-east";
    const round = "东南西".indexOf(match[1]) * 4 + hand;
    const riichi = seats.map(s=>board.riichi_declared?.[s]===true);
    const payer = board.pending_riichi;
    const pending = isSeat(payer) && payer !== 0 && riichi[payer] && scores[payer]>=1000 ? payer : null;
    return {scores, pov, byRank, rank:byRank.indexOf(0)+1, east, riichi, pending,
      dealer: board.oya, honba:board.honba, pot:board.kyotaku, round, last:east?4:8};
  }

  // The declaration discard must pass the ron window before the stick is paid.
  function afterDeclaration(ctx) {
    if (!isSeat(ctx.pending)) return ctx;
    const scores=ctx.scores.slice();
    scores[ctx.pending]-=1000;
    const byRank=order(scores, ctx.pov);
    return {...ctx,scores,byRank,pot:ctx.pot+1,rank:byRank.indexOf(0)+1,pending:null};
  }

  // Enumerate standard values up through a single yakuman. 30fu 4han
  // and 60fu 3han stay below mangan. Round each payer separately.
  function payments(dealer, tsumo) {
    const bases = new Set([2000,3000,4000,6000,8000]);
    for (const fu of [20,25,30,40,50,60,70,80,90,100,110]) {
      for (let han=1; han<=4; han++) {
        if (fu===20 && (!tsumo || han<2)) continue;
        if (fu===25 && han<(tsumo?3:2)) continue;
        if (fu===110 && tsumo && han===1) continue;
        const base=fu*2**(han+2);
        if (base<2000) bases.add(base);
      }
    }
    const rows = new Map();
    for (const base of [...bases].sort((a,b)=>a-b)) {
      const small = up(base*(dealer?2:1)), big = up(base*2);
      const points = tsumo ? 2*small + big : up(base*(dealer?6:4));
      const label = tsumo ? (dealer ? small+" 全" : small+"/"+big) : String(points);
      rows.set(label, Object.freeze({small,big,points,label,tsumo}));
    }
    return Object.freeze([...rows.values()]);
  }
  const sheets = [payments(false,false),payments(false,true),payments(true,false),payments(true,true)];
  function sheet(ctx,winner,payer) {
    return sheets[2*Number(winner===ctx.dealer)+Number(winner===payer)];
  }
  // For an ordinary single win only. A player's new riichi deposit cancels
  // on a win, but goes to the other winner after a successful declaration.
  function settle(ctx, winner, payer, payment, deposit = false) {
    const scores = ctx.scores.slice();
    if (deposit) scores[0]-=1000;
    scores[winner]+=1000*(ctx.pot+Number(deposit));
    for (const seat of seats) {
      if (seat===winner || (payer!==winner && seat!==payer)) continue;
      const cost = payer===winner
        ? (seat===ctx.dealer?payment.big:payment.small)+ctx.honba*100
        : payment.points+ctx.honba*300;
      scores[seat]-=cost;
      scores[winner]+=cost;
    }
    const after=order(scores,ctx.pov);
    const lead=scores[after[0]]>=30000;
    let next;
    if (scores.some(n=>n<0)) next="击飞终局";
    else if (ctx.round>ctx.last && lead && (winner!==ctx.dealer || after[0]===winner)) next="终局";
    else if (winner===ctx.dealer) next=ctx.round===ctx.last && after[0]===winner && lead ? "庄家和止" : "庄家连庄";
    else if (ctx.round===ctx.last && !lead) next=ctx.east?"南入":"西入";
    else if (ctx.round===ctx.last+4 || (ctx.round>=ctx.last && lead)) next="终局";
    else next=ctx.round>ctx.last ? "延长继续" : "下一局";
    return {scores, rank:after.indexOf(0)+1, next, final:["击飞终局","终局","庄家和止"].includes(next)};
  }

  // Find the first actual payment tier that moves *past enough players*.
  // A direct hit on second can also cross third when the scores are clustered.
  function minimum(ctx,winner,payer,target,deposit=false) {
    return sheet(ctx,winner,payer).find(pay=>{
      const rank=settle(ctx,winner,payer,pay,deposit).rank;
      return winner===0 ? rank<=target : rank===4;
    }) ?? null;
  }
  function thresholds(ctx,target,deposit=false) {
    return {tsumo:minimum(ctx,0,0,target), opponents:seats.slice(1).map(s=>({
      seat:s, rank:ctx.byRank.indexOf(s)+1, ron:minimum(ctx,0,s,target),
      danger:ctx.rank===4 ? null : minimum(ctx,s,0,4,deposit),
    })).sort((a,b)=>a.rank-b.rank)};
  }
  function afterStick(ctx) {
    const scores = ctx.scores.slice();
    scores[0]-=1000;
    return order(scores,ctx.pov).indexOf(0)+1;
  }
  // Normal exhaustive draws. Count no probabilities here; each row is
  // a possible allocation of the 3000-point noten penalty.
  function drawRanks(ctx, tenpai, deposit=false) {
    const ranks = new Set();
    if (!tenpai && (deposit || ctx.riichi[0])) return [];
    for (let mask=Number(tenpai); mask<16; mask+=2) {
      const ready=seats.map(s=>Boolean(mask&(1<<s)));
      if (ctx.riichi.some((declared,s)=>declared && !ready[s])) continue;
      const count=ready.filter(Boolean).length;
      const scores=ctx.scores.map((n,s)=>count===0 || count===4 ? n :
        n + (ready[s]?3000/count:-3000/(4-count)));
      if (deposit) scores[0]-=1000;
      ranks.add(order(scores,ctx.pov).indexOf(0)+1);
    }
    return [...ranks].sort();
  }

  function counts(row) {
    const n=row?.n_rollouts, c=row?.placement?.counts;
    if (!Number.isSafeInteger(n) || n<0 || n>1000000 || !Array.isArray(c) || c.length!==4 ||
        !c.every(x=>Number.isInteger(x) && x>=0 && x<=n) || c.reduce((a,b)=>a+b,0)!==n) return null;
    return c;
  }
  function paired(a,b) {
    const ca=counts(a), cb=counts(b);
    if (!ca || !cb || a.n_rollouts!==b.n_rollouts ||
        a.perspective!==b.perspective || !["original","public"].includes(a.perspective)) return null;
    const pair=a.placement.paired?.[b.action_idx], reverse=b.placement.paired?.[a.action_idx];
    if (![pair,reverse].every(p=>Array.isArray(p) && p.length===2 && p.every(x=>Number.isInteger(x) && x>=0))) return null;
    const [x,y]=pair;
    if (x!==reverse[1] || y!==reverse[0] || x>ca[3] || y>cb[3] || ca[3]+y>a.n_rollouts ||
        ca[3]-x!==cb[3]-y) return null;
    return {x,y,n:a.n_rollouts};
  }
  function validateArchive(map) {
    const all=Object.entries(map).filter(([,row])=>row.placement!=null);
    for (const [id,row] of all) {
      const pairs=row.placement.paired;
      if (id!==String(row.action_idx) || !counts(row) || !pairs || typeof pairs!=="object" ||
          Array.isArray(pairs) || Object.keys(pairs).length!==all.length-1 ||
          !["original","public"].includes(row.perspective) ||
          Object.keys(pairs).some(key=>!Object.hasOwn(map,key) || key===String(row.action_idx) ||
             !paired(row,map[key]))) throw new Error("顺位存档的样本或配对计数不一致");
    }
  }
  return {order,situation,afterDeclaration,sheet,settle,minimum,thresholds,afterStick,drawRanks,counts,paired,validateArchive};
})();
if (typeof module!=="undefined" && module.exports) module.exports=Placement;
