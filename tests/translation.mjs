import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import vm from 'node:vm'

test('model fallback, isolated cache, glossary and history',async()=>{
  const source=fs.readFileSync(new URL('../src/index.ts',import.meta.url),'utf8')
    .replace(/^import .*$/gm,'').replace('export default Plugin.define','globalThis.plugin = Plugin.define')
    .replace(/^export /gm,'')
  const calls=[], events=[], store={}
  const runtime={Plugin:{define:x=>x}, Retc:{}, path:{join:()=>''},os:{homedir:()=>''},
    process:{env:{ZHIPUAI_API_KEY:'mock'}}, AbortController,AbortSignal,TextDecoder,
    setTimeout,clearTimeout,fetch:async(_,options)=>{
      const req=JSON.parse(options.body)
      calls.push(req)
      if(req.model!=='backup')return Response.json({error:{code:'1113'}},{status:400})
      return new Response('data: {"choices":[{"delta":{"content":"translation"}}],"usage":{"total_tokens":12}}\n')
    }}
  vm.runInNewContext(stripTypeScriptTypes(source),runtime)
  let rpc
  const stop=await runtime.plugin.setup({
    storage:{get:async k=>store[k],set:async(k,v)=>{store[k]=v}},
    rpc:{register:async(_,methods)=>{
      rpc=methods
      return {events:{emit:async(_,e)=>{events.push(e)}},dispose(){}}
    }},
    event:{subscribe:async function*(){
      for(const sessionID of ['s','other']) yield {type:'session.reasoning.ended',
        data:{sessionID,text:'mock text',ordinal:1}}
    }}
  })
  await new Promise(resolve=>setImmediate(resolve))
  await rpc.setSettings({fallback:'backup',glossary:'demo'})
  const translate=(sessionID='s')=>rpc.translate({sessionID})
  assert.equal((await translate()).ok,true)
  assert.equal(events.at(-1).model,'zhipuai/backup')
  assert.match(events.at(-1).info,/1113.*12 tokens/)
  assert.match(calls[1].messages[0].content,/demo/)
  await translate()
  assert.equal(calls.length,2)
  await translate('other')
  await rpc.setSettings({glossary:'changed'})
  await translate()
  assert.equal(calls.length,6)
  stop()
  assert.equal(store['history.s'][0].model,'zhipuai/backup')
  assert.notEqual(store.settings.model,'zhipuai/backup')
})
