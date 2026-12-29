// Run against an isolated, temporary HTTP service. No real notes or tokens.
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const secret=()=>randomBytes(32).toString('hex')
Object.assign(process.env,{TOKEN:secret(),DB:':memory:',HOST:'127.0.0.1',PORT:'0',IN_PROCESS:'1'})
const {server}=await import('./server.mjs')
server.listen(0,'127.0.0.1')
await once(server,'listening')
try{
 const origin='http://127.0.0.1:'+server.address().port
 const key=secret()
 const headers={Authorization:'Bearer '+process.env.TOKEN,'x-bridge-key':key}
 const get=path=>fetch(origin+path,{headers})
 const post=(path,body)=>fetch(origin+path,{headers,method:'POST',body})
 assert.equal((await fetch(origin+'/list')).status,401)
 assert.equal((await post('/init/'+key)).status,200)
 const id=secret(),data=randomBytes(128)
 const results=await Promise.all([post('/file/'+id+'/0',data),post('/file/'+id+'/0',data)])
 assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
 const [{rev}]=await (await get('/list')).json()
 assert.deepEqual(Buffer.from(await (await get('/file/'+id+'/'+rev)).arrayBuffer()),data)
 const modern={...headers,'x-bridge-version':'2'}
 const list=()=>fetch(origin+'/list',{headers:modern}).then(response=>response.json())
 assert.deepEqual(await list(),{protocol:2,optimized:false,files:[{id,rev}]})
 assert.equal((await fetch(origin+'/list',{method:'POST',headers:modern})).status,400)
 assert.equal((await get('/list')).status,200)
 const optIn=await fetch(origin+'/list',{method:'POST',headers:{...modern,'x-bridge-upgrade':'confirm-v2'}})
 assert.equal((await optIn.json()).optimized,true)
 assert.equal((await get('/list')).status,426)
 assert.equal((await post('/file/'+id+'/'+rev,data)).status,426)
 assert.deepEqual((await list()).files,[{id,rev}])
 assert.deepEqual(Buffer.from(await (await fetch(origin+'/file/'+id+'/'+rev,{headers:modern})).arrayBuffer()),data)
 console.log('PASS HTTP auth, concurrent writes and binary readback')
}finally{server.close()}
