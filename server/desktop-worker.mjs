import { parentPort,workerData } from 'node:worker_threads';
try{
  if(workerData.targetId){const connection=await import('../vendor/tradingview-desktop/src/connection.js');await connection.connect(workerData.targetId);}
  const core=workerData.module==='tv-import'
    ? await import('./tv-desktop-import.mjs')
    : await import(`../vendor/tradingview-desktop/src/core/${workerData.module}.js`);
  const result=await core[workerData.method](workerData.args);
  if(result?.success===false||result?.error)throw new Error(result.error||'TradingView 未确认操作成功。');
  if(Buffer.byteLength(JSON.stringify(result??{}))>4*1024*1024)throw new Error('Desktop 结果过大，请减少数据条数。');
  parentPort.postMessage({result});
}catch(e){parentPort.postMessage({error:e.message});}
