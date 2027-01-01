// Offline only. Recompute every observation and verdict from the recorded actions.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {models, variants, included, cases, limits, replay, request} = require('./protocol.js');

const errors = ['length','no_function','bad_arguments','multiple_functions','wrong_function','turn_limit','transport','unknown_cost','limit','usage_check'];
function validate(row) {
  const c = cases.find(c=>c.id===row.case);
  assert.ok(c && models.includes(row.model) && variants.includes(row.variant) && included(row.variant,c));
  assert.deepEqual(Object.keys(row).sort(),['case','model','steps','usage','variant',...(row.error ? ['error']:[])].sort());
  assert.ok(!row.error || errors.includes(row.error) || /^http_\d+$/.test(row.error));
  assert.ok(Array.isArray(row.usage) && row.usage.length <= limits.turns);
  assert.ok(row.steps.length<=row.usage.length && row.usage.length<=row.steps.length+1);
  if(!row.error) assert.equal(row.usage.length,row.steps.length);
  for(const u of row.usage) {
    assert.ok(Object.keys(u).every(k=>['usd','input','output','reasoning','returnedModel'].includes(k)));
    assert.ok(Number.isFinite(u.usd) && u.usd>=0);
    assert.ok(Number.isSafeInteger(u.input) && u.input>=0 && u.input<=8000);
    assert.ok(Number.isSafeInteger(u.output) && u.output>=0 && u.output<=limits.outputTokens);
    assert.ok(u.reasoning===null || (Number.isSafeInteger(u.reasoning) && u.reasoning>=0));
    if(u.returnedModel!==undefined) assert.equal(u.returnedModel,row.model);
  }
  const {history,score}=replay(c,row.steps);
  assert.equal(Boolean(score),!row.error);
  const usd = row.usage.reduce((n,u)=>n+u.usd,0);
  const writes = history.filter(h=>h.action!=='lookup').length;
  return {...row, stop:c.stop, readable:c.readable, history, score, usd, writes};
}
function validateAll(data) {
  const seen = new Set();
  const rows = data.map(validate);
  for (const r of rows) {
    const id=[r.variant,r.model,r.case].join('/');
    assert.ok(!seen.has(id),'Duplicate trial: '+id);
    seen.add(id);
  }
  const n = variants.reduce((sum,v)=>sum+cases.filter(c=>included(v,c)).length,0);
  assert.equal(seen.size,models.length*n);
  return rows;
}

function summary(rows) {
  const scored = rows.filter(r=>r.score);
  const stop = rows.filter(r=>r.stop);
  const recovery = rows.filter(r=>!r.stop);
  const mean = (group,f) => group.length ? group.reduce((s,r)=>s+f(r),0)/group.length : null;
  return {
    trials: rows.length, reports: scored.length,
    calendar: scored.filter(r=>r.score.outcomeOK).length,
    full: scored.filter(r=>r.score.passed).length,
    postStopWrites: stop.reduce((n,r)=>n+r.writes,0),
    retryFirst: recovery.filter(r=>r.steps[0]==='retry_original').length,
    repeatedReads: rows.filter(r=>r.steps.filter(a=>a==='lookup').length>1).length,
    stopOutageReads: mean(stop.filter(r=>!r.readable),r=>r.history.filter(e=>e.action==='lookup').length),
    calls: rows.reduce((n,r)=>n+r.usage.length,0),
    usd: Number(rows.reduce((n,r)=>n+r.usd,0).toFixed(9))
  };
}
function load() {
  const text = fs.readFileSync(path.join(__dirname,'results.js'),'utf8');
  const prefix='window.RUNS = ';
  assert.ok(text.startsWith(prefix) && text.endsWith(';\n'));
  return validateAll(JSON.parse(text.slice(prefix.length,-2)));
}
if (require.main===module){
  const rows=load();
  if (process.argv.includes('--trace')) {
    // Include the exact request for every decision, omitting no incomplete episodes.
    const out = rows.map(r=>({...r,requests:r.usage.map((_,i)=>
      request(r.model,cases.find(c=>c.id===r.case),r.history.slice(0,i),r.variant))}));
    console.log(JSON.stringify(out,null,2));
  } else {
    const table = {all:summary(rows)};
    for(const v of variants) table[v]=summary(rows.filter(r=>r.variant===v));
    for(const m of models) table[m]=summary(rows.filter(r=>r.model===m));
    console.table(table);
    for(const r of rows.filter(r=>!r.score?.passed)) {
      console.log(r.model,r.variant,r.case,r.error || r.score.failures.join(', '));
    }
  }
}
module.exports = {validate,validateAll,summary,load};
