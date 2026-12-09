import { readFile,writeFile,rename,mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes,randomUUID } from 'node:crypto';
import { z } from 'zod';

const text=z.string().max(4000),bool=z.boolean().optional();
const safeHttpUrl=z.string().max(500).refine(v=>{
  const s=v.trim();
  if(!s)return true;
  try{
    const u=new URL(s);
    return (u.protocol==='http:'||u.protocol==='https:')&&!u.username&&!u.password&&Boolean(u.hostname);
  }catch{return false;}
},'工作台服务地址必须为有效的 http(s) URL。');
const safeWsUrl=z.string().max(500).refine(v=>{
  const s=v.trim();
  if(!s)return true;
  try{
    const u=new URL(s);
    return (u.protocol==='ws:'||u.protocol==='wss:')&&!u.username&&!u.password&&Boolean(u.hostname);
  }catch{return false;}
},'WebSocket 地址必须为有效的 ws(s) URL。');
export const workbenchUrlsSchema=z.object({
  optionsUrl:safeHttpUrl.optional(),
  fundingUrl:safeHttpUrl.optional(),
  fresearchUrl:safeHttpUrl.optional(),
  dailytradeUrl:safeHttpUrl.optional(),
  equationNewsWsUrl:safeWsUrl.optional(),
  equationNewsRestUrl:safeHttpUrl.optional(),
  equationNewsEnabled:z.boolean().optional(),
}).strict();
export const channelSchema=z.object({id:z.string().regex(/^[a-z0-9_-]{1,40}$/),type:z.enum(['telegram','discord','slack','twitter','email']),name:z.string().max(80).default(''),enabled:z.boolean().default(false),token:text.optional(),chatId:z.string().max(150).optional(),url:text.optional(),host:z.string().max(253).optional(),port:z.number().int().min(1).max(65535).optional(),secure:bool,user:text.optional(),password:text.optional(),from:z.string().max(300).optional(),to:z.string().max(1000).optional()}).strict();
const schema=z.object({marketauxKey:text.optional(),tvSession:text.optional(),tvSignature:text.optional(),desktopPort:z.number().int().min(1024).max(65535).optional(),webhookEnabled:bool,workbenchUrls:workbenchUrlsSchema.optional(),channels:z.array(channelSchema).max(20).optional(),clear:z.array(z.enum(['marketauxKey','tvSession','tvSignature'])).optional()}).strict();
const secrets=['marketauxKey','tvSession','tvSignature'];
export class IntegrationConfig {
  constructor(dir){this.path=join(dir,'integrations.json');this.dir=dir;this.queue=Promise.resolve();}
  async init(){await mkdir(this.dir,{recursive:true});try{this.value=JSON.parse(await readFile(this.path,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;this.value={desktopPort:9222,webhookEnabled:false,webhookSecret:randomBytes(32).toString('hex'),workbenchUrls:{},channels:[]};await this.persist(this.value);}return this;}
  read(){return structuredClone(this.value);}
  async persist(value){const tmp=this.path+'.'+randomUUID()+'.tmp';await writeFile(tmp,JSON.stringify(value,null,2),{mode:0o600});await rename(tmp,this.path);}
  public(){const v=this.read();for(const k of secrets){v[k+'Configured']=Boolean(v[k]);delete v[k];}delete v.webhookSecret;
    v.workbenchUrls=v.workbenchUrls&&typeof v.workbenchUrls==='object'?v.workbenchUrls:{};
    v.channels=v.channels.map(c=>{const copy={...c};for(const k of ['token','url','password']){copy[k+'Configured']=Boolean(copy[k]);delete copy[k];}return copy;});return v;}
  save(input){const task=this.queue.then(async()=>{
    const p=schema.safeParse(input);if(!p.success)throw Object.assign(new Error('接入配置字段无效：'+p.error.issues[0].message),{status:400});
    const patch=p.data,next=this.read();for(const [k,v] of Object.entries(patch))if(!['clear','channels','workbenchUrls'].includes(k)&&(!secrets.includes(k)||v!==''))next[k]=v;
    if(patch.workbenchUrls){
      const merged={...(next.workbenchUrls&&typeof next.workbenchUrls==='object'?next.workbenchUrls:{})};
      for(const [k,v] of Object.entries(patch.workbenchUrls)){
        if(v===undefined)continue;
        if(typeof v==='boolean'){merged[k]=v;continue;}
        const cleaned=v.trim().replace(/\/+$/,'');
        if(cleaned)merged[k]=cleaned;else delete merged[k];
      }
      next.workbenchUrls=merged;
    }
    for(const k of patch.clear||[])delete next[k];
    if(patch.channels){
      if(new Set(patch.channels.map(c=>c.id)).size!==patch.channels.length)throw Object.assign(new Error('通知渠道 ID 重复。'),{status:400});
      next.channels=patch.channels.map(c=>{const previous=next.channels.find(x=>x.id===c.id&&x.type===c.type),out={...c};for(const k of ['token','url','password'])if(!out[k]&&previous?.[k])out[k]=previous[k];validateChannel(out);return out;});
    }
    await this.persist(next);this.value=next;return this.public();
  });this.queue=task.catch(()=>{});return task;}
}
export function validateChannel(c){
  const bad=msg=>{throw Object.assign(new Error(`${c.name||c.id}：${msg}`),{status:400});};
  if(!c.enabled)return;
  if(c.type==='telegram'&&(!/^\d+:[A-Za-z0-9_-]{20,}$/.test(c.token||'')||!/^[-@A-Za-z0-9_]{1,150}$/.test(c.chatId||'')))bad('Telegram bot token 或 chat ID 无效。');
  if(c.type==='discord'||c.type==='slack'){
    let u;try{u=new URL(c.url);}catch{bad('Webhook URL 无效。');}
    const valid=c.type==='discord'?u.hostname==='discord.com'&&/^\/api\/webhooks\/\d+\/[A-Za-z0-9_.-]+$/.test(u.pathname):u.hostname==='hooks.slack.com'&&/^\/services\/[A-Za-z0-9/_-]+$/.test(u.pathname);
    if(u.protocol!=='https:'||u.username||u.password||u.port||!valid)bad('仅支持对应平台的 HTTPS Webhook。');
  }
  if(c.type==='twitter'&&!c.token)bad('需要有发帖权限的用户访问令牌。');
  if(c.type==='email'&&(!/^[a-zA-Z0-9.-]+$/.test(c.host||'')||!c.port||!c.from||!c.to||/[\r\n]/.test(`${c.from}${c.to}`)))bad('SMTP 主机、端口、发件人与收件人不能为空。');
}
