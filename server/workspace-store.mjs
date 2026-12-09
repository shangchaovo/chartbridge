import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {EventEmitter} from 'node:events';
import {workspaceSettings,sameSetting} from '../src/workspace-settings.js';
import {CHART_FIELDS} from '../src/collab-state.js';
import {alertRunKey} from '../src/alerts.js';

const CHART_OWNED_KEYS=new Set([...CHART_FIELDS,'drawings','notes']);
function chartOwnedSlice(raw){
  if(!raw||typeof raw!=='object')return {};
  const slice={};
  for(const key of CHART_OWNED_KEYS)if(raw[key]!==undefined)slice[key]=raw[key];
  return slice;
}

// A transaction commits current state and its previous version together. This
// avoids replacing a JSON file that Windows sync/indexing software may hold open.
export class WorkspaceStore extends EventEmitter{
  constructor(path){
    super();
    this.db=new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS workspace (id TEXT PRIMARY KEY, value TEXT NOT NULL)');
    this.db.exec('CREATE TABLE IF NOT EXISTS workspace_settings_batches (id TEXT PRIMARY KEY, hash TEXT NOT NULL, revision INTEGER NOT NULL)');
    this.db.exec('CREATE TABLE IF NOT EXISTS alert_runs (id TEXT PRIMARY KEY, fired_at INTEGER NOT NULL, value TEXT NOT NULL); CREATE INDEX IF NOT EXISTS alert_runs_time ON alert_runs(fired_at)');
    this.archiveAlerts(this.read()?.alerts);
  }
  setChartSource(source){this.chartSource=source;}
  read(fallback={}){
    const row=this.db.prepare("SELECT value FROM workspace WHERE id='current'").get();
    const value=row?JSON.parse(row.value):structuredClone(fallback);
    if(!value||!this.chartSource)return value;
    const chart=this.chartSource();
    const merged={...value,...chartOwnedSlice(chart)};
    // Seed indicators/indicatorParams once from legacy chart state when workspace has never stored them.
    if(merged.indicators===undefined&&Array.isArray(chart?.indicators))merged.indicators=structuredClone(chart.indicators);
    if(merged.indicatorParams===undefined&&chart?.indicatorParams&&typeof chart.indicatorParams==='object'&&!Array.isArray(chart.indicatorParams))merged.indicatorParams=structuredClone(chart.indicatorParams);
    return merged;
  }
  previous(){const row=this.db.prepare("SELECT value FROM workspace WHERE id='previous'").get();return row?JSON.parse(row.value):null;}
  settings(){
    const row=this.db.prepare("SELECT value FROM workspace WHERE id='settings'").get();
    if(!row)return {revision:0,initialized:false,source:null,fields:workspaceSettings(this.read()),preferences:{}};
    const saved=JSON.parse(row.value);
    if(saved.fields&&(saved.fields.indicators===undefined||saved.fields.indicatorParams===undefined)){
      const current=this.read();
      if(saved.fields.indicators===undefined&&current?.indicators!==undefined)saved.fields.indicators=structuredClone(current.indicators);
      if(saved.fields.indicatorParams===undefined&&current?.indicatorParams!==undefined)saved.fields.indicatorParams=structuredClone(current.indicatorParams);
    }
    return saved;
  }
  settingsBatch(id){return this.db.prepare('SELECT hash,revision FROM workspace_settings_batches WHERE id=?').get(id);}
  archiveAlerts(alerts){
    for(const alert of Array.isArray(alerts)?alerts:[]){
      if(!alert?.id||!Number.isFinite(alert.firedAt)||!alert.firedAt)continue;
      const key=alertRunKey(alert),row=this.db.prepare('SELECT value FROM alert_runs WHERE id=?').get(key);
      const saved=row?JSON.parse(row.value):null;
      const value=saved?{...saved,notice:saved.notice==='pending'?(alert.notice||saved.notice):saved.notice}:{...alert};
      this.db.prepare('INSERT INTO alert_runs(id,fired_at,value) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(key,alert.firedAt,JSON.stringify(value));
    }
  }
  alertLog({after=0,before=Number.MAX_SAFE_INTEGER,limit=200}={}){
    return this.db.prepare('SELECT value FROM alert_runs WHERE fired_at>? AND fired_at<? ORDER BY fired_at DESC,id DESC LIMIT ?').all(after,before,limit).map(row=>JSON.parse(row.value));
  }
  pendingAlerts(){return this.db.prepare("SELECT value FROM alert_runs WHERE json_extract(value,'$.notice')='pending'").all().map(row=>JSON.parse(row.value));}
  updateAlertNotice(alert){
    const row=this.db.prepare('SELECT value FROM alert_runs WHERE id=?').get(alertRunKey(alert));
    if(!row)return false;
    const saved=JSON.parse(row.value);if(saved.notice!=='pending')return false;
    this.archiveAlerts([{...saved,notice:alert.notice}]);
    this.emit('settings',this.settings());return true;
  }
  write(value,settingsPatch={},receipt=null){
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('工作区必须是 JSON 对象。');
    // Chart fields are owned by the versioned room. Legacy full-workspace PUTs
    // may still update personal settings, but cannot restore old locks/geometry.
    if(this.chartSource)value={...value,...chartOwnedSlice(this.chartSource())};
    const json=JSON.stringify(value);
    const prior=this.settings(),next={...prior,...settingsPatch,fields:workspaceSettings(value)};
    const changed=!sameSetting({...prior,revision:0},{...next,revision:0});
    next.revision=prior.revision+(changed?1:0);
    const settingsJson=JSON.stringify(next);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.archiveAlerts(this.read()?.alerts);this.archiveAlerts(value.alerts);
      this.db.exec("INSERT INTO workspace (id,value) SELECT 'previous',value FROM workspace WHERE id='current' ON CONFLICT(id) DO UPDATE SET value=excluded.value");
      this.db.prepare("INSERT INTO workspace (id,value) VALUES ('current',?) ON CONFLICT(id) DO UPDATE SET value=excluded.value").run(json);
      this.db.prepare("INSERT INTO workspace (id,value) VALUES ('settings',?) ON CONFLICT(id) DO UPDATE SET value=excluded.value").run(settingsJson);
      if(receipt)this.db.prepare('INSERT INTO workspace_settings_batches (id,hash,revision) VALUES (?,?,?)').run(receipt.id,receipt.hash,next.revision);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    if(changed)this.emit('settings',next);
  }
  close(){this.db.close();}
}
export async function openWorkspaceStore(dataDir){
  const store=new WorkspaceStore(join(dataDir,'workspace.sqlite'));
  try{
    if(store.read(null)===null){
      let seed={};
      for(const name of ['workspace.json','workspace.previous.json']){
        try{const value=JSON.parse(await readFile(join(dataDir,name),'utf8'));if(value&&typeof value==='object'&&!Array.isArray(value)){seed=value;break;}}
        catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
      }
      store.write(seed);
    }
    return store;
  }catch(error){store.close();throw error;}
}
