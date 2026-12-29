const assert=require('node:assert/strict')

const token=require('node:crypto').randomBytes(32).toString('hex')
let server
class TFile{
 constructor(path,b){this.path=path;this.bytes=b;this.stat={size:b.byteLength}}
}

const obsidian={Plugin:class{},PluginSettingTab:class{},Notice:class{},TFile,
 async requestUrl({url:target,...opts}){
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
mod._load=original
function device(){
 const p=new Bridge(), files=new Map()
 p.cfg={url:'https://test.invalid',base:{}}
 p.saveData=async()=>{}
 p.app={vault:{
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
}
Object.assign(process.env,{TOKEN:token,DB:':memory:',IN_PROCESS:'1'})
import('./server.mjs').then(m=>{server=m.server;return test()}).catch(e=>{console.error(e);process.exitCode=1})
