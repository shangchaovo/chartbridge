import test from 'node:test';
import assert from 'node:assert/strict';
import {createPortfolioAccess} from '../server/portfolio-access.mjs';

const serve='host.example.ts.net:18443',port=18765;
const owner={role:'owner',local:false},localOwner={role:'owner',local:true};
const status={BackendState:'Running',Self:{UserID:7,DNSName:'host.example.ts.net.',TailscaleIPs:['100.64.0.1']},
  User:{7:{LoginName:'owner@example.test'}},
  Peer:{mine:{UserID:7,TailscaleIPs:['100.64.0.2']},guest:{UserID:8,TailscaleIPs:['100.64.0.3']},tagged:{UserID:7,Tags:['tag:test'],TailscaleIPs:['100.64.0.4']}}};
const req=(remoteAddress,localAddress,host,headers={})=>({socket:{remoteAddress,localAddress},headers:{host,...headers}});
const served=(login,headers={})=>req('127.0.0.1','127.0.0.1',serve,{'tailscale-user-login':login,...headers});
const direct=ip=>req(ip,'100.64.0.1','100.64.0.1:'+port);
test('portfolio access distinguishes the host, personal Serve identity, tagged and shared peers',async()=>{
  const access=createPortfolioAccess({serveHosts:[serve],port,readStatus:async()=>status});
  assert.ok(await access(req('127.0.0.1','127.0.0.1','localhost:'+port),localOwner));
  assert.ok(await access(direct('100.64.0.1'),owner));
  assert.ok(await access(direct('100.64.0.2'),owner));
  assert.ok(await access(served('owner@example.test'),owner));
  for(const pair of [
    [served('external@example.test'),owner],[served(undefined),owner],[served('owner@example.test'),{role:'reader'}],
    [served('owner@example.test',{authorization:'Bearer fixture'}),owner],[direct('100.64.0.3'),owner],[direct('100.64.0.4'),owner],
    [req('192.168.1.9','192.168.1.5',serve,{'tailscale-user-login':'owner@example.test'}),owner],
    [req('127.0.0.1','127.0.0.1','localhost:'+port,{'x-forwarded-for':'100.64.0.2'}),localOwner],
  ])assert.equal(await access(...pair),false);
});
test('identity discovery is shared, expires and fails closed until the identity service recovers',async()=>{
  let n=0,t=0,up=true;
  const access=createPortfolioAccess({serveHosts:[serve],port,now:()=>t,readStatus:async()=>{n++;if(!up)throw Error();return status;}});
  assert.deepEqual(await Promise.all([access(direct('100.64.0.2'),owner),access(served('owner@example.test'),owner)]),[true,true]);
  assert.equal(n,1);up=false;t=17000;assert.equal(await access(served('owner@example.test'),owner),null);
  assert.equal(await access(served('owner@example.test'),owner),null);assert.equal(n,2);
  up=true;t+=3000;assert.ok(await access(served('owner@example.test'),owner));
});
