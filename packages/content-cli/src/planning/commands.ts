import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {client,type Sanity} from '../sanity.js';
import {toMarkdown} from '../content.js';
import {auditQuestions,topicQuestions,verdict} from './questions.js';
import {jev,ledger,calculateTopic} from './jev.js';
import type {Jev} from './jev.js';
import {bumpDecision} from './questions.js';
import {generatePlan} from './generate.js';
import {contentDir as root,gscRows,loadQueryCache,normal,siteUrls} from '../overlap/gsc.js';
import {jevExcerpt,jevSharedQueries,livePages,planSlots,retrieve,topic} from '../overlap/retrieval.js';
export {gscDir,normal} from '../overlap/gsc.js';
const path=(f:string)=>join(root(),'pipeline',f);
// Local calendar date, so a 03:00 UK run is stamped with the day it ran.
export const today=(d=new Date())=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const longDate=(d=new Date())=>d.toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric'});
const addDays=(n:number,d=new Date())=>{const x=new Date(d);x.setDate(x.getDate()+n);return today(x);};
const read=(f:string)=>JSON.parse(readFileSync(f,'utf8'));
const save=(f:string,data:unknown)=>{mkdirSync(join(root(),'pipeline'),{recursive:true});writeFileSync(f,JSON.stringify(data,null,2)+'\n');};
const eventBonus=(id:string|null)=>{if(!id)return 0;const registry=read(join(root(),'research/event-registry.json')); const event=(registry.events || []).find((e:{id:string})=>e.id===id);return event ? Number(registry.planning_policy.event_priority_bonus[String(event.tier)]||0):0;};
type ScoreOptions = {gsc?:string; plan?:string; readPages?:typeof livePages; readCache?:typeof loadQueryCache};
async function scoreTopics(items:any[], publishDate:string, ask:Jev=jev, options:ScoreOptions={}) {
 const out = [];
 const cache = (options.readCache ?? loadQueryCache)(options.gsc);
 const pages = items.length ? await (options.readPages ?? livePages)() : [];
 const slots = planSlots(options.plan);
 for (const item of items) {
  const candidate = topic(item);
  const state = {
   candidate:item,
   publish_date:publishDate,
   search_evidence_interpretation:'Assess the supplied competitor gaps, site page totals and relevant queries on comparable evidence. New topics have no target page data yet; missing data means unknown demand, not zero. Site query impressions are not total market search volume.',
   live_page_duplicate_context:{
    rivals:retrieve(candidate,pages,cache.rows,slots).map(rival => ({
     ...rival,...jevExcerpt(rival),sharedQueries:jevSharedQueries(rival),
    })),
    gsc_query_page_evidence:cache.available ? 'available' : 'unavailable',
    interpretation:'Use the retrieved published rivals and their evidence for the live-page duplicate question. Plan slots provide editorial context. The refresh target itself is excluded. An empty list means retrieval found no matching rival.',
   },
  };
  const result = await ask(state,topicQuestions);
  out.push({...item,jev:calculateTopic(result,eventBonus(item.event_id))});
 }
 return out;
}
async function plan(args:string[], ask:Jev=jev, options:ScoreOptions={}) {
 const action=args.shift(); const file=path('plan.json');const plan=existsSync(file)?read(file):{weeks:[],candidates:[]};
 if(action==='show')return plan;
 if(action==='generate'){if((plan.candidates||[]).some((c:any)=>c.id?.startsWith('manual-')) || (plan.weeks||[]).flatMap((w:any)=>w.slots).some((s:any)=>s.status!=='proposed') || plan.status && plan.status!=='proposed-not-approved')throw new Error('Plan contains manual additions or non-proposed work; preserve it before regenerating');const result=generatePlan(read(path('scored-candidates-2026-12-10.json')),read(path('audit-2026-12-10.json')),ledger());save(file,result.plan);writeFileSync(path('plan-2026-12-14-to-2027-02-07.md'),result.markdown);return {output:file,unfilled_new_weeks:result.plan.unfilled_new_weeks,pinned_reasons:result.plan.pinned_reasons};}
 if(action==='add'){const title=args.shift();if(!title)throw new Error('Usage: plan add <title> [notes]');const candidate={id:`manual-${Date.now()}`,title,notes:args.join(' '),status:'needs-research'};plan.candidates ||= [];plan.candidates.push(candidate);save(file,plan);return candidate;}
 if(action==='bump'){const date=args.shift(),title=args.shift();if(!date||!title)throw new Error('Usage: plan bump <slot-date> <title> [notes]');const slots=plan.weeks.flatMap((w:any)=>w.slots);const slot=slots.find((s:any)=>s.date===date);if(!slot)throw new Error(`No slot on ${date}`);if(slot.tier===1)throw new Error('Cannot bump a Tier 1 event slot');if(slot.type!=='evergreen'&&slot.type!=='new')throw new Error('Only an evergreen slot can be bumped');const notes=args.join(' ');if(!notes)throw new Error('Supply dated-event evidence including an official source and duplicate check');const judged=await ask({title,publish_date:date,evidence:notes},{dated:topicQuestions.dated,official:topicQuestions.official,duplicate:topicQuestions.duplicate});const signals=['dated','official','duplicate'].map(k=>{const n=judged.answers[k]?.noul;if(typeof n!=='number')throw new Error(`Missing Noul ${k}`);return verdict(n)});const decision=bumpDecision(signals[0],signals[1],signals[2]);if(decision!=='eligible')throw new Error(`Bump ${decision}: event, official confirmation or duplication evidence is insufficient`);const previous={...slot};delete slot.draft;delete slot.draft_review;Object.assign(slot,{title,type:'timely',status:'needs-dalton-ok',score:null,reason:'Timely replacement; Dalton approval required.',previous,notes,bump_evidence:judged.answers});save(file,plan);return slot;}
 if(action==='score'){const input=args[0]||path(`candidates-${today()}.json`);const candidates=read(input);const window=args[1]||`${addDays(1)} to ${addDays(56)}`;const output=path(`scored-candidates-${today()}.json`);const result=await scoreTopics(candidates,window,ask,{...options,plan:options.plan ?? (existsSync(file) ? file : undefined)});save(output,result);return {scored:result.length,output,usage:ledger()};}
 throw new Error('Usage: plan add|bump|show|score [candidates.json] ["YYYY-MM-DD to YYYY-MM-DD"]|generate');
}
export function aggregatePageRows(rows:any[]) {
 const pages = new Map<string, {clicks:number; impressions:number; position:number}>();
 for (const row of rows) {
  if (!Array.isArray(row.keys) || row.keys.length !== 1) throw new Error('Expected page-dimension rows');
  const key=normal(row.keys[0]); const previous=pages.get(key);
  const impressions=(previous?.impressions || 0)+row.impressions;
  pages.set(key,{clicks:(previous?.clicks || 0)+row.clicks,impressions,position:impressions ? ((previous?.position || 0)*(previous?.impressions || 0)+row.position*row.impressions)/impressions : 0});
 }
 return pages;
}
export async function audit(deps: {
 readSite?:typeof siteUrls; readGsc?:typeof gscRows; api?:Pick<Sanity,'query'>; ask?:Jev; readLedger?:typeof ledger;
} = {}){
 const day = today();
 const urls=await (deps.readSite ?? siteUrls)();
 const gsc=(deps.readGsc ?? gscRows)();const pages=aggregatePageRows(gsc.rows);
 const docs=await (deps.api ?? client()).query<any[]>('*[defined(slug.current)]{...}');const byPath=new Map<string,any[]>();for(const d of docs){const key=normal(d.slug.current);byPath.set(key,[...(byPath.get(key)||[]),d]);}
 const results:any[]=[];const missing:any[]=[];
 for(const url of urls){const key=normal(url);const candidates=byPath.get(key)||[];if(candidates.length!==1){missing.push({url,reason:candidates.length?'Ambiguous Sanity slug':'No matching Sanity document'});continue;}
  const doc=candidates[0];const metrics=pages.get(key)||null;const markdown=toMarkdown(doc.richText||[]);const state={url,title:doc.title||doc.name,description:doc.description||doc.metaDescription||null,updated:doc._updatedAt,markdown,other_content:markdown?'':doc,gsc_90d:metrics?{clicks:metrics.clicks,impressions:metrics.impressions,position:metrics.position}:null};
  const r=await (deps.ask ?? jev)(state,auditQuestions);const quality=r.answers.quality?.score;if(typeof quality!=='number')throw new Error(`Missing quality score for ${url}`);
  const deficit=1-quality/2;const priority=metrics ? metrics.impressions*Math.max(0,metrics.position-3)*deficit : null;
  results.push({url,title:state.title,source_coverage:markdown ? 'Sanity rich text' : 'Sanity fields only; rendered or dynamic content may be absent',gsc:state.gsc_90d,quality_0_to_10:quality*5,freshness_0_to_10:(r.answers.freshness.score??0)*5,affiliate_fit_0_to_10:(r.answers.affiliate.score??0)*5,priority,flags:Object.fromEntries(['search_links','stale_products','missing_links','weak_snippet'].map(k=>[k,{probability:r.answers[k].noul,verdict:verdict(r.answers[k].noul!)}])),model:r.model,answers:r.answers});
  save(path(`audit-${day}.partial.json`),{gsc_period:{start:gsc.start,end:gsc.end},sitemap_urls:urls.length,results,missing});
 }
 results.sort((a,b)=>(b.priority??-1)-(a.priority??-1));const output={gsc_period:{start:gsc.start,end:gsc.end},sitemap_urls:urls.length,gsc_query_page_rows:gsc.query_page_rows,scored:results.length,missing,formula:'impressions × max(0, average position − 3) × (1 − quality / 10)',results,usage:(deps.readLedger ?? ledger)()};const jsonFile=path(`audit-${day}.json`);save(jsonFile,output);
 const lines=[`# Site audit — ${longDate()}`,'','Some index pages are assembled dynamically; Sanity fields may omit rendered content, making their quality scores unreliable. Review before acting.','','90-day page totals; ranking = impressions × max(0, position − 3) × (1 − quality / 10). A missing GSC row is unknown, not zero.','','| Rank | Page | Clicks | Impressions | Position | Quality / 10 | Priority | Flags (yes or uncertain) |','|---:|---|---:|---:|---:|---:|---:|---|',...results.map((r,i)=>`| ${i+1} | [${r.title||r.url}](${r.url}) | ${r.gsc?.clicks??'—'} | ${r.gsc?.impressions??'—'} | ${r.gsc?.position?.toFixed(1)??'—'} | ${r.quality_0_to_10.toFixed(1)} | ${r.priority?.toFixed(0)??'—'} | ${Object.entries(r.flags).filter(([,v])=>(v as {verdict:string}).verdict!=='no').map(([k,v])=>`${k}: ${(v as {verdict:string}).verdict}`).join(', ')||'none'} |`),'','## Missing Sanity source',...missing.map(m=>`- ${m.url}: ${m.reason}`)];writeFileSync(path(`audit-${day}.md`),lines.join('\n')+'\n');return {scored:results.length,missing,output:jsonFile,queryPageRows:gsc.query_page_rows.length,usage:output.usage};
}
export const planningCommands={plan:async(args:string[],_flags:Set<string>,opts:Record<string,string>)=>plan(args,jev,{gsc:opts['--gsc'],plan:opts['--plan']}),audit:async()=>audit()};
export {scoreTopics,eventBonus,plan};
