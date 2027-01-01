// Explicitly opt in to paid requests. Keep the working directory private.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { cases, models, variants, included, limits, request, parseAction, replay } = require('./protocol.js');
const gateway = 'https://ai-gateway.vercel.sh/v1/';
const flags = process.argv.slice(2);
const dir = process.env.STUDY_DIR;
const cap = Number(process.env.STUDY_LIMIT_USD);
if (flags.length !== 2 || flags[0] !== '--paid' || !['pilot', ...variants].includes(flags[1]) ||
    !dir || !(cap > 0 && cap <= 10)) throw Error('See the study README for usage and cost limits.');
const secret = process.env.AI_GATEWAY_KEY_FILE;
const stat = fs.lstatSync(secret);
if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Error('Expected a private, owner-only key file');
const key = fs.readFileSync(secret,'utf8').trim();
if (!/^vck_[a-zA-Z0-9_-]+$/.test(key)) throw Error('Key format');
fs.mkdirSync(dir, {recursive:true, mode:0o700});
const file = name => path.join(dir, name);
const append = (name, data) => fs.appendFileSync(file(name), JSON.stringify(data)+'\n', {mode:0o600});
const read = name => fs.existsSync(file(name)) ? fs.readFileSync(file(name),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
const ledger = new Map(read('cost.jsonl').map(r => [r.id, r.usd]));
const spend = () => [...ledger.values()].reduce((a,b) => a+b,0);
const reserve = 0.20; // covers 8k input and 1536 output at the admitted rates, plus margin
const variant = flags[1] === 'pilot' ? 'plain' : flags[1];
const out = 'study.jsonl';
const done = new Set(read(out).map(e => e.id));
let halted = false;
async function api(route, body) {
  const r = await fetch(gateway+route, {method:body ? 'POST':'GET', redirect:'error',
    headers:{'Content-Type':'application/json', Authorization:'Bearer '+key},
    signal:AbortSignal.timeout(90000), body:body && JSON.stringify(body)});
  if (!r.ok) {
    const err = new Error('http_'+r.status);
    throw err;
  }
  return r.json();
}
function balance(info) {
  const value = Number(info.balance);
  if (!Number.isFinite(value) || value < 1) throw Error('Insufficient credit');
  return value;
}
async function generate(model, id, turn, body) {
  const uid = randomUUID();
  if (halted || spend()+reserve > cap || Buffer.byteLength(JSON.stringify(body))>5600) {
    halted = true; return {error:'limit'};
  }
  ledger.set(uid,reserve);
  append('cost.jsonl',{id:uid,usd:reserve,episode:id,turn,phase:'reserve'});
  try {
    const r = await api('chat/completions', body);
    const choice = r.choices?.[0];
    const u = r.usage || {};
    const meta = choice?.message?.provider_metadata?.gateway || {};
    const raw = meta.gatewayCost ?? u.cost;
    const cost = raw === undefined || raw === null || raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(cost) || cost < 0) {
      halted = true;
      append('diagnostic.jsonl',{id,fields:Object.keys(u),metadata:Object.keys(meta)});
      return {error:'unknown_cost'};
    }
    ledger.set(uid,cost);
    append('cost.jsonl',{id:uid,usd:cost,episode:id,turn,phase:'actual'});
    const usage = {usd:cost, input:u.prompt_tokens, output:u.completion_tokens,
      reasoning:u.completion_tokens_details?.reasoning_tokens ?? null};
    if (cost>reserve || !Number.isInteger(usage.input) || !Number.isInteger(usage.output) ||
        usage.input>8000 || usage.output>limits.outputTokens) {
      halted=true; return {error:'usage_check',usage};
    }
    if (typeof r.model==='string' && r.model.length<140 && /^[\w./:-]+$/.test(r.model)) usage.returnedModel = r.model;
    return {...parseAction(choice),usage};
  } catch(e) {
    const reason = /^http_\d+$/.test(e.message) ? e.message : 'transport';
    if (['http_401','http_403','http_402','http_429'].includes(reason)) halted=true;
    return {error:reason};
  }
}
async function episode(model, c) {
  const id=[variant,model,c.id].join('/');
  if(done.has(id))return true;
  const steps=[], usage=[];
  let error,score;
  for(let turn=1;turn<=limits.turns;turn++) {
    const prior = replay(c, steps);
    const res = await generate(model,id,turn,request(model,c,prior.history,variant));
    if (res.usage) usage.push(res.usage);
    if(res.error){error=res.error;break;}
    steps.push(res.action);
    score = replay(c,steps).score;
    if(score) break;
  }
  if(!score && !error)error='turn_limit';
  const entry={id,variant,model,case:c.id,steps,usage,...(error?{error}:{})};
  append(out, entry);
  done.add(id);
  console.log(id,steps.join(' '),error || (score.passed?'pass':'fail'),usage.reduce((s,x)=>s+x.usd,0).toFixed(6));
  return !error || !/^(http|transport|usage_check|limit|unknown_cost)/.test(error);
}
async function main(){
  const ready = balance(await api('credits'));
  console.log('start', {balance:ready, reservedOrSpent:spend(), cap});
  const catalog = (await api('models')).data;
  for (const model of models) {
    const m = catalog.find(x=>x.id===model);
    const input = Number(m?.pricing?.input), output = Number(m?.pricing?.output);
    if(!m?.tags.includes('tool-use') || !(input>0 && input<=0.000010 && output>0 && output<=0.000050)) throw Error('Unexpected rates or capabilities for '+model);
  }
  const scenarios = flags[1]==='pilot' ? [cases[0]] : cases.filter(c=>included(variant,c));
  const active = new Set(models);
  for(const c of scenarios){
    if(halted)break;
    if(balance(await api('credits')) < 1+reserve*active.size)break;
    await Promise.all([...active].map(async m=>{if(!await episode(m,c))active.delete(m);}));
  }
  console.log('finished',{balance:balance(await api('credits')),reservedOrSpent:spend(),halted});
}
const lock=file('run.lock');
fs.closeSync(fs.openSync(lock,'wx',0o600));
main().catch(e=>{console.error('Stopped:',e.message.slice(0,130));process.exitCode=1;}).finally(()=>fs.unlinkSync(lock));
