import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {connect} from 'node:net';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

// Capture only a disposable QEMU model. Never open a host PCI resource.
const file='src/content/blog/embedded/hardware/cxl/chapter14-security.md';
const article=readFileSync(file,'utf8');
const source=article.match(/^```js title="inventory.mjs"\n([\s\S]*?)^```/m)?.[1];
assert.ok(source,'Missing article inventory.mjs');
const work=resolve(process.env.CXL_SECURITY_WORK??`/private/tmp/cxl-security-${Date.now()}`);
mkdirSync(work,{recursive:true,mode:0o700});
const put=(name,value)=>writeFileSync(join(work,name),value);
const hash=data=>createHash('sha256').update(data).digest('hex');
put('inventory.mjs',source);
const {inventory}=await import(pathToFileURL(join(work,'inventory.mjs')).href);
const cases=[];
function check(name,fn){fn();cases.push({name,status:'PASS'});}
function pci(ids=[]){const b=Buffer.alloc(4096);b.writeUInt16LE(0x8086,0);ids.forEach((id,i)=>b.writeUInt32LE(id|(1<<16)|((i+1<ids.length?0x100+4*(i+1):0)<<20),0x100+4*i));return b;}
function cm(ids=[]){const b=Buffer.alloc(4*(ids.length+1));b.writeUInt32LE((ids.length<<24)|0x110001,0);ids.forEach((id,i)=>b.writeUInt32LE((0x200<<20)|(1<<16)|id,4*(i+1)));return b;}
check('PCIe IDE only',()=>{const r=inventory(pci([0x30]),cm());assert.equal(r.pcieIdeHeader,true);assert.equal(r.cxlIdeHeader,false);});
check('CXL IDE only',()=>{const r=inventory(pci(),cm([7]));assert.equal(r.pcieIdeHeader,false);assert.equal(r.cxlIdeHeader,true);});
check('DOE is not authentication',()=>{const r=inventory(pci([0x2e]),cm());assert.equal(r.doeHeader,true);assert.equal(r.protection,'not_observed');});
check('both headers do not prove protection',()=>assert.equal(inventory(pci([0x30,0x2e]),cm([7])).protection,'not_observed'));
check('short PCI rejected',()=>assert.throws(()=>inventory(Buffer.alloc(256),cm()),/invalid PCI/));
check('PCI loop rejected',()=>{const b=pci([0x30]);b.writeUInt32LE((0x100<<20)|(1<<16)|0x30,0x100);assert.throws(()=>inventory(b,cm()),/chain/);});
check('unaligned PCI pointer rejected',()=>{const b=pci([0x30]);b.writeUInt32LE((0x103<<20)|(1<<16)|0x30,0x100);assert.throws(()=>inventory(b,cm()),/chain/);});
check('out-of-range PCI pointer rejected',()=>{const b=pci([0x30]);b.writeUInt32LE(((0xfff<<20)|(1<<16)|0x30)>>>0,0x100);assert.throws(()=>inventory(b,cm()),/chain/);});
check('unreadable PCI rejected',()=>{const b=pci();b.writeUInt32LE(0xffffffff,0x100);assert.throws(()=>inventory(b,cm()),/unreadable/);});
check('short CXL header rejected',()=>assert.throws(()=>inventory(pci(),Buffer.alloc(0)),/short CXL/));
check('zero CXL header rejected',()=>assert.throws(()=>inventory(pci(),Buffer.alloc(4)),/invalid CXL/));
check('unsupported CXL header version rejected',()=>{const b=cm();b.writeUInt32LE(0x120001,0);assert.throws(()=>inventory(pci(),b),/invalid CXL/);});
check('truncated CXL array rejected',()=>{const b=cm();b.writeUInt32LE(0x2110001,0);assert.throws(()=>inventory(pci(),b),/invalid CXL/);});

async function openSocket(path){
 for(let attempt=0;attempt<100;attempt++){
  try{return await new Promise((ok,bad)=>{const s=connect(path);s.once('connect',()=>ok(s));s.once('error',bad);});}
  catch {await new Promise(ok=>setTimeout(ok,50));}
 }
 throw new Error('QEMU socket unavailable: '+path);
}
function requests(socket,kind){
 let buffer='',id=0;const pending=new Map();let qtWaiter;
 socket.on('data',data=>{buffer+=data;while(buffer.includes('\n')){
  const at=buffer.indexOf('\n'),line=buffer.slice(0,at).trim();buffer=buffer.slice(at+1);if(!line)continue;
  if(kind==='qmp'){
   const message=JSON.parse(line);if(message.id){pending.get(message.id)?.(message);pending.delete(message.id);}
  }else if(line.startsWith('OK')||line.startsWith('FAIL')){qtWaiter?.(line);qtWaiter=undefined;}
 }});
 return async(command,args={})=>{
  let timer;const operation=new Promise((ok,bad)=>{
   timer=setTimeout(()=>bad(new Error(kind+' timeout: '+command)),5000);
   if(kind==='qmp'){const n=++id;pending.set(n,ok);socket.write(JSON.stringify({execute:command,arguments:args,id:n})+'\n');}
   else{qtWaiter=ok;socket.write(command+'\n');}
  });
  try{const result=await operation;if(result.error||String(result).startsWith('FAIL'))throw Error(JSON.stringify(result));return kind==='qmp'?result.return:result;}
  finally{clearTimeout(timer);}
 };
}
function devices(buses){return buses.flatMap(b=>b.devices.flatMap(d=>[d,...(d.pci_bridge?devices([{devices:d.pci_bridge.devices??[]}]):[])]));}
function componentLocation(config,regions){
 const seen=new Set();
 for(let off=0x100;off;){
  assert.ok(off%4===0&&off>=0x100&&off+12<=config.length&&!seen.has(off));seen.add(off);
  const h=config.readUInt32LE(off);if(!h)break;
  if((h&0xffff)===0x23){
   const h1=config.readUInt32LE(off+4),id=config.readUInt32LE(off+8)&0xffff,len=h1>>>20;
   if((h1&0xffff)===0x1e98&&id===8){
    assert.ok(len>=12&&(len-12)%8===0&&off+len<=4096);
    for(let p=off+12;p<off+len;p+=8){
     const lo=config.readUInt32LE(p),hi=config.readUInt32LE(p+4);
     if(((lo>>>8)&255)===1){
      const bir=lo&7,bar=regions.find(r=>r.bar===bir&&r.type==='memory');assert.ok(bar&&bar.address>0);
      const offset=Number((BigInt(hi)<<32n)+(BigInt(lo>>>16)<<16n));assert.ok(offset+0x1400<=bar.size);
      return{bir,bar:bar.address,offset,address:bar.address+offset+0x1000};
     }
    }
   }
  }
  off=h>>>20;
 }
 throw new Error('CXL Component Register Locator missing');
}

let capture=null;
if(process.argv.includes('--capture')){
 const version=spawnSync('qemu-system-x86_64',['--version'],{encoding:'utf8'});assert.equal(version.status,0);
 const args=['-machine','q35,cxl=on','-accel','tcg','-m','256M,maxmem=1G,slots=1','-display','none','-serial','none','-monitor','none','-nic','none','-no-reboot',
  '-qmp',`unix:${work}/qmp.sock,server=on,wait=off`,'-qtest',`unix:${work}/qtest.sock,server=on,wait=off`,
  '-object','memory-backend-ram,id=mem,size=256M','-device','pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1','-device','cxl-rp,port=0,bus=cxl.1,id=rp0,chassis=0,slot=2',
  '-device','cxl-type3,bus=rp0,volatile-memdev=mem,id=mem0','-M','cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=256M'];
 put('qemu-args.json',JSON.stringify(args,null,2)+'\n');
 const child=spawn('qemu-system-x86_64',args,{cwd:work,stdio:['ignore','ignore','pipe']});let stderr='',qmpSocket,qtSocket,expired=false;
 child.stderr.on('data',data=>{stderr+=data;put('qemu-stderr.log',stderr);});
 const exit=new Promise((ok,bad)=>{child.once('error',bad);child.once('close',ok);});
 const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},45000);
 const commands=[];
 try{
  qmpSocket=await openSocket(join(work,'qmp.sock'));const qmp=requests(qmpSocket,'qmp');
  await qmp('qmp_capabilities');let pciTree,ready=false;
  for(let i=0;i<60;i++){
   pciTree=await qmp('query-pci');const all=devices(pciTree);
   ready=['rp0','mem0'].every(name=>all.some(d=>d.qdev_id===name&&d.regions.some(r=>r.bar===0&&r.address>0)));
   if(ready)break;await new Promise(ok=>setTimeout(ok,100));
  }
  assert.ok(ready,'Firmware did not enumerate model');
  await new Promise(ok=>setTimeout(ok,2500));pciTree=await qmp('query-pci');await qmp('stop');
  put('pci-tree.json',JSON.stringify(pciTree,null,2)+'\n');
  qtSocket=await openSocket(join(work,'qtest.sock'));const rawTest=requests(qtSocket,'qtest');
  async function qt(command){const reply=await rawTest(command);commands.push({command,reply});return reply;}
  await qt('outl 0xcf8 0x80000060');const ecamRaw=BigInt((await qt('inl 0xcfc')).split(' ')[1]);assert.ok(ecamRaw&1n);
  const ecam=Number(ecamRaw&0xf0000000n);const rows=[];
  for(const d of devices(pciTree).filter(d=>['rp0','mem0'].includes(d.qdev_id))){
   const address=ecam+d.bus*0x100000+d.slot*0x8000+d.function*0x1000;
   const reply=await qt('read 0x'+address.toString(16)+' 0x1000');const config=Buffer.from(reply.split('0x')[1],'hex');assert.equal(config.length,4096);
   assert.ok(config.readUInt16LE(4)&2,'Firmware did not enable model memory decoding');
   const location=componentLocation(config,d.regions);
   async function dword(offset){const r=await qt('readl 0x'+(location.address+offset).toString(16));const n=Number(BigInt(r.split(' ')[1]));assert.ok(n>=0&&n<=0xffffffff);return n;}
   const header=await dword(0);assert.equal(header&0xffff,1,'Invalid CXL header: check mapping/access width');
   const n=header>>>24;const component=Buffer.alloc(4*(n+1));component.writeUInt32LE(header,0);
   for(let i=1;i<=n;i++)component.writeUInt32LE(await dword(i*4),i*4);
   put(d.qdev_id+'-config.bin',config);put(d.qdev_id+'-component.bin',component);
   const decoded=inventory(config,component);
   const bdf=d.bus.toString(16).padStart(2,'0')+':'+d.slot.toString(16).padStart(2,'0')+'.'+d.function;
   rows.push({port:d.qdev_id,bdf,componentHeader:'0x'+header.toString(16),location,configSha256:hash(config),componentSha256:hash(component),...decoded});
  }
  assert.equal(rows.length,2);capture={qemu:version.stdout.split('\n')[0],rows,qtestCommandCount:commands.length,exitCode:await qmp('quit').then(()=>exit)};
  assert.equal(capture.exitCode,0);
 }finally{
  clearTimeout(timer);qmpSocket?.destroy();qtSocket?.destroy();if(child.exitCode===null)child.kill('SIGTERM');
  put('read-commands.json',JSON.stringify(commands,null,2)+'\n');
 }
 assert.equal(expired,false,'Capture timeout');
}
const report={status:'PASS',recordedAt:new Date().toISOString(),file,sha256:hash(article),decoderSha256:hash(source),work,parserTests:cases,capture,limits:['QEMU capability inventory only; no physical device or host PCI resource access','No DOE protocol discovery, SPDM authentication/session, key programming, protected traffic or TSP transition','Synthetic parser cases are not device observations']};
put('report.json',JSON.stringify(report,null,2)+'\n');
console.log(`PASS parser cases=${cases.length}`);
for(const r of capture?.rows??[])console.log(`${r.port} ${r.bdf} PCIe_IDE=${r.pcieIdeHeader} DOE=${r.doeHeader} CXL_IDE_header=${r.cxlIdeHeader} protection=${r.protection}`);
console.log(`${work}/report.json`);
