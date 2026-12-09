import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { normalizeBindAddress, isTailnetIPv4 } from './access.mjs';

const exec = promisify(execFile);
async function readTailscale() {
  const {stdout} = await exec('tailscale',['status','--json'],{windowsHide:true,timeout:3000,maxBuffer:4*1024*1024});
  return JSON.parse(stdout);
}
const loopback = ip => ip==='127.0.0.1'||ip==='::1';
const forwarded = headers => ['forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto','tailscale-user-login'].some(key=>headers[key]!=null);

// 仓位权限独立于图表编辑权限。身份从主机的 tailscaled 取得，不信任局域网客户端自报的身份头。
export function createPortfolioAccess({serveHosts=[],port,readStatus=readTailscale,now=Date.now}={}) {
  const allowedServe = new Set(serveHosts.map(h=>h.trim().toLowerCase()));
  let snapshot=null,expires=0,pending=null;
  async function status() {
    if(now()<expires)return snapshot;
    if(!pending)pending=Promise.resolve().then(readStatus).then(s=>s?.BackendState==='Running'?s:null).catch(()=>null)
      .then(s=>{snapshot=s;expires=now()+(s?15000:2500);return s;}).finally(()=>{pending=null;});
    return pending;
  }
  return async (req,principal)=>{
    if(principal?.role!=='owner'||req.headers.authorization)return false;
    const remote=normalizeBindAddress(req.socket.remoteAddress),local=normalizeBindAddress(req.socket.localAddress);
    const host=String(req.headers.host||'').toLowerCase();
    if(principal.local && loopback(remote) && loopback(local) && !forwarded(req.headers))return true;
    if(remote===local && host===remote+':'+port && !forwarded(req.headers))return true;
    const serve=loopback(remote)&&loopback(local)&&allowedServe.has(host);
    if(!serve && (!isTailnetIPv4(remote)||forwarded(req.headers)))return false;
    if(serve && !req.headers['tailscale-user-login'])return false;
    const s=await status();
    // null 表示身份服务需要重连。私有接口此时不提供数据，页面可以稍后自行重试。
    if(!s)return null;
    const self=s.Self,owner=self?.UserID;
    if(!owner || self.Tags?.length)return false;
    if(serve){
      const login=s.User?.[owner]?.LoginName, dns=self.DNSName?.replace(/\.$/,'').toLowerCase();
      return Boolean(login && dns && host.split(':')[0]===dns && req.headers['tailscale-user-login']===login);
    }
    if(!self.TailscaleIPs?.includes(local)||host!==local+':'+port)return false;
    return Object.values(s.Peer||{}).some(peer=>peer.UserID===owner && !peer.Tags?.length && !peer.ShareeNode && peer.TailscaleIPs?.includes(remote));
  };
}
