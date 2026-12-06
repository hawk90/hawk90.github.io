#!/usr/bin/env node
// Recheck the published Ch01–03 topology in a disposable Linux guest.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {connect} from 'node:net';
import {mkdirSync, readFileSync, writeFileSync, existsSync, openSync, ftruncateSync, closeSync} from 'node:fs';
import {join, resolve} from 'node:path';
const lab=resolve(process.env.PCIE_REVIEW_WORK??'/private/tmp/pcie-review-20261201/ch01-03');
mkdirSync(lab,{recursive:true});
const put=(name,data)=>writeFileSync(join(lab,name),data);
const disk=join(lab,'guest.qcow2');
if(!existsSync(disk)){
 const r=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',process.env.PCIE_REVIEW_GUEST??'/private/tmp/recipes-linux-guest-20261129/review.qcow2',disk],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
}
const fd=openSync(join(lab,'nvme.raw'),'w');ftruncateSync(fd,64*1024*1024);closeSync(fd);
const article=readFileSync('src/content/blog/embedded/hardware/pcie/chapter03-config-space.md','utf8');
const walker=article.match(/```bash\n(p=0x\$\(setpci[\s\S]*?)\n```/);assert.ok(walker,'extract actual capability walker');put('walker.sh',walker[1]);
put('guest.py',String.raw`import json,pathlib,struct,subprocess,sys,time
out=pathlib.Path('/mnt/pcie-review')
def cmd(args,check=True):
 r=subprocess.run(args,text=True,capture_output=True,timeout=30)
 if check:assert r.returncode==0,(args,r.stdout,r.stderr)
 return {'status':r.returncode,'stdout':r.stdout,'stderr':r.stderr}
def capture():
 result={}
 for p in sorted(pathlib.Path('/sys/bus/pci/devices').iterdir()):
  b=(p/'config').read_bytes();(out/(p.name+'.config')).write_bytes(b)
  caps=[];seen=set();ptr=b[0x34] if int.from_bytes(b[6:8],'little')&16 else 0
  while ptr:
   assert ptr>=0x40 and ptr%4==0 and ptr not in seen and ptr+2<=len(b),(p,ptr)
   seen.add(ptr);caps.append({'offset':ptr,'id':b[ptr]});ptr=b[ptr+1]
  ext=[];seen=set();ptr=0x100 if len(b)==4096 else 0
  while ptr:
   assert ptr>=0x100 and ptr%4==0 and ptr not in seen and ptr+4<=len(b),(p,ptr)
   seen.add(ptr);h=int.from_bytes(b[ptr:ptr+4],'little')
   if h in (0,0xffffffff):break
   ext.append({'offset':ptr,'id':h&65535,'version':(h>>16)&15});ptr=(h>>20)&0xffc
  exp=next((c['offset'] for c in caps if c['id']==16),None)
  d={'length':len(b),'statSize':(p/'config').stat().st_size,'caps':caps,'extended':ext,'header':b[14]&127,'vendor':b[:4].hex(),'resource':(p/'resource').read_text()}
  if exp is not None:
   w=lambda off:int.from_bytes(b[exp+off:exp+off+2],'little')
   l=lambda off:int.from_bytes(b[exp+off:exp+off+4],'little')
   d.update(expOffset=exp,type=(w(2)>>4)&15,devcap=l(4),devctl=w(8),linkcap=l(12),linkstatus=w(18))
  if d['header']==1:d.update(primary=b[24],secondary=b[25],subordinate=b[26])
  result[p.name]=d
 return result
stage=sys.argv[1]
if stage=='before':
 d={'uname':cmd(['uname','-a']),'lspciVersion':cmd(['lspci','--version']),'tree':cmd(['lspci','-tv']),'verbose':cmd(['lspci','-nn','-vv']),'devices':capture(),'iomem':pathlib.Path('/proc/iomem').read_text(),'config':pathlib.Path('/boot/config-'+cmd(['uname','-r'])['stdout'].strip()).read_text()}
 devices=d['devices']
 for bdf,kind in [('00:03.0',4),('01:00.0',0),('04:00.0',5),('05:00.0',6),('05:01.0',6)]:assert devices['0000:'+bdf]['type']==kind
 for bdf in ['00:00.0','00:01.0','00:02.0','06:00.0']:assert devices['0000:'+bdf]['length']==256
 for bdf in ['00:03.0','01:00.0','02:00.0','03:00.0','04:00.0','05:00.0','05:01.0','07:00.0']:assert devices['0000:'+bdf]['length']==4096
 assert [(devices['0000:00:06.0'][k]) for k in ['primary','secondary','subordinate']]==[0,4,7]
 assert devices['0000:00:03.0']['linkcap']&1023==0x104
 assert devices['0000:00:03.0']['linkstatus']&1023==0x11
 assert devices['0000:00:07.0']['linkstatus']&1023==0x106
 assert [c['id'] for c in devices['0000:02:00.0']['caps']]==[1,5,16,17]
 assert [c['id'] for c in devices['0000:03:00.0']['extended']]==[1,14,16]
 d['walker']=cmd(['bash',str(out/'walker.sh')]);assert 'off=0xe0 id=0x10 next=0xa0' in d['walker']['stdout']
 d['legacyExtendedRead']=cmd(['setpci','-s','06:00.0','100.l']);assert d['legacyExtendedRead']['stdout'].strip()=='ffffffff'
 d['extendedTagBefore']=cmd(['setpci','-s','01:00.0','CAP_EXP+8.w'])
 cmd(['setpci','-s','01:00.0','CAP_EXP+8.w=0100:0100'])
 d['extendedTagAfter']=cmd(['setpci','-s','01:00.0','CAP_EXP+8.w']);assert d['extendedTagBefore']==d['extendedTagAfter']
 assert devices['0000:01:00.0']['devcap']&32 and not devices['0000:01:00.0']['devctl']&256
 cmd(['setpci','-s','01:00.0','CAP_EXP+8.w='+d['extendedTagBefore']['stdout'].strip()+':0100'])
 mcfg=pathlib.Path('/sys/firmware/acpi/tables/MCFG').read_bytes();(out/'MCFG.bin').write_bytes(mcfg)
 d['mcfg']=[dict(zip(['base','segment','startBus','endBus'],struct.unpack_from('<QHBB',mcfg,i))) for i in range(44,len(mcfg),16)]
 assert d['mcfg'][0]=={'base':0x4010000000,'segment':0,'startBus':0,'endBus':255}
 d['dmesg']=cmd(['dmesg'])['stdout'];assert 'enabling Extended Tags' in d['dmesg']
 (out/'before.json').write_text(json.dumps(d,indent=2));print('PCIE_BEFORE_PASS',flush=True)
else:
 time.sleep(2);d={'dmesg':cmd(['dmesg'])['stdout'],'verbose':cmd(['lspci','-vv','-s','07:00.0'])}
 assert 'TLP Header: 01000004 0f1d0000 00010007 00000000' in d['dmesg'],d['dmesg'][-5000:]
 assert 'UnsupReq' in d['dmesg'] and 'type=Transaction Layer' in d['dmesg']
 # Real VF creation checks the documented shortcut in a functioning guest.
 pf=pathlib.Path('/sys/bus/pci/devices/0000:03:00.0');d['vfTotal']=(pf/'sriov_totalvfs').read_text().strip()
 (pf/'sriov_numvfs').write_text('2');cmd(['udevadm','settle'])
 d['vfs']={}
 for link in sorted(pf.glob('virtfn*')):
  p=link.resolve();b=(p/'config').read_bytes();d['vfs'][p.name]={'length':len(b),'physfn':(p/'physfn').resolve().name}
 assert len(d['vfs'])==2 and all(v['length']==4096 and v['physfn']==pf.name for v in d['vfs'].values()),d['vfs']
 (pf/'sriov_numvfs').write_text('0')
 (out/'after.json').write_text(json.dumps(d,indent=2));print('PCIE_AFTER_PASS',flush=True)
`);
const args=['-machine','virt,iommu=smmuv3','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','4096','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd',
 '-device','virtio-net-pci,id=rootnet','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os',
 '-device','pcie-root-port,id=rp1,chassis=1,slot=1,x-speed=16,x-width=16','-drive','if=none,id=nv,format=raw,file='+join(lab,'nvme.raw'),'-device','nvme,id=nvme0,bus=rp1,serial=pcie01,drive=nv',
 '-device','pcie-root-port,id=rp2,chassis=2,slot=2,x-speed=8,x-width=1','-device','e1000e,id=e1,bus=rp2',
 '-device','pcie-root-port,id=rp3,chassis=3,slot=3,x-speed=32,x-width=4','-device','igb,id=igb0,bus=rp3',
 '-device','pcie-root-port,id=rp4,chassis=4,slot=4','-device','x3130-upstream,id=up1,bus=rp4','-device','xio3130-downstream,id=dp1,bus=up1,chassis=5,slot=5','-device','xio3130-downstream,id=dp2,bus=up1,chassis=6,slot=6','-device','edu,id=edu0,bus=dp1','-device','virtio-net-pci,id=vn1,bus=dp2,ats=on,aer=on,disable-legacy=on',
 '-device','pcie-root-port,id=rp5,chassis=7,slot=7,x-speed=64,x-width=16','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout','-qmp','unix:'+join(lab,'qmp.sock')+',server=on,wait=off'];
put('args.json',JSON.stringify(args,null,2));
const p=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});
let output='',login=false,sent=false,after=false,poweroff=false,expired=false,socket;
const timer=setTimeout(()=>{expired=true;p.kill('SIGTERM');},300000);
const exits=new Promise((ok,fail)=>{p.on('error',fail);p.on('close',ok);});
process.on('SIGINT',()=>p.kill('SIGTERM'));
const pending=new Map();let seq=0;
const request=(execute,a)=>new Promise((ok,fail)=>{const id=++seq;pending.set(id,{ok,fail});socket.write(JSON.stringify({execute,...(a?{arguments:a}:{}),id})+'\n');});
async function inject(){
 socket=connect(join(lab,'qmp.sock'));let buffer='';
 await new Promise((ok,fail)=>{socket.on('error',fail);socket.on('data',b=>{buffer+=b.toString();let pos;while((pos=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,pos);buffer=buffer.slice(pos+1);const m=JSON.parse(line);put('qmp.log',readFileSync(join(lab,'qmp.log'),'utf8')+line+'\n');if(m.QMP)ok();const q=pending.get(m.id);if(q){pending.delete(m.id);m.error?q.fail(new Error(JSON.stringify(m.error))):q.ok(m.return);}}});});
 await request('qmp_capabilities');
 for(const addr of ['0x4010200000','0x4010900000']){const text=await request('human-monitor-command',{'command-line':'xp /4wx '+addr});put('ecam-'+addr+'.log',text);assert.match(text,addr==='0x4010200000'?/0x10d38086/:/0xffffffff 0xffffffff 0xffffffff 0xffffffff/);}
 const result=await request('human-monitor-command',{'command-line':'pcie_aer_inject_error vn1 UNSUP 0x04000001 0x00001d0f 0x07000100 0'});put('injection.log',result);assert.match(result,/OK id: vn1/);
 p.stdin.write('python3 /mnt/pcie-review/guest.py after\n');
}
put('qmp.log','');let error;
const collect=b=>{output+=b.toString();put('serial.log',output);
 if(!login&&/login:/.test(output)){login=true;p.stdin.write('root\n');}
 if(login&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;p.stdin.write('mkdir -p /mnt/pcie-review; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/pcie-review; python3 /mnt/pcie-review/guest.py before\n');}
 if(!after&&/(?:^|[\r\n])PCIE_BEFORE_PASS/.test(output)){after=true;inject().catch(e=>{error=e;p.kill('SIGTERM');});}
 if(!poweroff&&/(?:^|[\r\n])PCIE_AFTER_PASS/.test(output)){poweroff=true;p.stdin.write('poweroff\n');}
};p.stdout.on('data',collect);p.stderr.on('data',collect);
let status;try{status=await exits;}finally{clearTimeout(timer);socket?.destroy();}
if(error)throw error;assert.equal(expired,false,'guest timeout: '+output.slice(-3000));assert.equal(status,0,output.slice(-3000));assert.ok(poweroff);assert.match(output,/reboot: Power down/);
put('results.log','PASS real Linux guest topology/types, link capability/status, config sizes, standard/extended capability chains and actual article walker\nPASS masked Extended Tag write/readback remains disabled despite boot enabling log\nPASS MCFG plus QMP physical ECAM existing/absent slot reads\nPASS controlled QEMU AER injection reaches Linux with known byte order and Transaction Layer classification\nPASS two real igb VFs expose 4096-byte config and correct PF then are removed\nPASS graceful guest poweroff; writes confined to disposable disk overlay and NVMe image\n');
console.log(readFileSync(join(lab,'results.log'),'utf8'));
