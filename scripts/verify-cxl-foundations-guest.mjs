#!/usr/bin/env node
// Recheck the published CXL Ch01/04/05 topology in a disposable Linux guest.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {connect} from 'node:net';
import {mkdirSync, readFileSync, writeFileSync, existsSync, copyFileSync, readdirSync, openSync, ftruncateSync, closeSync} from 'node:fs';
import {join, resolve} from 'node:path';
const scenario=process.argv[2]??'single';assert(['single','dual-flit'].includes(scenario));
const lab=resolve(process.env.CXL_REVIEW_WORK??'/private/tmp/cxl-review-20261201/ch01-04-05/'+scenario);
mkdirSync(lab,{recursive:true});
const put=(name,data)=>writeFileSync(join(lab,name),data);
const disk=join(lab,'guest.qcow2');
if(!existsSync(disk)){
 const r=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',process.env.PCIE_REVIEW_GUEST??'/private/tmp/recipes-linux-guest-20261129/review.qcow2',disk],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
}
const packageDir=process.env.CXL_REVIEW_PACKAGES??resolve(lab,'..');
for(const name of readdirSync(packageDir).filter(n=>n.endsWith('.deb')))copyFileSync(join(packageDir,name),join(lab,name));
put('guest.py',String.raw`import json,pathlib,subprocess,sys,time,re,struct
out=pathlib.Path('/mnt/cxl-review');scenario=sys.argv[1]
def cmd(args,check=True):
 r=subprocess.run(args,text=True,capture_output=True,timeout=90)
 if check:assert r.returncode==0,(args,r.stdout,r.stderr)
 return {'status':r.returncode,'stdout':r.stdout,'stderr':r.stderr}
def read(p):
 try:return pathlib.Path(p).read_text().strip()
 except (OSError,UnicodeError):return None
def fields(p):return {k:read(p/k) for k in ['start','size','mode','dpa_size','dpa_resource','interleave_ways','interleave_granularity','target_list','locked','ram/size','pmem/size','decoders_committed','commit']}
cmd(['systemctl','mask','--runtime','systemd-networkd.service','systemd-networkd.socket']);cmd(['systemctl','stop','systemd-networkd.socket','systemd-networkd.service'])
packages=sorted(str(p) for p in out.glob('*.deb'));assert packages;install=cmd(['dpkg','-i',*packages]);(out/'package-install.log').write_text(install['stdout']+install['stderr'])
for m in ['cxl_acpi','cxl_pci']:cmd(['modprobe',m])
cmd(['udevadm','settle']);time.sleep(1)
D=pathlib.Path('/sys/bus/cxl/devices');d={'uname':cmd(['uname','-a']),'cxlVersion':cmd(['cxl','--version']),'cxlList':cmd(['cxl','list','-vvv']),'pci':cmd(['lspci','-vv']),'nodes':{},'memdevs':{},'acpi':{},'decoders':{},'iomem':read('/proc/iomem'),'config':read('/boot/config-'+cmd(['uname','-r'])['stdout'].strip())}
for p in pathlib.Path('/sys/devices/system/node').glob('node[0-9]*'):d['nodes'][p.name]={'cpulist':read(p/'cpulist'),'meminfo':read(p/'meminfo')}
for name in ['CEDT','SRAT']:
 b=(pathlib.Path('/sys/firmware/acpi/tables')/name).read_bytes();(out/(name+'.bin')).write_bytes(b);assert sum(b)&255==0
 entries=[];pos=36 if name=='CEDT' else 48
 while pos<len(b):
  kind=b[pos];size=int.from_bytes(b[pos+2:pos+4],'little') if name=='CEDT' else b[pos+1];assert size>0 and pos+size<=len(b);x=b[pos:pos+size];entry={'type':kind,'size':size}
  if name=='CEDT' and kind==0:entry.update(uid=int.from_bytes(x[4:8],'little'),registerBase=int.from_bytes(x[16:24],'little'))
  if name=='CEDT' and kind==1:entry.update(base=int.from_bytes(x[8:16],'little'),sizeBytes=int.from_bytes(x[16:24],'little'),waysEncoded=x[24],targets=[int.from_bytes(x[i:i+4],'little') for i in range(36,size,4)])
  if name=='SRAT' and kind==1:entry.update(pxm=int.from_bytes(x[2:6],'little'),base=int.from_bytes(x[8:16],'little'),sizeBytes=int.from_bytes(x[16:24],'little'),flags=int.from_bytes(x[28:32],'little'))
  entries.append(entry);pos+=size
 d['acpi'][name]=entries
windows=[x for x in d['acpi']['CEDT'] if x['type']==1];assert len(windows)==(1 if scenario=='single' else 2),windows
mems=sorted(D.glob('mem[0-9]*'));assert len(mems)==2
for p in mems:
 pci=next(a for a in p.resolve().parents if re.fullmatch(r'[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]',a.name));b=(pci/'config').read_bytes();(out/(pci.name+'.config')).write_bytes(b);dvsecs=[];pos=0x100;seen=set()
 while pos:
  assert pos not in seen and pos%4==0 and 0x100<=pos<=len(b)-4;seen.add(pos);h=int.from_bytes(b[pos:pos+4],'little')
  if h in (0,0xffffffff):break
  if h&65535==0x23:
   vendor=int.from_bytes(b[pos+4:pos+6],'little');ident=int.from_bytes(b[pos+8:pos+10],'little');dvsecs.append({'offset':pos,'vendor':vendor,'id':ident})
  pos=(h>>20)&0xffc
 fb=next(x['offset'] for x in dvsecs if x['vendor']==0x1e98 and x['id']==7);w=lambda off:int.from_bytes(b[fb+off:fb+off+2],'little')
 x={'pci':pci.name,'sysfs':fields(p),'dvsecs':dvsecs,'flexBus':{'cap':w(10),'control':w(12),'status':w(14)},'links':{k:read(pci/k) for k in ['max_link_speed','max_link_width','current_link_speed','current_link_width']},'verbose':cmd(['lspci','-vvv','-s',pci.name])['stdout']}
 assert x['flexBus']=={'cap':0x26,'control':2,'status':0x26 if scenario=='single' else 6},x['flexBus'];assert x['links']['current_link_speed']=='32.0 GT/s PCIe' and x['links']['current_link_width']=='16';d['memdevs'][p.name]=x
assert sorted(int(x['sysfs']['ram/size'] or '0',0) for x in d['memdevs'].values())==[0,0x10000000]
assert sorted(int(x['sysfs']['pmem/size'] or '0',0) for x in d['memdevs'].values())==[0,0x10000000]
for p in D.glob('decoder*'):d['decoders'][p.name]=fields(p)
roots=sorted([p for p in D.glob('decoder*') if (p/'create_ram_region').exists()]);assert len(roots)==len(windows)
assert sorted((int(read(p/'start'),0),int(read(p/'size'),0)) for p in roots)==sorted((w['base'],w['sizeBytes']) for w in windows)
for w in windows:assert not any(x['type']==1 and 'base' in x and x['base']<w['base']+w['sizeBytes'] and w['base']<x['base']+x['sizeBytes'] for x in d['acpi']['SRAT'])
assert len(d['nodes'])==len(windows)+1
assert all(not x['cpulist'] and re.search(r'MemTotal:\s+0 kB',x['meminfo']) for n,x in d['nodes'].items() if n!='node0')
assert not list(pathlib.Path('/sys/bus/dax/devices').glob('*'))
# Region preparation uses one owned volatile endpoint, then restores all allocated state.
root=roots[0];R=read(root/'create_ram_region');(root/'create_ram_region').write_text(R);region=D/R;endpoint=None
try:
 mem=next(n for n,x in d['memdevs'].items() if int(x['sysfs']['ram/size'] or '0',0))
 ep=(D/mem/'endpoint').resolve() if (D/mem/'endpoint').exists() else None
 candidates=[p for p in D.glob('decoder*') if (p/'dpa_size').exists() and mem in str(p.resolve())]
 if not candidates:
  eplist=[p for p in D.glob('endpoint*') if (p/'uport').resolve().name==mem]
  assert len(eplist)==1,(mem,[str(p.resolve()) for p in D.glob('endpoint*')]);candidates=list(eplist[0].glob('decoder*'))
 endpoint=sorted(candidates)[0]
 for p,v in [(region/'interleave_ways','1'),(region/'interleave_granularity','256'),(region/'size','0x10000000'),(endpoint/'mode','ram'),(endpoint/'dpa_size','0x10000000'),(region/'target0',endpoint.name)]:p.write_text(v)
 cmd(['dmesg','-C'])
 try:(region/'commit').write_text('1');d['commit_errno']=0
 except OSError as error:d['commit_errno']=error.errno
 d['commit_log']=cmd(['dmesg'])['stdout'];assert d['commit_errno']==6 and 'Failed to synchronize CPU cache state' in d['commit_log'];assert read(region/'commit')=='0';assert not list(pathlib.Path('/sys/bus/dax/devices').glob('*'))
finally:
 if region.exists():(root/'delete_region').write_text(R)
 if endpoint is not None:(endpoint/'dpa_size').write_text('0')
assert not region.exists();assert endpoint is not None and int(read(endpoint/'dpa_size'),0)==0;d['regionCleanup']=True
(out/'inventory.json').write_text(json.dumps(d,indent=2));print('CXL_REVIEW_PASS',flush=True)
`);
const args=['-machine','virt,gic-version=3,cxl=on','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','4g,maxmem=8g,slots=4','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout',
 '-object','memory-backend-ram,id=vmem0,size=256M','-object','memory-backend-ram,id=pmem1,size=256M','-object','memory-backend-ram,id=lsa1,size=1M','-device','pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1','-device','cxl-rp,port=0,bus=cxl.1,id=rp0,chassis=0,slot=2','-device','cxl-upstream,bus=rp0,id=us0','-device','cxl-downstream,port=0,bus=us0,id=dsp0,chassis=0,slot=4','-device','cxl-downstream,port=1,bus=us0,id=dsp1,chassis=0,slot=5',
 '-device','cxl-type3,bus=dsp0,volatile-memdev=vmem0,id=cxl-vmem0,sn=0x10'+(scenario==='single'?'':',x-256b-flit=on'),'-device','cxl-type3,bus=dsp1,persistent-memdev=pmem1,lsa=lsa1,id=cxl-pmem1,sn=0x11'+(scenario==='single'?'':',x-256b-flit=on'),'-M','cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=4G'];
if(scenario==='dual-flit')args[args.length-1]+=',cxl-fmw.1.targets.0=cxl.1,cxl-fmw.1.size=4G';
put('args.json',JSON.stringify(args,null,2));
const child=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});let output='',logged=false,sent=false,shutdown=false,expired=false;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},480000);process.on('SIGINT',()=>child.kill('SIGTERM'));
const exited=new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});
const collect=b=>{output+=b.toString();put('serial.log',output);
 if(!logged&&/login:/.test(output)){logged=true;child.stdin.write('root\n');}
 if(logged&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/cxl-review; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/cxl-review; python3 /mnt/cxl-review/guest.py '+scenario+'; echo CXL_RC=$?\n');}
 if(/CXL_RC=[1-9]/.test(output))child.kill('SIGTERM');
 if(!shutdown&&output.includes('CXL_REVIEW_PASS')){shutdown=true;child.stdin.write('poweroff\n');}
};child.stdout.on('data',collect);child.stderr.on('data',collect);let status;try{status=await exited;}finally{clearTimeout(timer);}
assert(!expired,'timeout '+output.slice(-3000));assert.equal(status,0,output.slice(-4000));assert(shutdown,output.slice(-4000));assert.match(output,/reboot: Power down/);
const message='PASS '+scenario+': actual two-memdev CXL topology, CEDT/SRAT/NUMA, FlexBus properties, region ENXIO and cleanup, normal poweroff\n';put('results.log',message);process.stdout.write(message);
