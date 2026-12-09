import { DatabaseSync } from 'node:sqlite';
import { createHash,timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import { z } from 'zod';

const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const hookSchema=z.object({id:z.string().min(1).max(200).optional(),symbol:z.string().min(1).max(80),message:z.string().min(1).max(4000),price:z.number().finite().optional(),time:z.string().max(80).optional(),channels:z.array(z.string().max(40)).max(20).optional()}).strict();
const error=(message,code='DELIVERY_FAILED',extra={})=>Object.assign(new Error(message),{code,...extra});
export async function sendChannel(channel,message,{fetcher=fetch,mailer=nodemailer}={}){
  if(channel.type==='email'){
    const transport=mailer.createTransport({host:channel.host,port:channel.port,secure:channel.secure===true,requireTLS:channel.secure!==true,auth:channel.user?{user:channel.user,pass:channel.password}:undefined,connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000});
    try{const sent=await transport.sendMail({from:channel.from,to:channel.to,subject:'ChartBridge 行情警报',text:message});if(!sent.accepted?.length||sent.rejected?.length)throw error('邮件未被全部收件服务器接受。','DELIVERY_UNCERTAIN');return {receipt:sent.messageId||'smtp-accepted'};}
    catch(e){if(e.code==='DELIVERY_UNCERTAIN')throw e;throw error('SMTP 发送未确认，请检查服务端日志或邮箱。','DELIVERY_UNCERTAIN');}finally{transport.close();}
  }
  let url,body,headers={'Content-Type':'application/json'};
  if(channel.type==='telegram'){url=`https://api.telegram.org/bot${channel.token}/sendMessage`;body={chat_id:channel.chatId,text:message.slice(0,4096)};}
  if(channel.type==='discord'){url=channel.url+'?wait=true';body={content:message.slice(0,2000),allowed_mentions:{parse:[]}};}
  if(channel.type==='slack'){url=channel.url;body={text:message.slice(0,4000),unfurl_links:false,unfurl_media:false};}
  if(channel.type==='twitter'){url='https://api.x.com/2/tweets';headers.Authorization=`Bearer ${channel.token}`;body={text:message.slice(0,260)};}
  if(!url)throw error('通知渠道类型无效。');
  let response;
  try{response=await fetcher(url,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});}
  catch{throw error('发送结果未确认；为避免重复通知，等待人工核对。','DELIVERY_UNCERTAIN');}
  if(response.status===429){const after=Number(response.headers?.get('retry-after'));throw error('平台限流，稍后重试。','RATE_LIMITED',{retryMs:Number.isFinite(after)&&after>0?Math.min(after*1000,86400000):60000});}
  if(!response.ok)throw error(`通知平台返回 HTTP ${response.status}。`,response.status>=500?'DELIVERY_UNCERTAIN':'DELIVERY_REJECTED');
  let receipt;
  try{
    if(channel.type==='slack'){if((await response.text()).trim()==='ok')receipt='slack-accepted';}
    else {const data=await response.json();
      if(channel.type==='telegram'&&data.ok===false&&data.error_code===429)throw error('平台限流，稍后重试。','RATE_LIMITED',{retryMs:Math.max(1000,Math.min(86400000,Number(data.parameters?.retry_after||60)*1000))});
      receipt=channel.type==='telegram'?(data.ok===true?data.result?.message_id:null):channel.type==='twitter'?data.data?.id:data.id;
    }
  }catch(e){if(e.code==='RATE_LIMITED')throw e;}
  if(receipt===null||receipt===undefined||receipt==='')throw error('平台没有返回明确的发送回执。','DELIVERY_UNCERTAIN');
  return {receipt:String(receipt)};
}

export class NotificationGateway {
  constructor({dir,config,send=sendChannel,publish=()=>{},clock=Date.now}){
    this.config=config;this.send=send;this.publish=publish;this.clock=clock;this.busy=false;
    this.db=new DatabaseSync(join(dir,'notifications.sqlite'));this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS incoming(id TEXT PRIMARY KEY, hash TEXT NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL, created INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS deliveries(event_id TEXT NOT NULL, channel_id TEXT NOT NULL, channel_hash TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0, receipt TEXT, error TEXT, updated INTEGER NOT NULL, PRIMARY KEY(event_id,channel_id));');
    this.db.prepare("UPDATE deliveries SET state='uncertain', error='服务中断前未确认回执，请先核对目标渠道。' WHERE state='sending'").run();
  }
  start(){this.timer=setInterval(()=>void this.drain().catch(()=>{}),1000);this.timer.unref();return this;}
  close(){clearInterval(this.timer);this.db.close();}
  accept(key,input){const config=this.config(),wanted=Buffer.from(config.webhookSecret),actual=Buffer.from(String(key));
    if(!config.webhookEnabled||actual.length!==wanted.length||!timingSafeEqual(actual,wanted))throw Object.assign(error('Webhook 未启用或地址无效。'),{status:401});
    const parsed=hookSchema.safeParse(input);if(!parsed.success)throw Object.assign(error('Webhook 消息需要 symbol、message；可选 id、price、time、channels。'),{status:400});
    const value=parsed.data,id=value.id?`tv:${value.id}`:`tv:${digest(value)}`;return this.enqueue(id,'tradingview',value);
  }
  enqueue(id,source,payload){
    const config=this.config(),hash=digest(payload),previous=this.db.prepare('SELECT hash FROM incoming WHERE id=?').get(id);
    if(previous){if(previous.hash!==hash)throw Object.assign(error('同一事件 ID 对应了不同内容。'),{status:409});return {ok:true,id,duplicate:true};}
    if(this.db.prepare("SELECT COUNT(*) AS count FROM deliveries WHERE state IN ('pending','retry','sending')").get().count>=2000)throw Object.assign(error('通知队列已满，请稍后重试。'),{status:503});
    const channels=config.channels.filter(c=>c.enabled&&(!payload.channels||payload.channels.includes(c.id)));
    if(payload.channels?.some(id=>!channels.some(c=>c.id===id)))throw Object.assign(error('指定渠道不存在或未启用。'),{status:400});
    const at=this.clock();this.db.exec('BEGIN IMMEDIATE');
    try{this.db.prepare('INSERT INTO incoming VALUES(?,?,?,?,?)').run(id,hash,source,JSON.stringify(payload),at);
      const insert=this.db.prepare("INSERT INTO deliveries(event_id,channel_id,channel_hash,state,updated) VALUES(?,?,?,'pending',?)");
      for(const channel of channels)insert.run(id,channel.id,digest(channel),at);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
    this.publish({...payload,type:'external-alert',id,source,timestamp:at});
    return {ok:true,id,duplicate:false,queued:channels.length,localOnly:!channels.length};
  }
  list(limit=100){return this.db.prepare('SELECT * FROM incoming ORDER BY created DESC LIMIT ?').all(Math.max(1,Math.min(500,limit))).map(r=>({...JSON.parse(r.payload),id:r.id,source:r.source,created:r.created,deliveries:this.db.prepare('SELECT channel_id AS channelId,state,attempts,receipt,error,updated FROM deliveries WHERE event_id=?').all(r.id)}));}
  retry(id,channelId){
    const channel=this.config().channels.find(c=>c.id===channelId&&c.enabled);if(!channel)throw Object.assign(error('请先启用此通知渠道。'),{status:400});
    const updated=this.db.prepare("UPDATE deliveries SET state='pending',attempts=0,next_at=0,error=NULL,channel_hash=?,updated=? WHERE event_id=? AND channel_id=? AND state IN ('failed','uncertain','blocked')").run(digest(channel),this.clock(),id,channelId);
    if(!updated.changes)throw Object.assign(error('此发送记录不存在，或已经发送/正在处理。'),{status:409});return {ok:true};
  }
  async drain(){if(this.busy)return;this.busy=true;
    try{const rows=this.db.prepare("SELECT d.*,i.payload FROM deliveries d JOIN incoming i ON i.id=d.event_id WHERE d.state IN ('pending','retry') AND d.next_at<=? ORDER BY d.updated LIMIT 5").all(this.clock());
      for(const row of rows){const c=this.config().channels.find(c=>c.id===row.channel_id&&c.enabled),now=this.clock();
        if(!c||digest(c)!==row.channel_hash){this.db.prepare("UPDATE deliveries SET state='blocked',error='渠道配置已变更，请核对后重试。',updated=? WHERE event_id=? AND channel_id=?").run(now,row.event_id,row.channel_id);continue;}
        this.db.prepare("UPDATE deliveries SET state='sending',attempts=attempts+1,updated=? WHERE event_id=? AND channel_id=?").run(now,row.event_id,row.channel_id);
        let state='sent',receipt=null,message=null,next=0;
        try{const p=JSON.parse(row.payload);receipt=(await this.send(c,`${p.symbol}${Number.isFinite(p.price)?' '+p.price:''}\n${p.message}${p.time?'\n'+p.time:''}`)).receipt;}
        catch(e){message=e.message;state=e.code==='DELIVERY_UNCERTAIN'?'uncertain':e.code==='RATE_LIMITED'&&row.attempts<4?'retry':'failed';next=now+(e.retryMs||30000*2**row.attempts);}
        this.db.prepare('UPDATE deliveries SET state=?,receipt=?,error=?,next_at=?,updated=? WHERE event_id=? AND channel_id=?').run(state,receipt,message,next,this.clock(),row.event_id,row.channel_id);
      }
    }finally{this.busy=false;}
  }
}
