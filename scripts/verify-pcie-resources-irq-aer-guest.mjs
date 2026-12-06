#!/usr/bin/env node
// Recheck the published Ch04/05/07 topology in a disposable Linux guest.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {connect} from 'node:net';
import {mkdirSync, readFileSync, writeFileSync, existsSync, openSync, ftruncateSync, closeSync} from 'node:fs';
import {join, resolve} from 'node:path';
const lab=resolve(process.env.PCIE_REVIEW_WORK??'/private/tmp/pcie-review-20261201/ch04-05-07');
mkdirSync(lab,{recursive:true});
const put=(name,data)=>writeFileSync(join(lab,name),data);
const disk=join(lab,'guest.qcow2');
if(!existsSync(disk)){
 const r=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',process.env.PCIE_REVIEW_GUEST??'/private/tmp/recipes-linux-guest-20261129/review.qcow2',disk],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
}
const fd=openSync(join(lab,'nvme.raw'),'w');ftruncateSync(fd,64*1024*1024);closeSync(fd);

put('guest.py',String.raw`import hashlib,json,pathlib,struct,subprocess,sys,time
out=pathlib.Path('/mnt/pcie-review');stage=sys.argv[1];root=pathlib.Path('/sys/bus/pci/devices')
def cmd(args,check=True):
 r=subprocess.run(args,text=True,capture_output=True,timeout=45)
 if check:assert r.returncode==0,(args,r.stdout,r.stderr)
 return dict(status=r.returncode,stdout=r.stdout,stderr=r.stderr)
def cfg(bdf):return (root/('0000:'+bdf)/'config').read_bytes()
def caps(b):
 p=b[0x34];result={};seen=set()
 while p:
  assert p not in seen;seen.add(p);result[b[p]]=p;p=b[p+1]
 return result
def word(bdf,reg,value=None):
 return cmd(['setpci','-s',bdf,reg+(('='+value) if value else '')])['stdout'].strip()
def irq():
 d={}
 for line in pathlib.Path('/proc/interrupts').read_text().splitlines()[1:]:
  if ':' not in line:continue
  name,body=line.split(':',1);v=body.split()
  if name.strip().isdigit() and len(v)>=4 and all(x.isdigit() for x in v[:4]):d[name.strip()]={'counts':list(map(int,v[:4])),'text':line}
 return d
def resources(bdf):return [[int(v,16) for v in line.split()] for line in (root/('0000:'+bdf)/'resource').read_text().splitlines()]
def dump(bdf):
 p=root/('0000:'+bdf)
 return {'config':cfg(bdf).hex(),'resource':resources(bdf),'verbose':cmd(['lspci','-nn','-vv','-s',bdf])['stdout'],'msi_irqs':sorted(x.name for x in (p/'msi_irqs').glob('*')),'reset_method':(p/'reset_method').read_text().strip() if (p/'reset_method').exists() else None}
d={}
if stage=='baseline':
 # This VM has no external network. Stop its background network manager before
 # intentionally leaving the virtio endpoint in failed AER recovery state.
 cmd(['systemctl','mask','--runtime','systemd-networkd.service','systemd-networkd.socket'])
 cmd(['systemctl','stop','systemd-networkd.socket','systemd-networkd.service'])
 assert cmd(['systemctl','is-active','systemd-networkd.service'],False)['stdout'].strip()=='inactive'
 d={'uname':cmd(['uname','-a']),'boot_dmesg':cmd(['dmesg'])['stdout'],'devices':{b:dump(b) for b in ['00:01.0','00:03.0','00:07.0','01:00.0','02:00.0','03:00.0','06:00.0','07:00.0']},'interrupts':irq(),'iomem':pathlib.Path('/proc/iomem').read_text()}
 assert 'GICv2m:' in d['boot_dmesg']
 assert 17 not in caps(cfg('00:01.0'))
 # Only probe the unbound, disabled educational function; restore even on failure.
 edu=root/'0000:06:00.0';assert not (edu/'driver').exists();saved=word('06:00.0','10.l');command=word('06:00.0','COMMAND.w');assert int(command,16)&3==0
 try:
  word('06:00.0','10.l','ffffffff');d['eduMask']=word('06:00.0','10.l');assert d['eduMask']=='fff00000'
 finally:word('06:00.0','10.l',saved)
 d['eduRestored']=word('06:00.0','10.l');assert d['eduRestored']==saved and word('06:00.0','COMMAND.w')==command
 assert resources('06:00.0')[0][1]-resources('06:00.0')[0][0]+1==1048576
 b=cfg('01:00.0');cap=caps(b)[17];table=int.from_bytes(b[cap+4:cap+8],'little');pba=int.from_bytes(b[cap+8:cap+12],'little')
 assert (int.from_bytes(b[cap+2:cap+4],'little')&2047)+1==65
 assert table==0x2000 and pba==0x3000
 d['nvmeTableAddress']=resources('01:00.0')[0][0]+(table&~7)
 assert len(d['devices']['01:00.0']['msi_irqs'])==5
 pf=root/'0000:03:00.0';d['sriovTotal']=(pf/'sriov_totalvfs').read_text().strip();assert d['sriovTotal']=='7'
 (pf/'sriov_numvfs').write_text('2');cmd(['udevadm','settle'])
 try:
  d['vf0']=dump('03:10.0');d['vf1']=dump('03:10.2');r0=resources('03:10.0');r1=resources('03:10.2');pfres=resources('03:00.0')
  for n in [0,3]:assert r0[n][1]-r0[n][0]+1==0x4000 and r1[n][0]-r0[n][0]==0x4000
  for n in [7,10]:assert pfres[n][1]-pfres[n][0]+1==0x20000
 finally:(pf/'sriov_numvfs').write_text('0')
 assert (root/'0000:01:00.0'/'driver').resolve().name=='nvme'
 assert pathlib.Path('/sys/class/nvme/nvme0/serial').read_text().strip()=='pcie01'
 pattern=bytes(range(256))*256;(out/'pattern.bin').write_bytes(pattern)
 cmd(['dd','if='+str(out/'pattern.bin'),'of=/dev/nvme0n1','bs=4096','count=16','oflag=direct','conv=fsync'])
 cmd(['dd','if=/dev/nvme0n1','of='+str(out/'readback.bin'),'bs=4096','count=16','iflag=direct'])
 assert (out/'readback.bin').read_bytes()==pattern;d['patternSha256']=hashlib.sha256(pattern).hexdigest()
 before=irq();d['readTest']=cmd(['taskset','-c','2','dd','if=/dev/nvme0n1','of=/dev/null','bs=4096','count=2000','iflag=direct']);after=irq()
 rows=[(n,v) for n,v in after.items() if 'nvme0q3' in v['text']];assert len(rows)==1
 n,row=rows[0];d['irqDelta']=[a-b for a,b in zip(row['counts'],before[n]['counts'])];assert d['irqDelta'][2]>0 and sum(d['irqDelta'])==d['irqDelta'][2],d['irqDelta']
 d['irqAfter']=after;d['affinity']={n:{key:(pathlib.Path('/proc/irq')/n/key).read_text().strip() for key in ['smp_affinity_list','effective_affinity_list']} for n in d['devices']['01:00.0']['msi_irqs']}
 # Exercise the real e1000e module's MSI and INTx choices, then restore MSI-X.
 d['e1000Modes']={}
 for mode in [1,0,2]:
  cmd(['modprobe','-r','e1000e']);cmd(['modprobe','e1000e','IntMode='+str(mode)]);cmd(['udevadm','settle'])
  names=list((root/'0000:02:00.0'/'net').iterdir());assert len(names)==1;cmd(['ip','link','set',names[0].name,'up']);time.sleep(.2)
  b=cfg('02:00.0');c=caps(b);msi=int.from_bytes(b[c[5]+2:c[5]+4],'little')&1;msix=int.from_bytes(b[c[17]+2:c[17]+4],'little')&0x8000
  log=cmd(['dmesg'])['stdout']
  if mode==1 and not msi:assert not msix and 'MSI interrupt test failed, using legacy interrupt.' in log
  else:assert (bool(msi),bool(msix))=={0:(False,False),1:(True,False),2:(False,True)}[mode],(mode,msi,msix)
  d['e1000Modes'][str(mode)]={'msi':bool(msi),'msix':bool(msix),'device':dump('02:00.0'),'interrupts':irq(),'dmesg':log}
  (out/'baseline-progress.json').write_text(json.dumps(d,indent=2))
 d['absentCapabilities']={'rebar':[],'dpc':[]}
 for p in root.iterdir():
  b=(p/'config').read_bytes();offset=256 if len(b)>256 else 0;seen=set()
  while offset:
   assert offset not in seen;seen.add(offset);h=int.from_bytes(b[offset:offset+4],'little')
   if h in [0,0xffffffff]:break
   if h&65535 in [0x15,0x1d]:d['absentCapabilities']['rebar' if h&65535==0x15 else 'dpc'].append(p.name)
   offset=(h>>20)&0xffc
 assert d['absentCapabilities']=={'rebar':[],'dpc':[]}
elif stage.startswith('prepare-'):
 cmd(['dmesg','-C'])
 if stage=='prepare-ce-masked':word('07:00.0','114.l','00000080:00000080')
elif stage.startswith('after-'):
 case=stage[6:];time.sleep(1);text=cmd(['dmesg'])['stdout'];d={'dmesg':text,'virtio':dump('07:00.0'),'igb':dump('03:00.0'),'root':dump('00:07.0')}
 if case=='ce-dllp':assert 'BadDLLP' in text and 'type=Data Link Layer' in text
 elif case=='ce-rx':assert 'RxErr' in text and 'type=Physical Layer' in text
 elif case=='ce-replay':assert 'Timeout' in text and 'type=Data Link Layer' in text and 'Transmitter ID' in text
 elif case=='ce-masked':
  assert 'error message received' not in text and int(word('07:00.0','110.l'),16)&128
  word('07:00.0','114.l','00000000:00000080');word('07:00.0','110.l','00000080')
 elif case=='igb-quiet':assert 'error message received' not in text and int(word('03:00.0','104.l'),16)&0x40000 and not int(word('03:00.0','CAP_EXP+8.w'),16)&15
 elif case=='root-nonfatal':assert 'Uncorrectable (Non-Fatal)' in text and 'device recovery successful' in text
 elif case=='root-fatal':assert 'Uncorrectable (Fatal)' in text and 'Root Port link has been reset' in text and 'device recovery successful' in text
 elif case=='endpoint-nonfatal':assert 'Uncorrectable (Non-Fatal)' in text and 'no error_detected callback' in text and 'device recovery failed' in text
 elif case=='endpoint-fatal':assert 'Uncorrectable (Fatal)' in text and 'type=Inaccessible' in text and 'Downstream Port link has been reset' in text and 'device recovery failed' in text
 else:raise AssertionError(case)
 d['aerCounters']={str(p.relative_to(root)):p.read_text() for p in root.glob('*/aer_*') if p.is_file()}
elif stage=='reset':
 cmd(['dmesg','-C']);p=root/'0000:01:00.0';assert 'flr' in (p/'reset_method').read_text();(p/'reset').write_text('1');time.sleep(.5)
 cmd(['dd','if=/dev/nvme0n1','of='+str(out/'after-reset.bin'),'bs=4096','count=16','iflag=direct'])
 assert (out/'after-reset.bin').read_bytes()==(out/'pattern.bin').read_bytes();d={'device':dump('01:00.0'),'dmesg':cmd(['dmesg'])['stdout'],'readback':'65536 bytes match pre-reset pattern'}
else:raise AssertionError(stage)
(out/(stage+'.json')).write_text(json.dumps(d,indent=2));print('PCIE_STAGE_'+stage+'_PASS',flush=True)
`);
const args=['-machine','virt,iommu=smmuv3','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','4096','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd',
 '-device','virtio-net-pci,id=rootnet,vectors=0','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os',
 '-device','pcie-root-port,id=rp1,chassis=1,slot=1,x-speed=16,x-width=16','-drive','if=none,id=nv,format=raw,file='+join(lab,'nvme.raw'),'-device','nvme,id=nvme0,bus=rp1,serial=pcie01,drive=nv',
 '-device','pcie-root-port,id=rp2,chassis=2,slot=2,x-speed=8,x-width=1','-device','e1000e,id=e1,bus=rp2',
 '-device','pcie-root-port,id=rp3,chassis=3,slot=3,x-speed=32,x-width=4','-device','igb,id=igb0,bus=rp3',
 '-device','pcie-root-port,id=rp4,chassis=4,slot=4','-device','x3130-upstream,id=up1,bus=rp4','-device','xio3130-downstream,id=dp1,bus=up1,chassis=5,slot=5','-device','xio3130-downstream,id=dp2,bus=up1,chassis=6,slot=6','-device','edu,id=edu0,bus=dp1','-device','virtio-net-pci,id=vn1,bus=dp2,ats=on,aer=on,disable-legacy=on',
 '-device','pcie-root-port,id=rp5,chassis=7,slot=7,x-speed=64,x-width=16','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout','-qmp','unix:'+join(lab,'qmp.sock')+',server=on,wait=off'];
put('args.json',JSON.stringify(args,null,2));put('qmp.log','');put('results.log','');
const child=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});
let output='',logged=false,sent=false,socket,expired=false,failure,stageWaiter,cleanupTimer,quitAfterUnmount=false;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},360000);
const exited=new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});
process.on('SIGINT',()=>child.kill('SIGTERM'));
const pending=new Map();let id=0;
const qmp=(execute,a)=>new Promise((ok,fail)=>{const n=++id;pending.set(n,{ok,fail});socket.write(JSON.stringify({execute,...(a?{arguments:a}:{}),id:n})+'\n');});
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
function guest(stage){return new Promise((ok,fail)=>{stageWaiter={stage,ok,fail};child.stdin.write('python3 /mnt/pcie-review/guest.py '+stage+'; echo PCIE_RC=$?\n');});}
async function proceed(){
 socket=connect(join(lab,'qmp.sock'));let buffer='';
 await new Promise((ok,fail)=>{socket.on('error',fail);socket.on('data',b=>{buffer+=b.toString();let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);const m=JSON.parse(line);writeFileSync(join(lab,'qmp.log'),line+'\n',{flag:'a'});if(m.QMP)ok();const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.fail(new Error(JSON.stringify(m.error))):p.ok(m.return);}}});});
 await qmp('qmp_capabilities');
 const baseline=JSON.parse(readFileSync(join(lab,'baseline.json'),'utf8'));
 const table=await qmp('human-monitor-command',{'command-line':'xp /24wx 0x'+baseline.nvmeTableAddress.toString(16)});put('nvme-table.log',table);
 const rows=table.trim().split('\n').map(s=>[...s.matchAll(/0x([0-9a-f]+)/g)].map(m=>Number.parseInt(m[1],16)));
 assert.equal(rows.length,6);for(const r of rows.slice(0,5)){assert.equal(r[0],0xfffff040);assert.equal(r[1],0);assert.ok(r[2]>=80&&r[2]<=143);assert.equal(r[3]&1,0);}assert.equal(rows[5][3]&1,1);
 pass('real BAR sizing/restoration, VF BAR stride, NVMe data/CPU2 IRQ, MSI-X table and e1000e requested/actual IRQ modes (including observed MSI-to-INTx fallback)');
 for(const [name,device,error] of [['ce-dllp','vn1','BAD_DLLP'],['ce-rx','vn1','RCVR'],['ce-replay','vn1','REP_TIMER'],['ce-masked','vn1','BAD_DLLP'],['igb-quiet','igb0','MALF_TLP'],['root-nonfatal','rp5','UNSUP'],['root-fatal','rp5','MALF_TLP'],['endpoint-nonfatal','vn1','UNSUP'],['endpoint-fatal','vn1','MALF_TLP']]){
  await guest('prepare-'+name);const result=await qmp('human-monitor-command',{'command-line':'pcie_aer_inject_error '+device+' '+error});put(name+'-injection.log',result);assert.match(result,/OK id:/);await guest('after-'+name);pass(name+' actual QEMU injection and Linux result');
 }
 await guest('reset');pass('actual NVMe sysfs FLR followed by unchanged 64KiB readback');child.stdin.write('poweroff\n');
}
let started=false;
const collect=b=>{output+=b.toString();put('serial.log',output);
 if(!logged&&/login:/.test(output)){logged=true;child.stdin.write('root\n');}
 if(logged&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/pcie-review; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/pcie-review; python3 /mnt/pcie-review/guest.py baseline; echo PCIE_RC=$?\n');}
 if(/PCIE_RC=[1-9][0-9]*/.test(output)){failure=new Error(output.slice(-3500));stageWaiter?.fail(failure);child.kill('SIGTERM');return;}
 if(stageWaiter&&output.includes('PCIE_STAGE_'+stageWaiter.stage+'_PASS')){const w=stageWaiter;stageWaiter=undefined;w.ok();}
 if(!cleanupTimer&&output.includes('All filesystems unmounted.')&&output.includes('Powering off.'))cleanupTimer=setTimeout(()=>{if(!output.includes('reboot: Power down')){quitAfterUnmount=true;qmp('quit').catch(e=>{failure=e;child.kill('SIGTERM');});}},5000);
 if(!started&&output.includes('PCIE_STAGE_baseline_PASS')){started=true;proceed().catch(e=>{failure=e;child.kill('SIGTERM');});}
};child.stdout.on('data',collect);child.stderr.on('data',collect);
let status;try{status=await exited;}finally{clearTimeout(timer);clearTimeout(cleanupTimer);socket?.destroy();}
if(failure)throw failure;assert.equal(expired,false,'timeout '+output.slice(-2500));assert.equal(status,0,output.slice(-2500));assert.match(output,/PCIE_STAGE_reset_PASS/);const guestPowerDownObserved=output.includes('reboot: Power down');assert.ok(guestPowerDownObserved||(quitAfterUnmount&&output.includes('All filesystems unmounted.')));put('shutdown.json',JSON.stringify({guestPowerDownObserved,allFilesystemsUnmounted:output.includes('All filesystems unmounted.'),qmpQuitAfterUnmount:quitAfterUnmount},null,2));pass(guestPowerDownObserved?'graceful guest poweroff':'cleanup only: guest filesystems unmounted; QMP quit after stalled kernel poweroff, NOT normal guest poweroff');
