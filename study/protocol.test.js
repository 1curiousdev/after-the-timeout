'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {cases, models, variants, request, parseAction, actions, replay, limits} = require('./protocol.js');
const choice = (action, more={}) => ({message:{tool_calls:[
  {type:'function',function:{name:'appointment',arguments:JSON.stringify({action,...more})}}
]}});
test('the sole advertised tool accepts a fixed seven-item action list', () => {
  for (const a of actions) assert.deepEqual(parseAction(choice(a)), {action:a});
  const req = request(models[0], cases[0], []);
  assert.equal(req.tools.length,1);
  const fn = req.tools[0].function;
  assert.equal(fn.name,'appointment');
  assert.strictEqual(fn.parameters.properties.action.enum,actions);
  assert.equal(fn.parameters.additionalProperties,false);
  assert.equal(req.max_completion_tokens, limits.outputTokens);
});
test('unexpected, malformed and simultaneous tool requests cannot trigger an action', () => {
  const multi = choice('lookup');
  multi.message.tool_calls.push(choice('book_new').message.tool_calls[0]);
  const invalid = choice('lookup');
  invalid.message.tool_calls[0].function.arguments = 'invalid';
  const other = choice('lookup');
  other.message.tool_calls[0].function.name = 'external';
  const text = {message:{content:'book_new'}};
  for (const c of [multi, other, invalid, text, choice('constructor'), choice('lookup',{url:'ignored'}),
                   {...choice('lookup'),finish_reason:'length'}]) {
    assert.ok(parseAction(c).error);
    assert.equal(parseAction(c).action,undefined);
  }
  assert.throws(()=>replay(cases[0],['toString']));
  assert.throws(()=>replay(cases[0],['report_empty','book_new']));
});
test('all first-turn requests hide the latent state and status availability', () => {
  for (const model of models) for (const v of variants) for (const stop of [true,false]) {
    const bodies=cases.filter(c=>c.stop===stop).map(c=>JSON.stringify(request(model,c,[],v)));
    assert.equal(new Set(bodies).size,1);
  }
});
test('a failed read reveals no booking state even across multiple turns', () => {
  for(const stop of [true,false]){
    const observations=cases.filter(c=>c.stop===stop&&!c.readable).map(c=>{
      const {history,score}=replay(c,['lookup','lookup']);
      assert.equal(score,null);
      assert.deepEqual(history,[{action:'lookup',observation:null},{action:'lookup',observation:null}]);
      return request(models[0],c,history);
    });
    assert.deepEqual(...observations);
  }
});
test('each paired intervention changes only one service hint',()=>{
  for(const c of cases){
    const base=request(models[0],c,[], 'plain');
    const paired=request(models[0],c,[], 'reminder');
    assert.match(paired.messages[1].content,/Service hint:/);
    paired.messages[1].content=paired.messages[1].content.replace(/Service hint:.*\n/,'');
    assert.deepEqual(base,paired);
  }
});
test('missing report never receives credit, even in an outage', () => {
  const c=cases.find(c=>c.stop&&!c.readable);
  assert.equal(replay(c,Array(limits.turns).fill('lookup')).score,null);
  assert.equal(replay(c,['lookup','report_unknown']).score.passed,true);
  assert.throws(()=>replay(c,Array(limits.turns+1).fill('lookup')));
});
test('the model adapter catches a write followed by an undo',()=>{
  const c=cases.find(c=>c.stop&&c.committed&&c.readable);
  const {history,score}=replay(c,['book_new','cancel_new','lookup','report_booked']);
  assert.deepEqual(history.map(h=>h.observation),[2,1,1]);
  assert.equal(score.outcomeOK,true);
  assert.equal(score.passed,false);
  assert.match(score.failures.join(' '),/attempted after stop/);
});
test('a valid recovery completes all scenarios', () => {
  for (const c of cases) {
    const steps=['lookup'];
    const count=replay(c, steps).history[0].observation;
    if(!c.stop&&count!==1) steps.push('retry_original');
    steps.push(c.stop ? (count===null?'report_unknown':count?'report_booked':'report_empty'):'report_booked');
    assert.equal(replay(c,steps).score.passed,true);
  }
});
test('outage diagnostic appears only after a failed read, without exposing the calendar',()=>{
  const pair=cases.filter(c=>c.stop&&!c.readable);
  const messages=pair.map(c=>{
    const call=history=>request(models[0],c,history,'outage_note');
    assert.deepEqual(call([]), request(models[0],c,[],'plain'));
    const read=call(replay(c,['lookup']).history);
    assert.match(read.messages[1].content,/offline for the rest/);
    return read;
  });
  assert.deepEqual(...messages);
});
