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
const limit=16*1024*1024
const imagePath=path=>/\.(png|apng|jpe?g|gif|webp|heic|heif|avif|svg|bmp|tiff?|ico|jxl)$/i.test(path)
const textPath=path=>/\.(md|txt|json|base|canvas|csv|xml|svg|html?|css|js|ya?ml|tex|excalidraw)$/i.test(path)
const canUnzip=()=>typeof DecompressionStream==='function'
const canZip=()=>canUnzip()&&typeof CompressionStream==='function'
const notePix=data=>{
 const text=dec(data)
 const privateLinks=text.match(/obsidian:\/\/notepix\/(?:v2\/)?[^\s)\]]+/gi)||[]
 const v2=privateLinks.filter(link=>/^obsidian:\/\/notepix\/v2\//i.test(link))
 const invalid=v2.filter(link=>{
   try{
     const parts=link.slice('obsidian://notepix/v2/'.length).split('/')
     return parts.length<4||parts.some(part=>!decodeURIComponent(part).trim())
   }catch{return true}
 })
 return {
   v2:v2.length,invalid:invalid.length,
   private:privateLinks.length,
   public:(text.match(/https:\/\/(?:raw\.githubusercontent\.com\/|cdn\.jsdelivr\.net\/gh\/)[^\s)\]]+/gi)||[]).length,
   local:(text.match(/!\[\[[^\]\n]+\.(?:png|jpe?g|webp|gif|svg|avif)(?:\||\]\])/gi)||[]).length
 }
}
const transform=async(bytes,stream,max)=>{
 const reader=new Blob([bytes]).stream().pipeThrough(stream).getReader()
 const chunks=[]
 let length=0
 try{
   while(true){
     const {done,value}=await reader.read()
     if(done)break
     length+=value.length
     check(length<=max,'解压或压缩数据超限')
     chunks.push(value)
   }
 }finally{await reader.cancel().catch(()=>{})}
 const out=new Uint8Array(length)
 let offset=0
 for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.length}
 return out
}
const packet=(path,data,format)=>{
 const header=enc(JSON.stringify(format?{version:2,path,...format}:[path,data===null])+'\n')
 const out=new Uint8Array(header.length+(data?.length||0))
 out.set(header)
 if(data)out.set(data,header.length)
 return out
}
const encodeFile=async(path,data,hash,sources,optimized)=>{
 const plain=()=>({bytes:packet(path,data)})
 if(!optimized||!data)return plain()
 if(!textPath(path)){
   const source=sources.get(hash)
   if(source&&data.length>=256){
     const bytes=packet(path,null,{kind:'reference',source,hash,size:data.length})
     if(bytes.length<data.length)return {bytes,source}
   }
 }else if(data.length>=512&&canZip()){
   try{
     const zipped=await transform(data,new CompressionStream('gzip'),data.length)
     const bytes=packet(path,zipped,{kind:'gzip',size:data.length})
     if(bytes.length<=data.length*0.9)return {bytes,gzip:true}
   }catch{return plain()}
 }
 return plain()
}
const decodeFile=async(id,rev,key,api,idFor,localCopy)=>{
 const body=await crypt(key,id,await api('file/'+id+'/'+rev,null,true),true)
 const cut=body.indexOf(10)
 check(cut>0&&cut<=65536,'文件头无效')
 const header=JSON.parse(dec(body.subarray(0,cut)))
 const legacy=Array.isArray(header)
 const path=legacy?header[0]:header.path
 check(safe(path)&&await idFor(path)===id,'文件验证失败')
 const bytes=body.slice(cut+1)
 if(legacy){
   check(header.length===2&&typeof header[1]==='boolean'&&bytes.length<=limit&&(!header[1]||!bytes.length),'旧版文件无效')
   return {path,data:header[1]?null:bytes}
 }
 const {version,kind,size,source,hash}=header
 check(version===2&&Number.isSafeInteger(size)&&size>=0&&size<=limit,'未知格式或文件超限')
 if(kind==='gzip'){
   check(canUnzip(),'当前设备缺少 gzip 解压支持，请更新系统或 Obsidian')
   const data=await transform(bytes,new DecompressionStream('gzip'),size)
   check(data.length===size,'解压长度异常')
   return {path,data}
 }
 check(kind==='reference'&&localCopy&&!bytes.length&&/^[a-f0-9]{64}$/.test(source?.id)&&
   Number.isSafeInteger(source.rev)&&source.rev>0&&source.rev<rev,'无效附件引用')
 const data=await localCopy(hash)||(await decodeFile(source.id,source.rev,key,api,idFor)).data
 check(data?.length===size&&await digest(data)===hash,'附件完整性检查失败')
 return {path,data,source}
}
module.exports=class Bridge extends ObsidianPlugin{
 async onload(){
   this.cfg=await this.loadData()||{url:'',base:{},auto:false}
   this.progress=this.addStatusBarItem?.()
   this.addSettingTab(new Options(this.app,this))
   this.addRibbonIcon('refresh-cw','同步笔记',()=>this.run(true))
   this.addCommand({id:'sync',name:'立即同步',callback:()=>this.run(true)})
   this.addCommand({id:'verify',name:'完整扫描并同步',callback:()=>this.run(true,true)})
   this.addCommand({id:'notepix',name:'检查 NotePix 图片引用',callback:()=>this.inspectImages().catch(error=>new Notice(error.message))})
   const schedule=(file,oldPath)=>{
     this.scan?.delete(file.path)
     if(typeof oldPath==='string')this.scan?.delete(oldPath)
     this.generation=(this.generation||0)+1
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
 async run(show,full=false){
   if(this.busy)return
   this.busy=true
   try{
     const count=await this.sync(full)
     const {skipped,gzip,refs,saved,held}=this.stats
     this.status=new Date().toLocaleTimeString()+' 处理 '+count+' 项，跳过 '+skipped+' 项，压缩 '+gzip+' 项，复用 '+refs+' 项，节省约 '+Math.round(saved/1024)+' KiB'+(held?'。本机缺少 '+held+' 张图片，未传播批量删除。':'')
     if(show||this.failed||(held&&held!==this.lastHeld))new Notice(this.status)
     this.lastHeld=held
     this.failed=false
   }catch(e){
     this.status='同步暂停 · '+e.message
     if(show||!this.failed)new Notice(this.status)
     this.failed=true
   }finally{this.busy=false;this.progress?.setText('')}
 }
 async api(path,data,binary=false,upgrade=false){
   const {url,token}=this.cfg
   const u=new URL(url)
   check(u.origin===url&&(u.protocol==='https:'||url==='http://127.0.0.1:8787'),'请填写 HTTPS 根地址')
   const options={url:url+'/'+path,method:data?'POST':'GET',
     headers:path.startsWith('claim/')?{}:{Authorization:'Bearer '+token,'x-bridge-version':'2',
       ...(upgrade?{'x-bridge-upgrade':'confirm-v2'}:{}),
       'x-bridge-key':await digest(enc('identity:'+this.cfg.key))},
     ...(data?{body:data.buffer,contentType:'application/octet-stream'}:{}),throw:false}
   const retryable=!data&&(path==='list'||path.startsWith('file/'))
   let res
   for(let attempt=0;attempt<3;attempt++){
     check(!this.closed,'已停用')
     try{
       res=await requestUrl(options)
       if(!retryable||![408,429,502,503,504].includes(res.status)||attempt===2)break
     }catch(error){
       if(!retryable||attempt===2)throw error
     }
     await new Promise(resolve=>globalThis.setTimeout(resolve,500*(attempt+1)))
   }
   check(res.status===200,'HTTP '+res.status+(res.status===409?' 并发变更，请重试':''))
   if(path==='list'){
     const result=res.json
     this.modern=result?.protocol===2
     this.optimized=this.modern&&result.optimized===true
     const files=this.modern?result.files:result
     check(Array.isArray(files),'同步清单无效')
     return files
   }
   return binary?new Uint8Array(res.arrayBuffer):res.json
 }
 async upgrade(){
   check(!this.busy&&canZip(),'同步进行中或缺少 gzip 支持')
   this.busy=true
   try{
     await this.api('list',new Uint8Array(0),false,true)
     check(this.optimized,'请先升级服务器')
   }finally{this.busy=false}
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
 async inspectImages(){
   const {vault,metadataCache,plugins}=this.app
   const issues=[]
   let privateCount=0,v2Count=0,publicCount=0,missing=0,invalid=0
   for(const file of vault.getMarkdownFiles()){
     check(!this.closed,'已停用')
     const info=notePix(await vault.readBinary(file))
     privateCount+=info.private
     v2Count+=info.v2
     publicCount+=info.public
     invalid+=info.invalid
     if(info.invalid)issues.push(file.path)
     for(const embed of metadataCache.getFileCache(file)?.embeds||[]){
       const link=embed.link.split('#')[0]
       if(!imagePath(link)||/^(?:[a-z]+:|\/\/)/i.test(link))continue
       if(!metadataCache.getFirstLinkpathDest(link,file.path)){
         missing++
         issues.push(file.path)
       }
     }
   }
   const installed=!!plugins?.plugins?.notepix
   const result='NotePix '+(installed?'已加载':'未加载')+' · 私有 v2 '+v2Count+'，旧式 '+(privateCount-v2Count)+'，GitHub / CDN '+publicCount+'，格式异常 '+invalid+'，本地未解析 '+missing+
     (privateCount&&!installed?'。私有图片需要启用 NotePix 并配置仓库访问权限。':'')+
     (issues.length?'。请核对 '+[...new Set(issues)].slice(0,5).join('、'):'')
   this.imageReport=result
   new Notice(result,10000)
   return {privateCount,v2Count,publicCount,invalid,missing}
 }
 async sync(full=false){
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
   const files=v.getFiles().filter(file=>safe(file.path))
   for(let offset=0;offset<files.length;offset+=16){
     const batch=files.slice(offset,offset+16).map(file=>file.path)
     const ids=await Promise.all(batch.map(idFor))
     batch.forEach((path,index)=>local.set(ids[index],path))
   }
   if(!this.scan||full||!this.checkedAt||Date.now()-this.checkedAt>600000){
     this.scan=new Map()
     this.checkedAt=Date.now()
   }
   const stats=this.stats={skipped:0,gzip:0,refs:0,saved:0,private:0,v2:0,public:0,local:0,notes:0}
   const sources=new Map()
   const copies=new Map()
   const remember=(id,row)=>{
     if(row.hash&&!textPath(row.path)){
       sources.set(row.hash,row.source||{id,rev:row.rev})
       copies.set(row.hash,row.path)
     }
   }
   for(const [id,row] of Object.entries(base))remember(id,row)
   const stamp=path=>{
     const file=v.getAbstractFileByPath(path)
     if(file instanceof TFile&&file.path===path&&Number.isFinite(file.stat.mtime))
       return file.stat.mtime+':'+file.stat.size
   }
   const read=async p=>{
     const f=v.getAbstractFileByPath(p)
     if(!f)return null
     check(f instanceof TFile&&f.path===p,'路径冲突 '+p)
     check(f.stat.size<=16777216,'超过 16 MiB '+p)
     return new Uint8Array(await v.readBinary(f))
   }
   const hash=b=>b===null?null:digest(b)
   const localCopy=async expected=>{
     const path=copies.get(expected)
     if(!path||!safe(path))return
     const data=await read(path)
     if(data&&await digest(data)===expected)return data
   }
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
   const absentImages=missing.filter(([,row])=>imagePath(row.path)).length
   stats.held=0
   check(missing.length<5||missing.length<Object.keys(base).length/2,'大量文件缺失，已暂停，请检查本地库')
   let count=0
   const errors=[]
   const pending=new Set([...remote.keys(),...local.keys()])
   let processed=0
   for(const id of pending){
    processed++
    if(processed===1||processed%10===0||processed===pending.size)
      this.progress?.setText('Pocket Bridge '+processed+'/'+pending.size)
    try{
     check(!this.closed,'已停用')
     const prev=base[id],rev=remote.get(id)||0
     check(!prev||rev>=prev.rev,'服务器版本回退')
     if(absentImages>=5&&prev?.hash&&imagePath(prev.path)&&!local.has(id)&&rev===prev.rev){
       stats.held++
       this.scan.delete(prev.path)
       continue
     }
     let path=local.get(id)||prev?.path, incoming,source
     const generation=this.generation
     if(rev&&rev!==prev?.rev){
       const decoded=await decodeFile(id,rev,key,this.api.bind(this),idFor,localCopy)
       path=decoded.path
       incoming=decoded.data
       source=decoded.source
     }
     const before=stamp(path)
     const cached=this.scan.get(path)
     if(before&&cached?.stamp===before&&prev?.hash&&cached.hash===prev.hash&&rev===prev.rev){
       stats.skipped++
       continue
     }
     this.scan.delete(path)
     const data=await read(path), h=await hash(data)
     check(generation===this.generation&&before===stamp(path),'读取期间发生编辑，请重试')
     const changed=prev?h!==prev.hash:data!==null
     let next
     if(incoming!==undefined){
       const rh=await hash(incoming)
       if(h!==rh){
         check(!(incoming===null&&data!==null&&imagePath(path)),'远端已删除图片，保留本地文件。请另存或确认后手动移除 '+path)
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
       next={path,rev,hash:rh,...(source?{source}:{})}
     }else if(changed){
       check(!this.closed,'已停用')
       const encoded=await encodeFile(path,data,h,sources,this.optimized)
       check(!this.closed&&generation===this.generation&&before===stamp(path),'上传前发生编辑，请重试')
       const res=await this.api('file/'+id+'/'+rev,await crypt(key,id,encoded.bytes))
       next={path,rev:res.rev,hash:h,...(encoded.source?{source:encoded.source}:{})}
       if(encoded.gzip)stats.gzip++
       if(encoded.source)stats.refs++
       if(encoded.gzip||encoded.source)stats.saved+=data.length-encoded.bytes.length
     }
     if(next){
       base[id]=next
       remember(id,next)
       count++
     }
     const finalData=incoming===undefined?data:incoming
     if(finalData!==null&&generation===this.generation&&before===stamp(path)&&(incoming===undefined||next.hash===h)){
       const pix=/\.md$/i.test(path)?notePix(finalData):null
       this.scan.set(path,{stamp:before,hash:h,pix})
     }else if(incoming!==undefined&&incoming!==null&&/\.md$/i.test(path)){
       this.scan.set(path,{pix:notePix(incoming)})
     }
    }catch(e){errors.push(e.message)}
   }
   const paths=new Set(local.values())
   for(const row of Object.values(base))if(row.hash)paths.add(row.path)
   for(const [path,record] of this.scan){
     if(!paths.has(path)){this.scan.delete(path);continue}
     if(record.pix){
       for(const field of ['private','v2','public','local'])stats[field]+=record.pix[field]
       if(record.pix.private)stats.notes++
     }
   }
   if(count)this.unsaved=true
   if(this.unsaved){await this.saveData(this.cfg);this.unsaved=false}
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
   const syncImages=p.stats?'同步扫描发现 '+p.stats.notes+' 篇笔记含私有引用，v2 共 '+p.stats.v2+' 处。':''
   button(row('NotePix 与本地图片',p.imageReport||syncImages+'只检查引用，不访问图床或删除图片。'),'检查',async()=>{await p.inspectImages();this.display()})
   if(p.optimized){
     row('优化格式已开启',canZip()?'新文本按需压缩，相同附件复用加密历史，旧版客户端已停用。':'系统缺少 gzip 支持，请更新系统和 Obsidian。')
   }else if(!canZip()){
     row('兼容格式','当前设备缺少 gzip 支持。请更新系统和 Obsidian 后再开启优化。')
   }else{
     let confirmed=false
     row('启用压缩和附件去重','先确认所有设备都已升级到 0.2.0 并支持 gzip。开启后全库生效，旧版无法同步，不可直接降级。')
       .addToggle(toggle=>toggle.setValue(false).onChange(value=>{confirmed=value}))
     button(row('全库格式升级','仅需操作一次，不重传已有文件。'),'确认开启',async()=>{
       check(confirmed,'请先确认所有设备均已升级')
       await p.upgrade()
       this.display()
     })
   }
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
