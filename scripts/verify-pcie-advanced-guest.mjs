#!/usr/bin/env node
// Recheck the published Ch16/18/19 topology in a disposable Linux guest.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {connect} from 'node:net';
import {mkdirSync, readFileSync, writeFileSync, existsSync, openSync, ftruncateSync, closeSync} from 'node:fs';
import {join, resolve} from 'node:path';
const lab=resolve(process.env.PCIE_REVIEW_WORK??'/private/tmp/pcie-review-20261201/ch16-18-19');
mkdirSync(lab,{recursive:true});
const put=(name,data)=>writeFileSync(join(lab,name),data);
const disk=join(lab,'guest.qcow2');
if(!existsSync(disk)){
 const r=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',process.env.PCIE_REVIEW_GUEST??'/private/tmp/recipes-linux-guest-20261129/review.qcow2',disk],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
}
const fd=openSync(join(lab,'nvme.raw'),'w');ftruncateSync(fd,64*1024*1024);closeSync(fd);
put('vfio-check.c',"#include <linux/vfio.h>\n#include <sys/ioctl.h>\n#include <fcntl.h>\n#include <unistd.h>\n#include <stdio.h>\n#include <errno.h>\nint main(int argc,char **argv){\n if(argc!=2)return 2;\n int c=open(\"/dev/vfio/vfio\",O_RDWR),g=open(argv[1],O_RDWR);\n if(c<0||g<0){perror(\"open\");return 1;}\n if(ioctl(c,VFIO_GET_API_VERSION)!=VFIO_API_VERSION)return 1;\n struct vfio_group_status s={.argsz=sizeof(s)};\n if(ioctl(g,VFIO_GROUP_GET_STATUS,&s))return 1;\n printf(\"group_flags=%u viable=%d\\n\",s.flags,!!(s.flags&VFIO_GROUP_FLAGS_VIABLE));\n if(!(s.flags&VFIO_GROUP_FLAGS_VIABLE))return 1;\n if(ioctl(g,VFIO_GROUP_SET_CONTAINER,&c))return 1;\n errno=0;int rc=ioctl(c,VFIO_SET_IOMMU,VFIO_TYPE1_IOMMU),e=errno;\n printf(\"set_iommu_rc=%d errno=%d expected_EPERM=%d\\n\",rc,e,EPERM);\n int unset=ioctl(g,VFIO_GROUP_UNSET_CONTAINER);close(g);close(c);\n return !(rc==-1&&e==EPERM&&unset==0);\n}");
put('guest.py',String.raw`import json,pathlib,subprocess,sys
out=pathlib.Path('/mnt/pcie-review');root=pathlib.Path('/sys/bus/pci/devices');stage=sys.argv[1]
def cmd(args,check=True):
 r=subprocess.run(args,text=True,capture_output=True,timeout=90)
 if check:assert r.returncode==0,(args,r.stdout,r.stderr)
 return {'status':r.returncode,'stdout':r.stdout,'stderr':r.stderr}
def word(bdf,reg):return cmd(['setpci','-s',bdf,reg])['stdout'].strip()
def capture():
 result={}
 for p in sorted(root.iterdir()):
  b=(p/'config').read_bytes();(out/(p.name+'.config')).write_bytes(b)
  w=lambda n:int.from_bytes(b[n:n+2],'little');l=lambda n:int.from_bytes(b[n:n+4],'little')
  ptr=b[0x34] if w(6)&16 else 0;caps={};seen=set()
  while ptr:
   assert ptr>=0x40 and ptr%4==0 and ptr not in seen and ptr+2<=len(b)
   seen.add(ptr);caps[b[ptr]]=ptr;ptr=b[ptr+1]
  ptr=0x100 if len(b)==4096 else 0;ext={};seen=set()
  while ptr:
   assert ptr%4==0 and ptr not in seen and 0x100<=ptr<=len(b)-4
   seen.add(ptr);h=l(ptr)
   if h in (0,0xffffffff):break
   ext[h&65535]=ptr;ptr=(h>>20)&0xffc
  d={'caps':caps,'ext':ext,'length':len(b),'command':w(4),'resource':(p/'resource').read_text(),'driver':(p/'driver').resolve().name if (p/'driver').exists() else None}
  if (p/'iommu_group').exists():
   g=(p/'iommu_group').resolve();d['group']={'number':g.name,'type':(g/'type').read_text().strip(),'members':sorted(x.name for x in (g/'devices').iterdir())}
  if 16 in caps:
   e=caps[16];d['pcie']={'version':w(e+2)&15,'type':(w(e+2)>>4)&15,'devcap':l(e+4),'devctl':w(e+8),'lnkcap':l(e+12),'lnksta':w(e+18)}
   if d['pcie']['version']>=2:d['pcie'].update(devcap2=l(e+36),devctl2=w(e+40))
  if 13 in ext:a=ext[13];d['acs']={'cap':w(a+4),'ctl':w(a+6)}
  if 17 in caps:
   x=caps[17];t=l(x+4);a=l(x+8);d['msix']={'entries':(w(x+2)&2047)+1,'enabled':bool(w(x+2)&32768),'tableBir':t&7,'tableOffset':t&~7,'pbaBir':a&7,'pbaOffset':a&~7,'irqs':sorted(q.name for q in (p/'msi_irqs').glob('*'))}
  if 16 in ext:
   a=ext[16];d['sriov']={'initial':w(a+12),'total':w(a+14),'num':w(a+16),'offset':w(a+20),'stride':w(a+22),'vfDID':w(a+26),'sysfsTotal':(p/'sriov_totalvfs').read_text().strip()}
  result[p.name]=d
 return result
def decode(ctl,cap2=0,ctl2=0,scale=None):
 b=bytearray(4096)
 def put(off,v,n=2):b[off:off+n]=v.to_bytes(n,'little')
 put(0,0x1234);put(2,0x5678);put(6,16);b[11]=2;b[0x34]=0x40;b[0x40]=16;put(0x42,2);put(0x44,5,4);put(0x48,ctl);put(0x4c,5|(16<<4),4);put(0x52,5|(16<<4));put(0x64,cap2,4);put(0x68,ctl2)
 if scale is not None:put(0x100,0x18|(1<<16),4);put(0x104,17|(scale<<10));put(0x106,19|(scale<<10))
 lines=['0000:01:00.0 Ethernet controller [0200]: Synthetic fixture [1234:5678]']
 lines += [format(i,'03x')+': '+' '.join(format(v,'02x') for v in b[i:i+16]) for i in range(0,4096,16)]
 dump=out/'synthetic.dump';dump.write_text('\n'.join(lines)+'\n\n');return cmd(['lspci','-F',str(dump),'-n','-vv'])['stdout']
if stage=='inventory':
 cmd(['systemctl','mask','--runtime','systemd-networkd.service','systemd-networkd.socket']);cmd(['systemctl','stop','systemd-networkd.socket','systemd-networkd.service'])
 d={'uname':cmd(['uname','-a']),'pciutils':cmd(['lspci','--version']),'config':pathlib.Path('/boot/config-'+cmd(['uname','-r'])['stdout'].strip()).read_text(),'tree':cmd(['lspci','-tv']),'verbose':cmd(['lspci','-vv']),'devices':capture()}
 devices=d['devices'];advanced={'version2':0,'tagCompleter':0,'tagRequester':0,'tagEnabled':0,'tphCompleter':0,'lmr':0,'tphRequester':0,'ltr':0,'dpc':0};controls={}
 for bdf,x in devices.items():
  if 'pcie' in x:
   controls[bdf]=[word(bdf,'CAP_EXP+10.w'),word(bdf,'CAP_EXP+30.w')] if x['pcie']['version']>=2 else [word(bdf,'CAP_EXP+10.w')]
   if x['pcie']['version']>=2:
    advanced['version2']+=1;c=x['pcie']['devcap2'];advanced['tagCompleter']+=bool(c&0x10000);advanced['tagRequester']+=bool(c&0x20000);advanced['tagEnabled']+=bool(x['pcie']['devctl2']&0x1000);advanced['tphCompleter']+=bool((c>>12)&3)
  for label,ident in [('lmr',0x27),('tphRequester',0x17),('ltr',0x18),('dpc',0x1d)]:advanced[label]+=ident in x['ext']
 assert all(advanced[k]==0 for k in advanced if k!='version2'),advanced
 d['advanced']=advanced;d['pcilmr']=cmd(['pcilmr','--scan']);assert 'Links not found' in d['pcilmr']['stdout']
 for bdf,v in controls.items():assert v==([word(bdf,'CAP_EXP+10.w'),word(bdf,'CAP_EXP+30.w')] if len(v)==2 else [word(bdf,'CAP_EXP+10.w')])
 for bdf in ['00:03.0','00:04.0','00:05.0','00:06.0','00:07.0']:assert devices['0000:'+bdf]['acs']=={'cap':0x5f,'ctl':0x1d}
 x=devices['0000:01:00.0']['msix'];assert (x['entries'],x['tableBir'],x['tableOffset'],x['pbaOffset'])==(65,0,0x2000,0x3000) and len(x['irqs'])==5
 x=devices['0000:03:00.0']['sriov'];assert (x['initial'],x['total'],x['num'],x['offset'],x['stride'],x['sysfsTotal'])==(8,8,0,128,2,'7'),x
 d['decoder']={'payloadCases':0,'ltrCases':0}
 for mps in range(6):
  for mrrs in range(6):
   decoded=decode(0x0810|(mps<<5)|(mrrs<<12));assert 'MaxPayload '+str(128*(2**mps))+' bytes, MaxReadReq '+str(128*(2**mrrs))+' bytes' in decoded
   assert 'RlxdOrd+' in decoded and 'NoSnoop+' in decoded;d['decoder']['payloadCases']+=1
 for scale in range(6):
  decoded=decode(0,scale=scale);unit=1<<(scale*5);assert 'Max snoop latency: '+str(17*unit)+'ns' in decoded and 'Max no snoop latency: '+str(19*unit)+'ns' in decoded;d['decoder']['ltrCases']+=1
 decoded=decode(0,cap2=0x33000,ctl2=0x1000);assert '10BitTagComp+ 10BitTagReq+' in decoded and 'TPHComp+ ExtTPHComp+' in decoded;assert decoded.count('10BitTagReq+')==2;d['decoder']['advancedPositive']=decoded
 d['irqAffinity']={q.name:(pathlib.Path('/proc/irq')/q.name/'effective_affinity_list').read_text().strip() for q in (root/'0000:01:00.0'/'msi_irqs').iterdir()}
 d['interrupts']=pathlib.Path('/proc/interrupts').read_text();d['dmesg']=cmd(['dmesg'])['stdout']
 cmd(['gcc','-std=c11','-Wall','-Wextra','-Werror',str(out/'vfio-check.c'),'-o','/root/pcie-vfio-check'])
elif stage=='vfio':
 edu=root/'0000:06:00.0';assert not (edu/'driver').exists();saved=(edu/'driver_override').read_text().strip();saved='' if saved=='(null)' else saved
 cmd(['modprobe','vfio-pci']);cmd(['modprobe','vfio_iommu_type1']);assert pathlib.Path('/sys/module/vfio_iommu_type1/parameters/allow_unsafe_interrupts').read_text().strip()=='N'
 try:
  (edu/'driver_override').write_text('vfio-pci');pathlib.Path('/sys/bus/pci/drivers_probe').write_text(edu.name);assert (edu/'driver').resolve().name=='vfio-pci'
  group=(edu/'iommu_group').resolve();assert group==(root/'0000:05:00.0'/'iommu_group').resolve();cmd(['dmesg','-C']);d={'group':group.name,'check':cmd(['/root/pcie-vfio-check','/dev/vfio/'+group.name]),'dmesg':cmd(['dmesg'])['stdout']};assert 'No interrupt remapping support' in d['dmesg']
 finally:
  if (edu/'driver').exists():(edu/'driver'/'unbind').write_text(edu.name)
  (edu/'driver_override').write_text(saved+'\n')
 assert not (edu/'driver').exists();assert (edu/'driver_override').read_text().strip() in ('','(null)');d['restored']=True
else:raise AssertionError(stage)
(out/(stage+'.json')).write_text(json.dumps(d,indent=2));print('PCIE_STAGE_'+stage+'_PASS',flush=True)
`);
const args=['-machine','virt,iommu=smmuv3','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','4096','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd',
 '-device','virtio-net-pci,id=rootnet','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os',
 '-device','pcie-root-port,id=rp1,chassis=1,slot=1,x-speed=16,x-width=16','-drive','if=none,id=nv,format=raw,file='+join(lab,'nvme.raw'),'-device','nvme,id=nvme0,bus=rp1,serial=pcie01,drive=nv',
 '-device','pcie-root-port,id=rp2,chassis=2,slot=2,x-speed=8,x-width=1','-device','e1000e,id=e1,bus=rp2',
 '-device','pcie-root-port,id=rp3,chassis=3,slot=3,x-speed=32,x-width=4','-device','igb,id=igb0,bus=rp3',
 '-device','pcie-root-port,id=rp4,chassis=4,slot=4','-device','x3130-upstream,id=up1,bus=rp4','-device','xio3130-downstream,id=dp1,bus=up1,chassis=5,slot=5','-device','xio3130-downstream,id=dp2,bus=up1,chassis=6,slot=6','-device','edu,id=edu0,bus=dp1','-device','virtio-net-pci,id=vn1,bus=dp2,ats=on,aer=on,disable-legacy=on',
 '-device','pcie-root-port,id=rp5,chassis=7,slot=7,x-speed=64,x-width=16','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout','-qmp','unix:'+join(lab,'qmp.sock')+',server=on,wait=off'];
put('args.json',JSON.stringify(args,null,2));put('qmp.log','');put('results.log','');
const child=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});
let output='',logged=false,sent=false,started=false,socket,expired=false,failure,stageWaiter;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},600000);
const exited=new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});process.on('SIGINT',()=>child.kill('SIGTERM'));
const pending=new Map();let id=0;
const qmp=(execute,a)=>new Promise((ok,fail)=>{const n=++id;pending.set(n,{ok,fail});socket.write(JSON.stringify({execute,...(a?{arguments:a}:{}),id:n})+'\n');});
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
function guest(stage){return new Promise((ok,fail)=>{stageWaiter={stage,ok,fail};child.stdin.write('python3 /mnt/pcie-review/guest.py '+stage+'; echo PCIE_RC=$?\n');});}
const events=[];
async function deleted(device){const deadline=Date.now()+30000;while(!events.some(e=>e.event==='DEVICE_DELETED'&&e.data?.device===device)){assert(Date.now()<deadline,'DEVICE_DELETED timeout '+device);await new Promise(r=>setTimeout(r,100));}}
async function proceed(){
 socket=connect(join(lab,'qmp.sock'));let buffer='';await new Promise((ok,fail)=>{socket.on('error',fail);socket.on('data',b=>{buffer+=b.toString();let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);const m=JSON.parse(line);if(m.event)events.push(m);writeFileSync(join(lab,'qmp.log'),line+'\n',{flag:'a'});if(m.QMP)ok();const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.fail(new Error(JSON.stringify(m.error))):p.ok(m.return);}}});});
 await qmp('qmp_capabilities');pass('all-device raw config/capability scan, advanced-feature absence, pcilmr scan, ACS/MSI-X/SR-IOV live reference');
 await guest('vfio');pass('actual viable VFIO group, isolated-MSI EPERM, driver override restoration without unsafe setting');
 child.stdin.write('poweroff\n');
}
const collect=b=>{output+=b.toString();put('serial.log',output);
 if(!logged&&/login:/.test(output)){logged=true;child.stdin.write('root\n');}
 if(logged&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/pcie-review; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/pcie-review; python3 /mnt/pcie-review/guest.py inventory; echo PCIE_RC=$?\n');}
 if(/PCIE_RC=[1-9][0-9]*/.test(output)){failure=new Error(output.slice(-4000));stageWaiter?.fail(failure);child.kill('SIGTERM');return;}
 if(stageWaiter&&output.includes('PCIE_STAGE_'+stageWaiter.stage+'_PASS')){const w=stageWaiter;stageWaiter=undefined;w.ok();}
 if(!started&&output.includes('PCIE_STAGE_inventory_PASS')){started=true;proceed().catch(e=>{failure=e;child.kill('SIGTERM');});}
};child.stdout.on('data',collect);child.stderr.on('data',collect);
let status;try{status=await exited;}finally{clearTimeout(timer);socket?.destroy();}
if(failure)throw failure;assert.equal(expired,false,'timeout '+output.slice(-2500));assert.equal(status,0,output.slice(-2500));assert.match(output,/PCIE_STAGE_vfio_PASS/);assert.match(output,/reboot: Power down/);
pass('guest normal poweroff after VFIO group/container and driver cleanup');
