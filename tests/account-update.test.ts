import test from 'node:test';
import assert from 'node:assert/strict';
import {updateAccountOnOpen, type AccountUpdate} from '../frontend/src/modules/data/account-update';
import {LockedError} from '../frontend/src/modules/access/transport';

test('opening checks once, follows server retry timing, and reloads data before reporting completion', async () => {
  const events: string[]=[], waits: number[]=[]; let requests=0;
  await updateAccountOnOpen({signal:new AbortController().signal,
    notify: state=>events.push(state.phase), refresh:async()=>{events.push('refresh');},
    request:async(path,init)=>{
      assert.equal(path,'/api/v1/sync/daily');assert.equal(init?.method,'POST');assert.equal(init?.body,'{}');
      return Response.json(++requests===1?{status:'pending',retryAfterSeconds:38}:{status:'up_to_date',asOf:'20260102'});
    }, wait:async ms=>{waits.push(ms);},
  });
  assert.equal(requests,2);assert.deepEqual(waits,[38000]);assert.deepEqual(events,['checking','pending','refresh','done']);
});

test('already current data ends the opening check without starting a polling loop', async () => {
  let requests=0,refreshes=0;
  const run=()=>updateAccountOnOpen({signal:new AbortController().signal,notify:()=>{},refresh:async()=>{refreshes++;},request:async()=>{requests++;return Response.json({status:'up_to_date'});},wait:async()=>{assert.fail('must not poll after completion');}});
  await run();assert.equal(requests,1);assert.equal(refreshes,1);
  await run();assert.equal(requests,2);assert.equal(refreshes,2);
});

test('failed or quarantined updates never replace the displayed snapshot or claim success', async () => {
  for(const status of ['needs_attention','quarantined']){
    const states:AccountUpdate[]=[];let requests=0;
    await updateAccountOnOpen({signal:new AbortController().signal,notify:state=>states.push(state),refresh:async()=>{assert.fail('preserve existing data');},request:async()=>{requests++;return Response.json({status});}});
    assert.equal(requests,1);assert.deepEqual(states.map(s=>s.phase),['checking','attention']);assert.match(states.at(-1)!.message!,/上次数据/);
  }
});

test('hiding or locking the site cancels retries and discards late results', async () => {
  for(const when of ['before','response','waiting']){
    const controller=new AbortController(), states:AccountUpdate[]=[];let requests=0;
    if(when==='before')controller.abort();
    await updateAccountOnOpen({signal:controller.signal,notify:state=>{states.push(state);if(state.phase==='pending')controller.abort();},refresh:async()=>{assert.fail('no refresh after lock');},request:async()=>{requests++;if(when==='response')controller.abort();return Response.json({status:when==='waiting'?'pending':'up_to_date'});}});
    assert.equal(requests,when==='before'?0:1);assert.ok(!states.some(s=>['done','attention'].includes(s.phase)));
  }
});

test('unconfigured accounts stay quiet; connection failures are visible and never loop', async () => {
  for(const error of ['CONNECTION_REQUIRED','HISTORY_REQUIRED','SERVICE_UNAVAILABLE']){
    const states:AccountUpdate[]=[];let requests=0;
    await updateAccountOnOpen({signal:new AbortController().signal,notify:state=>states.push(state),refresh:async()=>{assert.fail();},request:async()=>{requests++;return Response.json({error},{status:422});}});
    assert.equal(requests,1);assert.equal(states.at(-1)!.phase,error==='SERVICE_UNAVAILABLE'?'attention':'idle');
  }
  const phases:string[]=[];
  await updateAccountOnOpen({signal:new AbortController().signal,notify:s=>phases.push(s.phase),refresh:async()=>{assert.fail();},request:async()=>{throw new LockedError();}});
  assert.deepEqual(phases,['checking']);
});

test('pending reports respect a minimum retry delay and stop after the bounded opening check', async () => {
  let clock=0,requests=0;const phases:string[]=[],waits:number[]=[];
  await updateAccountOnOpen({signal:new AbortController().signal,notify:s=>phases.push(s.phase),refresh:async()=>{assert.fail();},now:()=>clock,request:async()=>{requests++;return Response.json({status:'pending',retryAfterSeconds:0});},wait:async ms=>{waits.push(ms);clock+=15*60*1000;}});
  assert.equal(requests,1);assert.deepEqual(waits,[15000]);assert.equal(phases.at(-1),'attention');
});
