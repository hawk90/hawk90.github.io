#!/usr/bin/env node
// Execute the published Ch12 launcher and Ch15 poison example in an isolated guest.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {connect} from 'node:net';
import {mkdirSync, readFileSync, writeFileSync, existsSync, copyFileSync, readdirSync, openSync, ftruncateSync, closeSync} from 'node:fs';
import {join, resolve} from 'node:path';

const lab=resolve(process.env.CXL_REVIEW_WORK??'/private/tmp/cxl-review-20261201/ch12-15/guest');
mkdirSync(lab,{recursive:true});
const put=(name,data)=>writeFileSync(join(lab,name),data);
const article=readFileSync('src/content/blog/embedded/hardware/cxl/chapter12-qemu-emulation.md','utf8');
const launch=article.match(/^```bash title="qemu-cxl-switch.sh"\n([\s\S]*?)^```/m);assert(launch);
put('qemu-cxl-switch.sh',launch[1]);
const ras=readFileSync('src/content/blog/embedded/hardware/cxl/chapter15-ras-performance.md','utf8');
const poison=ras.match(/^```bash title="cxl-poison-example.sh"\n([\s\S]*?)^```/m);assert(poison);put('poison-example.sh',poison[1]);
const disk=join(lab,'guest.qcow2');
if(!existsSync(disk)){
 const r=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',process.env.CXL_REVIEW_GUEST??'/private/tmp/cxl-review-20261201/ch01-04-05/single/guest.qcow2',disk],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
}
put('mailbox-check.c',"#include <linux/cxl_mem.h>\n#include <sys/ioctl.h>\n#include <fcntl.h>\n#include <unistd.h>\n#include <stdint.h>\n#include <stdio.h>\n#include <errno.h>\n#include <string.h>\nint main(int n,char **v){if(n!=2)return 2;int fd=open(v[1],O_RDWR);if(fd<0){perror(\"open\");return 1;}\n struct cxl_mem_query_commands q={0};if(ioctl(fd,CXL_MEM_QUERY_COMMANDS,&q))return 1;printf(\"query_count=%u\\n\",q.n_commands);\n unsigned char buf[67]={0};struct cxl_send_command c={.id=CXL_MEM_COMMAND_ID_IDENTIFY,.out={.size=sizeof buf,.payload=(uintptr_t)buf}};\n int rc=ioctl(fd,CXL_MEM_SEND_COMMAND,&c);printf(\"identify_rc=%d retval=%u size=%u\\n\",rc,c.retval,c.out.size);if(rc||c.retval||c.out.size!=67)return 1;\n unsigned char health[18]={0};memset(&c,0,sizeof c);c.id=CXL_MEM_COMMAND_ID_GET_HEALTH_INFO;c.out.size=sizeof health;c.out.payload=(uintptr_t)health;errno=0;rc=ioctl(fd,CXL_MEM_SEND_COMMAND,&c);int e=errno;printf(\"health_rc=%d errno=%d retval=%u\\n\",rc,e,c.retval);close(fd);return !(rc==-1&&e==ENOTTY&&c.retval==0);\n}");
put('guest.py',String.raw`import json,pathlib,subprocess,sys,time,re,os
out=pathlib.Path('/mnt/cxl-review');D=pathlib.Path('/sys/bus/cxl/devices');P=pathlib.Path('/sys/bus/pci/devices');stage=sys.argv[1];trace=pathlib.Path('/sys/kernel/tracing')
def cmd(args,check=True,timeout=90):
 r=subprocess.run(args,text=True,capture_output=True,timeout=timeout)
 if check:assert r.returncode==0,(args,r.stdout,r.stderr)
 return {'status':r.returncode,'stdout':r.stdout,'stderr':r.stderr}
def single(text):
 value=json.loads(text);return value[0] if isinstance(value,list) else value
def read(p):return pathlib.Path(p).read_text().strip()
def word(bdf,reg,value=None):return cmd(['setpci','-s',bdf,reg+(('='+value) if value else '')])['stdout'].strip()
def drv(p):return (p/'driver').resolve().name if (p/'driver').exists() else None
def log():return cmd(['dmesg'])['stdout']
def wait(f,timeout=45):
 end=time.monotonic()+timeout
 while time.monotonic()<end:
  if f():return
  time.sleep(.2)
 raise AssertionError('timeout '+stage)
def pci(p):return next(a for a in p.resolve().parents if re.fullmatch(r'[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]',a.name))
def mem_for(bdf):return next((p for p in D.glob('mem[0-9]*') if pci(p).name==bdf),None)
def ep_for(mem):return next(p for p in D.glob('endpoint*') if (p/'uport').resolve().name==mem.name)
def cdat(mem):
 p=ep_for(mem)/'CDAT';b=p.read_bytes();assert len(b)==160 and int.from_bytes(b[:4],'little')==160 and sum(b)&255==0
 entries=[];i=16
 while i<len(b):
  typ=b[i];size=int.from_bytes(b[i+2:i+4],'little');assert size>=4 and i+size<=len(b);x=b[i:i+size];item={'type':typ,'length':size}
  if typ==0:item.update(dpa=int.from_bytes(x[8:16],'little'),size=int.from_bytes(x[16:24],'little'),flags=x[5])
  if typ==1:item.update(dataType=x[6],baseUnit=int.from_bytes(x[8:16],'little'),entry=int.from_bytes(x[16:18],'little'))
  entries.append(item);i+=size
 assert [x['type'] for x in entries]==[0,1,1,1,1,4];assert entries[0]['dpa']==0 and entries[0]['size']==0x10000000
 assert [(x['baseUnit'],x['entry']) for x in entries if x['type']==1]==[(10000,15),(10000,25),(1000,16),(1000,16)]
 return p,b,entries
def ext(b):
 pos=0x100;seen=set();caps=[]
 while pos:
  assert pos not in seen and pos%4==0 and pos+4<=len(b);seen.add(pos);h=int.from_bytes(b[pos:pos+4],'little')
  if h in (0,0xffffffff):break
  caps.append((h&65535,pos));pos=(h>>20)&0xffc
 return caps
def fields(p):
 return {k:read(p/k) if (p/k).exists() else None for k in ['start','size','mode','dpa_size','dpa_resource','interleave_ways','interleave_granularity','target_list','commit','decoders_committed']}
d={}
if stage=='inventory':
 cmd(['systemctl','mask','--runtime','systemd-networkd.service','systemd-networkd.socket']);cmd(['systemctl','stop','systemd-networkd.socket','systemd-networkd.service']);cmd(['modprobe','cxl_acpi']);cmd(['modprobe','cxl_pci']);cmd(['udevadm','settle']);time.sleep(1)
 d={'uname':cmd(['uname','-a']),'cxlVersion':cmd(['cxl','--version']),'config':read('/boot/config-'+os.uname().release),'memdevs':{},'lsmod':cmd(['lsmod']),'monitorEnabled':cmd(['systemctl','is-enabled','cxl-monitor.service'],False),'monitorActive':cmd(['systemctl','is-active','cxl-monitor.service'],False)}
 for mem in sorted(D.glob('mem[0-9]*')):
  p=pci(mem);b=(p/'config').read_bytes();(out/(p.name+'.config')).write_bytes(b);dvsecs=[]
  for ident,pos in ext(b):
   if ident==0x23:
    v=int.from_bytes(b[pos+4:pos+8],'little');di=int.from_bytes(b[pos+8:pos+10],'little');dvsecs.append({'id':di,'vendor':v&65535,'revision':(v>>16)&15,'length':v>>20,'offset':pos})
  assert [x['id'] for x in dvsecs]==[0,8,5,7] and all(x['vendor']==0x1e98 for x in dvsecs);assert dvsecs[0]['revision']==3 and dvsecs[0]['length']==60
  loc=next(x for x in dvsecs if x['id']==8);blocks=[]
  for off in range(loc['offset']+12,loc['offset']+loc['length'],8):
   lo=int.from_bytes(b[off:off+4],'little');hi=int.from_bytes(b[off+4:off+8],'little');ident=(lo>>8)&255
   if ident:blocks.append({'bir':lo&7,'id':ident,'offset':(hi<<32)|(lo&~65535)})
  assert blocks==[{'bir':0,'id':1,'offset':0},{'bir':2,'id':3,'offset':0}]
  cp,cb,entries=cdat(mem);(out/(mem.name+'-CDAT.bin')).write_bytes(cb);assert drv(p)=='cxl_pci' and drv(mem)=='cxl_mem'
  d['memdevs'][mem.name]={'pci':p.name,'endpoint':ep_for(mem).name,'ram':read(mem/'ram/size'),'pmem':read(mem/'pmem/size'),'dvsecs':dvsecs,'registerBlocks':blocks,'cdat':entries,'resource':read(p/'resource'),'verbose':cmd(['lspci','-vvv','-s',p.name])['stdout']}
 assert len(d['memdevs'])==2
 cedt=pathlib.Path('/sys/firmware/acpi/tables/CEDT').read_bytes();assert cedt[:4]==b'CEDT' and sum(cedt)&255==0 and int.from_bytes(cedt[4:8],'little')==len(cedt);(out/'CEDT.bin').write_bytes(cedt)
 d['lspciTree']=cmd(['lspci','-t']);d['ports']={p.name:fields(p) for p in D.glob('port*')};assert all(x['decoders_committed']=='0' for x in d['ports'].values())
 d['pmemPci']=next(x['pci'] for x in d['memdevs'].values() if int(x['pmem'],0));d['ramPci']=next(x['pci'] for x in d['memdevs'].values() if int(x['ram'],0))
 cmd(['gcc','-std=c11','-Wall','-Wextra','-Werror',str(out/'mailbox-check.c'),'-o','/root/cxl-mailbox-check']);ram=mem_for(d['ramPci']);d['mailbox']=cmd(['/root/cxl-mailbox-check','/dev/cxl/'+ram.name]);d['healthDebug']=cmd(['env','CXL_LOG=debug','cxl','list','-m',ram.name,'-H']);assert re.search(r'retval:\s*-25',d['healthDebug']['stderr'])
elif stage=='prepare':
 assert not list(D.glob('region*'));assert not list(pathlib.Path('/sys/bus/dax/devices').glob('*'))
 d={'monitorWasActive':cmd(['systemctl','is-active','cxl-monitor.service'],False)['status']==0,'traceOn':read(trace/'tracing_on'),'events':{}}
 if d['monitorWasActive']:cmd(['systemctl','stop','cxl-monitor.service'])
 f=out/'monitor-events.jsonl';f.write_text('');p=subprocess.Popen(['cxl','monitor','--log',str(f)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);d['pid']=p.pid
 inst=trace/'instances'/'cxl_monitor';wait(lambda:(inst/'events'/'cxl'/'cxl_dram'/'enable').exists() and read(inst/'events'/'cxl'/'cxl_dram'/'enable')=='1');d['bufferPercent']=read(inst/'buffer_percent');(inst/'buffer_percent').write_text('0')
 (trace/'tracing_on').write_text('0');(trace/'trace').write_text('')
 for name in ['cxl_general_media','cxl_dram','cxl_poison']:
  p=trace/'events'/'cxl'/name/'enable';d['events'][name]=read(p);p.write_text('1')
 (trace/'tracing_on').write_text('1')
 d['initialList']=cmd(['cxl','list','-m','mem0','-L']);assert not single(d['initialList']['stdout']).get('media_errors',[])
elif stage=='poison':
 d={'publishedShell':cmd(['bash',str(out/'poison-example.sh')])};listed=single(d['publishedShell']['stdout']);records=listed['media_errors'];assert sorted((int(x['offset'],0),x['length'],x['source']) for x in records)==[(4096,128,'Internal'),(8192,64,'Injected')]
 d['invalidDebugfs']={}
 for value in ['0x2001','0x10000000']:
  try:pathlib.Path('/sys/kernel/debug/cxl/mem0/inject_poison').write_text(value);d['invalidDebugfs'][value]=0
  except OSError as e:d['invalidDebugfs'][value]=e.errno
  assert d['invalidDebugfs'][value]==22
 d['trace']=read(trace/'trace');assert 'cxl_poison' in d['trace']
elif stage=='events':
 def records():
  data=[]
  for line in (out/'monitor-events.jsonl').read_text().splitlines():
   try:data.append(json.loads(line))
   except json.JSONDecodeError:pass
  return data
 wait(lambda:len([x for x in records() if x.get('event') in ['cxl_general_media','cxl_dram']])>=3)
 d={'records':records(),'trace':read(trace/'trace')};g=next(x for x in d['records'] if x.get('event')=='cxl_general_media' and x.get('dpa')==4096);r=next(x for x in d['records'] if x.get('event')=='cxl_dram');optional=next(x for x in d['records'] if x.get('event')=='cxl_general_media' and x.get('dpa')==12352)
 assert (g['log'],g['channel'],g['rank'],g['device'],g['type'],g['transaction_type'])==(0,1,0,5,0,1),g
 assert (r['log'],r['channel'],r['rank'],r['bank_group'],r['bank'],r['row'],r['column'],r['type'],r['transaction_type'])==(1,2,1,1,2,3,4,0,2),r
 assert g['hpa']==18446744073709551615 and g['region_name']==''
 d['optionalRecord']=optional
elif stage=='cleanup':
 d={'clearSteps':[]}
 def errors():return single(cmd(['cxl','list','-m','mem0','-L'])['stdout']).get('media_errors',[])
 for address in ['0x2000','0x1000','0x1040']:
  pathlib.Path('/sys/kernel/debug/cxl/mem0/clear_poison').write_text(address);d['clearSteps'].append({'address':address,'list':errors()})
 mid=d['clearSteps'][1]['list'];assert len(mid)==1 and mid[0]['offset']==4160 and mid[0]['length']==64 and mid[0]['source']=='Internal',mid
 assert not d['clearSteps'][-1]['list'];d['trace']=read(trace/'trace');(out/'poison-events.trace').write_text(d['trace'])
 old=json.loads((out/'prepare.json').read_text());os.kill(old['pid'],15);wait(lambda:not pathlib.Path('/proc/'+str(old['pid'])).exists());(trace/'instances'/'cxl_monitor'/'buffer_percent').write_text(old['bufferPercent'])
 (trace/'tracing_on').write_text('0')
 for name,value in old['events'].items():(trace/'events'/'cxl'/name/'enable').write_text(value)
 (trace/'trace').write_text('');(trace/'tracing_on').write_text(old['traceOn'])
 if old['monitorWasActive']:cmd(['systemctl','start','cxl-monitor.service'])
 d['restored']=True;assert not list(D.glob('region*')) and not list(pathlib.Path('/sys/bus/dax/devices').glob('*'))
else:raise AssertionError(stage)
(out/(stage+'.json')).write_text(json.dumps(d,indent=2));print('CXL_STAGE_'+stage+'_PASS',flush=True)
`);
const args=['-fsdev','local,id=reviewout,path='+lab+',security_model=none','-device','virtio-9p-pci,fsdev=reviewout,mount_tag=reviewout,bus=pcie.0'];
put('args.json',JSON.stringify({launcher:'bash qemu-cxl-switch.sh',extra:args,disk,lab},null,2));put('qmp.log','');put('results.log','');
const child=spawn('bash',[join(lab,'qemu-cxl-switch.sh'),...args],{cwd:lab,env:{...process.env,CXL_LAB:lab,CXL_GUEST_DISK:disk},stdio:['pipe','pipe','pipe']});
let output='',logged=false,sent=false,started=false,socket,expired=false,failure,stageWaiter;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},600000);
const exited=new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});process.on('SIGINT',()=>child.kill('SIGTERM'));
const pending=new Map();let id=0;
const qmp=(execute,a)=>new Promise((ok,fail)=>{const n=++id;pending.set(n,{ok,fail});socket.write(JSON.stringify({execute,...(a?{arguments:a}:{}),id:n})+'\n');});
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
function guest(stage){return new Promise((ok,fail)=>{stageWaiter={stage,ok,fail};child.stdin.write('python3 /mnt/cxl-review/guest.py '+stage+'; echo CXL_RC=$?\n');});}
async function proceed(){
 socket=connect(join(lab,'qmp.sock'));let buffer='';await new Promise((ok,fail)=>{socket.on('error',fail);socket.on('data',b=>{buffer+=b.toString();let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);const m=JSON.parse(line);writeFileSync(join(lab,'qmp.log'),line+'\n',{flag:'a'});if(m.QMP)ok();const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.fail(new Error(JSON.stringify(m.error))):p.ok(m.return);}}});});
 await qmp('qmp_capabilities');pass('published Ch12 launcher booted; two CXL endpoints/CDAT and mailbox inventory');
 await guest('prepare');pass('explicit monitor and isolated trace prepared; initial poison list empty');
 const path='/machine/peripheral/cxl-vmem0';
 const invalid=[];
 async function reject(execute,a,pattern){let error;try{await qmp(execute,a);}catch(e){error=e.message;}assert(error,'expected QMP rejection');assert.match(error,pattern);invalid.push({execute,arguments:a,error});}
 await reject('cxl-inject-poison',{path,start:4097,length:64},/64 byte aligned/);
 await reject('cxl-inject-poison',{path,start:4096,length:65},/multiples of 64/);
 await reject('cxl-inject-poison',{path:'/machine/peripheral/missing',start:4096,length:64},/Unable to resolve path/);
 await qmp('cxl-inject-poison',{path,start:4096,length:128});
 await reject('cxl-inject-poison',{path,start:4160,length:64},/Overlap/);
 await guest('poison');pass('published debugfs poison shell; Internal/Injected records and invalid debugfs addresses');
 const common={path,flags:0,dpa:4096,descriptor:0,type:0,'transaction-type':1,'sub-type':0};
 await reject('cxl-inject-general-media-event',{...common,log:'not-a-log'},/Parameter 'log' does not accept value/);
 await reject('cxl-inject-general-media-event',{...common,log:'informational','transaction-type':256},/Parameter 'transaction-type'/);
 put('qmp-negative.json',JSON.stringify(invalid,null,2)+'\n');pass('six actual QMP negative cases');
 await qmp('cxl-inject-general-media-event',{...common,log:'informational',channel:1,rank:0,device:5});
 await qmp('cxl-inject-dram-event',{...common,log:'warning',dpa:8192,descriptor:1,'transaction-type':2,channel:2,rank:1,'bank-group':1,bank:2,row:3,column:4});
 await qmp('cxl-inject-general-media-event',{...common,log:'informational',dpa:12352,channel:3});
 await guest('events');pass('three actual event JSONs: severity/address/transaction/location and unavailable HPA');
 await guest('cleanup');pass('64-byte clear and remaining poison range; empty list; monitor/trace restored');
 child.stdin.write('poweroff\n');
}
const collect=b=>{output+=b.toString();put('serial.log',output);
 if(!logged&&/login:/.test(output)){logged=true;child.stdin.write('root\n');}
 if(logged&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/cxl-review; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/cxl-review; python3 /mnt/cxl-review/guest.py inventory; echo CXL_RC=$?\n');}
 if(/CXL_RC=[1-9][0-9]*/.test(output)){failure=new Error(output.slice(-4000));stageWaiter?.fail(failure);child.kill('SIGTERM');return;}
 if(stageWaiter&&output.includes('CXL_STAGE_'+stageWaiter.stage+'_PASS')){const w=stageWaiter;stageWaiter=undefined;w.ok();}
 if(!started&&output.includes('CXL_STAGE_inventory_PASS')){started=true;proceed().catch(e=>{failure=e;child.kill('SIGTERM');});}
};child.stdout.on('data',collect);child.stderr.on('data',collect);
let status;try{status=await exited;}finally{clearTimeout(timer);socket?.destroy();}
if(failure)throw failure;assert.equal(expired,false,'timeout '+output.slice(-2500));assert.equal(status,0,output.slice(-2500));assert.match(output,/CXL_STAGE_cleanup_PASS/);assert.match(output,/reboot: Power down/);
pass('guest normal poweroff after poison cleanup and monitor restoration');
