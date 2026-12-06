#!/usr/bin/env node
// Recheck published CXL Ch06/08/11 in a disposable Linux guest.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {connect} from 'node:net';
import {mkdirSync, readFileSync, writeFileSync, existsSync, copyFileSync, readdirSync, openSync, ftruncateSync, closeSync} from 'node:fs';
import {join, resolve} from 'node:path';
const scenario='io-mem';
const lab=resolve(process.env.CXL_REVIEW_WORK??'/private/tmp/cxl-review-20261201/ch06-08-11/guest');
mkdirSync(lab,{recursive:true});
const put=(name,data)=>writeFileSync(join(lab,name),data);
const article=readFileSync('src/content/blog/embedded/hardware/cxl/chapter08-cxl-mem.md','utf8');
const snippet=article.match(/```bash title="cxl-region-example.sh"\n([\s\S]*?)```/);
assert(snippet,'missing published region shell example');
put('region-example.sh',snippet[1]);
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
 d['pmemPci']=next(x['pci'] for x in d['memdevs'].values() if int(x['pmem'],0));d['ramPci']=next(x['pci'] for x in d['memdevs'].values() if int(x['ram'],0))
 cmd(['gcc','-std=c11','-Wall','-Wextra','-Werror',str(out/'mailbox-check.c'),'-o','/root/cxl-mailbox-check']);ram=mem_for(d['ramPci']);d['mailbox']=cmd(['/root/cxl-mailbox-check','/dev/cxl/'+ram.name]);d['healthDebug']=cmd(['env','CXL_LOG=debug','cxl','list','-m',ram.name,'-H']);assert re.search(r'retval:\s*-25',d['healthDebug']['stderr'])
elif stage=='doe-reprobe':
 old=json.loads((out/'inventory.json').read_text());bdf=old['pmemPci'];mem=mem_for(bdf);_,before,_=cdat(mem)
 available=read(trace/'available_filter_functions');assert re.search(r'^pci_doe(?:\s|$)',available,re.M)
 saved={'tracer':read(trace/'current_tracer'),'enabled':read(trace/'tracing_on'),'filter':read(trace/'set_ftrace_filter')};assert saved['tracer']=='nop'
 try:
  (trace/'tracing_on').write_text('0');(trace/'set_ftrace_filter').write_text('pci_doe');(trace/'current_tracer').write_text('function');(trace/'trace').write_text('');(trace/'tracing_on').write_text('1')
  (P/bdf/'driver'/'unbind').write_text(bdf);assert mem_for(bdf) is None
  pathlib.Path('/sys/bus/pci/drivers/cxl_pci/bind').write_text(bdf);cmd(['udevadm','settle']);wait(lambda:mem_for(bdf) is not None);wait(lambda:drv(mem_for(bdf))=='cxl_mem')
  _,after,_=cdat(mem_for(bdf));assert before==after
  (trace/'tracing_on').write_text('0');text=read(trace/'trace');(out/'doe-reprobe.trace').write_text(text);d={'pciDoeCalls':len(re.findall(r'\bpci_doe\b',text)),'cdatUnchanged':True};assert d['pciDoeCalls']>=8,text
 finally:
  (trace/'tracing_on').write_text('0');(trace/'current_tracer').write_text('nop');(trace/'set_ftrace_filter').write_text('');(trace/'trace').write_text('');(trace/'tracing_on').write_text(saved['enabled'])
elif stage=='region':
 old=json.loads((out/'inventory.json').read_text());root=next(p for p in D.glob('decoder*') if (p/'create_ram_region').exists());R=read(root/'create_ram_region');(root/'create_ram_region').write_text(R);region=D/R;ep=ep_for(mem_for(old['ramPci']));endpoint=sorted(ep.glob('decoder*'))[0]
 try:
  cmd(['dmesg','-C'])
  try:(region/'commit').write_text('1');d['notReadyErrno']=0
  except OSError as error:d['notReadyErrno']=error.errno
  assert d['notReadyErrno']==6 and 'Failed to synchronize CPU cache state' not in log()
  d['invalid']={}
  for name,v in [('interleave_ways','5'),('interleave_granularity','128')]:
   try:(region/name).write_text(v);d['invalid'][name]=0
   except OSError as error:d['invalid'][name]=error.errno
   assert d['invalid'][name]!=0
  for p,v in [(region/'interleave_ways','1'),(region/'interleave_granularity','256'),(region/'size','0x10000000'),(endpoint/'mode','ram'),(endpoint/'dpa_size','0x10000000'),(region/'target0',endpoint.name)]:p.write_text(v)
  d['configured']={p.name:fields(p) for p in D.glob('decoder*')};d['resource']=read(region/'resource');cmd(['dmesg','-C'])
  try:(region/'commit').write_text('1');d['commitErrno']=0
  except OSError as error:d['commitErrno']=error.errno
  d['dmesg']=log();assert d['commitErrno']==6 and 'Failed to synchronize CPU cache state' in d['dmesg'];assert read(region/'commit')=='0';assert not list(pathlib.Path('/sys/bus/dax/devices').glob('*'));d['listed']=cmd(['cxl','list','-R','-i'])
 finally:
  (root/'delete_region').write_text(R);(endpoint/'dpa_size').write_text('0')
 d['cleanup']=not region.exists() and int(read(endpoint/'dpa_size'),0)==0;assert d['cleanup']
elif stage=='region-example':
 cmd(['dmesg','-C']);d={'shell':cmd(['bash',str(out/'region-example.sh')]),'dmesg':log()}
 assert 'commit=0; region/DPA cleanup follows' in d['shell']['stdout'] and 'No such device or address' in d['shell']['stderr']
 assert 'Failed to synchronize CPU cache state' in d['dmesg']
 d['cleanup']=not list(D.glob('region*')) and int(read(D/'decoder3.0'/'dpa_size'),0)==0
 assert d['cleanup'] and not list(pathlib.Path('/sys/bus/dax/devices').glob('*'))
elif stage=='ras-prepare':
 old=json.loads((out/'inventory.json').read_text());p=P/old['pmemPci'];b=(p/'config').read_bytes();a=next(pos for ident,pos in ext(b) if ident==1)
 d={'bdf':p.name,'aer':a,'uncorMask':word(p.name,format(a+8,'x')+'.l'),'corMask':word(p.name,format(a+20,'x')+'.l'),'monitorWasActive':cmd(['systemctl','is-active','cxl-monitor.service'],False)['status']==0}
 if d['monitorWasActive']:cmd(['systemctl','stop','cxl-monitor.service'])
 monitorfile=out/'monitor-events.jsonl';monitorfile.write_text('');monitor=subprocess.Popen(['cxl','monitor','--log',str(monitorfile)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);d['monitorPid']=monitor.pid
 instance=trace/'instances'/'cxl_monitor';wait(lambda:(instance/'events'/'cxl'/'cxl_aer_uncorrectable_error'/'enable').exists() and read(instance/'events'/'cxl'/'cxl_aer_uncorrectable_error'/'enable')=='1');d['bufferPercent']=read(instance/'buffer_percent');(instance/'buffer_percent').write_text('0');d['traceOn']=read(trace/'tracing_on');events={} 
 (trace/'tracing_on').write_text('0');(trace/'trace').write_text('')
 for name in ['cxl_aer_correctable_error','cxl_aer_uncorrectable_error']:
  p=trace/'events'/'cxl'/name/'enable';events[name]=read(p);p.write_text('1')
 d['events']=events;(trace/'tracing_on').write_text('1');word(d['bdf'],format(a+20,'x')+'.l','00004000:00004000');cmd(['dmesg','-C'])
elif stage=='ras-masked':
 old=json.loads((out/'ras-prepare.json').read_text());time.sleep(.5);d={'dmesg':log(),'corStatus':word(old['bdf'],format(old['aer']+16,'x')+'.l')};assert int(d['corStatus'],16)&0x4000 and 'Correctable error message received' not in d['dmesg'];word(old['bdf'],format(old['aer']+16,'x')+'.l','00004000');word(old['bdf'],format(old['aer']+20,'x')+'.l','00000000:00004000');cmd(['dmesg','-C'])
elif stage=='ras-correctable':
 wait(lambda:'Correctable error message received' in log());d={'dmesg':log(),'trace':read(trace/'trace')};assert 'CorrIntErr' in d['dmesg'] and 'cxl_aer_correctable_error' in d['trace'] and 'Memory Data ECC Error' in d['trace'];old=json.loads((out/'ras-prepare.json').read_text());word(old['bdf'],format(old['aer']+8,'x')+'.l','00000000:00400000');cmd(['dmesg','-C'])
elif stage=='ras-fatal':
 old=json.loads((out/'ras-prepare.json').read_text());wait(lambda:'device recovery successful' in log());wait(lambda:mem_for(old['bdf']) is not None and drv(mem_for(old['bdf']))=='cxl_mem');d={'dmesg':log(),'trace':read(trace/'trace'),'journal':cmd(['journalctl','-b','-u','cxl-monitor.service','--no-pager','-o','cat'])}
 def monitor_events():
  records=[]
  for line in (out/'monitor-events.jsonl').read_text().splitlines():
   try:records.append(json.loads(line))
   except json.JSONDecodeError:pass
  return records
 wait(lambda:any(x.get('event')=='cxl_aer_uncorrectable_error' for x in monitor_events()))
 d['monitorEvents']=monitor_events();uncor=next(x for x in d['monitorEvents'] if x.get('event')=='cxl_aer_uncorrectable_error');cor=next(x for x in d['monitorEvents'] if x.get('event')=='cxl_aer_correctable_error');assert uncor['status']==128 and uncor['first_error']==128 and uncor['header_log'][:16]==list(range(3,19));assert cor['status']==2
 assert 'restart CXL.mem after slot reset' in d['dmesg'] and 'error resume successful' in d['dmesg'] and 'link has been reset' in d['dmesg'];assert 'cxl_aer_uncorrectable_error' in d['trace'] and 'Memory Data ECC Error' in d['trace'];assert not list(pathlib.Path('/sys/bus/dax/devices').glob('*'))
 word(old['bdf'],format(old['aer']+8,'x')+'.l',old['uncorMask']);word(old['bdf'],format(old['aer']+20,'x')+'.l',old['corMask']);assert word(old['bdf'],format(old['aer']+8,'x')+'.l')==old['uncorMask'];assert word(old['bdf'],format(old['aer']+20,'x')+'.l')==old['corMask']
 (trace/'tracing_on').write_text('0')
 for name,value in old['events'].items():(trace/'events'/'cxl'/name/'enable').write_text(value)
 (trace/'trace').write_text('')
 os.kill(old['monitorPid'],15);wait(lambda:not pathlib.Path('/proc/'+str(old['monitorPid'])).exists());(trace/'instances'/'cxl_monitor'/'buffer_percent').write_text(old['bufferPercent'])
 if old['monitorWasActive']:cmd(['systemctl','start','cxl-monitor.service'])
 (trace/'tracing_on').write_text(old['traceOn']);d['restored']=True
else:raise AssertionError(stage)
(out/(stage+'.json')).write_text(json.dumps(d,indent=2));print('CXL_STAGE_'+stage+'_PASS',flush=True)
`);
const args=['-machine','virt,gic-version=3,cxl=on','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','4g,maxmem=8g,slots=4','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout',
 '-object','memory-backend-ram,id=vmem0,size=256M','-object','memory-backend-ram,id=pmem1,size=256M','-object','memory-backend-ram,id=lsa1,size=1M','-device','pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1','-device','cxl-rp,port=0,bus=cxl.1,id=rp0,chassis=0,slot=2','-device','cxl-upstream,bus=rp0,id=us0','-device','cxl-downstream,port=0,bus=us0,id=dsp0,chassis=0,slot=4','-device','cxl-downstream,port=1,bus=us0,id=dsp1,chassis=0,slot=5',
 '-device','cxl-type3,bus=dsp0,volatile-memdev=vmem0,id=cxl-vmem0,sn=0x10'+(scenario==='single'?'':',x-256b-flit=on'),'-device','cxl-type3,bus=dsp1,persistent-memdev=pmem1,lsa=lsa1,id=cxl-pmem1,sn=0x11'+(scenario==='single'?'':',x-256b-flit=on'),'-M','cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=4G'];
args.push('-qmp','unix:'+join(lab,'qmp.sock')+',server=on,wait=off');
put('args.json',JSON.stringify(args,null,2));put('qmp.log','');put('results.log','');
const child=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});
let output='',logged=false,sent=false,started=false,socket,expired=false,failure,stageWaiter;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},600000);
const exited=new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});process.on('SIGINT',()=>child.kill('SIGTERM'));
const pending=new Map();let id=0;
const qmp=(execute,a)=>new Promise((ok,fail)=>{const n=++id;pending.set(n,{ok,fail});socket.write(JSON.stringify({execute,...(a?{arguments:a}:{}),id:n})+'\n');});
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
function guest(stage){return new Promise((ok,fail)=>{stageWaiter={stage,ok,fail};child.stdin.write('python3 /mnt/cxl-review/guest.py '+stage+'; echo CXL_RC=$?\n');});}
const events=[];
async function deleted(device){const deadline=Date.now()+30000;while(!events.some(e=>e.event==='DEVICE_DELETED'&&e.data?.device===device)){assert(Date.now()<deadline,'DEVICE_DELETED timeout '+device);await new Promise(r=>setTimeout(r,100));}}
async function proceed(){
 socket=connect(join(lab,'qmp.sock'));let buffer='';await new Promise((ok,fail)=>{socket.on('error',fail);socket.on('data',b=>{buffer+=b.toString();let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);const m=JSON.parse(line);if(m.event)events.push(m);writeFileSync(join(lab,'qmp.log'),line+'\n',{flag:'a'});if(m.QMP)ok();const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.fail(new Error(JSON.stringify(m.error))):p.ok(m.return);}}});});
 await qmp('qmp_capabilities');pass('DVSEC/RegLoc/CDAT bytes and checksum; real IDENTIFY ioctl and GetHealth ENOTTY');
 for(const stage of ['doe-reprobe','region','region-example','ras-prepare']){await guest(stage);pass(stage);}
 const target='/machine/peripheral/cxl-pmem1';
 await qmp('cxl-inject-correctable-error',{path:target,type:'mem-data-ecc'});await guest('ras-masked');pass('masked CXL RAS status without AER delivery');
 await qmp('cxl-inject-correctable-error',{path:target,type:'mem-data-ecc'});await guest('ras-correctable');pass('unmasked correctable AER and actual CXL trace event');
 await qmp('cxl-inject-uncorrectable-errors',{path:target,errors:[{type:'mem-data-ecc',header:Array.from({length:16},(_,i)=>i+3)}]});await guest('ras-fatal');pass('fatal AER callback/reset/rebind, CXL trace, masks and tracing restored');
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
if(failure)throw failure;assert.equal(expired,false,'timeout '+output.slice(-2500));assert.equal(status,0,output.slice(-2500));assert.match(output,/CXL_STAGE_ras-fatal_PASS/);assert.match(output,/reboot: Power down/);
pass('guest normal poweroff after RAS and region/DPA cleanup');
