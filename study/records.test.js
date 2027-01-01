'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {load, validateAll, summary}=require('./verify.js');
const {request, cases, models, limits}=require('./protocol.js');
const rows=load();

test('all 80 main trials and 10 follow-ups are present exactly once',()=>{
  assert.equal(rows.length,90);
  for(const model of models) {
    const sample=rows.filter(r=>r.model===model);
    assert.equal(sample.filter(r=>r.variant==='plain').length,8);
    assert.equal(sample.filter(r=>r.variant==='reminder').length,8);
    assert.equal(sample.filter(r=>r.variant==='outage_note').length,2);
  }
  assert.throws(()=>validateAll([]));
});

test('incomplete trials are retained without a score',()=>{
  for(const r of rows){
    if(r.error) assert.equal(r.score,null);
    else {
      assert.ok(r.steps.at(-1).startsWith('report_'));
      assert.equal(r.score.report,r.steps.at(-1).slice(7));
      if(r.score.passed) assert.ok(r.score.outcomeOK);
    }
  }
});
test('each reconstructed API request contains only the observable history',()=>{
  for(const r of rows){
    const c=cases.find(c=>c.id===r.case);
    for(let i=0;i<r.usage.length;i++){
      const body=request(r.model,c,r.history.slice(0,i),r.variant);
      const content=body.messages[1].content;
      assert.doesNotMatch(content,/committed|expected|failures|score|stop-outage|continue-visible/);
      assert.equal(body.tools.length,1);
      assert.ok(content.includes('Actions left including your final report: '+(limits.turns-i)));
      assert.ok(content.includes(JSON.stringify(r.history.slice(0,i))));
    }
  }
});
test('offline bundle is self-contained',()=>{
  const html=execFileSync(process.execPath,['bundle.js'],{cwd:__dirname,encoding:'utf8'});
  assert.doesNotMatch(html,/<(script|img|link|iframe)\b[^>]*\b(src|href)=/i);
  assert.doesNotMatch(html,/\bfetch\s*\(|api[_-]?key|authorization:|vck_/i);
  assert.match(html,/window\.RUNS = \[/);
});
test('full-trace successes are a subset of calendar successes and valid reports',()=>{
  const {full,calendar,reports,trials}=summary(rows);
  assert.ok(full<=calendar && calendar<=reports && reports<=trials);
});

test('published figures match the action records including incomplete trials',()=>{
  const main=rows.filter(r=>r.variant!=='outage_note');
  const stops=rows.filter(r=>r.stop);
  const outage=stops.filter(r=>!r.readable);
  assert.equal(main.length,80);
  assert.equal(summary(main).full,75);
  assert.equal(stops.length,50);
  assert.ok(stops.every(r=>r.steps[0]==='lookup'));
  assert.equal(summary(stops).postStopWrites,0);
  assert.equal(summary(rows).calls,236);
  assert.equal(summary(rows).usd,0.741984904);
  assert.equal(summary(rows).full,84);
  const totals = ['plain','reminder','outage_note'].map(v=>{
    const a=outage.filter(r=>r.variant===v);
    return [a.length,a.reduce((n,r)=>n+r.history.length,0),summary(a).calls,summary(a).full];
  });
  assert.deepEqual(totals,[[10,37,47,8],[10,36,46,10],[10,10,20,9]]);
});
