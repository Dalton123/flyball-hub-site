import matter from 'gray-matter';
import { demand } from './measurement/demand.js';
import { MeasurementError, measurementFixes } from './measurement/errors.js';
import { outcomes, outcomesReport } from './measurement/outcomes.js';
import { planningCommands } from './planning/commands.js';
import { client, findDocument } from './sanity.js';
import { readDraft, toMarkdown } from './content.js';
import { offlineOverlap, overlap } from './overlap/command.js';
import { overlapFixes, OverlapError, type Notice } from './overlap/decisions.js';
import { requireOverlapReceipt } from './overlap/receipt.js';
import { refresh } from './refresh.js';
import { PageInsertError, pageInsertFixes } from './page-inserts.js';
import { VerifyError, verifyFixes } from './verify-page.js';
import { pickImages } from './images.js';
import { headingFixes, ImageHeadingError, imageLayout } from './image-layout.js';
import { findImageGaps, imageLintFixes } from './lint.js';
import { imageJudgeFixes, judgeImages } from './image-judge.js';
import { imageUseWarnings, useImage } from './upload.js';
import { candidateFixes, recordImageCandidate } from './image-candidate.js';
import { ImageSafetyError, imageSafetyFixes } from './image-source.js';
import { deployStatus, diff, EvidenceError, linksVerify, publish, stage, validateFile, verify } from './operations.js';

type Handler = (args:string[],flags:Set<string>, options:Record<string,string>) => Promise<unknown>;
const overlapOptions = (opts: Record<string,string>) => ({gsc:opts['--gsc'],plan:opts['--plan'],receipt:opts['--receipt']});
const stageOptions = (flags: Set<string>, opts: Record<string,string>) => ({
  receipt:opts['--receipt'], noOverlapReceipt:flags.has('--no-overlap-receipt'), reason:opts['--reason'],
});
class CommandOutput {
  constructor(public data:unknown, public notices:Notice[] = [], public failure?:{code:string;message:string;next:string}) {}
}
const required = (arg:string|undefined, name:string) => { if (!arg) throw new Error(`Missing ${name}`); return arg; };
function measurementArgs(args: string[], flags: Set<string>, options: Record<string,string>, allowed: string[]) {
  if (args.length || [...flags, ...Object.keys(options)].some(option => option !== '--json' && !allowed.includes(option))) {
    throw new Error('Invalid measurement arguments: check help --json for available options');
  }
}

const outcomeOptions = (opts: Record<string,string>) => ({dir:opts['--dir'], plan:opts['--plan'], backfill:opts['--backfill']});

const outcomeErrors = ['MEASUREMENT_SANITY_UNAVAILABLE', 'MEASUREMENT_PLAN_INVALID', 'OUTCOMES_LEDGER_INVALID'] as const;
const measurementErrors: Record<string, (keyof typeof measurementFixes)[]> = {
  audit:['GSC_UNAVAILABLE'],
  demand:['GSC_UNAVAILABLE', 'MEASUREMENT_SANITY_UNAVAILABLE', 'MEASUREMENT_SITEMAP_UNAVAILABLE', 'MEASUREMENT_PLAN_INVALID'],
  outcomes:[...outcomeErrors],
  'outcomes collect':[...outcomeErrors, 'GSC_UNAVAILABLE', 'OUTCOMES_BUSY'],
  'outcomes report':['OUTCOMES_LEDGER_INVALID', 'OUTCOMES_LEDGER_MISSING'],
};
const measurementWarnings: Record<string, (keyof typeof measurementFixes)[]> = {
  publish:['OUTCOMES_REGISTRATION_FAILED'],
  outcomes:['OUTCOMES_REFRESH_UNMATCHED', 'OUTCOMES_PATH_NOT_LIVE'],
  'outcomes collect':['GA4_UNAVAILABLE', 'OUTCOMES_REFRESH_UNMATCHED', 'OUTCOMES_PATH_NOT_LIVE', 'OUTCOMES_GSC_NOT_FINAL'],
};
const imageGapFixes = {
  IMAGE_GAP_NO_ANCHOR: 'Keep the approved wording and carry the gap forward to the next drafting pass.',
};
const imageUseFixes = {
  ...imageSafetyFixes,
  IMAGE_USE_FAILED: 'Check the image source and inspect Sanity state before retrying.',
  ...headingFixes,
};
export const commands: Record<string,Handler> = {
  ...planningCommands,
  async demand(args, flags, opts) {
    measurementArgs(args, flags, opts, ['--plan']);
    return demand({plan:opts['--plan']});
  },
  async outcomes(args, flags, opts) {
    measurementArgs(args, flags, opts, ['--due', '--dir', '--plan', '--backfill']);
    if (!flags.has('--due')) throw new Error('Missing --due');
    const {data, notices} = await outcomes({action:'due', ...outcomeOptions(opts)});
    return new CommandOutput(data, notices);
  },
  async 'outcomes collect'(args, flags, opts) {
    measurementArgs(args, flags, opts, ['--dir', '--plan', '--backfill']);
    const {data, notices} = await outcomes({action:'collect', ...outcomeOptions(opts)});
    return new CommandOutput(data, notices);
  },
  async 'outcomes report'(args, flags, opts) {
    measurementArgs(args, flags, opts, ['--dir', '--since']);
    return outcomesReport({dir:opts['--dir'], since:required(opts['--since'], '--since')});
  },
  async help() { return {commands: help}; },
  async refresh(args,flags) { return refresh(required(args[0],'file'), flags.has('--dry-run')); },
  async 'images pick'(_args,_flags,opts) { return pickImages(required(opts['--query'],'query'), (opts['--tags'] || '').split(',').filter(Boolean)); },
  async 'images use'(args,flags,opts) {
    const {legacyHero, ...data} = await useImage(required(args[0],'file'), required(args[1],'source'),
      {alt:required(opts['--alt'],'--alt'), credit:opts['--credit'], dryRun:flags.has('--dry-run'), after:opts['--after']});
    const notices: Notice[] = legacyHero ? [{
      code:'IMAGE_HERO_UNCHECKED', severity:'warning', message:'The hero image has no recorded relevance check.',
      next:imageUseWarnings.IMAGE_HERO_UNCHECKED,
    }] : [];
    return new CommandOutput(data, notices);
  },
  async 'images candidate add'(args,_flags,opts) {
    const data = await recordImageCandidate(required(args[0],'file'), required(args[1],'source'), {
      alt:required(opts['--alt'],'--alt'), after:opts['--after'], credit:opts['--credit'], licence:opts['--licence'],
    });
    if (data.status === 'recorded') return data;
    if (data.status === 'off_topic') return new CommandOutput(data, [], {
      code:'IMAGE_OFF_TOPIC', message:`Jev judged this candidate ${data.checked.result}.`, next:candidateFixes.IMAGE_OFF_TOPIC,
    });
    const warning = {
      code:'IMAGE_RELEVANCE_UNAVAILABLE', severity:'warning' as const,
      message:'Jev could not confirm image relevance.', next:candidateFixes.IMAGE_RELEVANCE_UNAVAILABLE,
    };
    return new CommandOutput(data, [warning], warning);
  },
  async 'images gaps'(args) {
    const {data, content} = readDraft(required(args[0], 'file'));
    const gaps = findImageGaps(imageLayout(data, content));
    const notices = gaps.some(gap => gap.after === null) ? [{
      code: 'IMAGE_GAP_NO_ANCHOR', severity: 'warning' as const,
      message: 'An image gap has no safe placement at an existing heading.',
      next: imageGapFixes.IMAGE_GAP_NO_ANCHOR,
    }] : [];
    return new CommandOutput({gaps}, notices);
  },
  async 'images judge'(args) {
    const {data, content} = readDraft(required(args[0], 'file'));
    const result = await judgeImages(data, content);
    return new CommandOutput(result.data, result.notices);
  },
  async search(args) { const q=required(args[0],'query'); return {documents:await client().query('*[_type in ["blog","breed","page","organisation"] && (title match $query || name match $query || description match $query || slug.current match $query)]{_id,_type,title,name,description,slug} | order(_type asc)',{query:`*${q}*`})}; },
  async get(args,flags) { const doc=await findDocument(client(),required(args[0],'slug or ID')); return flags.has('--markdown') ? {document:doc,markdown:toMarkdown(doc.richText)} : {document:doc}; },
  async validate(args,_flags,opts) {
    const file = required(args[0],'file');
    const draft = readDraft(file);
    const result = await validateFile(file,undefined,draft);
    const imageNotices = result.issues.flatMap(({rule, message, severity}): Notice[] => {
      const next = imageLintFixes[rule as keyof typeof imageLintFixes];
      return severity === 'WARN' && next ? [{code:rule, message, severity:'warning', next}] : [];
    });
    if (!result.valid) {
      const insertError = result.issues.find(issue => issue.rule === 'PAGE_INSERT_INVALID');
      const failure = insertError
        ? {code:insertError.rule, message:insertError.message, next:pageInsertFixes.PAGE_INSERT_INVALID}
        : {code:'VALIDATION_FAILED', message:'Validation failed', next:'Fix the reported validation errors and retry.'};
      return new CommandOutput(result, imageNotices, failure);
    }
    const notices = [...offlineOverlap(file,overlapOptions(opts),draft), ...imageNotices];
    if (!draft.data.sanity_id && !draft.data.target_slug) {
      try { requireOverlapReceipt(draft.contentHash,opts['--receipt']); }
      catch (error) {
        if (!(error instanceof OverlapError)) throw error;
        return new CommandOutput({...result,valid:false},notices,error);
      }
    }
    return new CommandOutput(result,notices);
  },
  async overlap(args,flags,opts) {
    if (args.length > 1) throw new Error('Invalid overlap arguments: expected at most one draft file');
    const result = await overlap({...overlapOptions(opts),file:args[0],title:opts['--title'],query:opts['--query'],site:flags.has('--site')});
    const error = result.notices.find(notice => notice.severity === 'error');
    return new CommandOutput(result.data,result.notices,error);
  },
  async stage(args,flags,opts) { return stage(required(args[0],'file'),flags.has('--dry-run'),undefined,stageOptions(flags,opts)); },
  async diff(args) { return diff(required(args[0],'file')); },
  async preview() { throw new Error('The static production site does not support draft preview URLs'); },
  async publish(args,flags,opts) {
    const result = await publish(required(args[0],'slug'),flags.has('--dry-run'),opts['--file'],undefined,stageOptions(flags,opts));
    if (!('outcomeWarning' in result)) return result;
    const {outcomeWarning, ...data} = result;
    return new CommandOutput(data, outcomeWarning ? [outcomeWarning] : []);
  },
  async 'deploy-status'(_args,flags,opts) { const timeout=Number(opts['--timeout'] || '600'); if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('Timeout must be a positive number of seconds'); return deployStatus(flags.has('--wait'),timeout); },
  async verify(args) {
    const result = await verify(required(args[0],'slug'));
    if (!result.valid) throw new ResultError('Live verification failed', result, 'canonical' in result.checks ? 'VERIFY_PAGE_FAILED' : undefined);
    return result;
  },
  async 'links verify'(args,_flags,opts) { const result=await linksVerify(required(args[0],'file or slug'),undefined,{evidence:opts['--evidence'],on:opts['--on'],days:opts['--days'] === undefined ? undefined : Number(opts['--days'])}); if (!result.valid) throw new ResultError('Some links failed or could not be verified',result); return result; },
};
const help = [
  ['help','List commands','[--json]','none'], ['search','Find documents','<query>','none'], ['get','Read a document','<slug|id> [--markdown]','none'],
  ['validate','Validate a draft','<file> [--receipt dir] [--gsc file] [--plan file]','none'], ['links verify','Verify links and stock','<file|slug> [--evidence file.json] [--on YYYY-MM-DD] [--days N]','none'],
  ['images pick','Find image candidates','--query text [--tags tags]','none'],
  ['images gaps','Find stretches without images','<file>','none'],
  ['images candidate add','Check and record an image during drafting','<file> <source> --alt text [--after heading] [--credit text] [--licence text]','Jev usage ledger and draft frontmatter write on acceptance'],
  ['images use','Attach a licensed hero or inline image','<file> <source> --alt text [--credit text] [--after heading] [--dry-run]','Sanity asset and draft writes; none with --dry-run or already_present'],
  ['images judge','Score visual rhythm from an anonymised outline','<file>','One Jev score request and local usage ledger write when configured'],
  ['refresh','Stage field updates and page-builder inserts','<file> [--dry-run]','Sanity draft and local receipt; none with --dry-run or already_applied'], ['stage','Create a new draft','<file> [--dry-run] [--receipt dir] [--no-overlap-receipt --reason text]','Sanity draft + local receipt binding; none with --dry-run'], ['diff','Compare a draft','<file>','none'],
  ['preview','Report preview availability','','none'], ['publish','Publish and deploy','<slug> [--file file] [--dry-run] [--receipt dir] [--no-overlap-receipt --reason text]','Sanity write, local outcomes ledger write and deploy'],
  ['deploy-status','Check deployment','[--wait] [--timeout seconds]','none'], ['verify','Verify live blog or page','<slug|id>','none'],
  ['plan show','Read plan','','none'], ['plan add','Add a candidate','<title> [notes]','vault write'], ['plan bump','Replace a slot','<date> <title> <evidence>','vault write'],
  ['plan score','Score candidates','[file] [window] [--gsc file] [--plan file]','vault write and Jev usage'], ['plan generate','Generate a plan','','vault write'], ['audit','Audit site content','','vault write'],
  ['outcomes','List closed measurement windows awaiting collection','--due [--dir dir] [--plan file] [--backfill YYYY-MM-DD]','none'],
  ['outcomes collect','Collect final Search Console metrics and optional GA4 counts','[--dir dir] [--plan file] [--backfill YYYY-MM-DD]','local outcomes ledger write'],
  ['outcomes report','Show measurement windows collected after a date (exclusive)','--since YYYY-MM-DD [--dir dir]','none'],
  ['demand','Rank Search Console demand and refresh opportunities','[--plan file]','none'],
  ['overlap','Check draft or topic intent, or rank site pairs','(<file> [--receipt dir] | --title text --query text) [--plan file] [--gsc file] | --site [--gsc file]','Jev usage for rival judgements; local receipt for drafts; none in site mode'],
].map(([command,purpose,arguments_,sideEffects])=>{
  const overlapCodes = command === 'overlap'
    ? ['INTENT_OVERLAP','INTENT_OVERLAP_REVIEW','LINK_SUGGESTED','OVERLAP_GSC_REQUIRED','OVERLAP_GSC_UNAVAILABLE','OVERLAP_JEV_FAILED']
    : ['validate','stage','publish'].includes(command) ? ['OVERLAP_RECEIPT_REQUIRED','OVERLAP_RECEIPT_INVALID','INTENT_OVERLAP',...(command === 'validate' ? [] : ['OVERLAP_BYPASS_DENIED'])] : [];
  const pageCodes: (keyof typeof pageInsertFixes)[] = command === 'refresh'
    ? ['PAGE_INSERT_INVALID','PAGE_INSERT_ANCHORS','PAGE_INSERT_REVISION_CONFLICT']
    : command === 'publish' ? ['PAGE_INSERT_REVISION_CONFLICT','PAGE_INSERT_RECEIPT_REQUIRED']
    : ['validate','links verify'].includes(command) ? ['PAGE_INSERT_INVALID'] : [];
  const commandVerifyCodes: (keyof typeof verifyFixes)[] = command === 'verify' ? Object.keys(verifyFixes) as (keyof typeof verifyFixes)[]
    : command === 'publish' ? ['VERIFY_PAGE_FAILED'] : [];
  const candidateWarnings = {IMAGE_RELEVANCE_UNAVAILABLE:candidateFixes.IMAGE_RELEVANCE_UNAVAILABLE};
  const imageWarnings = command === 'validate' ? imageLintFixes : command === 'images gaps' ? imageGapFixes
    : command === 'images judge' ? imageJudgeFixes : command === 'images use' ? imageUseWarnings
    : command === 'images candidate add' ? candidateWarnings : {};
  const warningCodes = [...(measurementWarnings[command] ?? []), ...Object.keys(imageWarnings)];
  const errorCodes = ['COMMAND_FAILED', 'INVALID_ARGUMENT', ...overlapCodes, ...(measurementErrors[command] ?? []), ...pageCodes, ...commandVerifyCodes,
    ...(command === 'images use' ? Object.keys(imageUseFixes) : []),
    ...(command === 'images candidate add' ? [...Object.keys(imageSafetyFixes), ...Object.keys(headingFixes), ...Object.keys(candidateFixes)] : []),
    ...(command === 'stage' ? ['STAGE_REFRESH_SPEC'] : []),
    ...(command === 'validate' ? ['VALIDATION_FAILED'] : []),
    ...(command === 'links verify' ? ['LINKS_INVALID','EVIDENCE_INVALID'] : []),
    ...(command === 'refresh' ? ['REFRESH_FAILED'] : []),
    ...(command === 'plan bump' ? ['PLAN_BUMP_FAILED'] : [])];
  const inputs: Record<string,string[]> = {
    overlap:['draft or title/query','published Sanity pages','GSC audit cache','optional plan','receipt cache'],
    validate:['draft','published link targets','overlap receipt','optional plan and GSC cache'],
    'images gaps':['draft'],
    'images use':['draft','licensed image source','alt text','checked candidate for inline placement'],
    'images candidate add':['draft','Sanity asset ID or Pexels or Unsplash source','alt text','Jev credential','optional credit, licence and insertion heading'],
    'images judge':['draft','optional Jev credential'],
    stage:['draft','Sanity draft and published state','overlap receipt'],
    refresh:['refresh spec with fields and/or insert list','published Sanity revision and page-builder anchor keys'],
    publish:['Sanity draft and published state','stage or refresh receipt'],
    verify:['published Sanity blog or page','live HTML and sitemap'],
    'plan score':['candidate JSON','published Sanity pages','plan','GSC audit cache'],
    demand:['final Search Console page, query and query/page rows','published Sanity pages','site sitemap','optional plan'],
    outcomes:['published Sanity documents','outcomes ledger','plan'],
    'outcomes collect':['published Sanity documents','final Search Console date and page rows','outcomes ledger','plan','optional GA4'],
    'outcomes report':['outcomes ledger','exclusive collection date'],
    audit:['site sitemap','published Sanity documents','Search Console page and query/page rows'],
  };
  const schemas: Record<string,string> = {
    overlap:'{candidate, judgements[], gsc, receipt, cached} or {pairs[], gscFile} in site mode',
    'images gaps':'{gaps: [{after, position, startHeading, endHeading, wordCount, productRun, productCount, query}]}',
    'images use':'{file, assetId, alt, credit}, plus after, position and status for inline images and wouldUpload for dry runs',
    'images candidate add':'{status, file, source, checked, candidate} on acceptance; checked may be null on refusal',
    'images judge':'{score, probabilities, model, weakestSpots[]}; score, probabilities and model are null when Jev is unavailable',
    refresh:'field diff and draft for a dry run; addedImages lists inline image asset refs and their preceding blocks; page insert reports include status (planned, staged or already_applied), ordered block keys and inserted blocks',
    verify:'{valid, checks, urls}; pages check the live heading, SEO title and description, canonical, sitemap and rendered text blocks',
    demand:'{periods, rowCounts, method, nearPageOne[], decaying[], refreshCandidates[], competingPages[], unmatchedPlanSlots[], unknownDemand[], unknownDemandCount}',
    outcomes:'{ledger, startedOn, finalDay, registered, due[], unmatchedRefreshes[], collected[]}',
    'outcomes report':'{ledger, since, winners[], losers[], unchanged[], newPublications[], incompleteRefreshes[], overlapped[], pathNotLive[], markdown}',
  };
  const dataSchema = schemas[command === 'outcomes collect' ? 'outcomes' : command] ?? 'command-specific data';
  return {
    command,purpose,arguments:arguments_,sideEffects,inputs:inputs[command] ?? [],errorCodes,warningCodes,
    outputSchema:{ok:'boolean',code:'string or null',data:dataSchema,warnings:'notice[]',next:'string[]',error:'legacy error object or null'},
    fixes:{
      ...Object.fromEntries([...(measurementErrors[command] ?? []), ...(measurementWarnings[command] ?? [])].map(code => [code, measurementFixes[code]])),
      ...imageWarnings,
      ...(command === 'images use' ? imageUseFixes : {}),
      ...(command === 'images candidate add' ? {...imageSafetyFixes, ...headingFixes, ...candidateFixes} : {}),
      ...Object.fromEntries([...overlapCodes,...(command === 'validate' ? ['POSSIBLE_OVERLAP'] : [])]
        .map(code => [code,overlapFixes[code as keyof typeof overlapFixes]])),
      ...Object.fromEntries(pageCodes.map(code => [code,pageInsertFixes[code]])),
      ...Object.fromEntries(commandVerifyCodes.map(code => [code,verifyFixes[code]])),
    },
  };
});
class ResultError extends Error {
  constructor(message:string, public data:unknown, public code?:keyof typeof verifyFixes | 'PAGE_INSERT_INVALID') { super(message); }
  get next() { return this.code === 'PAGE_INSERT_INVALID' ? pageInsertFixes[this.code] : this.code && verifyFixes[this.code]; }
}
const valueOptions = new Set(['--file','--timeout','--query','--tags','--alt','--credit','--licence','--after','--evidence','--on','--days','--title','--gsc','--plan','--receipt','--reason','--dir','--since','--backfill']);
const booleanFlags = new Set(['--json','--dry-run','--markdown','--wait','--site','--no-overlap-receipt','--due']);
function parseArgs(argv: string[]) {
  const flags = new Set<string>();
  const options: Record<string,string> = {};
  const positional: string[] = [];
  let argumentError: Error | undefined;
  for (let i=0; i<argv.length; i++) {
    const arg = argv[i];
    if (valueOptions.has(arg)) {
      const value = argv[i+1];
      if (value === undefined || value.startsWith('--')) argumentError ??= new Error(`Missing ${arg}`);
      else { options[arg] = value; i++; }
    } else if (booleanFlags.has(arg)) flags.add(arg);
    else if (arg.startsWith('--')) argumentError ??= new Error(`Unknown option ${arg}`);
    else positional.push(arg);
  }
  let name = positional.shift() || '';
  if (name === 'links' || name === 'images') name = `${name} ${positional.shift() || ''}`.trim();
  if (name === 'images candidate' && positional[0] === 'add') name = `${name} ${positional.shift()}`;
  if (name === 'outcomes' && (positional[0] === 'collect' || positional[0] === 'report')) name = `${name} ${positional.shift()}`;
  return { name, positional, flags, options, argumentError };
}

const args = parseArgs(process.argv.slice(2));
async function main() {
  const { name, positional, flags, options, argumentError } = args;
  if (argumentError) throw argumentError;
  const handler=commands[name]; if (!handler) throw new Error(`Unknown command: ${name || '(none)'}. Available: ${Object.keys(commands).join(', ')}`);
  const data=await handler(positional,flags,options);
  if (name === 'get' && flags.has('--markdown') && !flags.has('--json')) {
    const {document,markdown} = data as {document:Record<string,unknown>;markdown:string};
    const fields=Object.fromEntries(Object.entries(document).filter(([key]) => !key.startsWith('_') && key !== 'richText'));
    console.log(matter.stringify(markdown, {...fields, type:document._type, sanity_id:document._id, slug:(document.slug as {current:string})?.current}));
  } else if (name === 'outcomes report' && !flags.has('--json')) {
    console.log((data as ReturnType<typeof outcomesReport>).markdown);
  } else if (data instanceof CommandOutput) {
    const review = name === 'overlap' && data.notices.find(notice => notice.code === 'INTENT_OVERLAP_REVIEW');
    const error = data.failure || (review || undefined);
    const notices = data.notices.filter(notice => notice.severity !== 'error');
    const next = [...new Set([...(error ? [error.next] : []), ...data.notices.map(notice => notice.next)])];
    const status = notices.find(notice => notice.code === 'OVERLAP_GSC_UNAVAILABLE') ?? notices.find(notice => notice.code === 'LINK_SUGGESTED');
    const code = error?.code ?? (name === 'overlap' ? status?.code ?? null : null);
    print({ok:!error,command:name,code,data:data.data,warnings:notices,next,
      error:error ? {code:error.code,message:error.message,next:error.next} : null}, flags);
    if (error) process.exitCode = data.failure ? 1 : 2;
  } else print({ok:true,command:name,code:null,data,warnings:[],next:[],error:null}, flags);
}

function print(result: unknown, flags: Set<string>) {
  console.log(JSON.stringify(result,null,flags.has('--json') ? 0 : 2));
}

main().catch((e:Error & {code?:string;next?:string}) => {
  const name = args.name === 'plan' && args.positional[0] ? `plan ${args.positional[0]}` : args.name || null;
  const code=(e instanceof MeasurementError || e instanceof OverlapError || e instanceof PageInsertError || e instanceof VerifyError || e instanceof ResultError || e instanceof ImageHeadingError || e instanceof ImageSafetyError ||
     e.code === 'STAGE_REFRESH_SPEC' ? e.code : undefined) || (e instanceof ResultError && name === 'links verify' ? 'LINKS_INVALID' : /^(Missing |Unknown option|Unknown command|Invalid (overlap|measurement) arguments)/.test(e.message) ? 'INVALID_ARGUMENT' : name === 'refresh' ? 'REFRESH_FAILED' : name === 'plan bump' ? 'PLAN_BUMP_FAILED' : name === 'images use' ? 'IMAGE_USE_FAILED' : e instanceof EvidenceError ? 'EVIDENCE_INVALID' : 'COMMAND_FAILED');
  const next=e.next || (code === 'LINKS_INVALID' ? 'Fix failed links or supply current supporting evidence.' : code === 'INVALID_ARGUMENT' ? 'Run help --json and correct the arguments.' : code === 'REFRESH_FAILED' ? 'Correct the refresh spec or inspect Sanity state before retrying.' : code === 'PLAN_BUMP_FAILED' ? 'Correct the slot or supply sufficient event evidence.' : code === 'IMAGE_USE_FAILED' ? imageUseFixes.IMAGE_USE_FAILED : code === 'EVIDENCE_INVALID' ? 'Check the evidence file, date and freshness options.' : 'Inspect the error and correct the input or environment.');
  print({ok:false,command:name,code,data:e instanceof ResultError?e.data:null,warnings:[],next:[next],error:{code,message:e.message,next}}, args.flags);
  process.exitCode=1;
});
