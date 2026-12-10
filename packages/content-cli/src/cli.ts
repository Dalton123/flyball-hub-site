import matter from 'gray-matter';
import { planningCommands } from './planning/commands.js';
import { client, findDocument } from './sanity.js';
import { toMarkdown } from './content.js';
import { refresh } from './refresh.js';
import { pickImages } from './images.js';
import { useImage } from './upload.js';
import { deployStatus, diff, linksVerify, publish, stage, validateFile, verify } from './operations.js';

type Handler = (args:string[],flags:Set<string>, options:Record<string,string>) => Promise<unknown>;
const required = (arg:string|undefined, name:string) => { if (!arg) throw new Error(`Missing ${name}`); return arg; };
// Register future command groups here (plan, audit, images) without changing dispatch.
export const commands: Record<string,Handler> = {
  ...planningCommands,
  async refresh(args,flags) { return refresh(required(args[0],'file'), flags.has('--dry-run')); },
  async 'images pick'(_args,_flags,opts) { return pickImages(required(opts['--query'],'query'), (opts['--tags'] || '').split(',').filter(Boolean)); },
  async 'images use'(args,flags,opts) { return useImage(required(args[0],'file'), required(args[1],'source: Sanity asset ID, Pexels page, image URL or file'), {alt: required(opts['--alt'],'--alt'), credit: opts['--credit'], dryRun: flags.has('--dry-run')}); },
  async search(args) { const q=required(args[0],'query'); return {documents:await client().query('*[_type in ["blog","breed","page","organisation"] && (title match $query || name match $query || description match $query || slug.current match $query)]{_id,_type,title,name,description,slug} | order(_type asc)',{query:`*${q}*`})}; },
  async get(args,flags) { const doc=await findDocument(client(),required(args[0],'slug or ID')); return flags.has('--markdown') ? {document:doc,markdown:toMarkdown(doc.richText)} : {document:doc}; },
  async validate(args) { const result=await validateFile(required(args[0],'file')); if (!result.valid) throw new ResultError('Validation failed',result); return result; },
  async stage(args,flags) { return stage(required(args[0],'file'),flags.has('--dry-run')); },
  async diff(args) { return diff(required(args[0],'file')); },
  async preview() { throw new Error('The static production site does not support draft preview URLs'); },
  async publish(args,flags,opts) { return publish(required(args[0],'slug'),flags.has('--dry-run'),opts['--file']); },
  async 'deploy-status'(_args,flags,opts) { const timeout=Number(opts['--timeout'] || '600'); if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('Timeout must be a positive number of seconds'); return deployStatus(flags.has('--wait'),timeout); },
  async verify(args) { const result=await verify(required(args[0],'slug')); if (!result.valid) throw new ResultError('Live verification failed',result); return result; },
  async 'links verify'(args) { const result=await linksVerify(required(args[0],'file or slug')); if (!result.valid) throw new ResultError('Some links failed or could not be verified',result); return result; },
};
class ResultError extends Error { constructor(message:string,public data:unknown) { super(message); } }
async function main() {
  const argv=process.argv.slice(2); const flags=new Set<string>(); const options:Record<string,string>={}; const positional:string[]=[];
  for (let i=0;i<argv.length;i++) {
    const arg=argv[i];
    if (['--file','--timeout','--query','--tags','--alt','--credit'].includes(arg)) options[arg]=required(argv[++i],arg);
    else if (['--json','--dry-run','--markdown','--wait'].includes(arg)) flags.add(arg);
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else positional.push(arg);
  }
  let name=positional.shift() || ''; if (name==='links' || name==='images') name += ` ${positional.shift() || ''}`;
  const handler=commands[name]; if (!handler) throw new Error(`Unknown command: ${name || '(none)'}. Available: ${Object.keys(commands).join(', ')}`);
  const data=await handler(positional,flags,options);
  if (name === 'get' && flags.has('--markdown') && !flags.has('--json')) {
    const {document,markdown} = data as {document:Record<string,unknown>;markdown:string};
    const fields=Object.fromEntries(Object.entries(document).filter(([key]) => !key.startsWith('_') && key !== 'richText'));
    console.log(matter.stringify(markdown, {...fields, type:document._type, sanity_id:document._id, slug:(document.slug as {current:string})?.current}));
  } else console.log(JSON.stringify({ok:true,command:name,data,error:null},null,flags.has('--json')?0:2));
}
main().catch((e:Error) => { console.log(JSON.stringify({ok:false,command:process.argv.slice(2).filter(x=>!x.startsWith('--')).slice(0,1)[0] || null,data:e instanceof ResultError?e.data:null,error:{message:e.message}})); process.exitCode=1; });
