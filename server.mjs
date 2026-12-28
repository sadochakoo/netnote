import {createServer} from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {timingSafeEqual} from 'node:crypto'

const token=process.env.TOKEN
if(!/^[a-f0-9]{64}$/.test(token)) throw Error('Set TOKEN to 32 random bytes in hex')
const db=new DatabaseSync(process.env.DB || 'vault.sqlite')
db.exec(`PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS identity(id INTEGER PRIMARY KEY, fingerprint TEXT);
 CREATE TABLE IF NOT EXISTS history(rev INTEGER PRIMARY KEY,id TEXT,body BLOB);
 CREATE INDEX IF NOT EXISTS versions ON history(id,rev);`)
const head=db.prepare('SELECT id,max(rev) rev FROM history GROUP BY id')
const current=db.prepare('SELECT coalesce(max(rev),0) rev FROM history WHERE id=?')
const pairs=new Map()
const valid=s=>/^[a-f0-9]{64}$/.test(s)
export const server=createServer(async(req,res)=>{
 const send=(status,value={})=>{
   res.writeHead(status,{'Cache-Control':'no-store','Content-Type':Buffer.isBuffer(value)?'application/octet-stream':'application/json'})
   res.end(Buffer.isBuffer(value)?value:JSON.stringify(value))
 }
 try{
   const [root,op,id,n,...extra]=req.url.split('/')
   if(root||extra.length||!['GET','POST'].includes(req.method)) return send(400)
   const post=req.method==='POST'
   if(op==='claim'&&!post&&valid(id)){
     const pair=pairs.get(id)
     pairs.delete(id)
     return pair&&pair.until>Date.now()?send(200,pair.data):send(404)
   }
   const auth=Buffer.from(req.headers.authorization||'')
   const expected=Buffer.from('Bearer '+token)
   if(auth.length!==expected.length||!timingSafeEqual(auth,expected)) return send(401)
   if(post&&op==='init'&&valid(id)){
     db.prepare('INSERT OR IGNORE INTO identity VALUES(1,?)').run(id)
     return send(200)
   }
   const identity=db.prepare('SELECT fingerprint FROM identity WHERE id=1').get()
   if(identity&&identity.fingerprint!==req.headers['x-bridge-key'])return send(403)
   if(!identity&&op!=='list')return send(403)
   if(!post&&op==='list') return send(200,head.all())
   if(!valid(id)) return send(400)
   if(!post&&op==='file'){
     const row=db.prepare('SELECT body FROM history WHERE id=? AND rev=?').get(id,Number(n))
     return row?send(200,Buffer.from(row.body)):send(404)
   }
   if(!post||!['pair','file'].includes(op)) return send(400)
   let size=0
   const chunks=[]
   for await(const chunk of req){
     size+=chunk.length
     if(size>(op==='pair'?4096:17*1024*1024)) return send(413)
     chunks.push(chunk)
   }
   if(size<28) return send(400)
   const data=Buffer.concat(chunks)
   if(op==='pair'){
     for(const [key,p] of pairs) if(p.until<Date.now()) pairs.delete(key)
     if(pairs.size>=32||pairs.has(id)) return send(409)
     pairs.set(id,{data,until:Date.now()+300000})
     return send(200)
   }
   if(current.get(id).rev!==Number(n)) return send(409)
   const rev=db.prepare('INSERT INTO history(id,body) VALUES(?,?)').run(id,data).lastInsertRowid
   send(200,{rev})
 }catch{send(500)}
})
if(process.env.IN_PROCESS!=="1")server.listen(Number(process.env.PORT||8787),process.env.HOST||'127.0.0.1',()=>console.log('ready',server.address().port))
