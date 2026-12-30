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
 for(const [,n,body] of s.matchAll(/^```\w+ title="([\w.-]+)"\n([\s\S]*?)^```/gm))put(n,body);
}
put('phase-test.c',`#include "qpair.h"
#include <assert.h>
#include <stdio.h>
static struct qpair q;static unsigned head,tail,phase=1,seen;static uint32_t last;
static void done(void *ctx,uint32_t result){assert(result==*(uint32_t *)ctx*2);last=result;++seen;}
static unsigned device(unsigned limit){unsigned n=0;   /* complete at most limit commands, in order */
 while(n<limit&&head!=atomic_load(&q.sq_db)&&(tail+1)%DEPTH!=atomic_load(&q.cq_db)){
  q.cq[tail].cid=q.sq[head].cid;q.cq[tail].result=q.sq[head].arg*2;atomic_store(&q.cq[tail].status,(uint16_t)phase);
  head=(head+1)%DEPTH;if(++tail==DEPTH){tail=0;phase^=1;}++n;}
 return n;}
int main(void){uint32_t arg[NTAGS];qp_init(&q);assert(qp_poll(&q,done)==0);
 for(unsigned round=0;round<2000;++round){
  for(unsigned i=0;i<NTAGS;++i){arg[i]=round*NTAGS+i;assert(!qp_submit(&q,arg[i],&arg[i]));}
  assert(qp_submit(&q,99,NULL)==-1);assert(device(NTAGS)==0);qp_kick(&q);
  assert(device(3)==3&&qp_poll(&q,done)==3);assert(device(NTAGS)==NTAGS-3&&qp_poll(&q,done)==NTAGS-3);
  assert(qp_poll(&q,done)==0&&last==arg[NTAGS-1]*2);}
 assert(seen==2000*NTAGS);
 atomic_store(&q.cq[tail].status,(uint16_t)phase);q.cq[tail].cid=0;assert(qp_poll(&q,done)==-1);      /* idle number */
 q.cq[tail].cid=NTAGS;assert(qp_poll(&q,done)==-1);                                                   /* no such number */
 puts("PASS 14000 completions across phase wraps, number limit, unrung doorbell, idle and unknown numbers");}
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
// The article's own programs: the printed totals do not depend on thread order.
run('cc',['-std=c11','-O2','-Wall','-Wextra','-Werror','-o','demo','demo.c','-lpthread']);
assert.match(run(join(work,'demo'),['1000000','1']),/^sent 1000000 finished 1000000 wrong 0 SQ doorbells 1000000\n$/);
assert.match(run(join(work,'demo'),['1000000','4']),/^sent 1000000 finished 1000000 wrong 0 SQ doorbells 250000\n$/);
run('cc',['-std=c11','-O1','-g','-fsanitize=thread','-o','demo-tsan','demo.c','-lpthread']);
assert.match(run(join(work,'demo-tsan'),['200000','4']),/finished 200000 wrong 0/);
const faults=spawnSync('bash',['faults.sh'],{cwd:work,encoding:'utf8',timeout:120000}).stdout;
writeFileSync(join(work,'commands.log'),`bash faults.sh\n${faults}\n`,{flag:'a'});
for(const line of [/^correct +sent 1002 finished 1002 wrong 0 SQ doorbells 251$/m,/^no phase flip +sent \d+ finished \d+ /m,
 /^number in turn +sent \d+ finished \d+ /m,/^no CQ doorbell +sent 14 finished 7 wrong 0 SQ doorbells 3 +STUCK$/m,
 /^no last kick +sent 1002 finished 1000 wrong 0 SQ doorbells 250 +STUCK$/m,/^burst 8 +sent 7 finished 0 wrong 0 SQ doorbells 0 +STUCK$/m])
 assert.match(faults,line);
// The printed program; only the fenced run has a guaranteed result.
run('clang',['-std=c11','-O2','-Wall','-Wextra','-Werror','-pthread','cq_ring.c','-o','cq_ring']);
assert.match(articles['part11-08-dma-completion.md'],/if \(fence\)\n\s+atomic_thread_fence\(memory_order_acquire\)/);
for(const mode of ['0','1']){const out=run(join(work,'cq_ring'),[mode,'2000000']);console.log(out.trim());
 assert.match(out,mode==='1'?/^fence=1 entries=2000000 stale=0$/m:/^fence=0 entries=2000000 stale=\d+$/m);}
// A deterministic bad publication control checks the stale-payload oracle independently of weak ordering.
put('publication-control.c',`#include <stdatomic.h>
#include <assert.h>
int main(void){atomic_uint phase=0,payload=7;atomic_store_explicit(&phase,1,memory_order_release);
 assert(atomic_load_explicit(&phase,memory_order_acquire)==1);assert(atomic_load(&payload)!=8);
 atomic_store(&payload,8);assert(atomic_load(&payload)==8);}
`);
run('clang',['-std=c11','-fsanitize=address,undefined','publication-control.c','-o','publication-control']);run(join(work,'publication-control'),[]);
// STM32F407 wait code from the article on modelled registers (a board run is not claimed there).
// Built as C++ so that every register access is a point where the DMA may finish.
put('stm32f4xx.h',`#pragma once
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <initializer_list>
enum reg {CR,NDTR,PAR,M0AR,FCR,LISR,LIFCR,DR};
uint64_t rd(reg);void wr(reg,uint64_t);void dis();void en();void dsb();void wfi();void unpend();
template<reg R>struct Reg{operator uint64_t()const{return rd(R);}void operator=(uint64_t v){wr(R,v);}
 void operator&=(uint64_t v){wr(R,rd(R)&v);}void operator|=(uint64_t v){wr(R,rd(R)|v);}};
struct Stream{Reg<reg::CR>CR;Reg<reg::NDTR>NDTR;Reg<reg::PAR>PAR;Reg<reg::M0AR>M0AR;Reg<reg::FCR>FCR;};
struct Dma{Reg<reg::LISR>LISR;Reg<reg::LIFCR>LIFCR;};struct Spi{Reg<reg::DR>DR;};
extern Stream s0;extern Dma d2;extern Spi sp;
#define DMA2_Stream0 (&s0)
#define DMA2 (&d2)
#define SPI1 (&sp)
#define DMA_LISR_TCIF0 0x20u
#define DMA_LISR_TEIF0 8u
#define DMA_LIFCR_CTCIF0 0x20u
#define DMA_LIFCR_CHTIF0 0x10u
#define DMA_LIFCR_CTEIF0 8u
#define DMA_LIFCR_CDMEIF0 4u
#define DMA_LIFCR_CFEIF0 1u
#define DMA_SxCR_EN 1u
#define DMA_SxCR_TCIE 0x10u
#define DMA_SxCR_TEIE 4u
#define DMA_SxCR_MINC 0x400u
#define DMA_SxCR_CHSEL_Pos 25
#define DMA2_Stream0_IRQn 56
#define NVIC_ClearPendingIRQ(n) unpend()
#define __disable_irq() dis()
#define __enable_irq() en()
#define __DSB() dsb()
#define __ISB()
#define __WFI() wfi()
#define uint32_t uint64_t   /* the article stores pointers in it; the host has 64-bit pointers */
`);
put('dma-wait-test.cpp',`#include SRC
Stream s0;Dma d2;Spi sp;
static uint64_t r[8],ms,what;static int cnt,at,left,mask,pend,fired,slept;static char buf[8];
#define CHECK(c) do{if(!(c)){printf("FAIL line %d: %s (completion at %d)\\n",__LINE__,#c,at);exit(1);}}while(0)
static void isr(){if(pend&&!mask){pend=0;int m=mask;mask=1;DMA2_Stream0_IRQHandler();mask=m;}}
static void flag(uint64_t f){r[LISR]|=f;if(((f&0x20)&&(r[CR]&0x10))||((f&8)&&(r[CR]&4)))pend=1;}
static void fire(){if(!(r[CR]&1)||left)return;fired=1;r[CR]&=~1ull;
 CHECK((r[CR]>>25&7)==3&&(r[CR]&0x400)&&r[M0AR]==(uint64_t)buf&&r[PAR]==(uint64_t)&sp.DR&&r[NDTR]==8);flag(what);}
static void pt(){CHECK(++cnt<100000);if(cnt==at)fire();isr();}
uint64_t rd(reg n){pt();if(n==CR&&left&&!--left){r[CR]&=~1ull;flag(0x20);}return r[n];}   /* EN falls late and sets TCIF */
void wr(reg n,uint64_t v){pt();if(n==LIFCR){r[LISR]&=~v;return;}
 if(n==CR&&(r[CR]&1)&&!(v&1)){left=3;r[CR]=v|1;return;}
 if(n!=DR&&(v||n!=CR))CHECK(!(r[CR]&1)||n==CR);
 if(n==CR&&(v&1)&&!(r[CR]&1))CHECK(!r[LISR]);
 r[n]=v;pt();}
void dis(){pt();mask=1;pt();}void en(){pt();mask=0;isr();pt();}void dsb(){pt();}void unpend(){pend=0;}
uint64_t now_ms(){static unsigned calls;pt();return ms+=(++calls%4==0);}
void wfi(){pt();if(pend)return;if((r[CR]&1)&&at>cnt){cnt=at-1;pt();return;}slept=1;ms+=500;}
static void fresh(int a,uint64_t w){for(auto&x:r)x=0;ms=what=0;cnt=left=mask=pend=fired=slept=0;at=a;what=w;rx_stop();cnt=0;}
int main(){
 for(int irq=0;irq<2;irq++)for(unsigned w:{0x20u,8u})for(int a=1;a<60;a++){
  fresh(a,w);rx_start(buf,8,irq);if(!(r[CR]&1)&&!fired)CHECK(!"never enabled");
  if(!fired&&cnt>=at)continue;                      /* that point came before EN */
  rx_result got=irq?rx_wait_irq(1000):rx_wait_poll(1000);
  CHECK(got==(w==8?RX_ERROR:RX_OK));CHECK(fired&&!slept);if(irq)CHECK(!r[LISR]);
  at=0;rx_start(buf,8,irq);CHECK((irq?rx_wait_irq(10):rx_wait_poll(10))==RX_TIMEOUT);   /* the old result is gone */
 }
 for(int irq=0;irq<2;irq++){                          /* no completion: time out, stop, start again */
  fresh(0,0x20);rx_start(buf,8,irq);CHECK((irq?rx_wait_irq(10):rx_wait_poll(10))==RX_TIMEOUT);
  mask=1;rx_stop();CHECK(!(r[CR]&1)&&!left&&!r[LISR]&&!pend);mask=0;
  rx_start(buf,8,irq);CHECK((irq?rx_wait_irq(10):rx_wait_poll(10))==RX_TIMEOUT);rx_stop();
 }
 fresh(0,0x20);rx_start(buf,8,1);mask=1;fire();CHECK(pend);rx_stop();CHECK(!pend);mask=0;  /* finished while stopping */
 fresh(0,0x20);rx_start(buf,8,1);DMA2_Stream0_IRQHandler();CHECK(rx_wait_irq(10)==RX_TIMEOUT);   /* interrupt without a flag */
 puts("PASS dma_wait: completion at every register access, error, timeout, restart");}
`);
{
 const source=readFileSync(join(work,'dma_wait.c'),'utf8');
 // The test must notice each of these mistakes.
 const enable='    DMA2_Stream0->CR  |= DMA_SxCR_EN;\n';
 const mistakes=[
  ['        __disable_irq();',''],
  ['    rx_stop();                                  /* clears',' /* clears'],
  [enable,enable+'    rx_done = rx_error = false;\n'],
  [enable,enable+'    DMA2->LIFCR = S0_ALL;\n'],
  ['if (s & DMA_LISR_TCIF0) rx_done','rx_done'],
  ['    uint32_t s = DMA2->LISR;\n    DMA2->LIFCR = S0_ALL;\n','    uint32_t s = DMA2->LISR;\n'],
  ['    while (DMA2_Stream0->CR & DMA_SxCR_EN) {}',''],
  ['    NVIC_ClearPendingIRQ(DMA2_Stream0_IRQn);\n',''],
  ['        if (s & DMA_LISR_TCIF0) return RX_OK;\n','        return RX_OK;\n'],
  ['        if (s & DMA_LISR_TEIF0) return RX_ERROR;\n',''],
  ['        if (now_ms() - start >= timeout_ms) return RX_TIMEOUT;\n',''],
  ['(3u << DMA_SxCR_CHSEL_Pos)','(4u << DMA_SxCR_CHSEL_Pos)'],
 ];
 put('dma_wait_ok.c',source);
 mistakes.forEach(([from,to],i)=>{
  assert.equal(source.split(from).length,2,`mistake ${i} no longer matches the article: ${from}`);
  put(`dma_wait_bad${i}.c`,source.replace(from,()=>to));
 });
 const names=['dma_wait_ok',...mistakes.map((_,i)=>`dma_wait_bad${i}`)];
 run('sh',['-c',`printf '%s\\n' ${names.join(' ')} | xargs -P 4 -I@ clang++ -std=c++17 -O1 -w -I. '-DSRC="@.c"' dma-wait-test.cpp -o @`],{timeout:180000});
 assert.match(run(join(work,'dma_wait_ok'),[]),/PASS dma_wait/);
 mistakes.forEach(([from],i)=>{
  const bad=spawnSync(join(work,`dma_wait_bad${i}`),[],{encoding:'utf8',timeout:20000});
  assert.equal(bad.status,1,`the test missed mistake ${i}: ${from.trim()}\n${bad.stdout}`);
 });
 console.log(`PASS DMA wait: completion at every register access; ${mistakes.length} planted mistakes are caught`);
}
assert.match(run('python3',['-I','wait_model.py']),/^check, sleep +sleeps through it at: check -> sleep\nmask, check, sleep +never misses\nclear after start +sleeps through it at: start -> clear$/m);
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
if(process.env.RECIPES_HOST_ONLY){   // everything below needs SPDK, QEMU or the Linux guest
 console.log('PASS host part: queue pair, demo, faults, doorbell offsets, CQ ring, DMA wait. Evidence: '+work);process.exit(0);
}
const share='/private/tmp/recipes-linux-guest-20261129/share/cq-stream';mkdirSync(share,{recursive:true});
for(const f of ['qpair.h','demo.c','faults.sh','phase-test.c','doorbell_offset.c','offset-test.c','cq_ring.c','uring_read.c'])copyFileSync(join(work,f),join(share,f));
assert.ok(Math.abs(1e6/10/2048-48.828125)<1e-9);assert.ok(Math.abs(8e9*128/130*16/8-15.753846153846154e9)<1);
console.log('PASS ring/offset sanitizers, publication control, DMA wait paths on stubs, IRQ-rate/link arithmetic');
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
assert run('taskset','-c','0','./uring_read').count('res=4096')==8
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
print('PASS guest rings/sanitizers, real io_uring reads, DMA IRQ/poll/timeout, MSI fallback and unwind, coalescing capability checks')
`);
copyFileSync(join(work,'guest-run.py'),join(share,'guest-run.py'));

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
