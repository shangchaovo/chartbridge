import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import http from 'node:http';
const root=fileURLToPath(new URL('../',import.meta.url));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('TradingView library serves the host and tailnet owners, credential sessions only see an empty library',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'chartbridge-tv-library-'));
 const socket=createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));const url='http://127.0.0.1:'+port;
 const serveHost=`peer.tailnet.example:${port}`;
 const child=spawn(process.execPath,['server/index.mjs'],{cwd:root,env:{...process.env,TERMINAL_PORT:String(port),TERMINAL_HOST:'127.0.0.1',TERMINAL_DATA_DIR:dir,TERMINAL_SERVE_HOSTS:serveHost},stdio:['ignore','pipe','pipe'],windowsHide:true});
 let logs='';child.stdout.on('data',b=>{logs+=b;});child.stderr.on('data',b=>{logs+=b;});
 t.after(async()=>{if(child.exitCode===null){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;}await rm(dir,{recursive:true,force:true});});
 for(let i=0;i<150;i++){if(child.exitCode!==null)throw Error(logs);try{const r=await fetch(url+'/api/health');if(r.ok)break;}catch{}await pause(50);}
 const send=async(path,method,body,headers={})=>{const r=await fetch(url+path,{method,headers:{'Content-Type':'application/json',...headers},...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,json:await r.json()};};
 const requestWithHost=path=>new Promise((resolve,reject)=>{
   const req=http.request({host:'127.0.0.1',port,path,headers:{host:serveHost}},res=>{let text='';res.on('data',b=>{text+=b;});res.on('end',()=>resolve({status:res.statusCode,json:JSON.parse(text)}));});
   req.on('error',reject);req.end();
 });
 const seeded=await send('/api/tv-local/import','POST',{files:[{name:'TV-list.txt',text:'###现货,NASDAQ:AAPL'}]});
 assert.equal(seeded.status,200);
 assert.equal(seeded.json.library.lists.length,1);
 await t.test('tailnet owner reads the full library',async()=>{
   const viaTailnet=await requestWithHost('/api/tv-local/library');
   assert.equal(viaTailnet.status,200);
   assert.deepEqual(viaTailnet.json,seeded.json.library);
 });
 await t.test('credential sessions still see an empty library',async()=>{
   const tokens=JSON.parse(await readFile(join(dir,'access.json'),'utf8'));
   for(const role of ['reader','editor']){
     const view=await send('/api/tv-local/library','GET',null,{Authorization:'Bearer '+tokens[role]});
     assert.deepEqual(view.json,{lists:[],charts:[]});
   }
 });
});
