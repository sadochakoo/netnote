const assert=require('node:assert/strict')

const token=require('node:crypto').randomBytes(32).toString('hex')
let server,intercept
class TFile{
 constructor(path,b){this.path=path;this.bytes=b;this.stat={size:b.byteLength}}
}

const obsidian={Plugin:class{},PluginSettingTab:class{},Notice:class{},TFile,
 async requestUrl({url:target,...opts}){
   const forced=intercept?.()
   if(forced)return forced
   const {status,body}=await new Promise((resolve,reject)=>{
     const request=require('node:stream').Readable.from(opts.body?[Buffer.from(opts.body)]:[])
     Object.assign(request,{method:opts.method,url:new URL(target).pathname,headers:{...opts.headers,authorization:opts.headers.Authorization}})
     let status
     server.emit('request',request,{writeHead(code){status=code},end(body){resolve({status,body})}})
   })
   const r={status},arrayBuffer=Uint8Array.from(Buffer.from(body)).buffer
   return {status:r.status,arrayBuffer,get json(){return JSON.parse(Buffer.from(arrayBuffer))}}
 }}
const mod=require('node:module'),original=mod._load
mod._load=(name,...args)=>name==='obsidian'?obsidian:original(name,...args)
const Bridge=require('./main.js')
const Legacy=process.env.BRIDGE_LEGACY_CLIENT?require(process.env.BRIDGE_LEGACY_CLIENT):null
mod._load=original
function device(Client=Bridge){
 const p=new Client(), files=new Map()
 p.cfg={url:'https://test.invalid',base:{}}
 p.saveData=async()=>{}
 p.app={vault:{
   getMarkdownFiles:()=>Array.from(files.values()).filter(file=>file.path.endsWith('.md')),
   getFiles:()=>Array.from(files.values()),getAbstractFileByPath:path=>files.get(path),
   readBinary:f=>f.bytes,createFolder:async()=>{},
   createBinary:(path,b)=>{assert(!files.has(path));files.set(path,new TFile(path,b))},
   modifyBinary:(f,b)=>files.set(f.path,new TFile(f.path,b)),trash:f=>files.delete(f.path)
 }}
 p.put=(path,s)=>files.set(path,new TFile(path,Uint8Array.from(Buffer.from(s)).buffer))
 p.get=path=>Buffer.from(files.get(path).bytes).toString()
 p.files=files
 return p
}
async function optimizations(pc,tablet,token){
 const legacy=async path=>obsidian.requestUrl({url:'https://test.invalid/'+path,method:'GET',headers:{
   Authorization:'Bearer '+token,'x-bridge-key':require('node:crypto').createHash('sha256').update('identity:'+pc.cfg.key).digest('hex')
 }})
 assert(Array.isArray((await legacy('list')).json))
 const initialKey=pc.cfg.key
 const initialToken=pc.cfg.token
 const old=Legacy?device(Legacy):null
 if(old){
   await old.join(await pc.invite())
   await old.sync()
   old.put('legacy.md','来自旧版')
   await old.sync()
   await pc.sync()
   assert.equal(pc.get('legacy.md'),'来自旧版')
   pc.put('legacy.md','来自新版')
   await pc.sync()
   await old.sync()
   assert.equal(old.get('legacy.md'),'来自新版')
 }
 const original=pc.files.get('图.png')
 original.stat.mtime=100
 let reads=0
 const read=pc.app.vault.readBinary
 pc.app.vault.readBinary=file=>{if(file===original)reads++;return read(file)}
 await pc.sync(true)
 assert.equal(reads,1)
 await pc.sync()
 assert.equal(reads,1)
 original.stat.mtime++
 await pc.sync()
 assert.equal(reads,2)
 original.bytes=Uint8Array.from([3,2,1]).buffer
 await pc.sync(true)
 assert.equal(reads,3)
 await tablet.sync()
 assert.deepEqual([...new Uint8Array(tablet.files.get('图.png').bytes)],[3,2,1])
 const blob=require('node:crypto').randomBytes(128*1024)
 pc.put('旧版.png',blob)
 await pc.sync()
 await tablet.sync()
 await pc.upgrade()
 assert.equal(pc.cfg.key,initialKey)
 assert.equal(pc.cfg.token,initialToken)
 assert.equal((await legacy('list')).status,426)
 if(old){
   await assert.rejects(old.sync(),/426/)
   assert.equal(old.get('legacy.md'),'来自新版')
   console.log('PASS actual legacy client mixed read/write and upgrade block')
 }
 assert.equal((await pc.api('list')).length,Object.keys(pc.cfg.base).length)
 const text='![198](obsidian://notepix/v2/owner/repo/main/assets/%E5%9B%BE.png)\n'.repeat(300)
 pc.put('笔记.md',text)
 pc.put('重复.png',blob)
 pc.put('副本.png',blob)
 pc.put('短.md','tiny')
 pc.put('随机.txt',blob)
 await pc.sync()
 assert.equal(pc.stats.gzip,1)
 assert.equal(pc.stats.refs,2)
 assert.equal(pc.stats.v2,300)
 const entries=Object.entries(pc.cfg.base)
 const [noteId,note]=entries.find(([,row])=>row.path==='笔记.md')
 const encoded=await pc.api('file/'+noteId+'/'+note.rev,null,true)
 assert(encoded.length<1000)
 assert(!Buffer.from(encoded).includes('notepix'))
 const [refId,ref]=entries.find(([,row])=>row.path==='重复.png')
 assert((await pc.api('file/'+refId+'/'+ref.rev,null,true)).length<512)
 assert.equal(ref.source.rev,entries.find(([,row])=>row.path==='旧版.png')[1].rev)
 const originalApi=tablet.api.bind(tablet)
 tablet.api=async(route,...args)=>{
   if(route==='file/'+ref.source.id+'/'+ref.source.rev)throw Error('missing source')
   return originalApi(route,...args)
 }
 const missing=device()
 await missing.join(await pc.invite())
 missing.api=tablet.api
 await assert.rejects(missing.sync(),/missing source/)
 assert(!missing.files.has('重复.png'))
 await tablet.sync()
 tablet.api=originalApi
 assert.equal(tablet.get('笔记.md'),text)
 assert.equal(tablet.get('短.md'),'tiny')
 assert.deepEqual(Buffer.from(tablet.files.get('随机.txt').bytes),blob)
 assert.deepEqual(Buffer.from(tablet.files.get('重复.png').bytes),blob)
 pc.app.metadataCache={getFileCache:()=>({embeds:[{link:'missing.png'},{link:'https://example.org/image.png'}]}),getFirstLinkpathDest:()=>null}
 const report=await pc.inspectImages()
 assert.equal(report.v2Count,300)
 assert(report.missing>0)
 assert.equal(pc.get('笔记.md'),text)
 pc.files.delete('旧版.png')
 await pc.sync()
 await assert.rejects(tablet.sync(),/保留本地文件/)
 assert.deepEqual(Buffer.from(tablet.files.get('旧版.png').bytes),blob)
 tablet.files.delete('旧版.png')
 await tablet.sync()
 const fresh=device()
 await fresh.join(await pc.invite())
 await fresh.sync()
 assert.deepEqual(Buffer.from(fresh.files.get('副本.png').bytes),blob)
 assert.equal(fresh.get('笔记.md'),text)
 assert.equal(await fresh.sync(),0)
 let attempts=0
 intercept=()=>++attempts===1?{status:503}:null
 try{
   await fresh.api('list')
   assert.equal(attempts,2)
   attempts=0
   await assert.rejects(fresh.api('claim/'+'0'.repeat(64)),/503/)
   assert.equal(attempts,1)
 }finally{intercept=undefined}
 for(let index=0;index<5;index++)fresh.put('batch'+index+'.PNG',blob)
 await fresh.sync()
 const revisions=await fresh.api('list')
 for(let index=0;index<5;index++)fresh.files.delete('batch'+index+'.PNG')
 assert.equal(await fresh.sync(),0)
 assert.equal(fresh.stats.held,5)
 assert.deepEqual(await fresh.api('list'),revisions)
 console.log('PASS incremental reads, unchanged keys, opt-in, legacy guard, gzip, incompressible fallback, references, missing source, image protection, NotePix v2, fresh pairing')
}
async function test(){
 const a=device(),b=device(),c=device()
 await assert.rejects(c.init('0'.repeat(64)),/401/)
 const api=a.api.bind(a)
 a.api=async(...args)=>{
   const result=await api(...args)
   if(args[0].startsWith('init/'))throw Error('lost response')
   return result
 }
 await assert.rejects(a.init(token),/lost response/)
 assert.equal(a.cfg.pending,true)
 const originalKey=a.cfg.key
 a.api=api
 await a.resumeInit()
 assert.equal(a.cfg.key,originalKey)
 assert(!a.cfg.pending)
 await assert.rejects(c.init(token),/403/)
 const code=await a.invite()
 await b.join(code)
 await assert.rejects(c.join(code),/404/)
 const path='日记/我的笔记.md', note='![NotePix](obsidian://notepix/v2/example/repo/main/assets/test.png)'
 for(const invalid of ['bad\u0001name.md','../outside.md','folder/NUL.md','bad:name.md'])a.put(invalid,'skip')
 a.put(path,note);a.put('图.png',[0,255,3]);a.put('.obsidian/secret','test')
 assert.equal(await a.sync(),2)
 assert.equal(await b.sync(),2)
 assert.equal(b.get(path),note)
 assert.deepEqual([...new Uint8Array(b.files.get('图.png').bytes)],[0,255,3])
 assert.equal(await a.sync(),0)
 const [{id,rev}]=await a.api('list')
 const raw=await a.api('file/'+id+'/'+rev,null,true)
 assert(!Buffer.from(raw).includes('NotePix'))
 await assert.rejects(a.api('file/'+id+'/0',raw),/409/)
 b.put(path,'iPad');await b.sync();await a.sync();assert.equal(a.get(path),'iPad')
 a.put(path,'pc');b.put(path,'tablet')
 await a.sync();await b.sync()
 assert.equal(b.get(path),'pc')
 const copy=[...b.files.keys()].find(s=>s.includes('冲突'))
 assert.equal(b.get(copy),'tablet')
 await b.sync();await a.sync();assert.equal(a.get(copy),'tablet')
 a.files.delete(path);a.put('new.md','pc')
 await a.sync();await b.sync()
 assert(!b.files.has(path));assert.equal(b.get('new.md'),'pc')
 b.files.delete('new.md');await b.sync();await a.sync();assert(!a.files.has('new.md'))
 console.log('PASS auth pairing replay NotePix binary exclusion no-op ciphertext CAS bidirectional conflict rename delete')
 await optimizations(a,b,token)
}
Object.assign(process.env,{TOKEN:token,DB:':memory:',IN_PROCESS:'1'})
import('./server.mjs').then(m=>{server=m.server;return test()}).catch(e=>{console.error(e);process.exitCode=1})
