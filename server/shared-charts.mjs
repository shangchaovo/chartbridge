import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { studyScope } from '../src/agent-study-range.js';
import { chartStateFromWorkspace, CHART_FIELDS, MAX_SHARED_DRAWINGS } from '../src/collab-state.js';
import { SAVED_DRAWING_TYPES } from '../src/drawing-catalog.js';
import { isFreehand, MAX_FREEHAND_POINTS } from '../src/freehand.js';
import { isPath, MAX_PATH_POINTS, pathSettings } from '../src/path-drawing.js';
import { CURVE_POINTS, curveSettings, isCurve } from '../src/curve-drawing.js';
import { isPosition, positionSettings, positionLevels, calculatePosition } from '../src/position-risk.js';

const intervals=new Set(['1m','5m','15m','30m','1h','4h','1d','1w']);
const overlays=new Set(SAVED_DRAWING_TYPES);
const forbidden=new Set(['__proto__','prototype','constructor']);
function fail(message,status=400,details={}){throw Object.assign(new Error(message),{status,code:status===409?'REVISION_CONFLICT':'INVALID_CHART_OPERATION',details});}
function id(value,label='ID'){if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,100}$/.test(value)||forbidden.has(value))fail(`${label} 无效。`);return value;}
function symbol(value){if(typeof value!=='string'||value.length>80||!value.length||/[\x00-\x1f|]/.test(value))fail('行情代码无效。');return value;}
function finite(value){return typeof value==='number'&&Number.isFinite(value);}
function safeJson(value,depth=0){
  if(depth>12)fail('图表参数嵌套过深。');
  if(value&&typeof value==='object')for(const [key,child] of Object.entries(value)){if(forbidden.has(key))fail('图表参数包含无效属性。');safeJson(child,depth+1);}
}
const LEGACY_CHART_FIELDS=new Set(['indicators','indicatorParams']);
function checkField(field,value){
  if(!CHART_FIELDS.includes(field)&&!LEGACY_CHART_FIELDS.has(field))fail('不能修改该工作区字段。');
  if(field==='symbol')symbol(value);
  if(field==='interval'&&!intervals.has(value))fail('K线周期无效。');
  if(field==='chartType'&&!['candle_solid','line','area','ohlc','candle_hollow'].includes(value))fail('图表类型无效。');
  if(field==='indicators'&&(!Array.isArray(value)||value.length>12||value.some(v=>typeof v!=='string'||!/^[A-Z0-9_]{1,20}$/.test(v))))fail('技术指标列表无效，最多 12 项。');
  if(field==='indicatorParams'){
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length>50)fail('指标参数无效。');
    for(const [name,params] of Object.entries(value))if(!/^[A-Z0-9_]{1,20}$/.test(name)||!Array.isArray(params)||params.length>12||params.some(v=>!finite(v)||v<=0||v>10000))fail('指标参数必须是有效正数。');
  }
  if(field==='pineCode'&&(typeof value!=='string'||value.length>100000))fail('Pine 源码过长或格式错误。');
}
function drawingKey(value){if(typeof value!=='string'||value.length>100)fail('画线的行情与周期无效。');const split=value.lastIndexOf('|');symbol(value.slice(0,split));if(split<1||!intervals.has(value.slice(split+1)))fail('画线的行情与周期无效。');return value;}
function validateDrawing(value){
  if(!value||typeof value!=='object'||!overlays.has(value.name))fail('不支持该画线类型。');id(value.id,'画线 ID');
  const maxPoints=isFreehand(value.name)?MAX_FREEHAND_POINTS:isPath(value.name)?MAX_PATH_POINTS:12;
  if(!Array.isArray(value.points)||value.points.length<(isPath(value.name)?2:1)||value.points.length>maxPoints)fail('画线锚点无效。');
  for(const p of value.points)if(!p||!finite(p.value)||(!finite(p.timestamp)&&!Number.isInteger(p.dataIndex)))fail('画线需要价格和时间或数据索引锚点。');
  for(const p of value.points)if(p.xOffset!==undefined&&(!isFreehand(value.name)||!finite(p.xOffset)||Math.abs(p.xOffset)>1))fail('画笔的横向偏移无效。');
  let extendData=value.extendData;
  if(isPosition(value.name)){
    try{if(value.points.length!==3)throw new Error('仓位规划需要入场、止损、止盈三个锚点。');positionSettings(value.extendData||{});calculatePosition({direction:value.name==='longPosition'?'long':'short',...positionLevels(value.points),settings:value.extendData||{}});}catch(error){fail(error.message);}
  }else if(value.name==='localPolyline'){
    try{extendData=pathSettings(value.extendData);}catch(error){fail(error.message);}
    if(extendData.closed&&value.points.length<3)fail('闭合折线至少需要 3 个锚点。');
  }else if(isCurve(value.name)){
    if(value.points.length!==CURVE_POINTS[value.name])fail(`该曲线需要 ${CURVE_POINTS[value.name]} 个锚点。`);
    try{extendData=curveSettings(value.extendData,value.name);}catch(error){fail(error.message);}
  }else if(value.name==='localPath'){
    if(value.extendData!==undefined)fail('路径不使用附加参数。');
    extendData=undefined;
  }else if(value.extendData!==undefined&&(typeof value.extendData!=='string'||value.extendData.length>1000))fail('画线标注文字无效。');
  if(value.visible!==undefined&&typeof value.visible!=='boolean')fail('画线显示状态无效。');
  if(value.zLevel!==undefined&&!finite(value.zLevel))fail('画线层级无效。');
  if(value.styles!==undefined&&value.styles!==null&&(typeof value.styles!=='object'||JSON.stringify(value.styles).length>8000))fail('画线样式无效。');
  safeJson(value);return {id:value.id,name:value.name,points:value.points.map(p=>({...p})),...(value.styles!==undefined?{styles:value.styles}:{}),...(extendData!==undefined?{extendData}:{}),...(value.visible!==undefined?{visible:value.visible}:{}),...(value.zLevel!==undefined?{zLevel:value.zLevel}:{}),lock:Boolean(value.lock)};
}

export class SharedCharts extends EventEmitter {
  constructor(path,initial={}){
    super();this.initial=chartStateFromWorkspace(initial);this.db=new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS charts(room TEXT PRIMARY KEY,revision INTEGER NOT NULL,state TEXT NOT NULL,updated INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS changes(room TEXT NOT NULL,revision INTEGER NOT NULL,batch TEXT NOT NULL,hash TEXT NOT NULL,actor TEXT NOT NULL,operations TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(room,revision),UNIQUE(room,batch));');
    this.db.exec('CREATE TABLE IF NOT EXISTS agent_study_ranges(symbol TEXT NOT NULL, interval TEXT NOT NULL, scope TEXT NOT NULL, sample_end INTEGER NOT NULL, generated INTEGER NOT NULL, report TEXT NOT NULL, PRIMARY KEY(symbol,interval,scope))');
    this.db.exec('CREATE TABLE IF NOT EXISTS tradingview_library (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)');
    if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='agent_studies'").get()) {
      this.db.exec("INSERT OR IGNORE INTO agent_study_ranges SELECT symbol,interval,'bars:180',sample_end,coalesce(json_extract(report,'$.computedAt'),0),report FROM agent_studies");
    }
  }
  agentStudy(symbol,interval,range) {
    const row=this.db.prepare('SELECT report FROM agent_study_ranges WHERE symbol=? AND interval=? AND scope=?').get(symbol,interval,studyScope(range));
    return row ? JSON.parse(row.report) : null;
  }
  agentStudyWindows(symbol,interval) {
    return this.db.prepare("SELECT json_extract(report,'$.range') AS selection FROM agent_study_ranges WHERE symbol=? AND interval=? AND scope LIKE 'view:%' ORDER BY generated DESC LIMIT 12")
      .all(symbol,interval).map(row=>JSON.parse(row.selection));
  }
  saveAgentStudy(report) {
    const {symbol,interval,sample,computedAt,range}=report;
    const update=this.db.prepare('INSERT INTO agent_study_ranges VALUES(?,?,?,?,?,?) ON CONFLICT(symbol,interval,scope) DO UPDATE SET sample_end=excluded.sample_end, generated=excluded.generated, report=excluded.report WHERE (excluded.sample_end,excluded.generated)>=(agent_study_ranges.sample_end,agent_study_ranges.generated)')
      .run(symbol,interval,studyScope(range),sample.to,computedAt,JSON.stringify(report));
    if (!update.changes) return this.agentStudy(symbol,interval,range);
    this.emit('agent-study',{symbol,interval,computedAt,range});
    return report;
  }
  get(room='main'){
    id(room,'协作房间');let row=this.db.prepare('SELECT * FROM charts WHERE room=?').get(room);
    if(!row){this.db.prepare('INSERT INTO charts VALUES(?,0,?,?)').run(room,JSON.stringify(this.initial),Date.now());row=this.db.prepare('SELECT * FROM charts WHERE room=?').get(room);}
    return {roomId:room,revision:row.revision,state:JSON.parse(row.state),updatedAt:row.updated};
  }
  tradingViewLibrary(){
    const row=this.db.prepare('SELECT value FROM tradingview_library WHERE id=1').get();
    return row ? JSON.parse(row.value) : {lists:[],charts:[]};
  }
  importTradingView({library,operations,baseRevision},principal){
    if(principal.role!=='owner'||!principal.local)fail('TradingView 导入只能在本机执行。',403);
    if(!operations.length){this.#saveTradingViewLibrary(library);return;}
    this.#apply('main',{baseRevision,batchId:randomUUID(),operations,actor:{id:'tradingview-import',name:'TradingView 导入'}},principal,library);
  }
  #saveTradingViewLibrary(library){
    this.db.prepare('INSERT INTO tradingview_library VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(JSON.stringify(library));
  }
  apply(room,batch,principal){return this.#apply(room,batch,principal);}
  #apply(room,{baseRevision,batchId,operations,actor},principal,library){
    id(room,'协作房间');id(batchId,'操作批次');
    if(!Number.isSafeInteger(baseRevision)||baseRevision<0)fail('baseRevision 必须是读取图表时的版本号。');
    if(!Array.isArray(operations)||!operations.length||operations.length>(library?MAX_SHARED_DRAWINGS:100))fail('画线操作批次超过保存上限或为空。');
    safeJson(operations);const hash=createHash('sha256').update(JSON.stringify({baseRevision,operations})).digest('hex');
    const identity={id:id(actor?.id||'anonymous','编辑者 ID'),name:String(actor?.name||'未命名').slice(0,80),kind:principal.kind||'human',role:principal.role};
    if(!['editor','owner'].includes(principal.role))fail('只读凭据不能修改图表。',403);
    this.get(room);this.db.exec('BEGIN IMMEDIATE');let result;
    try{
      const receipt=this.db.prepare('SELECT * FROM changes WHERE room=? AND batch=?').get(room,batchId);
      if(receipt){if(receipt.hash!==hash)fail('同一批次 ID 不能提交不同内容。',409);const current=this.get(room);this.db.exec('COMMIT');return {...current,replayed:true,committedRevision:receipt.revision};}
      const current=this.get(room);if(current.revision!==baseRevision)fail('图表已有新版本。请重新读取并合并，不要覆盖其他人的编辑。',409,{current});
      const next=structuredClone(current.state);
      for(const operation of operations){
        if(!operation||typeof operation!=='object')fail('修改格式无效。');
        if(operation.type==='set_field'){checkField(operation.field,operation.value);next[operation.field]=structuredClone(operation.value);}
        else if(operation.type==='upsert_drawing'){
          const key=drawingKey(operation.key),drawing=validateDrawing(operation.drawing);const values=next.drawings[key]||[];next.drawings[key]=[...values.filter(v=>v.id!==drawing.id),drawing];
        }else if(operation.type==='remove_drawing'){const key=drawingKey(operation.key);id(operation.id);next.drawings[key]=(next.drawings[key]||[]).filter(v=>v.id!==operation.id);}
        else if(operation.type==='upsert_note'){
          const note=operation.note;id(note?.id,'批注 ID');symbol(note.symbol);if(!intervals.has(note.interval)||typeof note.text!=='string'||!note.text.trim()||note.text.length>2000)fail('批注需要标的、周期与最多 2000 字文字。');
          if(note.timestamp!==undefined&&!finite(note.timestamp))fail('批注时间无效。');if(note.price!==undefined&&!finite(note.price))fail('批注价格无效。');
          next.notes[note.id]={id:note.id,symbol:note.symbol,interval:note.interval,text:note.text,...(finite(note.timestamp)?{timestamp:note.timestamp}:{}),...(finite(note.price)?{price:note.price}:{}),author:identity,updatedAt:Date.now()};
        }else if(operation.type==='remove_note'){id(operation.id);delete next.notes[operation.id];}
        else fail('未知图表操作。');
      }
      if(Object.values(next.drawings).reduce((sum,items)=>sum+items.length,0)>MAX_SHARED_DRAWINGS||Object.keys(next.notes).length>500)fail('协作图表达到保存上限，请清理不再需要的画线或批注。');
      const at=Date.now(),revision=current.revision+1;
      this.db.prepare('UPDATE charts SET revision=?,state=?,updated=? WHERE room=?').run(revision,JSON.stringify(next),at,room);
      this.db.prepare('INSERT INTO changes VALUES(?,?,?,?,?,?,?)').run(room,revision,batchId,hash,JSON.stringify(identity),JSON.stringify(operations),at);
      if(library)this.#saveTradingViewLibrary(library);
      this.db.exec('COMMIT');result={roomId:room,revision,state:next,updatedAt:at,actor:identity,batchId};
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    this.emit('change',result);return result;
  }
  history(room='main',after=0,limit=25){id(room);return this.db.prepare('SELECT revision,batch,actor,operations,created FROM changes WHERE room=? AND revision>? ORDER BY revision LIMIT ?').all(room,after,Math.min(100,limit)).map(row=>({revision:row.revision,batchId:row.batch,actor:JSON.parse(row.actor),operations:JSON.parse(row.operations),at:row.created}));}
  close(){this.db.close();}
}
