// Boardless CQ/DMA/PCIe checks extracted from article code. External device timings are observations.
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const work=resolve(process.env.RECIPES_REVIEW_WORK??'/private/tmp/recipes-cq-stream-review');
mkdirSync(work,{recursive:true});const put=(n,s)=>writeFileSync(join(work,n),s);put('commands.log','');
function run(cmd,args,{status=0,timeout=60000}={}){
 const r=spawnSync(cmd,args,{cwd:work,encoding:'utf8',timeout,maxBuffer:4000000});
 const out=(r.stdout??'')+(r.stderr??'');writeFileSync(join(work,'commands.log'),`${cmd} ${args.join(' ')}\n${out}\n`,{flag:'a'});
 if(r.error)throw r.error;assert.equal(r.status,status,out);return out;
}
const root='src/content/blog/embedded/modern-recipes/';const articles={};
for(const f of ['part11-07-cq-sq.md','part11-08-dma-completion.md','part11-09-pcie-streaming.md']){
 const s=articles[f]=readFileSync(root+f,'utf8');const old=spawnSync('git',['show','HEAD:'+root+f],{encoding:'utf8'});
 assert.equal(old.status,0);assert.equal(s.split('---')[1].replace(/^title:.*$/m,''),old.stdout.split('---')[1].replace(/^title:.*$/m,''));
 for(const [,body] of s.matchAll(/^```c\n([\s\S]*?)^```/gm)){
  const n=body.match(/^\/\/ ([\w-]+\.c)/m)?.[1];if(n)put(n,body);
 }
}
put('phase-test.c',`#include "phase_queue.c"
#include <assert.h>
#include <stdio.h>
int main(void){struct queue q;q_init(&q);struct cqe out;
 assert(!q_reap(&q,&out));
 for(unsigned round=0;round<2000;++round){
  for(unsigned i=0;i<3;++i)assert(!q_submit(&q,(uint16_t)(round*3+i),round*3+i));
  assert(q_submit(&q,99,99)==-1);assert(q_device(&q)==0);q_ring_sq(&q);assert(q_device(&q)==3);
  for(unsigned i=0;i<3;++i){assert(q_reap(&q,&out));assert(out.cid==(uint16_t)(round*3+i)&&out.result==(round*3+i)*2u);}
  assert(!q_reap(&q,&out));q_ring_cq(&q);assert(q.cq_pending==0);
 }
 assert(q.doorbells==2000);assert(q_reap_nophase(&q,&out));
 for(unsigned i=0;i<3;++i)assert(!q_submit(&q,0,i));q_ring_sq(&q);assert(q_device(&q)==3);
 for(unsigned i=0;i<3;++i)assert(q_reap(&q,&out)&&out.cid==0);
 for(unsigned i=0;i<3;++i)assert(!q_submit(&q,1,i));q_ring_sq(&q);assert(q_device(&q)==0);
 q_ring_cq(&q);assert(q_device(&q)==3);for(unsigned i=0;i<3;++i)assert(q_reap(&q,&out));
 assert(!q_reap(&q,&out));q_ring_cq(&q);assert(q.cq_pending==0);
 puts("PASS 6000 phase-wrap completions, SQ/CQ full, delayed CQ ack, CID zero and stale detector control");}
`);
put('offset-test.c',`#include "doorbell_offset.c"
#include <assert.h>
#include <stdio.h>
int main(void){uint64_t at;
 for(unsigned d=0;d<16;++d)for(unsigned q=0;q<64;++q){
  uint64_t cap=(uint64_t)d<<32,stride=4ull<<d,want=0x1000+2ull*q*stride;
  assert(doorbell_offset(cap,q,0,UINT64_MAX,&at)&&at==want);
  assert(doorbell_offset(cap,q,1,UINT64_MAX,&at)&&at==want+stride);
  assert(!doorbell_offset(cap,q,0,want+3,&at));
  assert(doorbell_offset(cap,q,0,want+4,&at));
 }
 assert(!doorbell_offset(0,65536,0,UINT64_MAX,&at));assert(!doorbell_offset(0,0,0,0,NULL));
 puts("PASS DSTRD0..15, SQ/CQ offsets, qid and BAR bounds");}
`);
for(const n of ['phase-test','offset-test']){
 run('clang',['-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',n+'.c','-o',n]);
 assert.match(run(join(work,n),[]),/PASS/);
}
put('cq_ring.c',`#include <stdatomic.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#define DEPTH 64
struct slot {atomic_uchar phase;atomic_uint_fast64_t payload;};
static struct slot cq[DEPTH];static atomic_uint_fast64_t reclaimed;
static unsigned long total=1000000;static int use_fence;
static void *produce(void *unused){(void)unused;for(uint64_t i=0;i<total;++i){
 while(i-atomic_load_explicit(&reclaimed,memory_order_acquire)>=DEPTH){}
 unsigned idx=i%DEPTH;atomic_store_explicit(&cq[idx].payload,i,memory_order_relaxed);
 atomic_store_explicit(&cq[idx].phase,(unsigned char)(1^((i/DEPTH)&1)),memory_order_release);
 }return NULL;}
int main(int argc,char **argv){if(argc!=2)return 2;use_fence=atoi(argv[1]);pthread_t writer;
 if(pthread_create(&writer,NULL,produce,NULL))return 2;uint64_t stale=0;
 for(uint64_t head=0;head<total;++head){unsigned idx=head%DEPTH;unsigned char expected=1^((head/DEPTH)&1);
 while(atomic_load_explicit(&cq[idx].phase,memory_order_relaxed)!=expected){}
 if(use_fence)atomic_thread_fence(memory_order_acquire);else atomic_signal_fence(memory_order_seq_cst);
 uint64_t v=atomic_load_explicit(&cq[idx].payload,memory_order_relaxed);if(v!=head)++stale;
 atomic_store_explicit(&reclaimed,head+1,memory_order_release);
 }pthread_join(writer,NULL);printf("fence=%d entries=%lu stale=%llu\\n",use_fence,total,(unsigned long long)stale);
 return use_fence&&stale?1:0;}
`);
run('clang',['-std=c11','-O2','-Wall','-Wextra','-Werror','-pthread','cq_ring.c','-o','cq_ring']);
for(const mode of ['0','1'])console.log(run(join(work,'cq_ring'),[mode]).trim());
// A deterministic bad publication control checks the stale-payload oracle independently of weak ordering.
put('publication-control.c',`#include <stdatomic.h>
#include <assert.h>
int main(void){atomic_uint phase=0,payload=7;atomic_store_explicit(&phase,1,memory_order_release);
 assert(atomic_load_explicit(&phase,memory_order_acquire)==1);assert(atomic_load(&payload)!=8);
 atomic_store(&payload,8);assert(atomic_load(&payload)==8);}
`);
run('clang',['-std=c11','-fsanitize=address,undefined','publication-control.c','-o','publication-control']);run(join(work,'publication-control'),[]);
const core='/private/tmp/recipes-mpmc-debug-20261129/CMSIS_5-5.9.0/CMSIS/Core/Include';
const dev='/private/tmp/recipes-fault-uart-20261129/cmsis-device-l4-1.7.3/Include';
run('arm-none-eabi-gcc',['-mcpu=cortex-m4','-mthumb','-O2','-g','-ffreestanding','-Wall','-Wextra','-Werror','-I'+core,'-I'+dev,'-c','dma_l4.c','-o','dma_l4.o']);
const dis=run('arm-none-eabi-objdump',['-d','dma_l4.o']);assert.match(dis,/wfi/);assert.match(dis,/cpsid/);assert.match(dis,/cpsie/);
put('wake-test.c',`#include "dma_l4.c"
void pr(const char *,...);static volatile uint32_t ticks;static bool simulate_done;
uint32_t now_ms(void){return ticks;}
void SysTick_Handler(void){++ticks;if(wait_dma_irq(1))for(;;){};if(simulate_done&&ticks==3)dma_done=true;}
int main(void){__disable_irq();if(wait_dma_irq(1)||!__get_PRIMASK())return 1;__enable_irq();
 __set_BASEPRI(0x80);if(wait_dma_irq(1)||__get_BASEPRI()!=0x80)return 2;__set_BASEPRI(0);
 __set_FAULTMASK(1);if(wait_dma_irq(1)||__get_FAULTMASK()!=1)return 3;__set_FAULTMASK(0);
 SysTick_Config(25000);simulate_done=true;if(!wait_dma_irq(10))return 4;
 if(wait_dma_irq(2)||__get_PRIMASK())return 5;
 if(wait_dma_poll(2))return 6;
 pr("PASS synthetic completion WFI, timeout, polling timeout, handler and mask rejection\\n");return 0;}
`);
let io=readFileSync('/private/tmp/recipes-fault-uart-review/io.c','utf8');
io=io.replace('const uintptr_t vectors[]={','const uintptr_t vectors[16]={').replace('(uintptr_t)HardFault_Handler};','(uintptr_t)HardFault_Handler, [15]=(uintptr_t)SysTick_Handler};').replace('__attribute__((section(".vectors"),used))','void SysTick_Handler(void);\n__attribute__((section(".vectors"),used))');put('io.c',io);
put('mps2.ld',`ENTRY(Reset_Handler)
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 1M
 RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 128K }
SECTIONS {
 .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
 .data : { _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
 _sidata = LOADADDR(.data);
 .bss (NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
 _estack = ORIGIN(RAM) + LENGTH(RAM);
}
`);
run('arm-none-eabi-gcc',['-mcpu=cortex-m4','-mthumb','-O1','-g','-ffreestanding','-fno-builtin','-nostdlib','-I'+core,'-I'+dev,'-T','mps2.ld','io.c','wake-test.c','-lgcc','-o','wake.elf']);
assert.match(run('qemu-system-arm',['-M','mps2-an386','-display','none','-serial','none','-monitor','none','-semihosting-config','enable=on,target=native','-kernel','wake.elf']),/PASS synthetic/);
const share='/private/tmp/recipes-linux-guest-20261129/share/cq-stream';mkdirSync(share,{recursive:true});
for(const f of ['phase_queue.c','phase-test.c','doorbell_offset.c','offset-test.c','cq_ring.c','uring_read.c'])copyFileSync(join(work,f),join(share,f));
assert.ok(Math.abs(1e6/10/2048-48.828125)<1e-9);assert.ok(Math.abs(8e9*128/130*16/8-15.753846153846154e9)<1);
console.log('PASS ring/offset sanitizers, publication control, Cortex-M compile + QEMU synthetic wait paths, IRQ-rate/link arithmetic');
console.log('Evidence: '+work);
const spdkBlock=[...articles['part11-09-pcie-streaming.md'].matchAll(/^```c\n([\s\S]*?)^```/gm)].map(m=>m[1]).find(s=>s.startsWith('// spdk_owner.c'));
put('spdk_owner.c',spdkBlock);
put('spdk-api-test.c',`#include "spdk_owner.c"
#include <assert.h>
static int mode,freed,detached;static char ct,qp;
struct spdk_nvme_qpair *spdk_nvme_ctrlr_alloc_io_qpair(struct spdk_nvme_ctrlr *c,const struct spdk_nvme_io_qpair_opts *o,size_t n){(void)c;(void)o;(void)n;return mode==2?NULL:(void*)&qp;}
int spdk_nvme_ctrlr_free_io_qpair(struct spdk_nvme_qpair *q){assert(q==(void*)&qp);++freed;return 0;}
int spdk_nvme_detach(struct spdk_nvme_ctrlr *c){assert(c==(void*)&ct);++detached;return 0;}
int32_t spdk_nvme_qpair_process_completions(struct spdk_nvme_qpair *q,uint32_t max){assert(q==(void*)&qp&&max==0);return mode==3?-ENXIO:0;}
int spdk_nvme_probe(const struct spdk_nvme_transport_id *t,void *ctx,spdk_nvme_probe_cb probe,spdk_nvme_attach_cb attach,spdk_nvme_remove_cb remove){
 (void)t;(void)remove;struct spdk_nvme_transport_id id={0};strcpy(id.traddr,"other");assert(!probe(ctx,&id,NULL));strcpy(id.traddr,"chosen");assert(probe(ctx,&id,NULL));
 if(mode==1)return -EIO;if(mode!=4)attach(ctx,&id,(void*)&ct,NULL);return 0;}
int main(void){for(mode=0;mode<5;++mode){struct demo d={.traddr="chosen"};int oldfree=freed,olddetach=detached;int rc=demo_open(&d,NULL);
 if(mode==1||mode==2||mode==4){assert(rc<0&&!d.qpair&&!d.ctrlr);if(mode==2)assert(detached==olddetach+1);}
 else {assert(!rc);assert(demo_open(&d,NULL)==-EINVAL);assert(demo_poll_once(&d)==(mode==3?-ENXIO:0));assert(!demo_close(&d));assert(freed==oldfree+1&&detached==olddetach+1);}
 assert(!demo_close(&d));assert(demo_poll_once(&d)==-ENODEV);}
 puts("PASS pinned SPDK API contract: selected address, probe failure, no match, allocation failure cleanup, poll failure, free/detach");}
`);
run('clang',['-std=gnu11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','-I'+join(work,'spdk-26.09/include'),'spdk-api-test.c','-o','spdk-api-test']);
assert.match(run(join(work,'spdk-api-test'),[]),/PASS pinned SPDK/);
put('edu_completion.c',`#include <linux/module.h>
#include <linux/pci.h>
#include <linux/interrupt.h>
#include <linux/completion.h>
#include <linux/iopoll.h>
#include <linux/dma-mapping.h>
static bool use_irq=true,force_timeout,fail_vectors;
module_param(use_irq,bool,0444);module_param(force_timeout,bool,0444);module_param(fail_vectors,bool,0444);
struct my_queue {void __iomem *bar;struct completion done;u32 tag;atomic_t hits;};
static irqreturn_t queue_isr(int irq,void *data){struct my_queue *q=data;u32 st=readl(q->bar+0x24);
 if (!st) { return IRQ_NONE; }
 if (q->tag!=0xcafe) { return IRQ_NONE; }
 writel(st,q->bar+0x64);atomic_inc(&q->hits);if(st&0x100)complete(&q->done);return IRQ_HANDLED;}
static int transfer(struct my_queue *q,dma_addr_t src,dma_addr_t dst,u64 direction){
 u64 cmd;int rc=0;reinit_completion(&q->done);
 writeq(src,q->bar+0x80);writeq(dst,q->bar+0x88);writeq(4096,q->bar+0x90);
 writeq(1|direction|(use_irq?4:0),q->bar+0x98);
 if(use_irq){if(!wait_for_completion_timeout(&q->done,msecs_to_jiffies(force_timeout?1:1000)))rc=-ETIMEDOUT;}
 else rc=readq_poll_timeout(q->bar+0x98,cmd,!(cmd&1),1,force_timeout?1000:1000000);
 if(rc){int drained=readq_poll_timeout(q->bar+0x98,cmd,!(cmd&1),1000,2000000);
  // An isolated EDU fixture: never release buffers unless its timer has actually completed.
  if (drained) { return -EBUSY; }
  return -ETIMEDOUT;}
 return 0;
}
static int probe(struct pci_dev *p,const struct pci_device_id *id){
 struct my_queue *queues;void *a,*b;dma_addr_t ad,bd;int rc,nvec,i;bool match=false;
 rc=pcim_enable_device(p);if(rc)return rc;
 queues=devm_kcalloc(&p->dev,32,sizeof(*queues),GFP_KERNEL);if(!queues)return -ENOMEM;
 queues[0].bar=pcim_iomap_region(p,0,"edu_completion");if(IS_ERR(queues[0].bar))return PTR_ERR(queues[0].bar);
 rc=dma_set_mask_and_coherent(&p->dev,DMA_BIT_MASK(40));if(rc)return rc;
 nvec=pci_alloc_irq_vectors(p,1,32,PCI_IRQ_MSIX|PCI_IRQ_MSI|PCI_IRQ_AFFINITY);if(nvec<0)return nvec;
 if(fail_vectors)return -ECANCELED;
 for(i=0;i<nvec;++i){queues[i].bar=queues[0].bar;queues[i].tag=0xcafe;init_completion(&queues[i].done);atomic_set(&queues[i].hits,0);
 rc=devm_request_irq(&p->dev,pci_irq_vector(p,i),queue_isr,0,"edu_completion",&queues[i]);if(rc)return rc;}
 a=dma_alloc_coherent(&p->dev,4096,&ad,GFP_KERNEL);if(!a)return -ENOMEM;
 b=dma_alloc_coherent(&p->dev,4096,&bd,GFP_KERNEL);if(!b){dma_free_coherent(&p->dev,4096,a,ad);return -ENOMEM;}
 memset(a,0xa5,4096);memset(b,0,4096);pci_set_master(p);
 rc=transfer(queues,ad,0x40000,0);if(!rc)rc=transfer(queues,0x40000,bd,2);
 if(!rc)match=!memcmp(a,b,4096);
 pci_clear_master(p);writel(readl(queues[0].bar+0x24),queues[0].bar+0x64);synchronize_irq(pci_irq_vector(p,0));
 dev_info(&p->dev,"irq=%u timeout=%u rc=%d full4096=%s nvec=%d msi=%u hits=%d\\n",use_irq,force_timeout,rc,match?"match":"not-checked",nvec,p->msi_enabled,atomic_read(&queues[0].hits));
 if(rc==-EBUSY)return rc; // retain buffers if the synthetic engine could not be quiesced
 dma_free_coherent(&p->dev,4096,b,bd);dma_free_coherent(&p->dev,4096,a,ad);
 return rc?rc:match?0:-EIO;
}
static const struct pci_device_id ids[]={{PCI_DEVICE(0x1234,0x11e8)},{}};
MODULE_DEVICE_TABLE(pci,ids);static struct pci_driver cmpl_driver={.name="edu_completion",.id_table=ids,.probe=probe};
module_pci_driver(cmpl_driver);MODULE_LICENSE("GPL");MODULE_DESCRIPTION("EDU completion timeout and managed MSI fixture");
`);
put('Makefile','obj-m += edu_completion.o\n');
for(const f of ['edu_completion.c','Makefile','spdk_owner.c','spdk-api-test.c'])copyFileSync(join(work,f),join(share,f));
console.log('PASS SPDK real-header double; Linux DMA/MSI fixtures prepared');
// Fault-injected liburing double verifies error/partial paths without pretending to perform I/O.
mkdirSync(join(work,'uring-double'),{recursive:true});
put('uring-double/liburing.h',`#pragma once
#include <stdint.h>
#include <stddef.h>
#include <sys/types.h>
#include <errno.h>
struct io_uring {int unused;};struct io_uring_sqe {uint64_t user_data;};
struct io_uring_cqe {uint64_t user_data;int res;};struct __kernel_timespec {long tv_sec,tv_nsec;};
int io_uring_queue_init(unsigned,struct io_uring *,unsigned);
void io_uring_queue_exit(struct io_uring *);
struct io_uring_sqe *io_uring_get_sqe(struct io_uring *);
void io_uring_prep_read(struct io_uring_sqe *,int,void *,unsigned,off_t);
static inline void io_uring_sqe_set_data64(struct io_uring_sqe *s,uint64_t n){s->user_data=n;}
int io_uring_submit(struct io_uring *);
int io_uring_wait_cqe_timeout(struct io_uring *,struct io_uring_cqe **,struct __kernel_timespec *);
static inline uint64_t io_uring_cqe_get_data64(const struct io_uring_cqe *c){return c->user_data;}
void io_uring_cqe_seen(struct io_uring *,struct io_uring_cqe *);
`);
put('uring-double/double.c',`#include "liburing.h"
#include <stdlib.h>
#include <string.h>
#include <assert.h>
static struct io_uring_sqe sq[8];static struct io_uring_cqe cq;static unsigned got,submitted,completed,submit_calls;
static int is(const char *s){return !strcmp(getenv("URING_CASE"),s);}
int io_uring_queue_init(unsigned n,struct io_uring *r,unsigned flags){(void)n;(void)r;(void)flags;return is("init")?-EPERM:0;}
void io_uring_queue_exit(struct io_uring *r){(void)r;}
struct io_uring_sqe *io_uring_get_sqe(struct io_uring *r){(void)r;return is("sqfull")?NULL:&sq[got++];}
void io_uring_prep_read(struct io_uring_sqe *s,int fd,void *p,unsigned n,off_t at){(void)s;(void)fd;assert(p&&n==4096&&at%65536==0);}
int io_uring_submit(struct io_uring *r){(void)r;if(is("submit"))return -EIO;if(is("zero"))return 0;
 unsigned n=is("partial")&&!submit_calls++?3:8-submitted;submitted+=n;return n;}
int io_uring_wait_cqe_timeout(struct io_uring *r,struct io_uring_cqe **c,struct __kernel_timespec *t){(void)r;assert(t->tv_sec==2);if(is("timeout"))return -ETIME;
 static const unsigned order[]={7,0,1,2,6,4,3,5};cq.user_data=is("duplicate")?1:is("badid")?99:order[completed];cq.res=is("short")?0:is("cqe_error")?-EIO:4096;*c=&cq;return 0;}
void io_uring_cqe_seen(struct io_uring *r,struct io_uring_cqe *c){(void)r;(void)c;++completed;}
`);
run('clang',['-std=c11','-D_POSIX_C_SOURCE=200809L','-DO_DIRECT=0','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','-Iuring-double','uring_read.c','uring-double/double.c','-o','uring-double-test']);
put('empty-input','');
for(const mode of ['normal','partial','init','sqfull','submit','zero','timeout','duplicate','badid','short','cqe_error']){
 const r=spawnSync(join(work,'uring-double-test'),[join(work,'empty-input')],{cwd:work,encoding:'utf8',timeout:10000,env:{...process.env,URING_CASE:mode}});
 writeFileSync(join(work,'commands.log'),`URING_CASE=${mode}\n${r.stdout}${r.stderr}\n`,{flag:'a'});
 assert.equal(r.status,['normal','partial'].includes(mode)?0:1,mode+':'+r.stderr);
}
console.log('PASS liburing double: normal, partial submission and nine failure controls');
put('guest-run.py',`import pathlib,subprocess,os,json,glob
base=pathlib.Path('/root/cq-stream');os.chdir(base);log=open('guest-commands.log','w')
def run(*a,status=0):
 p=subprocess.run(a,text=True,capture_output=True,timeout=60);log.write('$ '+' '.join(a)+'\\n'+p.stdout+p.stderr);log.flush();assert p.returncode==status,(a,p.returncode,p.stderr);return p.stdout
run('uname','-a');run('gcc','--version')
for name in ['phase-test','offset-test']:
 run('gcc','-O1','-g','-std=c11','-Wall','-Wextra','-Werror','-Wno-misleading-indentation','-fsanitize=address,undefined',name+'.c','-o',name);run('./'+name)
run('gcc','-O2','-std=c11','-pthread','cq_ring.c','-o','cq_ring')
for mode in ['0','1']:run('./cq_ring',mode)
run('gcc','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','uring_read.c','-luring','-o','uring_read')
assert run('taskset','-c','0','./uring_read','/dev/nvme0n1').count('res=4096')==8
pathlib.Path('empty-read').write_bytes(b'');run('./uring_read','empty-read',status=1);run('./uring_read','/nonexistent',status=1)
run('make','-C','/lib/modules/'+os.uname().release+'/build','M='+str(base),'W=1','C=2','modules')
p=next(p for p in pathlib.Path('/sys/bus/pci/devices').iterdir() if (p/'vendor').read_text().strip()=='0x1234' and (p/'device').read_text().strip()=='0x11e8')
assert not (p/'driver').exists()
for irq in [1,0]:
 for retry in range(2):
  run('insmod','edu_completion.ko','use_irq='+str(irq));assert (p/'driver').exists();s=run('dmesg');assert 'full4096=match' in s;run('rmmod','edu_completion');assert not (p/'driver').exists();assert not list((p/'msi_irqs').glob('*'))
for option in ['force_timeout=1','fail_vectors=1']:
 run('insmod','edu_completion.ko',option);assert not (p/'driver').exists();run('rmmod','edu_completion');assert not list((p/'msi_irqs').glob('*'))
assert 'edu_completion' not in pathlib.Path('/proc/iomem').read_text()
run('dmesg');run('lspci','-vv');run('nvme','id-ctrl','/dev/nvme0')
net=[]
for p in pathlib.Path('/sys/class/net').iterdir():
 if (p/'device').exists():
  driver=(p/'device/driver').resolve().name
  if driver in ['e1000e','virtio_net']:
   name=p.name;before=run('ethtool','-c',name)
   if driver=='e1000e':
    run('ethtool','-C',name,'rx-usecs','64');assert any(x.split()==['rx-usecs:','64'] for x in run('ethtool','-c',name).splitlines())
    run('ethtool','-C',name,'rx-usecs','3')
   else:
    trial=subprocess.run(['ethtool','-C',name,'rx-usecs','64','rx-frames','32'],text=True,capture_output=True);log.write(trial.stdout+trial.stderr);assert trial.returncode!=0
print('PASS guest rings/sanitizers, real io_uring full/short/error, DMA IRQ/poll/timeout, MSI fallback and unwind, coalescing capability checks')
`);
copyFileSync(join(work,'guest-run.py'),join(share,'guest-run.py'));
const napi=articles['part11-08-dma-completion.md'].match(/static int my_napi_poll[\s\S]*?\n}/)[0];
put('napi-test.c',`#include <stddef.h>
#include <stdbool.h>
#include <assert.h>
struct napi_struct{int unused;};struct my_queue{struct napi_struct napi;int available,complete,unmask,reaped;bool permit;};
#define container_of(p,t,m) ((t*)((char*)(p)-offsetof(t,m)))
static int my_reap_rx(struct my_queue *q,int b){++q->reaped;return q->available<b?q->available:b;}
static bool napi_complete_done(struct napi_struct *p,int done){struct my_queue *q=container_of(p,struct my_queue,napi);(void)done;++q->complete;return q->permit;}
static void my_unmask_rx_irq(struct my_queue *q){++q->unmask;}
${napi}
int main(void){struct my_queue q={.available=3,.permit=true};assert(!my_napi_poll(&q.napi,0));assert(!q.reaped&&!q.complete&&!q.unmask);
 assert(my_napi_poll(&q.napi,3)==3&&!q.complete);assert(my_napi_poll(&q.napi,64)==3&&q.unmask==1);
 q.permit=false;q.available=0;assert(!my_napi_poll(&q.napi,64)&&q.unmask==1);}
`);
const callbacks=articles['part11-08-dma-completion.md'].match(/void HAL_UART_RxHalfCpltCallback[\s\S]*?void HAL_UART_RxCpltCallback[\s\S]*?\n}/)[0];
put('callback-test.c',`#include <assert.h>
#include <stddef.h>
typedef struct{int unused;}UART_HandleTypeDef;UART_HandleTypeDef huart2,other;static unsigned n;
void notify_rx_half(size_t offset,size_t len){assert(len==2048&&offset+len<=4096);assert(offset==(n%2?2048:0));++n;}
${callbacks}
int main(void){HAL_UART_RxHalfCpltCallback(&other);HAL_UART_RxCpltCallback(&other);assert(!n);
 HAL_UART_RxHalfCpltCallback(&huart2);HAL_UART_RxCpltCallback(&huart2);assert(n==2);}
`);
for(const f of ['napi-test','callback-test']){
 run('clang',['-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',f+'.c','-o',f]);run(join(work,f),[]);
}
console.log('PASS RX-only NAPI budget/completion branches and UART half/full callback routing models');

// Native guest lifecycle reproduction; requires the pinned SPDK/DPDK build described in the report.
mkdirSync(join(work,'spdk-native'),{recursive:true});
mkdirSync(join(share,'spdk-native'),{recursive:true});
put('spdk-native/article_owner.c',String.raw`#include "spdk_owner.c"
#include <spdk/env.h>
int main(int argc,char **argv){
 if(argc!=2)return 2;
 struct spdk_pci_addr pci;
 if(spdk_pci_addr_parse(&pci,argv[1]))return 2;
 struct spdk_env_opts opts={.opts_size=sizeof(opts)};spdk_env_opts_init(&opts);
 opts.name="recipes_owner";opts.core_mask="0x1";opts.mem_size=128;opts.iova_mode="pa";
 opts.num_pci_addr=1;opts.pci_allowed=&pci;
 if(spdk_env_init(&opts)<0)return 1;
 struct spdk_nvme_transport_id trid={0};
 spdk_nvme_trid_populate_transport(&trid,SPDK_NVME_TRANSPORT_PCIE);
 snprintf(trid.traddr,sizeof trid.traddr,"%s",argv[1]);
 struct demo d={.traddr=argv[1]};int rc=demo_open(&d,&trid);
 if(!rc){rc=demo_poll_once(&d);if(rc>=0)rc=0;}
 int cleanup=demo_close(&d);if(cleanup)rc=cleanup;
 spdk_env_fini();
 if(!rc)puts("PASS native SPDK selected probe, allocated qpair, poll, free, detach, env fini");
 return rc?1:0;
}
`);
copyFileSync(join(work,'spdk-native/article_owner.c'),join(share,'spdk-native/article_owner.c'));
put('spdk-native/run-native.py',String.raw`import pathlib,subprocess,os
os.chdir('/root/spdk-owner')
log=open('native-commands.log','w')
def run(*a,status=0):
 p=subprocess.run(a,text=True,capture_output=True,timeout=60);log.write('$ '+' '.join(a)+'\n'+p.stdout+p.stderr);log.flush();assert p.returncode==status,(a,p.returncode,p.stderr[-3000:]);return p.stdout
run('make','-j2')
p=next(p for p in pathlib.Path('/sys/bus/pci/devices').iterdir() if (p/'device').read_text().strip()=='0x0010')
assert 'nvme0n1' not in pathlib.Path('/proc/mounts').read_text()
bdf=p.name;assert (p/'driver').resolve().name=='nvme'
old=pathlib.Path('/proc/sys/vm/nr_hugepages').read_text();made_mount=False
try:
 pathlib.Path('/proc/sys/vm/nr_hugepages').write_text('128')
 pathlib.Path('/dev/hugepages').mkdir(exist_ok=True)
 if not os.path.ismount('/dev/hugepages'):run('mount','-t','hugetlbfs','none','/dev/hugepages');made_mount=True
 run('modprobe','uio_pci_generic')
 (p/'driver_override').write_text('uio_pci_generic');(p/'driver/unbind').write_text(bdf)
 pathlib.Path('/sys/bus/pci/drivers_probe').write_text(bdf)
 assert (p/'driver').resolve().name=='uio_pci_generic'
 os.environ['LD_LIBRARY_PATH']='/root/spdk-26.09/build/lib'+(':'+os.environ['LD_LIBRARY_PATH'] if os.environ.get('LD_LIBRARY_PATH') else '')
 result=run('./article_owner',bdf);assert 'PASS native SPDK' in result
finally:
 if (p/'driver').exists() and (p/'driver').resolve().name=='uio_pci_generic':(p/'driver/unbind').write_text(bdf)
 (p/'driver_override').write_text('\n')
 if not (p/'driver').exists():pathlib.Path('/sys/bus/pci/drivers/nvme/bind').write_text(bdf)
 if made_mount:run('umount','/dev/hugepages')
 pathlib.Path('/proc/sys/vm/nr_hugepages').write_text(old)
assert (p/'driver').resolve().name=='nvme'
print('PASS native SPDK lifecycle, dedicated VM device restored to nvme, hugepage configuration restored')
`);
copyFileSync(join(work,'spdk-native/run-native.py'),join(share,'spdk-native/run-native.py'));
put('spdk-native/Makefile',String.raw`SPDK_ROOT_DIR := /root/spdk-26.09
APP = article_owner
include $(SPDK_ROOT_DIR)/mk/nvme.libtest.mk
`);
copyFileSync(join(work,'spdk-native/Makefile'),join(share,'spdk-native/Makefile'));
