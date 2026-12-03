#!/usr/bin/env node
// Recheck the published Ch11/14/15 topology in a disposable Linux guest.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {connect} from 'node:net';
import {mkdirSync, readFileSync, writeFileSync, existsSync, openSync, ftruncateSync, closeSync} from 'node:fs';
import {join, resolve} from 'node:path';
const lab=resolve(process.env.PCIE_REVIEW_WORK??'/private/tmp/pcie-review-20261201/ch11-14-15');
mkdirSync(lab,{recursive:true});
const put=(name,data)=>writeFileSync(join(lab,name),data);
const disk=join(lab,'guest.qcow2');
if(!existsSync(disk)){
 const r=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',process.env.PCIE_REVIEW_GUEST??'/private/tmp/recipes-linux-guest-20261129/review.qcow2',disk],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
}
const fd=openSync(join(lab,'nvme.raw'),'w');ftruncateSync(fd,64*1024*1024);closeSync(fd);
put('dma_review.c',String.raw`#include <linux/module.h>
#include <linux/pci.h>
#include <linux/dma-mapping.h>
#include <linux/scatterlist.h>
#include <linux/iopoll.h>
static unsigned mode;
module_param(mode,uint,0444);
static int transfer(void __iomem *bar,dma_addr_t src,dma_addr_t dst,u64 flags)
{
 u64 state;writeq(src,bar+0x80);writeq(dst,bar+0x88);writeq(4096,bar+0x90);writeq(1|flags,bar+0x98);
 return readq_poll_timeout(bar+0x98,state,!(state&1),1000,2000000);
}
static int probe(struct pci_dev *p,const struct pci_device_id *id)
{
 void __iomem *bar;void *a=NULL,*b=NULL;dma_addr_t ad=0,bd=0;int rc,i,na=0,nb=0;unsigned size=mode==2?8192:4096;bool single_a=false,single_b=false,sg_a=false,sg_b=false;
 struct scatterlist as[2],bs[2],*sg;dma_addr_t aa[2],bb[2];unsigned count;
 rc=pcim_enable_device(p);if(rc)return rc;
 rc=dma_set_mask_and_coherent(&p->dev,DMA_BIT_MASK(28));
 if(rc){dev_info(&p->dev,"PCIE_DMA_MASK_FAIL rc=%d\n",rc);return rc;}
 bar=pcim_iomap_region(p,0,"dma_review");if(IS_ERR(bar))return PTR_ERR(bar);
 if(mode==0||mode==3){a=dma_alloc_coherent(&p->dev,size,&ad,GFP_KERNEL);b=dma_alloc_coherent(&p->dev,size,&bd,GFP_KERNEL);}
 else {a=kmalloc(size,GFP_KERNEL);b=kmalloc(size,GFP_KERNEL);}
 if(!a||!b){rc=-ENOMEM;goto free;}
 for(i=0;i<size;i++){((u8*)a)[i]=i%251;}memset(b,0,size);
 if(mode==1){ad=dma_map_single(&p->dev,a,size,DMA_TO_DEVICE);if(dma_mapping_error(&p->dev,ad)){rc=-EIO;goto free;}single_a=true;
  bd=dma_map_single(&p->dev,b,size,DMA_FROM_DEVICE);if(dma_mapping_error(&p->dev,bd)){rc=-EIO;goto unmap;}single_b=true;}
 if(mode==2){
  sg_init_table(as,2);sg_init_table(bs,2);for(i=0;i<2;i++){sg_set_buf(as+i,(u8*)a+4096*i,4096);sg_set_buf(bs+i,(u8*)b+4096*i,4096);}
  na=dma_map_sg(&p->dev,as,2,DMA_TO_DEVICE);if(!na){rc=-EIO;goto free;}sg_a=true;
  nb=dma_map_sg(&p->dev,bs,2,DMA_FROM_DEVICE);if(!nb){rc=-EIO;goto unmap;}sg_b=true;
  count=0;for_each_sg(as,sg,na,i){unsigned off;for(off=0;off<sg_dma_len(sg);off+=4096){if(count>=2){rc=-EINVAL;goto unmap;}aa[count++]=sg_dma_address(sg)+off;}}
  if(count!=2){rc=-EINVAL;goto unmap;}count=0;
  for_each_sg(bs,sg,nb,i){unsigned off;for(off=0;off<sg_dma_len(sg);off+=4096){if(count>=2){rc=-EINVAL;goto unmap;}bb[count++]=sg_dma_address(sg)+off;}}
  if(count!=2){rc=-EINVAL;goto unmap;}ad=aa[0];bd=bb[0];
 }else {aa[0]=ad;bb[0]=bd;}
 pci_set_master(p);
 for(i=0;i<size/4096;i++){rc=transfer(bar,aa[i],0x40000,0);if(rc)goto retain;rc=transfer(bar,0x40000,bb[i],2);if(rc)goto retain;}
 if(mode==3){
  // Owned EDU group only: read an intentionally unmapped IOVA into its private
  // device buffer. A completed RUN bit is not evidence of a successful read.
  rc=transfer(bar,0x0abc0000,0x40000,0);if(rc)goto retain;
  dev_info(&p->dev,"PCIE_DMA_UNMAPPED_RUN_DONE address=0abc0000\n");
  rc=transfer(bar,ad,0x40000,0);if(rc)goto retain;rc=transfer(bar,0x40000,bd,2);if(rc)goto retain;
 }
 pci_clear_master(p);
unmap:
 if(sg_b)dma_unmap_sg(&p->dev,bs,2,DMA_FROM_DEVICE);
 if(sg_a)dma_unmap_sg(&p->dev,as,2,DMA_TO_DEVICE);
 if(single_b)dma_unmap_single(&p->dev,bd,size,DMA_FROM_DEVICE);
 if(single_a)dma_unmap_single(&p->dev,ad,size,DMA_TO_DEVICE);
 if(!rc){if(memcmp(a,b,size))rc=-EIO;else dev_info(&p->dev,"PCIE_DMA_PASS mode=%u bytes=%u a=%pad b=%pad input_nents=2 src_mapped=%d dst_mapped=%d\n",mode,size,&ad,&bd,na,nb);}
free:
 if(mode==0||mode==3){if(b)dma_free_coherent(&p->dev,size,b,bd);if(a)dma_free_coherent(&p->dev,size,a,ad);}
 else{kfree(b);kfree(a);}return rc;
retain:
 // Infrastructure failure: stop further bus-master access; retain buffers rather
 // than releasing memory while a model timer might still reference it.
 pci_clear_master(p);dev_err(&p->dev,"PCIE_DMA_TIMEOUT buffers retained until disposable VM ends\n");return rc;
}
static void remove_dev(struct pci_dev *p){pci_clear_master(p);}
static const struct pci_device_id ids[]={{PCI_DEVICE(0x1234,0x11e8)},{}};
MODULE_DEVICE_TABLE(pci,ids);static struct pci_driver dma_review_driver={.name="dma_review",.id_table=ids,.probe=probe,.remove=remove_dev};
module_pci_driver(dma_review_driver);MODULE_LICENSE("GPL");MODULE_DESCRIPTION("Owned EDU coherent, streaming, SG and unmapped-read fixture");
`);
const injSource=readFileSync('/Users/hawk/Workspaces/code-review-sources/linux-v6.12/drivers/pci/pcie/aer_inject.c','utf8');
const injStruct=injSource.match(/struct aer_error_inj \{[\s\S]*?\n\};/)[0];
put('swinj.c',`#include <stdint.h>\n#include <stddef.h>\n#include <stdio.h>\n#include <stdlib.h>\n#include <fcntl.h>\n#include <unistd.h>\ntypedef uint8_t u8;typedef uint32_t u32;\n${injStruct}\n_Static_assert(sizeof(struct aer_error_inj)==32,"pinned native layout");\n_Static_assert(offsetof(struct aer_error_inj,domain)==28,"pinned domain offset");\nint main(int n,char **v){if(n!=4)return 2;struct aer_error_inj e={0};e.bus=strtoul(v[1],0,0);e.uncor_status=strtoul(v[2],0,0);e.cor_status=strtoul(v[3],0,0);if(e.bus!=2&&e.bus!=3)return 2;int fd=open("/dev/aer_inject",O_WRONLY);if(fd<0){perror("open");return 1;}ssize_t size=write(fd,&e,sizeof e);if(size!=(ssize_t)sizeof e){perror("write");close(fd);return 1;}return close(fd)!=0;}\n`);
put('mmio.c',String.raw`#include <stdint.h>
#include <stdio.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/mman.h>
int main(void){int fd=open("/sys/bus/pci/devices/0000:06:00.0/resource0",O_RDWR|O_SYNC);if(fd<0){perror("open");return 1;}volatile uint32_t *p=mmap(0,4096,PROT_READ|PROT_WRITE,MAP_SHARED,fd,0);if(p==MAP_FAILED){perror("mmap");close(fd);return 1;}uint32_t id=p[0],old=p[1];p[1]=0x12345678;uint32_t live=p[1];p[1]=~old;uint32_t restored=p[1];printf("id=%08x live=%08x restored=%08x\n",id,live,restored);munmap((void*)p,4096);close(fd);return !(id==0x010000ed&&live==0xedcba987&&restored==old);}
`);
put('guest.py',String.raw`import errno,glob,json,os,pathlib,re,shutil,subprocess,sys,time
out=pathlib.Path('/mnt/pcie-review');stage=sys.argv[1];root=pathlib.Path('/sys/bus/pci/devices');edu=root/'0000:06:00.0'
def cmd(args,check=True,timeout=90):
 r=subprocess.run(args,text=True,capture_output=True,timeout=timeout)
 if check:assert r.returncode==0,(args,r.stdout,r.stderr)
 return dict(status=r.returncode,stdout=r.stdout,stderr=r.stderr)
def word(bdf,reg,value=None):return cmd(['setpci','-s',bdf,reg+(('='+value) if value else '')])['stdout'].strip()
def driver(p):return (p/'driver').resolve().name if (p/'driver').exists() else None
def log():return cmd(['dmesg'])['stdout']
def wait(test,timeout=30):
 end=time.monotonic()+timeout
 while time.monotonic()<end:
  if test():return
  time.sleep(.2)
 raise AssertionError('condition timeout '+stage)
def port():return {'linkcap':word('00:07.0','CAP_EXP+c.l'),'linkstatus':word('00:07.0','CAP_EXP+12.w'),'slotstatus':word('00:07.0','CAP_EXP+1a.w'),'verbose':cmd(['lspci','-vv','-s','00:07.0'])['stdout']}
d={}
if stage=='inventory':
 cmd(['systemctl','mask','--runtime','systemd-networkd.service','systemd-networkd.socket']);cmd(['systemctl','stop','systemd-networkd.socket','systemd-networkd.service'])
 d={'uname':cmd(['uname','-a']),'config':pathlib.Path('/boot/config-'+os.uname().release).read_text(),'port':port(),'groups':{},'dmesg':log()}
 for p in root.iterdir():
  if (p/'iommu_group').exists():
   g=(p/'iommu_group').resolve();d['groups'][p.name]={'group':g.name,'type':(g/'type').read_text().strip()}
 d['ari']={b:{'devcap2':word(b,'CAP_EXP+24.l'),'devctl2':word(b,'CAP_EXP+28.w')} for b in ['00:03.0','00:05.0']}
 assert not int(d['ari']['00:03.0']['devctl2'],16)&32 and int(d['ari']['00:05.0']['devctl2'],16)&32
 build=pathlib.Path('/root/pcie-dma-review');build.mkdir(exist_ok=True)
 for name in ['dma_review.c','swinj.c','mmio.c']:shutil.copyfile(out/name,build/name)
 (build/'Makefile').write_text('obj-m += dma_review.o\n');r=cmd(['make','-C','/lib/modules/'+os.uname().release+'/build','M='+str(build),'W=1','modules'],timeout=180);(out/'kbuild.log').write_text(r['stdout']+r['stderr'])
 for name in ['swinj','mmio']:cmd(['gcc','-std=c11','-Wall','-Wextra','-Werror',str(build/(name+'.c')),'-o',str(build/name)])
elif stage=='dma':
 module='/root/pcie-dma-review/dma_review.ko';d['runs']={}
 assert driver(edu) is None
 for mode in range(4):
  cmd(['dmesg','-C']);cmd(['insmod',module,'mode='+str(mode)]);assert driver(edu)=='dma_review',log();text=log();assert 'PCIE_DMA_PASS mode='+str(mode)+' ' in text
  d['runs'][str(mode)]={'dmesg':text,'dma_mask_bits':(edu/'dma_mask_bits').read_text().strip(),'interrupts':pathlib.Path('/proc/interrupts').read_text()};cmd(['rmmod','dma_review'])
 group=(edu/'iommu_group').resolve();original=(group/'type').read_text().strip();d['identity']={'group':group.name,'original':original}
 others=[]
 try:
  try:(group/'type').write_text('identity');d['identity']['first_errno']=0
  except OSError as e:d['identity']['first_errno']=e.errno
  if d['identity']['first_errno']:
   for member in (group/'devices').iterdir():
    p=member.resolve()
    if driver(p):
     others.append((p.name,driver(p)));(p/'driver'/'unbind').write_text(p.name)
   (group/'type').write_text('identity')
  cmd(['dmesg','-C']);cmd(['insmod',module]);d['identity']['probe_log']=log();d['identity']['driver']=driver(edu);assert driver(edu) is None and 'PCIE_DMA_MASK_FAIL rc=-5' in d['identity']['probe_log'];cmd(['rmmod','dma_review'])
 finally:
  if driver(edu):cmd(['rmmod','dma_review'])
  (group/'type').write_text(original)
  for bdf,drv in others:(pathlib.Path('/sys/bus/pci/drivers')/drv/'bind').write_text(bdf)
 d['identity']['restored']=(group/'type').read_text().strip();assert d['identity']['restored']==original
 cmd(['insmod',module]);assert driver(edu)=='dma_review';cmd(['rmmod','dma_review'])
elif stage=='tools':
 assert driver(edu) is None
 for option,count in [('-x',4),('-xxx',16),('-xxxx',256)]:
  text=cmd(['lspci','-s','01:00.0',option])['stdout'];d[option]=len(re.findall(r'^[0-9a-f]{2,3}: ',text,re.M));(out/('nvme'+option+'.dump')).write_text(text);assert d[option]==count,(option,d[option],text)
 live=word('01:00.0','CAP_EXP+8.w');dump=(out/'nvme-xxxx.dump').read_text();rows=dump.splitlines()
 for i,line in enumerate(rows):
  if line.startswith('80:'):
   v=line.split();v[9:11]=['10','28'];rows[i]=' '.join(v)
 edited=out/'nvme-edited.dump';edited.write_text('\n'.join(rows)+'\n');d['decoded']=cmd(['lspci','-F',str(edited),'-vv'])['stdout'];assert 'RlxdOrd+' in d['decoded'] and 'NoSnoop+' in d['decoded'] and 'MaxReadReq 512 bytes' in d['decoded'];assert word('01:00.0','CAP_EXP+8.w')==live
 d['unprivileged']=cmd(['setpriv','--reuid=65534','--regid=65534','--clear-groups','lspci','-s','01:00.0','-vv'],False);assert '<access denied>' in d['unprivileged']['stdout']
 before=word('06:00.0','COMMAND.w');d['demo']=cmd(['setpci','-vD','-s','06:00.0','COMMAND=0100:0100']);assert word('06:00.0','COMMAND.w')==before
 try:
  word('06:00.0','COMMAND.w','0100:0100');assert int(word('06:00.0','COMMAND.w'),16)&256
 finally:word('06:00.0','COMMAND.w',before)
 try:
  word('06:00.0','COMMAND.w','0002:0002');d['resourceMmap']=cmd(['/root/pcie-dma-review/mmio'])
 finally:word('06:00.0','COMMAND.w',before)
elif stage.startswith('software-'):
 kind=stage[9:];cmd(['modprobe','aer_inject']);cmd(['dmesg','-C'])
 bus,uncor,cor={'correctable':(2,0,0x40),'nonfatal':(3,0x100000,0),'fatal':(3,0x40000,0)}[kind]
 d['inject']=cmd(['/root/pcie-dma-review/swinj',str(bus),hex(uncor),hex(cor)])
 expected='BadTLP' if kind=='correctable' else 'device recovery successful';wait(lambda:expected in log())
 d['dmesg']=log();d['deviceControl']=word('03:00.0','CAP_EXP+8.w');d['stats']={str(p.relative_to(root)):p.read_text() for p in root.glob('*/aer_*') if p.is_file()}
 if kind=='fatal':assert 'Root Port link has been reset' in d['dmesg'] and driver(root/'0000:03:00.0')=='igb'
 if kind=='nonfatal':assert 'Root Port link has been reset' not in d['dmesg']
 if kind=='correctable':assert 'type=Data Link Layer' in d['dmesg']
 cmd(['rmmod','aer_inject'])
elif stage=='hot-add':
 wait(lambda:(root/'0000:08:00.0').exists() and driver(root/'0000:08:00.0')=='virtio-pci');d['port']=port();assert int(d['port']['linkstatus'],16)&8192 and int(d['port']['slotstatus'],16)&64;d['dmesg']=log()
elif stage=='hot-remove':
 wait(lambda:not (root/'0000:08:00.0').exists());wait(lambda:not int(word('00:07.0','CAP_EXP+12.w'),16)&8192 and not int(word('00:07.0','CAP_EXP+1a.w'),16)&64);d['port']=port();assert not int(d['port']['linkstatus'],16)&8192 and not int(d['port']['slotstatus'],16)&64;d['dmesg']=log()
elif stage=='vf-enable':
 p=root/'0000:03:00.0';(p/'sriov_numvfs').write_text('2');cmd(['udevadm','settle']);assert len(list(p.glob('virtfn*')))==2;d['devices']=sorted(x.name for x in root.glob('0000:03:*'));d['port']=port()
elif stage=='pf-remove':
 wait(lambda:not list(root.glob('0000:03:*')));d['dmesg']=log();assert 'IOV Disabled' in d['dmesg']
elif stage=='pf-add':
 wait(lambda:(root/'0000:03:00.0').exists() and driver(root/'0000:03:00.0')=='igb');p=root/'0000:03:00.0';assert (p/'sriov_numvfs').read_text().strip()=='0';d['resource']=(p/'resource').read_text();r=[[int(x,16) for x in line.split()] for line in d['resource'].splitlines()];assert r[7][1]-r[7][0]+1==0x20000;d['dmesg']=log()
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
args.push('-trace','file='+join(lab,'smmu.log'));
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
 await qmp('qmp_capabilities');pass('running-kernel module/helper build, initial groups/config and actual ARI forwarding contrast');
 for(const n of ['smmuv3_translate_success','smmuv3_propagate_event','smmu_iotlb_lookup_miss'])await qmp('human-monitor-command',{'command-line':'trace-event '+n+' on'});
 await guest('dma');for(const n of ['smmuv3_translate_success','smmuv3_propagate_event','smmu_iotlb_lookup_miss'])await qmp('human-monitor-command',{'command-line':'trace-event '+n+' off'});pass('coherent/streaming/SG full data, controlled unmapped IOVA, identity mask failure and original-domain restoration');
 await guest('tools');pass('live/dump/unprivileged pciutils, setpci demo and masked restoration, actual resource0 MMIO mmap');
 for(const kind of ['correctable','nonfatal','fatal']){await guest('software-'+kind);pass('kernel aer_inject '+kind+' actual logging/recovery and module cleanup');}
 await qmp('device_add',{driver:'virtio-net-pci',id:'vn5',bus:'rp5',packed:true,'disable-legacy':'on'});await guest('hot-add');pass('native hot-add actual driver, presence and DLActive');
 await qmp('device_del',{id:'vn5'});await guest('hot-remove');await deleted('vn5');pass('orderly hot-remove actual device disappearance and cleared presence/DLActive');
 await guest('vf-enable');await qmp('device_del',{id:'igb0'});await guest('pf-remove');await deleted('igb0');pass('PF with two VFs removed; all three PCI functions disappear');
 await qmp('device_add',{driver:'igb',id:'igb0',bus:'rp3'});await guest('pf-add');pass('PF re-add allocates VF BAR windows while sriov_numvfs remains zero');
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
if(failure)throw failure;assert.equal(expired,false,'timeout '+output.slice(-2500));assert.equal(status,0,output.slice(-2500));assert.match(output,/PCIE_STAGE_pf-add_PASS/);assert.match(output,/reboot: Power down/);
const trace=readFileSync(join(lab,'smmu.log'),'utf8');assert.match(trace,/SMMU_EVT_F_TRANSLATION.*sid=0x600/);assert.match(trace,/smmuv3_translate_success/);pass('actual SMMU trace includes owned EDU translation fault and successes; guest normal poweroff');
