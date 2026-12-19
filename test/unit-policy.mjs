import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { apply, DEFAULTS } from '../index.js'
import { classifyResult } from '../lib/outcome.js'
import { callEntry, newHygiene, recordCall } from '../lib/hygiene.js'
import { errorSignature } from '../lib/detectors.js'
import { fakeCtx, fakeAgent, sleep } from './harness.mjs'

let passed = 0
async function check(label, fn) {
  await fn()
  console.log('ok   ', label)
  passed++
}

const create = (options = {}) => {
  const agent = fakeAgent(), ctx = fakeCtx()
  apply(ctx, { traceFile:null, logFile:null, dropReasoningOverChars: 0, ...options })
  let step = 0, turn = 1
  const pre = (messages=[], kind='enter') => ctx.waterfall('agent/pre-step',
    [{ agent, turn, step:++step, messages }], async () => ({ kind, messages }))
  const end = (signal) => ctx.serial('agent/turn-stopping',{agent,turn,signal})
  const retry = (signal) => ctx.waterfall('agent/request-error',
    [{agent,turn,step,signal,failure:{code:'LOOP_GUARD_STALLED'}}], async()=>undefined)
  const frame = f => ctx.emit('agent/assistant-stream',{agent,frame:{...f,turn,step,attemptId:step}})
  const emit = chunk => frame({type:'chunk',chunk})
  const reply = (kind, tools=[], text='', eventType='assistant/message') => {
    frame({type:'start'})
    if(text) emit({type:'text-delta',index:tools.length,text})
    tools.forEach((name,index) => {
      emit({type:'tool-call-delta',index,id:String(index),name,argumentsDelta:'{}'})
      emit({type:'block-end',index,block:{type:'tool-call',id:String(index),name,arguments:'{}'}})
    })
    emit({type:'finish',reason:{kind}})
    frame({type:'end',outcome:{kind:'committed',eventType}})
  }
  const event = (type,data) => ctx.emit('session/event',agent.session,{type,data})
  const result = (name,r={},extra={}) => ctx.emit('tools/result',{agent,name,callId:'0',arguments:{},...extra},{isError:false,...r})
  const advance = () => { turn++; step=0; return pre() }
  return {ctx,agent,pre,end,retry,reply,result,event,advance}
}
const user = {source:{kind:'user'},content:[{type:'text',text:'correction'}]}
const oldWarn=console.warn
const warnings=[]
console.warn=(...args)=>warnings.push(JSON.stringify(args))
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guard-policy-'))

await check('recurring failures rearm on four NEW failures despite an advancing window',()=>{
  const state=newHygiene(),hits=[]
  for(let n=1;n<=24;n++){
    const hit=recordCall(state,callEntry(n%2?'read':'mcp__w__A',{n},n%2===0,'no'),DEFAULTS)
    if(hit)hits.push(n)
  }
  assert.deepEqual(hits,[8,16,24])
})

await check('long paths, non-ASCII and numeric filenames stay distinct',()=>{
  for(const pair of [['第1章','第2章'],['20261001.md','20261101.md'],['x'.repeat(200)+'A','x'.repeat(200)+'B']]){
    assert.notEqual(...pair.map(errorSignature))
  }
})

await check('Windows status signatures are restricted to the matching producer',()=>{
  const cases={Snapshot:'Error capturing desktop state: denied', Screenshot:'Error capturing screenshot: failed',
    Click:'Warning: disabled so the click went nowhere.',Type:'Warning: reads back other, not the typed text.',
    MultiEdit:'Warning: field still held text after clearing input.', WaitFor:'Timed out after 5s',
    Scrape:'No DOM information found.',Clipboard:'Error: access denied'}
  for(const [name,text] of Object.entries(cases)){
    const result={isError:false,content:[{type:'text',text}]}
    assert.ok(classifyResult('mcp__windows__'+name,result).failed)
    assert.ok(!classifyResult('mcp__other__'+name,result).failed)
    assert.ok(!classifyResult('read',result).failed)
  }
  assert.ok(!classifyResult('mcp__windows__Snapshot',{content:'UI tree: Error capturing desktop state: text'}).failed)
})

await check('interleaved user steer on truncation retains stickiness until a confirmed result',async()=>{
  const h=create();await h.pre()
  h.reply('max-tokens',['read'])
  await h.pre([user])
  h.reply('tool-calls',['read']); h.result('read')
  await h.end();await h.end()
  assert.equal(h.agent.calls.length,1)
})

// 0.5.1: an earlier write or shell call no longer blocks the guard. A rethink re-sends the
// request of a response that never ran anything; a steer follows results that are already in.
for(const [name,result,args] of [
  ['write',{isError:true},{}], ['pwsh',{isError:false},{}], ['mcp__windows__Click',{content:'queued'},{}],
  ['mcp__windows__Screenshot',{}, {save_path:'x'}], ['native_action',{content:'unknown'},{}],
]){
  await check('after a call with possible side effects the turn is still recoverable: '+name,async()=>{
    const h=create();await h.pre()
    h.reply('max-tokens',['read']); await h.pre([user])
    h.reply('tool-calls',[name]);h.result(name,result,{arguments:args})
    await h.end()
    assert.deepEqual(h.agent.calls.map(c=>c.message.source.reason ?? c.message.content[0].text.slice(0,24)).length,1,'continued past the tool result')
    assert.match(h.agent.calls[0].message.content[0].text,/results of your tool calls are above/)
    assert.match(h.agent.calls[0].message.content[0].text,/Never replay a write/)
    assert.deepEqual(await h.retry(),{kind:'retry'},'a discarded response is re-sampled')
    await h.pre();h.reply('max-tokens',[],'half an answ');await h.end()
    assert.equal(h.agent.calls.length,2)
    assert.match(h.agent.calls[1].message.content[0].text,/Finish the answer/)
  })
}

await check('a discarded response after a write is re-sampled; a stopped or owner-held turn is not, and says so',async()=>{
  const logFile=path.join(dir,'rethink.log')
  const h=create({logFile});await h.pre()
  h.reply('tool-calls',['write']);h.result('write');await h.pre()
  assert.deepEqual(await h.retry(),{kind:'retry'})
  assert.deepEqual(await h.retry(),{kind:'retry'})
  assert.equal(await h.retry(),undefined,'maxRethinks spent')
  const s=create({logFile});await s.pre()
  s.reply('tool-calls',['read']);s.result('read',{concludesTurn:true});await s.pre()
  assert.equal(await s.retry(),undefined)
  const events=fs.readFileSync(logFile,'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l).event).filter(e=>e!=='loaded')
  assert.deepEqual(events,['rethink','rethink','give-up','rethink-refused'])
})

await check('a tool call cut by the output limit: the model is told nothing ran, not told to repeat it',async()=>{
  const h=create();await h.pre()
  h.reply('max-tokens',['write']);await h.end()
  assert.equal(h.agent.calls.length,1)
  const text=h.agent.calls[0].message.content[0].text
  assert.match(text,/None of the tool calls in that response ran/)
  assert.ok(!/write/.test(text.replace('Never replay a write','')),'no tool name in the notice')
})

await check('missing, wrong, failed or nested receipts cannot satisfy a root call',async()=>{
  for(const variant of ['none','wrong','nested','partial','meta']){
    const h=create();await h.pre();h.reply('max-tokens');await h.pre([user])
    h.reply('tool-calls',variant==='partial'?['read','read']:['read'])
    if(variant!=='none')h.result(variant==='wrong'?'ls':'read',{},
      variant==='nested'?{parent:{}}:{})
    if(variant==='meta')h.result('write',{}, {parent:{}})
    await h.end()
    assert.equal(h.agent.calls.length,variant==='meta'?1:0,variant)   // meta: the root call has its receipt; a nested call beside it does not block
  }
  // a failed call is a known result: the model gets to see the error
  const h=create();await h.pre();h.reply('max-tokens');await h.pre([user])
  h.reply('tool-calls',['read']);h.result('read',{isError:true,error:{message:'missing'}})
  await h.end()
  assert.equal(h.agent.calls.length,1)
})

await check('concludesTurn, owner notices, abort, reject and failed attempts take priority',async()=>{
  for(const variant of ['concludesTurn','owner','abort','abandoned']){
    const h=create();await h.pre()
    h.reply('max-tokens',['read']);await h.pre([user])
    if(variant==='owner')h.event('user/message',{source:{kind:'melo-guard'}})
    h.reply('tool-calls',['read'],'',variant==='abandoned'?'assistant/attempt':'assistant/message')
    h.result('read',{concludesTurn:variant==='concludesTurn'})
    await h.end(variant==='abort'?AbortSignal.abort():undefined)
    assert.equal(h.agent.calls.length,0,variant)
  }
  const h=create();await h.pre()
  for(let i=0;i<4;i++)h.result('read',{isError:true,error:{message:'missing'}})
  assert.deepEqual(await h.pre([], 'reject'),{kind:'reject',messages:[]})
  assert.equal(h.agent.calls.length,0)
  assert.equal(await h.retry(AbortSignal.abort()),undefined)
})

await check('illustrative text and standalone write JSON never request execution',async()=>{
  const h=create();await h.pre()
  for(const text of ['Here is the format: <tool_call>example</tool_call>', '{"name":"write","arguments":{}}', '~~~json\n{"name":"read","arguments":{}}\n~~~']){
    await h.pre();h.reply('stop',[],text);await h.end()
  }
  assert.deepEqual(h.agent.calls,[])
})

await check('final-only failures deduplicate by identity; no raw content enters logs or notices',async()=>{
  for(const trace of [true,false]){
    const logFile=path.join(dir,'guard-'+trace)
    const traceFile=trace?path.join(dir,'trace'):null
    const h=create({logFile,traceFile})
    const marker='PRIVATE_MARKER_83746'
    await h.pre([{...user,content:[{type:'text',text:marker}]}])
    for(let i=0;i<4;i++){
      const exec={agent:h.agent,name:'mcp__server__test',arguments:{marker},callId:String(i)}
      for(let j=0;j<2;j++)h.ctx.emit('tools/result',exec,{isError:true,error:{message:marker}})
    }
    const d=await h.pre()
    assert.equal(d.messages.length,1)
    assert.match(d.messages[0].content[0].text,/failed 4 times/)
    h.event('turn/end',{turn:1,reason:{kind:'error',error:{message:marker}}})
    for(const data of [JSON.stringify(d),JSON.stringify(warnings),fs.readFileSync(logFile,'utf8'),traceFile?fs.readFileSync(traceFile,'utf8'):'']){
      assert.ok(!data.includes(marker))
    }
  }
})

await check('stall diagnostics omit partial tool names with and without tracing', async()=>{
  const marker='UNREGISTERED_374816'
  for(const trace of [false,true]){
    const logFile=path.join(dir,'stall-log-'+trace)
    const traceFile=trace?path.join(dir,'stall-trace'):null
    const h=create({traceFile,logFile,toolCallSilenceSeconds:0.02})
    for(const start of [false,true]){
      async function* provider(){
        if(start) yield {type:'block-start',index:0,blockType:'tool-call'}
        yield {type:'tool-call-delta',index:0,id:'c',name:marker,argumentsDelta:'{'}
        await sleep(80)
      }
      const chunks=[]
      for await(const chunk of h.ctx.waterfallSync('llm/stream',[{}],provider)) chunks.push(chunk)
      assert.equal(chunks.at(-1).reason.failure.code,'LOOP_GUARD_STALLED_TOOL_CALL')
    }
    for(const file of [logFile,traceFile].filter(Boolean)){
      const data=fs.readFileSync(file,'utf8')
      assert.ok(!data.includes(marker))
      const events=data.trim().split('\n').map(l=>JSON.parse(l)).filter(e=>e.event==='discard')
      assert.equal(events.length,2)
      assert.ok(events.every(e=>e.kind==='STALLED_TOOL_CALL' && !Object.hasOwn(e,'tool')))
    }
    assert.ok(!JSON.stringify(warnings).includes(marker))
  }
})

await check('unrecognized codes do not trigger retries or enter guard diagnostics',async()=>{
  const h=create(), before=warnings.length
  const payload={agent:h.agent,turn:1,step:1,failure:{code:'LOOP_GUARD_UNREGISTERED_374816'}}
  const result=await h.ctx.waterfall('agent/request-error',[payload],async()=>'host')
  assert.equal(result,'host')
  assert.equal(warnings.length,before)
})

await check('concurrent identical call IDs retain independent timings and have starts before completion',async()=>{
  const traceFile=path.join(dir,'timings')
  const h=create({traceFile});await h.pre()
  const calls=[h.agent,fakeAgent('second')].map(agent=>({name:'read',agent,arguments:{},callId:'same-id'}))
  const events=()=>fs.readFileSync(traceFile,'utf8').trim().split('\n').map(l=>JSON.parse(l))
  await Promise.all(calls.map((exec,i)=>h.ctx.waterfall('tools/execute',[exec],async()=>{
    assert.ok(events().some(r=>r.event==='tool-start'&&r.session===exec.agent.session.id))
    if(i===0)await sleep(60)
  })))
  for(const exec of calls)h.ctx.emit('tools/result',exec,{isError:false})
  const tools=events().filter(r=>r.event==='tool')
  assert.equal(tools.length,2)
  assert.ok(tools[0].ms>=45&&tools[1].ms<tools[0].ms)
  assert.notEqual(tools[0].call,tools[1].call)
})
await check('log writer: a stuck lock stalls one line only, and a failed rotation still appends',async()=>{
  const {lineWriter}=await import('../lib/diagnostics.js')
  const file=path.join(dir,'w.log')
  const write=lineWriter(file,10*1024*1024)
  fs.writeFileSync(file+'.lock','')                      // left by a killed process, still fresh
  let t=performance.now(); write('a\n'); const first=performance.now()-t
  t=performance.now(); for(let i=0;i<20;i++)write('b\n'); const rest=performance.now()-t
  assert.ok(first>=100,'the first line waits for the lock: '+first)
  assert.ok(rest<100,'later lines do not wait again: '+rest)
  fs.unlinkSync(file+'.lock'); write('c\n')
  assert.equal(fs.readFileSync(file,'utf8'),'c\n')
  // rotation target is a directory, so the rename fails: lines must still be written
  const big=path.join(dir,'big.log'); fs.mkdirSync(big+'.1'); fs.writeFileSync(path.join(big+'.1','keep'),'')
  const small=lineWriter(big,10)
  small('12345678\n'); small('abcdefgh\n')
  assert.equal(fs.readFileSync(big,'utf8'),'12345678\nabcdefgh\n')
  fs.unlinkSync(path.join(big+'.1','keep')); fs.rmdirSync(big+'.1')
})
console.warn=oldWarn
for(const file of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,file))
fs.rmdirSync(dir)
console.log(passed+' checks passed')
