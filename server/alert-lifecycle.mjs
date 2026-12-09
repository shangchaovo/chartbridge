export function restartPriceAlert(state,id,expectedGeneration,now=Date.now()) {
  const alert=state.alerts?.find(item=>item.id===id);
  if(!alert)throw Object.assign(new Error('该警报已被删除。'),{status:404});
  const generation=alert.generation||0;
  if(!Number.isSafeInteger(expectedGeneration)||expectedGeneration!==generation)throw Object.assign(new Error('警报已经更新，请刷新后重试。'),{status:409});
  if(!alert.firedAt&&!alert.paused&&!alert.lastFiredBarTime)throw Object.assign(new Error('警报已经在运行。'),{status:409});
  Object.assign(alert,{generation:generation+1,restartedAt:now,firedAt:null,triggerPrice:null,notice:null,paused:false,lastFiredBarTime:null,lastTriggeredAt:null});
  return alert;
}
