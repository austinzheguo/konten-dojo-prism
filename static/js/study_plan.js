// A review deck is made from the saved POV only. Switching the seat in a
// replay's detail view is deliberately independent of the player's scope.
const StudyPlan = (() => {
  const labels = Object.freeze({
    pressure:"受压切牌", riichi:"立直取舍", call:"鸣牌取舍", discard:"常规切牌",
    kan:"杠牌取舍", win:"和牌取舍", special:"九种九牌"
  });

  const validStats=t=>Number.isSafeInteger(t?.decisions) && t.decisions>0 &&
    Number.isSafeInteger(t.bad_count) && t.bad_count>=0 && t.bad_count<=t.decisions;

  function hasLedger(seat) {
    if (!seat?.by_topic || typeof seat.by_topic!=="object" || Array.isArray(seat.by_topic) ||
        !Array.isArray(seat.bads)) return false;
    let decisions=0,bad=0;
    for(const [id,t] of Object.entries(seat.by_topic)){
      if(!Object.hasOwn(labels,id) || !validStats(t)) return false;
      decisions+=t.decisions; bad+=t.bad_count;
    }
    // Check complete archived ledgers. Partial previews may lack aggregate counts.
    if (seat.decisions!==undefined && decisions!==seat.decisions) return false;
    if (seat.bad_count!==undefined) {
      if (seat.bad_count!==bad || bad!==seat.bads.length) return false;
      const left=new Map(Object.entries(seat.by_topic).map(([key,t])=>[key,t.bad_count]));
      for(const b of seat.bads) {
        if(!b || !left.get(b.topic) || !Number.isInteger(b.round_idx) || b.round_idx<0 ||
            !Number.isFinite(b.q_loss) || !b.actual || !b.best) return false;
        left.set(b.topic,left.get(b.topic)-1);
      }
    }
    return true;
  }

  function groups(entries) {
    const out=new Map(), candidates=[], seen=new Set();
    for (const e of entries) {
      if (e?.category!=="majsoul" || e.source!=="majsoul" || e.ruleset!=="mjsoul" ||
          !e.id || !Array.isArray(e.seats) || !Number.isInteger(e.pov_seat) ||
          e.pov_seat<0 || e.pov_seat>3) continue;
      const seat=e.seats.find(s=>s?.seat===e.pov_seat);
      if (!hasLedger(seat)) continue;
      const name=String(seat.name || e.pov_name || "").trim();
      const unknown=e.seat_detected===false || !name ||
        /^(?:玩家|席位?|player|AI|CPU|匿名|NoName|[ABCD])\s*\d*$/i.test(name);
      candidates.push({entry:e,seat,name,unknown});
    }
    // Existing archives may contain both a report and the matching native replay.
    // Prefer a known POV, then the native source. Different seats stay independent.
    candidates.sort((a,b)=>Number(a.unknown)-Number(b.unknown) ||
      Number(!!a.entry.converted)-Number(!!b.entry.converted) || b.entry.created_at-a.entry.created_at);
    for(const {entry:e,seat,name,unknown} of candidates) {
      const aliases=[e.ms_uuid,e.report_key].filter(Boolean).map(id=>e.pov_seat+"#"+id);
      aliases.push("entry:"+e.id);
      const duplicate=aliases.some(id=>seen.has(id));
      aliases.forEach(id=>seen.add(id));
      if(duplicate) continue;
      const key=unknown?"game:"+e.id:"name:"+name;
      if (!out.has(key)) out.set(key,{name:name||"未命名视角",unknown,games:[]});
      out.get(key).games.push({entry:e,seat});
    }
    const result=[...out.values()];
    for (const g of result) g.games.sort((a,b)=>b.entry.created_at-a.entry.created_at);
    return result.sort((a,b)=>Number(a.unknown)-Number(b.unknown)||b.games.length-a.games.length);
  }

  function summarize(games,progress,day) {
    const map=new Map(), tasks=[], seen=new Set();
    let n=0, bad=0, today=0, good=0, helped=0;
    for (const {entry:e,seat} of games) {
      for (const [id,stats] of Object.entries(seat?.by_topic || {})) {
        if (!Object.hasOwn(labels,id) || !validStats(stats)) continue;
        if (!map.has(id)) map.set(id,{id,n:0,bad:0,games:0,ready:0});
        const t=map.get(id);
        n+=stats.decisions; t.n+=stats.decisions;
        bad+=stats.bad_count; t.bad+=stats.bad_count;
        if(stats.bad_count) t.games++;
      }
      for (const b of Array.isArray(seat?.bads)?seat.bads:[]) {
        const key=b?.study_key;
        if (typeof key!=="string" || !key || seen.has(key) || !Object.hasOwn(labels,b.topic) ||
            !validStats(seat.by_topic?.[b.topic]) || !Number.isInteger(b.round_idx) ||
            b.round_idx<0 || !Number.isFinite(b.q_loss)) continue;
        seen.add(key);
        const row=progress[key], ready=!row || row.due<=day;
        if (row?.last===day) {
          if (row.verdict==="assisted") helped++;
          else {today++; if(row.verdict==="ok") good++;}
        }
        if (ready && map.has(b.topic)) map.get(b.topic).ready++;
        tasks.push({key,entry_id:e.id,round:b.round_idx,topic:b.topic,late:!!b.avoid_four,
                    label:b.label,turn:b.turn,gap:b.q_loss,row,ready});
      }
    }
    const topics=[...map.values()];
    // Do not label a single difficult position as a recurring weakness.
    const stable=t=>t.games>=2 && t.n>=20;
    topics.sort((a,b)=>Number(stable(b))-Number(stable(a)) ||
      (stable(a) ? b.bad/b.n-a.bad/a.n : 0) || b.bad-a.bad || b.n-a.n);
    const focus=topics.find(stable)?.id;
    const due=tasks.filter(t=>t.row && t.ready).length;
    const fresh=tasks.filter(t=>!t.row).length;
    const next=tasks.filter(t=>!t.ready).map(t=>t.row.due).sort()[0];
    return {n,bad,topics,tasks,focus,today,good,helped,due,fresh,next};
  }

  function history(tasks) {
    const counts=new Map();
    let attempts=0, good=0, helped=0;
    for(const {topic:id,row} of tasks) {
      if(!row)continue;
      if(!counts.has(id)) counts.set(id,{id,attempts:0,good:0,streaks:0,cards:0});
      const c=counts.get(id);
      c.attempts+=row.attempts;
      c.good+=row.good;
      c.cards++;
      if(row.streak>=2)c.streaks++;
      attempts+=row.attempts;
      good+=row.good;
      helped+=row.assisted;
    }
    return {attempts,good,helped,groups:[...counts.values()]};
  }

  function plan(report,topic,mode,limit) {
    const items=report.tasks.filter(t=>t.ready &&
      (topic==="all" || (topic==="late" ? t.late : t.topic===topic)) &&
      (mode==="all" || (mode==="due" ? !!t.row : !t.row)));
    const priority=(a,b)=>Number(!!b.row)-Number(!!a.row) ||
      (a.row?.due||"").localeCompare(b.row?.due||"") ||
      (b.row?.misses||0)-(a.row?.misses||0) ||
      Number(b.topic===report.focus)-Number(a.topic===report.focus);
    items.sort((a,b)=>priority(a,b) || b.gap-a.gap);
    // Pick the best eligible turn of each hand before interleaving replays.
    // A second turn in the same game must never lose its earlier due date.
    const selected=[], used=new Set();
    for(let i=0; i<items.length && selected.length<limit;){
      const first=items[i], waves=[], depth=new Map();
      do {
        const t=items[i++], id=t.entry_id, key=id+"#"+t.round;
        if(used.has(key)) continue;
        used.add(key);
        const level=depth.get(id)||0;
        depth.set(id,level+1);
        (waves[level]??=[]).push(t);
      } while(i<items.length && priority(first,items[i])===0);
      for(const wave of waves) {
        for(const t of wave) {
          selected.push(t);
          if(selected.length===limit) return selected;
        }
      }
    }
    return selected;
  }
  return {labels,groups,summarize,plan,history,hasLedger};
})();
if(typeof module!=="undefined" && module.exports) module.exports=StudyPlan;
