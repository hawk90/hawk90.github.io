#!/usr/bin/env node
// Recheck the published Ch08–10 topology in a disposable Linux guest.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {connect} from 'node:net';
import {mkdirSync, readFileSync, writeFileSync, existsSync, openSync, ftruncateSync, closeSync} from 'node:fs';
import {join, resolve} from 'node:path';
const lab=resolve(process.env.PCIE_REVIEW_WORK??'/private/tmp/pcie-review-20261201/ch08-10');
mkdirSync(lab,{recursive:true});
const put=(name,data)=>writeFileSync(join(lab,name),data);
const disk=join(lab,'guest.qcow2');
if(!existsSync(disk)){
 const r=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',process.env.PCIE_REVIEW_GUEST??'/private/tmp/recipes-linux-guest-20261129/review.qcow2',disk],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
}
const fd=openSync(join(lab,'nvme.raw'),'w');ftruncateSync(fd,64*1024*1024);closeSync(fd);
put('edu_demo.c',String.raw`#include <linux/module.h>
#include <linux/pci.h>
#include <linux/interrupt.h>
#include <linux/completion.h>
#include <linux/dma-mapping.h>
static bool fail_probe;
module_param(fail_probe,bool,0444);
static bool intx_only;
module_param(intx_only,bool,0444);
struct edu_state {void __iomem *bar;int irq;struct completion done;atomic_t hits;};
static irqreturn_t edu_isr(int irq,void *data)
{
 struct edu_state *s=data;u32 status=readl(s->bar+0x24);
 if(!status)return IRQ_NONE;
 writel(status,s->bar+0x64);atomic_inc(&s->hits);complete(&s->done);return IRQ_HANDLED;
}
static int edu_probe(struct pci_dev *p,const struct pci_device_id *id)
{
 struct edu_state *s;int rc;
 if(p->vendor!=0x1234||p->device!=0x11e8)return -ENODEV;
 rc=pci_enable_device(p);if(rc)return rc;
 rc=pci_request_regions(p,"edu_demo");if(rc)goto disable;
 s=kzalloc(sizeof(*s),GFP_KERNEL);if(!s){rc=-ENOMEM;goto regions;}
 s->bar=pci_iomap(p,0,0);if(!s->bar){rc=-ENOMEM;goto state;}
 if(fail_probe){rc=-EIO;goto unmap;}
 rc=dma_set_mask_and_coherent(&p->dev,DMA_BIT_MASK(28));if(rc)goto unmap;
 if(readl(s->bar)!=0x010000ed){rc=-ENODEV;goto unmap;}
 writel(0x12345678,s->bar+4);
 if(readl(s->bar+4)!=0xedcba987){rc=-EIO;goto unmap;}
 writel(readl(s->bar+0x24),s->bar+0x64);
 init_completion(&s->done);atomic_set(&s->hits,0);
 rc=pci_alloc_irq_vectors(p,1,1,intx_only?PCI_IRQ_INTX:(PCI_IRQ_MSI|PCI_IRQ_INTX));if(rc<0)goto unmap;
 s->irq=pci_irq_vector(p,0);if(s->irq<0){rc=s->irq;goto vectors;}
 rc=request_irq(s->irq,edu_isr,p->msi_enabled?0:IRQF_SHARED,"edu_demo",s);if(rc)goto vectors;
 pci_set_master(p);writel(1,s->bar+0x60);
 if(!wait_for_completion_timeout(&s->done,HZ)){rc=-ETIMEDOUT;goto irq;}
 if(atomic_read(&s->hits)<1){rc=-EIO;goto irq;}
 pci_set_drvdata(p,s);
 dev_info(&p->dev,"PCIE_EDU_PROBE id=%08x live=%08x msi=%u irq=%d hits=%d match_id=%04x:%04x\n",readl(s->bar),readl(s->bar+4),p->msi_enabled,s->irq,atomic_read(&s->hits),id->vendor,id->device);
 return 0;
irq:
 pci_clear_master(p);writel(readl(s->bar+0x24),s->bar+0x64);readl(s->bar+0x24);free_irq(s->irq,s);
vectors:pci_free_irq_vectors(p);
unmap:pci_iounmap(p,s->bar);
state:kfree(s);
regions:pci_release_regions(p);
disable:pci_disable_device(p);return rc;
}
static void edu_remove(struct pci_dev *p)
{
 struct edu_state *s=pci_get_drvdata(p);
 // This fixture starts no DMA engine. Stop/ack its sole pending source first.
 pci_clear_master(p);pci_intx(p,0);writel(readl(s->bar+0x24),s->bar+0x64);readl(s->bar+0x24);
 free_irq(s->irq,s);pci_free_irq_vectors(p);pci_iounmap(p,s->bar);pci_release_regions(p);pci_disable_device(p);kfree(s);pci_set_drvdata(p,NULL);
 dev_info(&p->dev,"PCIE_EDU_REMOVE source cleared, handler synchronized, resources released\n");
}
static const struct pci_device_id edu_ids[]={{PCI_DEVICE(0x1234,0x11e8)},{}};
MODULE_DEVICE_TABLE(pci,edu_ids);
static struct pci_driver edu_driver={.name="edu_demo",.id_table=edu_ids,.probe=edu_probe,.remove=edu_remove};
// Separate driver with a deliberately non-matching table tests override's final
// dummy-id branch. It still validates the owned EDU model inside probe.
static const struct pci_device_id other_ids[]={{PCI_DEVICE(0xabcd,0x1234)},{}};
static struct pci_driver override_driver={.name="edu_override",.id_table=other_ids,.probe=edu_probe,.remove=edu_remove};
static int __init demo_init(void){int rc=pci_register_driver(&edu_driver);if(rc)return rc;rc=pci_register_driver(&override_driver);if(rc)pci_unregister_driver(&edu_driver);return rc;}
static void __exit demo_exit(void){pci_unregister_driver(&override_driver);pci_unregister_driver(&edu_driver);}
module_init(demo_init);module_exit(demo_exit);MODULE_LICENSE("GPL");MODULE_DESCRIPTION("Owned QEMU EDU lifecycle and override review fixture");
`);
put('guest.py',String.raw`import glob,json,os,pathlib,shutil,subprocess,sys,time
out=pathlib.Path('/mnt/pcie-review');stage=sys.argv[1];root=pathlib.Path('/sys/bus/pci/devices');bdf='0000:06:00.0';dev=root/bdf
def cmd(args,check=True,timeout=90):
 r=subprocess.run(args,text=True,capture_output=True,timeout=timeout)
 if check:assert r.returncode==0,(args,r.stdout,r.stderr)
 return dict(status=r.returncode,stdout=r.stdout,stderr=r.stderr)
def word(bdf,reg,value=None):return cmd(['setpci','-s',bdf,reg+(('='+value) if value else '')])['stdout'].strip()
def driver():return (dev/'driver').resolve().name if (dev/'driver').exists() else None
def dump():return {'driver':driver(),'command':word(bdf,'COMMAND.w'),'resource':(dev/'resource').read_text(),'msi_irqs':sorted(p.name for p in (dev/'msi_irqs').glob('*')),'iomem':pathlib.Path('/proc/iomem').read_text(),'interrupts':pathlib.Path('/proc/interrupts').read_text(),'dmesg':cmd(['dmesg'])['stdout']}
def unbind():
 if driver():(dev/'driver'/'unbind').write_text(bdf)
def probe():pathlib.Path('/sys/bus/pci/drivers_probe').write_text(bdf)
d={}
if stage=='inventory':
 cmd(['systemctl','mask','--runtime','systemd-networkd.service','systemd-networkd.socket']);cmd(['systemctl','stop','systemd-networkd.socket','systemd-networkd.service'])
 d={'uname':cmd(['uname','-a']),'headers':glob.glob('/usr/src/linux-headers-*'),'build':str(pathlib.Path('/lib/modules')/os.uname().release/'build'),'buildExists':(pathlib.Path('/lib/modules')/os.uname().release/'build').exists(),'make':cmd(['make','--version'],False),'gcc':cmd(['gcc','--version'],False),'before':dump(),'link':{}}
 for b in ['00:03.0','00:07.0','04:00.0']:
  d['link'][b]={'cap':word(b,'CAP_EXP+c.l'),'status':word(b,'CAP_EXP+12.w'),'verbose':cmd(['lspci','-vv','-s',b])['stdout']}
 assert int(d['link']['00:03.0']['cap'],16)&0x100000 and int(d['link']['00:03.0']['status'],16)&0x2000
 assert int(d['link']['00:07.0']['cap'],16)&0x100000 and not int(d['link']['00:07.0']['status'],16)&0x2000
 assert not int(d['link']['04:00.0']['cap'],16)&0x100000
 d['linkControlBefore']=word('00:03.0','CAP_EXP+10.w');d['linkControl2Before']=word('00:03.0','CAP_EXP+30.w')
 word('00:03.0','CAP_EXP+10.w','0020:0020');word('00:03.0','CAP_EXP+30.w','0001:000f')
 d['linkControlAfter']=word('00:03.0','CAP_EXP+10.w');d['linkControl2After']=word('00:03.0','CAP_EXP+30.w')
 assert d['linkControlBefore']==d['linkControlAfter'] and d['linkControl2Before']==d['linkControl2After']
 word('00:03.0','CAP_EXP+10.w',d['linkControlBefore']+':0020');word('00:03.0','CAP_EXP+30.w',d['linkControl2Before']+':000f')
elif stage=='driver':
 assert (pathlib.Path('/lib/modules')/os.uname().release/'build').exists(),'running-kernel headers required'
 build=pathlib.Path('/root/pcie-review-driver');build.mkdir(exist_ok=True);shutil.copyfile(out/'edu_demo.c',build/'edu_demo.c');(build/'Makefile').write_text('obj-m += edu_demo.o\n')
 d['build']=cmd(['make','-C','/lib/modules/'+os.uname().release+'/build','M='+str(build),'W=1','modules'],timeout=180);(out/'kbuild.log').write_text(d['build']['stdout']+d['build']['stderr']);shutil.copyfile(build/'edu_demo.ko',out/'edu_demo.ko')
 assert driver() is None
 module=str(build/'edu_demo.ko');d['modinfo']=cmd(['modinfo',module])
 # Controlled probe failure verifies unwind without touching a live device's BAR.
 cmd(['insmod',module,'fail_probe=1']);d['failedProbe']=dump();assert driver() is None and 'edu_demo' not in d['failedProbe']['iomem'] and not d['failedProbe']['msi_irqs'];cmd(['rmmod','edu_demo'])
 cmd(['insmod',module]);d['normal']=dump()
 if driver() is None:
  d['msiAttemptFailed']=True;cmd(['rmmod','edu_demo']);cmd(['insmod',module,'intx_only=1']);d['fallback']=dump()
 assert driver()=='edu_demo',dump();assert 'PCIE_EDU_PROBE id=010000ed live=edcba987' in cmd(['dmesg'])['stdout']
 d['active']=dump();assert 'edu_demo' in d['active']['iomem'] and 'edu_demo' in d['active']['interrupts']
 unbind();d['unbound']=dump();assert driver() is None and not int(d['unbound']['command'],16)&4 and 'edu_demo' not in d['unbound']['iomem'] and not d['unbound']['msi_irqs']
 (dev/'driver_override').write_text('pcie-review-absent');probe();assert driver() is None;d['absentOverride']=dump()
 (dev/'driver_override').write_text('edu_override');probe();assert driver()=='edu_override';d['forcedMismatchingTable']=dump();assert 'match_id=ffffffff:ffffffff' in d['forcedMismatchingTable']['dmesg']
 unbind();(dev/'driver_override').write_text('\n');probe();assert driver()=='edu_demo';d['clearedOverride']=dump()
 (dev/'remove').write_text('1');assert not dev.exists();pathlib.Path('/sys/bus/pci/rescan').write_text('1');assert dev.exists() and driver()=='edu_demo';d['rescanned']=dump()
 unbind();cmd(['rmmod','edu_demo'])
 cmd(['insmod',module,'intx_only=1']);assert driver()=='edu_demo';d['intxOnly']=dump();assert not d['intxOnly']['msi_irqs'] and 'PCIE_EDU_PROBE id=010000ed live=edcba987 msi=0' in d['intxOnly']['dmesg']
 unbind();cmd(['rmmod','edu_demo']);d['final']=dump();assert not d['final']['msi_irqs'] and 'edu_demo' not in d['final']['iomem']
elif stage=='nvme':
 assert pathlib.Path('/sys/class/nvme/nvme0/serial').read_text().strip()=='pcie01';assert pathlib.Path('/sys/block/nvme0n1/size').read_text().strip()=='131072'
 # Execute the article's real I/O block after resolving only its serial label.
 script=(out/'article-io.sh').read_text().replace('= pcie-lab','= pcie01');(out/'resolved-io.sh').write_text(script)
 trace=pathlib.Path('/sys/kernel/tracing');cmd(['mount','-t','tracefs','tracefs',str(trace)],False)
 assert (trace/'events/nvme/nvme_setup_cmd/enable').exists();assert (trace/'events/nvme/nvme_complete_rq/enable').exists()
 assert 'nvme_unmap_data' in (trace/'available_filter_functions').read_text()
 (trace/'set_ftrace_filter').write_text('nvme_unmap_data');(trace/'current_tracer').write_text('function')
 for name in ['nvme_setup_cmd','nvme_complete_rq']:(trace/'events/nvme'/name/'enable').write_text('1')
 try:
  (trace/'trace').write_text('');(trace/'tracing_on').write_text('1');d['io']=cmd(['bash',str(out/'resolved-io.sh')]);(trace/'tracing_on').write_text('0');text=(trace/'trace').read_text();(out/'nvme-trace.log').write_text(text)
  assert 'nvme_setup_cmd:' in text and 'nvme_complete_rq:' in text and 'nvme_unmap_data' in text
  (trace/'trace').write_text('');(trace/'tracing_on').write_text('1');d['outOfRange']=cmd(['dd','if=/tmp/pcie-payload','of=/dev/nvme0n1','bs=4096','seek=16384','count=1','oflag=direct','status=none'],False);(trace/'tracing_on').write_text('0');negative=(trace/'trace').read_text();(out/'nvme-negative-trace.log').write_text(negative)
  assert d['outOfRange']['status']!=0 and 'No space left' in d['outOfRange']['stderr'];d['backgroundSetupEvents']=[line for line in negative.splitlines() if 'nvme_setup_cmd:' in line];assert 'nvme_cmd_write slba=131072,' not in negative
  cmd(['dd','if=/dev/nvme0n1','of=/tmp/pcie-readback','bs=4096','count=4','iflag=direct','status=none']);cmd(['cmp','/tmp/pcie-payload','/tmp/pcie-readback'])
 finally:
  (trace/'tracing_on').write_text('0')
  for name in ['nvme_setup_cmd','nvme_complete_rq']:(trace/'events/nvme'/name/'enable').write_text('0')
  (trace/'current_tracer').write_text('nop');(trace/'set_ftrace_filter').write_text('')
 d['traceRestored']=(trace/'current_tracer').read_text().strip();assert d['traceRestored']=='nop'
else:raise AssertionError(stage)
(out/(stage+'.json')).write_text(json.dumps(d,indent=2));print('PCIE_STAGE_'+stage+'_PASS',flush=True)
`);
const article=readFileSync('src/content/blog/embedded/hardware/pcie/chapter10-linux-basics.md','utf8');
const io=article.match(/```bash\n(\(\n  set -eu[\s\S]*?)\n```/);assert.ok(io);put('article-io.sh',io[1]);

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
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},420000);
const exited=new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});process.on('SIGINT',()=>child.kill('SIGTERM'));
const pending=new Map();let id=0;
const qmp=(execute,a)=>new Promise((ok,fail)=>{const n=++id;pending.set(n,{ok,fail});socket.write(JSON.stringify({execute,...(a?{arguments:a}:{}),id:n})+'\n');});
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
function guest(stage){return new Promise((ok,fail)=>{stageWaiter={stage,ok,fail};child.stdin.write('python3 /mnt/pcie-review/guest.py '+stage+'; echo PCIE_RC=$?\n');});}
async function proceed(){
 socket=connect(join(lab,'qmp.sock'));let buffer='';
 await new Promise((ok,fail)=>{socket.on('error',fail);socket.on('data',b=>{buffer+=b.toString();let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);const m=JSON.parse(line);writeFileSync(join(lab,'qmp.log'),line+'\n',{flag:'a'});if(m.QMP)ok();const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.fail(new Error(JSON.stringify(m.error))):p.ok(m.return);}}});});
 await qmp('qmp_capabilities');pass('live LLActRep/DLActive conditions and RL/TLS masked-write readback');
 const inv=JSON.parse(readFileSync(join(lab,'inventory.json'),'utf8'));assert.ok(inv.buildExists,'running-kernel headers missing: '+JSON.stringify(inv.headers));
 await guest('driver');pass('real kernel-module build, controlled probe unwind, MMIO/IRQ, bind/override/dummy-id/remove/rescan and cleanup');
 await guest('nvme');pass('actual article direct I/O and comparison; setup/unmap/completion tracing; out-of-range rejection before controller command; trace cleanup');
 child.stdin.write('poweroff\n');
}
const collect=b=>{output+=b.toString();put('serial.log',output);
 if(!logged&&/login:/.test(output)){logged=true;child.stdin.write('root\n');}
 if(logged&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/pcie-review; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/pcie-review; python3 /mnt/pcie-review/guest.py inventory; echo PCIE_RC=$?\n');}
 if(/PCIE_RC=[1-9][0-9]*/.test(output)){failure=new Error(output.slice(-3500));stageWaiter?.fail(failure);child.kill('SIGTERM');return;}
 if(stageWaiter&&output.includes('PCIE_STAGE_'+stageWaiter.stage+'_PASS')){const w=stageWaiter;stageWaiter=undefined;w.ok();}
 if(!started&&output.includes('PCIE_STAGE_inventory_PASS')){started=true;proceed().catch(e=>{failure=e;child.kill('SIGTERM');});}
};child.stdout.on('data',collect);child.stderr.on('data',collect);
let status;try{status=await exited;}finally{clearTimeout(timer);socket?.destroy();}
if(failure)throw failure;assert.equal(expired,false,'timeout '+output.slice(-2000));assert.equal(status,0,output.slice(-2000));assert.match(output,/PCIE_STAGE_nvme_PASS/);assert.match(output,/reboot: Power down/);pass('guest normal poweroff; original backing image used through a disposable overlay');
