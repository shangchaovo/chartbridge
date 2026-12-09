import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSetting} from '../src/workspace-settings.js';
import {WorkspaceStore} from '../server/workspace-store.mjs';
import {restartPriceAlert} from '../server/alert-lifecycle.mjs';
import {patchWorkspaceSettings} from '../server/workspace-settings.mjs';

test('a stale synchronized edit cannot reinstate a previous alert generation',()=>{
  const store=new WorkspaceStore(':memory:');
  try{
    const alert={id:'stable',symbol:'TSLA',price:410,direction:'reach',firedAt:100,notice:'local'};
    store.write({alerts:[alert]},{initialized:true});
    const old=store.settings(),next=store.read();restartPriceAlert(next,'stable',0,200);store.write(next);
    patchWorkspaceSettings(store,{baseRevision:old.revision,batchId:'stale',operations:[{kind:'field',key:'alerts',value:[{...alert,price:420}]}]},{role:'editor'});
    assert.equal(store.read().alerts[0].generation,1);assert.equal(store.read().alerts[0].firedAt,null);assert.equal(store.read().alerts[0].price,410);
    assert.equal(store.alertLog()[0].price,410);
  }finally{store.close();}
});
test('numeric backtest settings reject imported markup at the synchronized boundary',()=>{
  assert.throws(()=>validateSetting('field','backtestOptions',{fast:'"><img src=x>'}),/数值/);
  assert.throws(()=>validateSetting('field','backtestOptions',{initialCapital:Infinity}),/数值/);
  assert.doesNotThrow(()=>validateSetting('field','backtestOptions',{fast:12,slow:26,initialCapital:100000,feeBps:10}));
});
