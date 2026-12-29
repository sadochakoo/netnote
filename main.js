const {Plugin:ObsidianPlugin,PluginSettingTab,Setting,Notice,requestUrl,TFile}=require('obsidian')
const enc=s=>new TextEncoder().encode(s)
const dec=b=>new TextDecoder().decode(b)
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('')
const random=n=>hex(crypto.getRandomValues(new Uint8Array(n)))
const digest=async b=>hex(await crypto.subtle.digest('SHA-256',b))
const check=(ok,msg)=>{if(!ok) throw Error(msg)}
const crypt=async(secret,label,bytes,open=false)=>{
 const raw=await crypto.subtle.digest('SHA-256',enc('bridge-v1:'+secret))
 const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt'])
 const iv=open?bytes.slice(0,12):crypto.getRandomValues(new Uint8Array(12))
 const params={name:'AES-GCM',iv,additionalData:enc(label)}
 if(open)return new Uint8Array(await crypto.subtle.decrypt(params,key,bytes.slice(12)))
 const body=await crypto.subtle.encrypt(params,key,bytes)
 const result=new Uint8Array(body.byteLength+12)
 result.set(iv);result.set(new Uint8Array(body),12)
 return result
}
const safe=path=>{
 return typeof path==='string'&&path.split('/').every(part=>
   part&&part.trim()===part&&!part.startsWith('.')&&!/[\\:*?"<>|]|[.]$/.test(part)&&
   !Array.from(part).some(character=>character.charCodeAt(0)<32)&&
   !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))
}
const packet=(path,data)=>{
 const header=enc(JSON.stringify([path,data===null])+'\n')
 const out=new Uint8Array(header.length+(data?.length||0))
 out.set(header)
 if(data)out.set(data,header.length)
 return out
}
module.exports=class Bridge extends ObsidianPlugin{
 async onload(){
   this.cfg=await this.loadData()||{url:'',base:{},auto:false}
   this.addSettingTab(new Options(this.app,this))
   this.addRibbonIcon('refresh-cw','同步笔记',()=>this.run(true))
   this.addCommand({id:'sync',name:'立即同步',callback:()=>this.run(true)})
   const schedule=()=>{
     window.clearTimeout(this.timer)
     this.timer=window.setTimeout(()=>this.tick(),1800)
   }
   this.app.workspace.onLayoutReady(()=>{
     if(this.closed)return
     for(const name of ['create','modify','rename','delete'])
       this.registerEvent(this.app.vault.on(name,schedule))
     this.registerDomEvent(activeDocument,'visibilitychange',()=>this.tick())
     this.registerInterval(window.setInterval(()=>this.tick(),15000))
     this.tick()
   })
 }
 onunload(){this.closed=true;window.clearTimeout(this.timer)}
 tick(){if(this.cfg.auto&&!activeDocument.hidden&&!this.closed)this.run(false)}
 async run(show){
   if(this.busy)return
   this.busy=true
   try{
     const count=await this.sync()
     this.status=new Date().toLocaleTimeString()+' 同步成功，处理 '+count+' 项'
     if(show||this.failed)new Notice(this.status)
     this.failed=false
   }catch(e){
     this.status='同步暂停 · '+e.message
     if(show||!this.failed)new Notice(this.status)
     this.failed=true
   }finally{this.busy=false}
 }
 async api(path,data,binary=false){
   const {url,token}=this.cfg
   const u=new URL(url)
   check(u.origin===url&&(u.protocol==='https:'||url==='http://127.0.0.1:8787'),'请填写 HTTPS 根地址')
   const res=await requestUrl({url:url+'/'+path,method:data?'POST':'GET',
     headers:path.startsWith('claim/')?{}:{Authorization:'Bearer '+token,
       'x-bridge-key':await digest(enc('identity:'+this.cfg.key))},
     ...(data?{body:data.buffer,contentType:'application/octet-stream'}:{}),throw:false})
   check(res.status===200,'HTTP '+res.status+(res.status===409?' 并发变更，请重试':''))
   return binary?new Uint8Array(res.arrayBuffer):res.json
 }
 async init(token){
   check(!this.cfg.key&&/^[a-f0-9]{64}$/.test(token),'请输入 64 位十六进制令牌')
   const u=new URL(this.cfg.url)
   check(u.origin===this.cfg.url&&(u.protocol==='https:'||u.origin==='http://127.0.0.1:8787'),'请填写 HTTPS 根地址')
   Object.assign(this.cfg,{token,key:random(32),pending:true})
   await this.resumeInit()
 }
 async resumeInit(){
   check(this.cfg.pending&&!this.initializing,'当前无法重试')
   this.initializing=true
   try{
     await this.saveData(this.cfg)
     await this.api('init/'+await digest(enc('identity:'+this.cfg.key)),new Uint8Array(0))
     await this.api('list')
     delete this.cfg.pending
     await this.saveData(this.cfg)
   }catch(e){
     if(/HTTP (401|403)/.test(e.message)){
       delete this.cfg.key
       delete this.cfg.token
       delete this.cfg.pending
       await this.saveData(this.cfg)
     }
     throw e
   }finally{this.initializing=false}
 }
 async invite(){
   const {key,token}=this.cfg
   check(key,'尚未初始化')
   const code=random(16)
   await this.api('pair/'+await digest(enc(code)),await crypt(code,'invite',enc(JSON.stringify({key,token}))))
   return code
 }
 async join(code){
   check(!this.cfg.key&&/^[a-f0-9]{32}$/.test(code),'配对码格式错误')
   const bytes=await this.api('claim/'+await digest(enc(code)),null,true)
   const {key,token}=JSON.parse(dec(await crypt(code,'invite',bytes,true)))
   Object.assign(this.cfg,{key,token})
   await this.saveData(this.cfg)
 }
 async sync(){
   const {key,base}=this.cfg
   check(key,'请先配置 Pocket Bridge')
   const v=this.app.vault
   const idFor=p=>digest(enc('path:'+key+':'+p))
   const remote=new Map((await this.api('list')).map(x=>[x.id,x.rev]))
   if(remote.size){
     const [id,rev]=remote.entries().next().value
     if(!base[id])await crypt(key,id,await this.api('file/'+id+'/'+rev,null,true),true)
   }
   const local=new Map()
   for(const f of v.getFiles()){
     if(!safe(f.path))continue
     local.set(await idFor(f.path),f.path)
   }
   const read=async p=>{
     const f=v.getAbstractFileByPath(p)
     if(!f)return null
     check(f instanceof TFile&&f.path===p,'路径冲突 '+p)
     check(f.stat.size<=16777216,'超过 16 MiB '+p)
     return new Uint8Array(await v.readBinary(f))
   }
   const hash=b=>b===null?null:digest(b)
   const create=async(p,b)=>{
     const dirs=p.split('/').slice(0,-1)
     let parent=''
     for(const d of dirs){
       parent=parent?parent+'/'+d:d
       if(!v.getAbstractFileByPath(parent))await v.createFolder(parent)
     }
     await v.createBinary(p,b.slice().buffer)
   }
   for(const id of Object.keys(base))check(remote.has(id),'服务器缺少历史记录，请检查备份')
   const missing=Object.entries(base).filter(([id,b])=>b.hash&&!local.has(id))
   check(missing.length<5||missing.length<Object.keys(base).length/2,'大量文件缺失，已暂停，请检查本地库')
   let count=0
   const errors=[]
   for(const id of new Set([...remote.keys(),...local.keys()])){
    try{
     check(!this.closed,'已停用')
     const prev=base[id],rev=remote.get(id)||0
     check(!prev||rev>=prev.rev,'服务器版本回退')
     let path=local.get(id)||prev?.path, incoming
     if(rev&&rev!==prev?.rev){
       const body=await crypt(key,id,await this.api('file/'+id+'/'+rev,null,true),true)
       const cut=body.indexOf(10)
       const [p,deleted]=JSON.parse(dec(body.slice(0,cut)))
       check(cut>0&&safe(p)&&await idFor(p)===id,'文件验证失败')
       path=p
       incoming=deleted?null:body.slice(cut+1)
     }
     const data=await read(path), h=await hash(data)
     const changed=prev?h!==prev.hash:data!==null
     let next
     if(incoming!==undefined){
       const rh=await hash(incoming)
       if(h!==rh){
         if(changed&&data!==null){
           const dot=path.lastIndexOf('.')>path.lastIndexOf('/')?path.lastIndexOf('.'):path.length
           const copy=path.slice(0,dot)+' (冲突-'+random(4)+')'+path.slice(dot)
           await create(copy,data)
           new Notice('已保留本地冲突副本 '+copy)
         }
         check(await hash(await read(path))===h&&!this.closed,'同步中发生编辑，请重试')
         const file=v.getAbstractFileByPath(path)
         if(data===null)await create(path,incoming)
         else if(incoming===null)await v.trash(file,false)
         else await v.modifyBinary(file,incoming.slice().buffer)
       }
       next={path,rev,hash:rh}
     }else if(changed){
       check(!this.closed,'已停用')
       const res=await this.api('file/'+id+'/'+rev,await crypt(key,id,packet(path,data)))
       next={path,rev:res.rev,hash:h}
     }
     if(next){base[id]=next;count++}
    }catch(e){errors.push(e.message)}
   }
   if(count)await this.saveData(this.cfg)
   check(!errors.length,errors.length+' 项未完成 '+errors[0])
   return count
 }
}
class Options extends PluginSettingTab{
 constructor(app,p){super(app,p);this.p=p}
 display(){
   const p=this.p,c=p.cfg,box=this.containerEl
   box.empty()
   const row=(name,desc='')=>new Setting(box).setName(name).setDesc(desc)
   const button=(r,label,fn)=>r.addButton(b=>b.setButtonText(label).onClick(async()=>{
     b.setDisabled(true)
     try{await fn()}catch(e){this.display();new Notice(e.message)}finally{b.setDisabled(false)}
   }))
   if(c.pending){
     row('初始化尚未确认',c.url)
     button(row('连接恢复后重试','保留原有密钥，避免重复初始化。'),'重试',async()=>{await p.resumeInit();this.display()})
     return
   }
   if(!c.key){
     let token='',code=''
     row('服务器','两端填同一 HTTPS 地址').addText(t=>t.setPlaceholder('https://sync.example.org').setValue(c.url).onChange(v=>{if(!c.key)c.url=v.trim().replace(/\/+$/,'')}))
     button(row('首台设备','仅限空服务器').addText(t=>{
       t.inputEl.type='password'
       t.setPlaceholder('服务器令牌').onChange(v=>token=v.trim())
     }),'初始化',async()=>{await p.init(token);this.display()})
     button(row('其他设备').addText(t=>t.setPlaceholder('一次性配对码').onChange(v=>code=v.trim())),'加入',async()=>{await p.join(code);this.display()})
     return
   }
   row('已连接配置',c.url)
   button(row('邀请设备','配对码 5 分钟有效，点击文本框全选，勿公开'),'生成',async()=>{
     const code=await p.invite()
     this.display()
     row('一次性配对码').addText(t=>{
       t.setValue(code);t.inputEl.readOnly=true;t.inputEl.onclick=()=>t.inputEl.select()
     })
   })
   button(row('双向同步',p.status||'请先备份。修改和删除会同步至其他设备。'),'立即同步',async()=>{await p.run(true);this.display()})
   row('前台自动同步','编辑后和每 15 秒检查一次').addToggle(t=>t.setValue(c.auto).onChange(async v=>{
     c.auto=v;await p.saveData(c);p.tick()
   }))
 }
}
