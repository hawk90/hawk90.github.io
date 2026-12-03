#!/usr/bin/env node
// Run the current article's shell block with the installed, pinned QEMU.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {connect} from 'node:net';
import {join,resolve} from 'node:path';
const lab=resolve(process.env.CXL_TOPOLOGY_WORK??'/private/tmp/cxl-review-20261201/ch12-15/host');mkdirSync(lab,{recursive:true});
const article=readFileSync('src/content/blog/embedded/hardware/cxl/chapter12-qemu-emulation.md','utf8');
const block=article.match(/^```bash title="qemu-cxl-switch.sh"\n([\s\S]*?)^```/m);assert(block);
const script=join(lab,'qemu-cxl-switch.sh');writeFileSync(script,block[1]);
function run(c,a){const r=spawnSync(c,a,{encoding:'utf8',timeout:20000});assert.equal(r.status,0,r.stderr);return r.stdout;}
run('bash',['-n',script]);const version=run('qemu-system-aarch64',['--version']);assert.match(version,/version 11\.1\.3/);
const disk=join(lab,'paused.qcow2');run('qemu-img',['create','-f','qcow2',disk,'16M']);
const env={...process.env,CXL_LAB:lab,CXL_GUEST_DISK:disk};
const child=spawn('bash',[script,'-S'],{env,stdio:['pipe','pipe','pipe']});let stderr='',socket,buffer='',id=0;const pending=new Map();
child.stderr.on('data',x=>stderr+=x);const exited=new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});
const timer=setTimeout(()=>child.kill('SIGTERM'),20000);
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const qmp=(execute,a)=>new Promise((ok,fail)=>{const n=++id;pending.set(n,{ok,fail});socket.write(JSON.stringify({execute,...(a?{arguments:a}:{}),id:n})+'\n');});
const records=[];let result;
try{
 for(let n=0;n<200;n++){
  try{socket=connect(join(lab,'qmp.sock'));await new Promise((ok,fail)=>{socket.once('connect',ok);socket.once('error',fail);});break;}catch{socket.destroy();await delay(50);}
 }
 assert(socket&&!socket.destroyed,stderr);
 await new Promise((ok,fail)=>{socket.on('error',fail);socket.on('data',x=>{buffer+=x;let k;while((k=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,k);buffer=buffer.slice(k+1);const m=JSON.parse(line);records.push(m);if(m.QMP)ok();const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.fail(new Error(JSON.stringify(m.error))):p.ok(m.return);}}});});
 await qmp('qmp_capabilities');const status=await qmp('query-status');assert.equal(status.running,false);
 const endpoints=[];
 for(const name of ['cxl-vmem0','cxl-pmem1']){const path='/machine/peripheral/'+name;assert.equal(await qmp('qom-get',{path,property:'realized'}),true);const props=await qmp('qom-list',{path});const names=props.map(x=>x.name);for(const n of ['hdm-db','x-256b-flit','num-dc-regions','volatile-dc-memdev','x-speed','x-width'])assert(names.includes(n),n);assert.equal(await qmp('qom-get',{path,property:'x-256b-flit'}),false);endpoints.push({name,properties:props});}
 const pci=await qmp('query-pci');const memory=await qmp('query-memdev');assert.equal(memory.find(x=>x.id==='pmem1').size,268435456);assert.equal(memory.find(x=>x.id==='lsa1').size,1048576);
 await qmp('quit');assert.equal(await exited,0,stderr);result={version,status,endpoints,pci,memory,stderr};
}finally{clearTimeout(timer);socket?.destroy();if(child.exitCode===null)child.kill('SIGTERM');}
writeFileSync(join(lab,'paused-qmp.json'),JSON.stringify(records,null,2)+'\n');
const cases=[];
for(const [name,from,to,pattern] of [
 ['CXL off','virt,gic-version=3,cxl=on','virt,gic-version=3,cxl=off',/CXL host bridges present, but cxl=off/],
 ['misaligned window','cxl-fmw.0.size=4G','cxl-fmw.0.size=257M',/multiple of 256MiB/],
 ['duplicate bus','-device cxl-rp,port=0','-device pxb-cxl,bus_nr=12,bus=pcie.0,id=duplicate -device cxl-rp,port=0',/Bus 12 is already in use/],
 ['unsupported speed','id=cxl-vmem0,sn=0x10','id=cxl-vmem0,sn=0x10,x-speed=128',/does not accept value '128'/]
]){assert(block[1].includes(from));const f=join(lab,'negative.sh');writeFileSync(f,block[1].replace(from,to));const r=spawnSync('bash',[f,'-S'],{env,encoding:'utf8',timeout:15000});assert(!r.error,r.error?.message);assert.equal(r.status,1,name);assert.match(r.stderr,pattern,name);cases.push({name,status:r.status,stderr:r.stderr});}
writeFileSync(join(lab,'topology.json'),JSON.stringify({status:'PASS',runtime:result,negativeCases:cases,limits:'Exact published shell block with a disposable blank qcow2, CPUs paused. QOM realization and defaults are not firmware/Linux enumeration or a wire/coherency/performance test.'},null,2)+'\n');
console.log('PASS exact published QEMU11.1.3 shell block, two realized Type3 endpoints/default properties/file backends and four rejected configurations');
