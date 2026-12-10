// Editorial policy: events are supplied with their due dates; scores do not change here.
export type Candidate = {id:string; title:string; type:string; target_url?:string; event_id?:string|null; jev:{score:number}};
export type Slot = {date:string; title:string; type:string; score:number|null; tier?:number|null; candidate_id?:string; status:string; reason:string; draft?:string};
export type Week = {week:string; slots:Slot[]};
const pinned = ['/find-a-team', '/blog/best-dog-gps-trackers-uk'];
const dateAt=(week:string, offset:number)=>{const date=new Date(`${week}T00:00:00Z`);date.setUTCDate(date.getUTCDate()+offset);return date.toISOString().slice(0,10)};
export function sentenceCase(title:string):string {
 const lower=title.toLowerCase().replace(/\b(uk|gps|bfa|ukfl|nafa|rspca|akc)\b/g, x=>x.toUpperCase());
 const names:Record<string,string>={crufts:'Crufts',christmas:'Christmas',labrador:'Labrador',retriever:'Retriever',shetland:'Shetland',sheepdogs:'Sheepdogs',australian:'Australian',shepherds:'Shepherds',flyballgeek:'FlyballGeek',barkwell:'BarkWell',core:'Core',hub:'Hub'};
 return lower.replace(/\b[a-z]+\b/g,x=>names[x]||x).replace(/^\w/,x=>x.toUpperCase()).replace(/\bnew year\b/g,'New Year').replace(/\bflyball Hub\b/g,'Flyball Hub').replace(/\bnorth american flyball association\b/gi,'North American Flyball Association').replace(/([?!]\s+)([a-z])/g,(_m,prefix,letter)=>prefix+letter.toUpperCase());
}
export function scheduleWeeks(weeks:Week[], candidates:Candidate[]):{weeks:Week[]; pinned_reasons:string[]} {
 const used=new Set(weeks.flatMap(w=>w.slots.map(s=>s.candidate_id).filter((x):x is string=>!!x)));
 const ranked=[...candidates].sort((a,b)=>b.jev.score-a.jev.score || a.id.localeCompare(b.id));
 const pinnedReasons:string[]=[]; let ordinaryWeeks=0;
 const findPinned=(path:string)=>ranked.find(c=>c.type==='refresh' && c.target_url && new URL(c.target_url).pathname.replace(/\/$/,'')===path);
 for (const [index, week] of weeks.entries()) {
  // Supplied Tier 1 sprint slots take precedence; any supplied event is protected.
  if (week.slots.some(s=>s.tier===1)) continue;
  ordinaryWeeks++;
  const available=(c:Candidate)=>!used.has(c.id);
  const breed=ranked.find(c=>available(c)&&['breed','org'].includes(c.type)&&c.jev.score>=7);
  const newPiece=(ordinaryWeeks%2===1 && breed) || ranked.find(c=>available(c)&&['new','breed','org'].includes(c.type)&&c.jev.score>=7);
  const make=(c:Candidate, offset:number, reason:string):Slot=>({date:dateAt(week.week,offset),title:sentenceCase(c.title),type:c.type==='refresh'?'refresh':'new',score:c.jev.score,tier:null,candidate_id:c.id,status:'proposed',reason});
  if(newPiece){used.add(newPiece.id);week.slots.push(make(newPiece,1,['breed','org'].includes(newPiece.type)?'Eligible breed or organisation page in the new-piece rotation.':'Highest-scoring eligible new piece.'));}
  let refresh:Candidate|undefined;
  if(index<4) refresh=pinned.map(findPinned).find(c=>c && available(c) && c.jev.score>=6);
  if(!refresh) refresh=ranked.find(c=>available(c)&&c.type==='refresh'&&c.jev.score>=7);
  if(refresh){used.add(refresh.id);week.slots.push(make(refresh,3,pinned.some(p=>refresh!.target_url && new URL(refresh!.target_url).pathname===p)?'Priority refresh; score meets the 6-point early-placement rule.':'Highest-scoring eligible refresh.'));}
 }
 for(const path of pinned){const c=findPinned(path);const placed=weeks.flatMap(w=>w.slots).find(s=>s.candidate_id===c?.id);pinnedReasons.push(!c?`${path}: no matching candidate supplied.`:c.jev.score<6?`${path}: score ${c.jev.score.toFixed(2)} is below 6; not required in the first four weeks.`:placed?`${path}: scheduled ${placed.date}; score ${c.jev.score.toFixed(2)} meets the early-placement rule.`:`${path}: score ${c.jev.score.toFixed(2)} meets the rule, but no first-four-week refresh slot was available.`);}
 return {weeks,pinned_reasons:pinnedReasons};
}
