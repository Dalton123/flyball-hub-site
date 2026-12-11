import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,dirname} from 'node:path';
import {topicQuestions,weights,verdict,bumpDecision} from './questions.js';
type Question = {type:string; instructions:string; criteria?:unknown};
export type Answer = {type:string;choice?:string;score?:number;noul?:number;probabilities?:Record<string,number>;confidence?:number};
export type Result = {model:string;answers:Record<string,Answer>;usage:{input_tokens:number;output_tokens:number}};
export type Jev = (state:unknown,questions:Record<string,Question>, images?:Record<string,Uint8Array>)=>Promise<Result>;
const ledgerPath=process.env.FLYBALL_JEV_LEDGER || join(homedir(),'.cache/flyball-pipeline/l7/jev-usage.json');
const spendCap=Number(process.env.FLYBALL_JEV_SPEND_CAP || 1.5);
export const jevModel = 'jev-1.14.0';
export const pricePerInputToken=0.042/1_000_000;
export function ledger(){ return existsSync(ledgerPath)?JSON.parse(readFileSync(ledgerPath,'utf8')):{requests:0,input_tokens:0,output_tokens:0,cost_usd:0}; }
export const jev:Jev=async (state,questions,images)=>{
 if (!Number.isFinite(spendCap) || spendCap < 0) throw new Error('Invalid Jev spend cap');
 const current=ledger(); const estimated=Math.ceil(JSON.stringify({state,questions}).length/2)+1000+(images ? 32_768 : 0);
 if (current.cost_usd+estimated*pricePerInputToken>spendCap) throw new Error('Estimated request would exceed the configured run cap');
 const key=process.env.TYPESAFE_API_KEY || readFileSync(join(homedir(),'.config/typesafe/api-key'),'utf8').trim();
 const headers: Record<string,string> = {Authorization:`Bearer ${key}`,'Content-Type':'application/json'};
 const payload = {model:jevModel,state,questions};
 const assets = images && Object.fromEntries(Object.entries(images).map(([reference, bytes]) => [
   reference, {type:'image', format:'jpeg', data_base64:Buffer.from(bytes).toString('base64')},
 ]));
 if (assets) headers['TypeSafe-Danger-Zone-Images'] = 'true';
 const response=await fetch('https://api.typesafe.ai/v1/systemone', {
   method:'POST', headers, body:JSON.stringify(assets ? {...payload,assets} : payload), signal:AbortSignal.timeout(120000),
 });
 if(!response.ok) throw new Error(`Jev request failed: HTTP ${response.status}: ${await response.text()}`);
 const result=await response.json() as Result;
 current.requests++; current.input_tokens+=result.usage.input_tokens; current.output_tokens+=result.usage.output_tokens; current.cost_usd=current.input_tokens*pricePerInputToken;
 mkdirSync(dirname(ledgerPath),{recursive:true}); writeFileSync(ledgerPath,JSON.stringify(current,null,2));
 if(current.cost_usd>spendCap) throw new Error('Jev spend exceeded configured cap');
 return result;
};
export function calculateTopic(result:Result,bonus:number) {
 let total=0; for(const [key,weight] of Object.entries(weights)) { const a=result.answers[key]; const q=topicQuestions[key as keyof typeof weights]; if(a?.type!=='score'||typeof a.score!=='number') throw new Error(`Missing score ${key}`); total+=weight*a.score/(q.criteria.length-1)*10; }
 const probabilities=['dated','official','duplicate'].map(k=>{const a=result.answers[k];if(a?.type!=='noul'||typeof a.noul!=='number') throw new Error(`Missing Noul ${k}`);return verdict(a.noul)});
 return {score:Math.round((total+bonus)*100)/100,bonus, bump:bumpDecision(probabilities[0],probabilities[1],probabilities[2]),answers:result.answers,model:result.model,usage:result.usage};
}
