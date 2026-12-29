// Extract article code and validate boundary, ownership, handshake and Linux API contracts.
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const work=resolve(process.env.RECIPES_REVIEW_WORK??'/private/tmp/recipes-axi-mailbox-review');
mkdirSync(work,{recursive:true});const put=(n,s)=>writeFileSync(join(work,n),s);put('commands.log','');
function run(cmd,args,{status=0}={}) {
 const r=spawnSync(cmd,args,{cwd:work,encoding:'utf8',timeout:60000,maxBuffer:4000000});
 const out=(r.stdout??'')+(r.stderr??'');writeFileSync(join(work,'commands.log'),`${cmd} ${args.join(' ')}\n${out}\n`,{flag:'a'});
 if(r.error)throw r.error;assert.equal(r.status,status,out);return out;
}
const root='src/content/blog/embedded/modern-recipes/';const articles={};
for(const f of ['part11-04-axi.md','part11-05-ps-pl-communication.md','part11-06-mailbox.md']){
 const s=articles[f]=readFileSync(root+f,'utf8');const old=spawnSync('git',['show','HEAD:'+root+f],{encoding:'utf8'});
 assert.equal(old.status,0);assert.equal(s.split('---')[1],old.stdout.split('---')[1]);
 for(const [,title,body] of s.matchAll(/^```(?:c|verilog|bash)(?: title="([\w.-]+)")?\n([\s\S]*?)^```/gm)){
  if(title){put(title,body);continue;}
  const n=body.match(/^\/\/ ([\w-]+\.c)/m)?.[1]??(body.match(/module (\w+)/)?.[1]+'.v');
  if(n!=='undefined.v')put(n,body);
 }
}
put('split-test.c',`#include "split_burst.c"
#include <assert.h>
#include <string.h>
#include <stdio.h>
static void check(uint64_t at,uint32_t bytes,uint32_t beat,uint32_t max,size_t expected){
 struct burst out[8192];size_t n;assert(split_burst(at,bytes,beat,max,out,8192,&n)==0);if(expected)assert(n==expected);
 uint64_t sum=0;for(size_t i=0;i<n;++i){uint64_t sz=(uint64_t)out[i].beats*beat;
 assert(out[i].beats>0&&out[i].beats<=max);assert(out[i].addr==at+sum);
 assert((out[i].addr>>12)==((out[i].addr+sz-1)>>12));sum+=sz;}assert(sum==bytes);
}
int main(void){check(0xff0,64,8,256,2);check(0,4096,8,256,2);check(0,4096,8,16,32);
 for(uint32_t b=1;b<=128;b*=2)for(uint32_t offset=0;offset<4096;offset+=b*17)
 for(uint32_t max=1;max<=256;max=max==1?3:max==3?16:256){check(offset,8192,b,max,0);if(max==256)break;}
 check(UINT64_MAX-7,8,8,256,1);
 struct burst out[8],save[8];memset(out,0xa5,sizeof out);memcpy(save,out,sizeof out);size_t n=99;
 assert(split_burst(0,0,8,16,NULL,0,&n)==0&&n==0);
 assert(split_burst(0,8,0,16,out,8,&n)==-1);
 assert(split_burst(0,8,3,16,out,8,&n)==-1);
 assert(split_burst(0,8,256,16,out,8,&n)==-1);
 assert(split_burst(0,8,8,0,out,8,&n)==-1);
 assert(split_burst(0,8,8,257,out,8,&n)==-1);
 assert(split_burst(1,8,8,16,out,8,&n)==-1);
 assert(split_burst(0,7,8,16,out,8,&n)==-1);
 assert(split_burst(UINT64_MAX-7,16,8,16,out,8,&n)==-1);
 assert(split_burst(0,4096,8,16,out,8,&n)==-2&&n==0);
 assert(!memcmp(save,out,sizeof out));puts("PASS split coverage, bounds, capacity and no partial output");}
`);
const serial=readFileSync(join(work,'serial.c'),'utf8');
put('serial-test.c',`#include <stdint.h>
${serial}
#include <assert.h>
#include <stdio.h>
int main(void){uint32_t last=0xfffffffcu;uint32_t seq[]={0xfffffffdu,0xfffffffeu,0xfffffffeu,0xffffffffu,0,1};
 for(unsigned i=0;i<6;++i)assert(accept_serial(&last,seq[i])==(i!=2));
 assert(!accept_serial(&last,1));assert(!accept_serial(&last,0));
 assert(!accept_serial(&last,last+0x80000000u));assert(last==1);
 assert(accept_serial(&last,last+0x7fffffffu));
 uint32_t naive=0xffffffffu;assert(!accept_naive(&naive,0));
 puts("PASS serial duplicate, old, wrap, half-range ambiguity and largest forward delta");}
`);
for(const name of ['split-test','serial-test']){
 run('clang',['-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',name+'.c','-o',name]);
 assert.match(run(join(work,name),[]),/PASS/);
}
mkdirSync(join(work,'linux'),{recursive:true});
put('linux/io.h',`#pragma once
#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
typedef uint32_t u32;
#define __iomem
void writel(u32,void *);
`);
put('linux/mutex.h',`#pragma once
#include <pthread.h>
struct mutex {pthread_mutex_t p;};
static inline void mutex_lock(struct mutex *m){pthread_mutex_lock(&m->p);}
static inline void mutex_unlock(struct mutex *m){pthread_mutex_unlock(&m->p);}
`);
put('linux/errno.h','#include <errno.h>\n');
put('send-test.c',`#include "mbox_send.c"
#include <assert.h>
#include <stdio.h>
static unsigned events;static uintptr_t offsets[32];static u32 values[32];
static unsigned char registers[64];
void writel(u32 v,void *r){assert(events<32);offsets[events]=(uintptr_t)r-(uintptr_t)registers;values[events++]=v;}
static struct mbox m;static int rc[2];static u32 seq[2];
static void *sender(void *p){size_t i=(size_t)p;u32 args[]={7,8};rc[i]=mbox_send(&m,42,args,2,&seq[i]);return NULL;}
int main(void){m.regs=registers;pthread_mutex_init(&m.lock.p,NULL);m.seq=UINT32_MAX;
 u32 s;assert(mbox_send(&m,0,NULL,1,&s)==-EINVAL);assert(mbox_send(&m,0,NULL,5,&s)==-EINVAL);assert(events==0);
 pthread_t a,b;pthread_create(&a,NULL,sender,(void*)0);pthread_create(&b,NULL,sender,(void*)1);pthread_join(a,NULL);pthread_join(b,NULL);
 assert((rc[0]==0&&rc[1]==-EBUSY)||(rc[1]==0&&rc[0]==-EBUSY));assert(m.seq==0&&m.in_flight);
 uintptr_t want[]={4,8,12,16,20,0,24};assert(events==7);
 for(unsigned i=0;i<7;++i)assert(offsets[i]==want[i]);assert(values[0]==7&&values[1]==8&&values[2]==0&&values[4]==0&&values[6]==1);
 assert(!mbox_finish(&m,UINT32_MAX));assert(m.in_flight);assert(mbox_finish(&m,0));assert(!mbox_finish(&m,0));
 assert(mbox_send(&m,2,NULL,0,&s)==0&&s==1);assert(mbox_finish(&m,1));
 puts("PASS channel serialization, busy, validation, zero fill, doorbell order, stale response, sequence wrap");}
`);
for(const san of ['address,undefined','thread']){
 run('clang',['-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-I.','-pthread','-fsanitize='+san,'send-test.c','-o','send-'+san]);
 assert.match(run(join(work,'send-'+san),[]),/PASS/);
}
put('tb_axil.v',`\x60timescale 1ns/1ps
module tb;
 reg clk=0;always #5 clk=~clk;reg resetn=0;
 reg [3:0] awaddr=0,araddr=0;reg awvalid=0,wvalid=0,bready=0,arvalid=0,rready=0;
 reg [31:0] wdata=0;reg [3:0] wstrb=0;wire awready,wready,bvalid,arready,rvalid;wire [1:0] bresp,rresp;wire [31:0] rdata;
 axil_regs dut(clk,resetn,awaddr,awvalid,awready,wdata,wstrb,wvalid,wready,bresp,bvalid,bready,araddr,arvalid,arready,rdata,rresp,rvalid,rready);
 reg [31:0] model[0:3];integer i,j;reg [31:0] data;integer seed=42;
 reg bstall=0,rstall=0;reg [1:0] old_bresp,old_rresp;reg [31:0] old_rdata;
 always @(posedge clk)begin
  if(resetn)begin
   if(bstall&&(!bvalid||bresp!==old_bresp))$fatal(1,"B protocol stability");
   if(rstall&&(!rvalid||rdata!==old_rdata||rresp!==old_rresp))$fatal(1,"R protocol stability");
  end
  bstall<=resetn&&bvalid&&!bready;rstall<=resetn&&rvalid&&!rready;
  old_bresp<=bresp;old_rdata<=rdata;old_rresp<=rresp;
 end
 task address(input [3:0] a,input integer delay_n);begin
  repeat(delay_n)@(negedge clk);@(negedge clk);awaddr=a;awvalid=1;
  do @(posedge clk);while(!awready);@(negedge clk);awvalid=0;
 end endtask
 task payload(input [31:0] d,input [3:0] st,input integer delay_n);begin
  repeat(delay_n)@(negedge clk);@(negedge clk);wdata=d;wstrb=st;wvalid=1;
  do @(posedge clk);while(!wready);@(negedge clk);wvalid=0;
 end endtask
 task write_reg(input [3:0] a,input [31:0] d,input [3:0] st,input integer ad,input integer wd);begin
  fork address(a,ad);payload(d,st,wd);join
  while(!bvalid)@(negedge clk);repeat($urandom(seed)%8)@(negedge clk);
  if(bresp!==0)$fatal(1,"BRESP");bready=1;@(negedge clk);bready=0;
  for(integer k=0;k<4;k=k+1)if(st[k])model[a>>2][8*k+:8]=d[8*k+:8];
 end endtask
 task read_reg(input [3:0] a);begin
  @(negedge clk);araddr=a;arvalid=1;do @(posedge clk);while(!arready);
  @(negedge clk);arvalid=0;while(!rvalid)@(negedge clk);
  repeat($urandom(seed)%8)@(negedge clk);
  if(rresp!==0||rdata!==model[a>>2])$fatal(1,"read scoreboard");rready=1;@(negedge clk);rready=0;
 end endtask
 task reset;begin
  @(negedge clk);resetn=0;awvalid=0;wvalid=0;bready=0;arvalid=0;rready=0;
  repeat(2)@(negedge clk);resetn=1;for(integer k=0;k<4;k=k+1)model[k]=0;
 end endtask
 initial begin
  reset();for(i=0;i<16;i=i+1)begin write_reg(0,32'h12345678^i,i[3:0],i%4,(i+2)%4);read_reg(0);end
  for(i=0;i<200;i=i+1)begin
   data=$urandom(seed);j=$urandom(seed)%4;write_reg(j*4,data,$urandom(seed),$urandom(seed)%5,$urandom(seed)%5);read_reg(j*4);
  end
  address(0,0);reset();payload(32'hffffffff,15,0);reset();
  fork address(0,0);payload(32'hffffffff,15,0);join
  while(!bvalid)@(negedge clk);reset();for(i=0;i<4;i=i+1)read_reg(i*4);
  @(negedge clk);arvalid=1;araddr=0;do @(posedge clk);while(!arready);@(negedge clk);arvalid=0;
  write_reg(0,32'hdeadbeef,15,0,0);if(rdata!==0)$fatal(1,"read snapshot changed");
  rready=1;@(negedge clk);rready=0;read_reg(0);
  $display("PASS AXI-Lite 216 writes/reads, all strobes, AW/W skew, backpressure, reset, concurrent channels");$finish;
 end
 initial begin #1000000;$fatal(1,"watchdog");end
endmodule
`);
run('iverilog',['-g2012','-s','tb','-o','axil','tb_axil.v','axil_regs.v']);
assert.match(run('vvp',['axil']),/PASS AXI-Lite/);
run('verilator',['--lint-only','-Wall','-Wno-UNUSEDSIGNAL','axil_regs.v']);
put('axil_bad.v',readFileSync(join(work,'axil_regs.v'),'utf8').replace('        end else begin\n            if (s_arvalid',"        end else begin\n            if(s_rvalid && !s_rready) s_rdata <= 32'hbad;\n            if (s_arvalid"));
run('iverilog',['-g2012','-s','tb','-o','axil-bad','tb_axil.v','axil_bad.v']);
assert.match(run('vvp',['axil-bad'],{status:1}),/R protocol stability/);
// Printed programs of 11-04 must give the printed output.
const shown=text=>assert(articles['part11-04-axi.md'].includes('```text\n'+text+'```'),text);
run('iverilog',['-g2012','-s','tb','-o','regs','tb_regs.v','axil_regs.v']);
shown(run('vvp',['-n','regs']).split('\n').filter(l=>/^0x/.test(l)).join('\n')+'\n');
shown(run('bash',['run.sh']).split('\n').filter(l=>/^( |slave)/.test(l)).join('\n')+'\n');
// axi_watch.v on a 4-beat burst: a missing WLAST is the master's fault, an idle bus is not stuck.
put('tb_burst.v',`// 4-beat burst into a slave that answers after WLAST. +last=0 drops WLAST, +idle=1 sends nothing after it
module tb;
 reg clk=0,rstn=0;always #5 clk=~clk;reg awvalid=0,wvalid=0,bvalid=0;integer n=0,last=1,none=0,noresp=0;
 wire wlast=last&&n==3;
 axi_watch watch(clk,rstn,awvalid,1'b1,wvalid,1'b1,wlast,bvalid,1'b1);
 always @(posedge clk) if(rstn&&!none) begin
  if(wvalid&&wlast&&!noresp) bvalid<=1; else bvalid<=0;
  if(awvalid) awvalid<=0;
  if(wvalid) begin n<=n+1; if(n==3) wvalid<=0; end
 end
 initial begin if(!$value$plusargs("last=%d",last))last=1;if(!$value$plusargs("none=%d",none))none=0;if(!$value$plusargs("noresp=%d",noresp))noresp=0;
  repeat(2)@(negedge clk);rstn=1;if(!none)begin awvalid=1;wvalid=1;end repeat(40)@(negedge clk);$finish(0);end
endmodule
`);
run('iverilog',['-g2012','-s','tb','-o','burst','tb_burst.v','axi_watch.v']);
assert.match(run('vvp',['-n','burst','+last=0']),/master sent 4 beats, none with WLAST/);
assert.match(run('vvp',['-n','burst','+noresp=1']),/slave owes the response/);
assert.doesNotMatch(run('vvp',['-n','burst','+none=1']),/stuck/);
run('cc',['-std=c11','-O2','-Wall','-Wextra','-Werror','split_main.c','-o','split']);
shown(['0x0ff0 64 256','0 4096 256','0 4096 16'].map(a=>run(join(work,'split'),a.split(' '))).join(''));
run('cc',['-std=c11','-O2','-Wall','-Wextra','-Werror','ost_model.c','-o','ost']);shown(run(join(work,'ost'),[]));
console.log('PASS host ASan/UBSan, channel TSan, AXI-Lite simulation/lint and checker negative control');
const share=resolve(process.env.RECIPES_GUEST_SHARE??join(work,'share'));mkdirSync(share,{recursive:true});
for(const f of ['split_burst.c','split-test.c','serial-test.c','serial.c','mbox_send.c','axil_regs.v','tb_axil.v'])copyFileSync(join(work,f),join(share,f));
console.log('Evidence: '+work+'; guest fixtures: '+share);
// Runtime Linux fixtures use the real kernel API. Their device behavior is explicitly synthetic.
put('framework.c',`#include <linux/module.h>
#include <linux/platform_device.h>
#include <linux/mailbox_client.h>
#include <linux/mailbox_controller.h>
#include <linux/workqueue.h>
#include <linux/errno.h>
static struct mbox_chan channel;
static struct mbox_controller ctl;
static struct mbox_client client;
static struct delayed_work txwork;
static bool drop;
static int tx_count,rx_count,last_error,test_result=-ENODEV;
static void transmitted(struct work_struct *w){mbox_chan_txdone(&channel,0);}
static int send_data(struct mbox_chan *ch,void *data){if(!drop)schedule_delayed_work(&txwork,1);return 0;}
static void tx_done(struct mbox_client *cl,void *data,int result){++tx_count;last_error=result;}
static void rx_done(struct mbox_client *cl,void *data){if(*(u32*)data==42)++rx_count;}
static const struct mbox_chan_ops ops={.send_data=send_data};
static int probe(struct platform_device *pdev){
 int rc,token;u32 message=7,reply=42;
 INIT_DELAYED_WORK(&txwork,transmitted);
 ctl.dev=&pdev->dev;ctl.ops=&ops;ctl.chans=&channel;ctl.num_chans=1;ctl.txdone_irq=true;
 rc=mbox_controller_register(&ctl);if(rc)return test_result=rc;
 client.dev=&pdev->dev;client.tx_block=true;client.tx_tout=100;client.tx_done=tx_done;client.rx_callback=rx_done;
 rc=mbox_bind_client(&channel,&client);if(rc)goto unregister;
 if(mbox_bind_client(&channel,&client)!=-EBUSY){rc=-EINVAL;goto free;}
 token=mbox_send_message(&channel,&message);
 if(token<0||tx_count!=1||last_error||rx_count){rc=-EINVAL;goto free;}
 mbox_chan_received_data(&channel,&reply);
 if(rx_count!=1){rc=-EINVAL;goto free;}
 drop=true;client.tx_tout=20;
 token=mbox_send_message(&channel,&message);
 if(token!=-ETIME||last_error!=-ETIME||tx_count!=2){rc=-EINVAL;goto free;}
 rc=0;dev_info(&pdev->dev,"PASS real mailbox API: bind/busy, TX done separate from RX, timeout -ETIME, release\\n");
free:cancel_delayed_work_sync(&txwork);mbox_free_channel(&channel);
unregister:mbox_controller_unregister(&ctl);return test_result=rc;
}
static struct platform_driver fixture_driver={.probe=probe,.driver={.name="recipes-mailbox-api"}};
static struct platform_device *device;
static int __init start(void){int rc=platform_driver_register(&fixture_driver);if(rc)return rc;
 device=platform_device_register_simple("recipes-mailbox-api",-1,NULL,0);
 if(IS_ERR(device)){rc=PTR_ERR(device);goto fail;}
 if (!test_result) { return 0; }
 rc=test_result;platform_device_unregister(device);
fail:platform_driver_unregister(&fixture_driver);return rc;}
static void __exit stop(void){platform_device_unregister(device);platform_driver_unregister(&fixture_driver);}
module_init(start);module_exit(stop);MODULE_LICENSE("GPL");MODULE_DESCRIPTION("Boardless mailbox API fixture");
`);
const isr=articles['part11-06-mailbox.md'].match(/static irqreturn_t edu_isr[\s\S]*?\n}\n/)[0];
put('edu_echo.c',`#include <linux/module.h>
#include <linux/pci.h>
#include <linux/interrupt.h>
#include <linux/completion.h>
#include <linux/iopoll.h>
#define EDU_IRQ_STATUS 0x24
#define EDU_IRQ_RAISE 0x60
#define EDU_IRQ_ACK 0x64
struct edu {void __iomem *mmio;atomic_t hits;bool ack;struct completion done;};
${isr.replace('>= 200000','>= 8')}
static int probe(struct pci_dev *p,const struct pci_device_id *id){
 struct edu *e;int rc,irq;u32 st;unsigned i;
 rc=pcim_enable_device(p);if(rc)return rc;
 e=devm_kzalloc(&p->dev,sizeof(*e),GFP_KERNEL);if(!e)return -ENOMEM;
 e->mmio=pcim_iomap_region(p,0,"edu_echo");if(IS_ERR(e->mmio))return PTR_ERR(e->mmio);
 init_completion(&e->done);atomic_set(&e->hits,0);e->ack=true;
 writel(readl(e->mmio+EDU_IRQ_STATUS),e->mmio+EDU_IRQ_ACK);
 // Pending status can be exercised with INTx masked, independently of the IRQ handler.
 pci_intx(p,0);writel(1,e->mmio+EDU_IRQ_RAISE);writel(2,e->mmio+EDU_IRQ_RAISE);
 st=readl(e->mmio+EDU_IRQ_STATUS);if(st!=3)return -EIO;
 writel(1,e->mmio+EDU_IRQ_ACK);if(readl(e->mmio+EDU_IRQ_STATUS)!=2)return -EIO;
 writel(2,e->mmio+EDU_IRQ_ACK);
 rc=pci_alloc_irq_vectors(p,1,1,PCI_IRQ_INTX);if(rc<0)return rc;
 irq=pci_irq_vector(p,0);rc=request_irq(irq,edu_isr,IRQF_SHARED,"edu_echo",e);if(rc)goto vectors;
 pci_intx(p,1);
 for(i=0;i<100;++i){reinit_completion(&e->done);writel(1,e->mmio+EDU_IRQ_RAISE);
  if(!wait_for_completion_timeout(&e->done,HZ)){rc=-ETIMEDOUT;goto cleanup;}}
 if(atomic_read(&e->hits)!=100){rc=-EIO;goto cleanup;}
 // Negative control is capped at eight entries, not an unbounded storm.
 atomic_set(&e->hits,0);e->ack=false;reinit_completion(&e->done);writel(1,e->mmio+EDU_IRQ_RAISE);
 rc=readl_poll_timeout(e->mmio+EDU_IRQ_STATUS,st,!st,1000,1000000);
 if(!rc&&atomic_read(&e->hits)!=8)rc=-EIO;
 if(!rc)dev_info(&p->dev,"PASS 100 IRQ echo completions, subset W1C, deferred ack capped at 8 entries\\n");
cleanup:pci_intx(p,0);writel(readl(e->mmio+EDU_IRQ_STATUS),e->mmio+EDU_IRQ_ACK);free_irq(irq,e);
vectors:pci_free_irq_vectors(p);return rc;
}
static const struct pci_device_id ids[]={{PCI_DEVICE(0x1234,0x11e8)},{}};
MODULE_DEVICE_TABLE(pci,ids);
static struct pci_driver echo_driver={.name="edu_echo",.id_table=ids,.probe=probe};
module_pci_driver(echo_driver);MODULE_LICENSE("GPL");MODULE_DESCRIPTION("Bounded EDU mailbox echo fixture");
`);
put('send_compile.c','#include "mbox_send.c"\n#include <linux/module.h>\nMODULE_LICENSE("GPL");\nMODULE_DESCRIPTION("Compile article mailbox sender against real kernel headers");\n');
put('Makefile','obj-m += edu_echo.o framework.o send_compile.o\n');
for(const f of ['framework.c','edu_echo.c','send_compile.c','Makefile'])copyFileSync(join(work,f),join(share,f));

run('clang',['-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','ost_model.c','-o','ost']);
const ost=run(join(work,'ost'),[]);
assert.deepEqual([...ost.matchAll(/: (\d+) cycles/g)].map(m=>Number(m[1])),[8448,2115,543,768,288]);
console.log('PASS reproducible outstanding model: 8448/2115/543/768/288 cycles');
put('send_compile.c',`#include "mbox_send.c"
#include <linux/module.h>
static int __init verify(void){struct mbox m={0};u32 s;mutex_init(&m.lock);
 if(mbox_send(&m,0,NULL,5,&s)!=-EINVAL||mbox_finish(&m,0))return -EINVAL;
 pr_info("PASS article sender negative paths compiled against real Linux headers\\n");return 0;}
static void __exit finish(void){}
module_init(verify);module_exit(finish);MODULE_LICENSE("GPL");MODULE_DESCRIPTION("Compile and call article sender guards");
`);
put('guest-run.py',`import pathlib,subprocess,os,errno,json
base=pathlib.Path('/root/axi-mailbox');os.chdir(base)
log=open('guest-commands.log','w')
def run(*args,status=0):
 p=subprocess.run(args,text=True,capture_output=True,timeout=60);log.write('$ '+' '.join(args)+'\\n'+p.stdout+p.stderr);log.flush()
 assert p.returncode==status,(args,p.returncode,p.stdout,p.stderr)
 return p.stdout
run('uname','-a');run('gcc','--version');run('yosys','-V')
for n in ['split-test','serial-test']:
 run('gcc','-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',n+'.c','-o',n);run('./'+n)
run('iverilog','-g2012','-s','tb','-o','sim','tb_axil.v','axil_regs.v');run('vvp','sim')
run('yosys','-Q','-p','read_verilog axil_regs.v; synth -top axil_regs; check -assert; stat')
run('make','-C','/lib/modules/'+os.uname().release+'/build','M='+str(base),'W=1','C=2','modules')
p=next(p for p in pathlib.Path('/sys/bus/pci/devices').iterdir() if (p/'vendor').read_text().strip()=='0x1234' and (p/'device').read_text().strip()=='0x11e8')
assert not (p/'driver').exists();bdf=p.name
orig=run('setpci','-s',bdf,'COMMAND').strip()
bound=False
try:
 run('setpci','-s',bdf,'COMMAND=0002:0002')
 run('insmod','edu_echo.ko');bound=True
 assert 'PASS 100 IRQ echo completions' in run('dmesg')
 run('rmmod','edu_echo');bound=False
 run('insmod','framework.ko');assert 'PASS real mailbox API' in run('dmesg');run('rmmod','framework')
 run('insmod','send_compile.ko');run('rmmod','send_compile')
 run('modprobe','uio_pci_generic')
 pathlib.Path('/sys/bus/pci/drivers/uio_pci_generic/new_id').write_text('1234 11e8')
 assert (p/'driver').resolve().name=='uio_pci_generic';bound=True
 u=next((p/'uio').iterdir()).name;sysu=pathlib.Path('/sys/class/uio')/u
 assert int((sysu/'maps/map0/offset').read_text(),16)==0
 fd=os.open('/dev/'+u,os.O_RDWR|os.O_NONBLOCK)
 try:
  try:os.read(fd,1);raise AssertionError('short read allowed')
  except OSError as e:assert e.errno==errno.EINVAL
  try:os.write(fd,b'\\x01\\0\\0\\0');raise AssertionError('irqcontrol unexpectedly exists')
  except OSError as e:assert e.errno==errno.ENOSYS
 finally:os.close(fd)
 (p/'driver/unbind').write_text(bdf);bound=False
 pathlib.Path('/sys/bus/pci/drivers/uio_pci_generic/remove_id').write_text('1234 11e8')
 assert not (p/'driver').exists()
finally:
 if bound and (p/'driver').exists():(p/'driver/unbind').write_text(bdf)
 run('setpci','-s',bdf,'COMMAND='+orig+':0002')
run('dmesg')
print('PASS guest sanitizers/RTL/synthesis, UIO short-read and irqcontrol refusals, mailbox API + sender guards, clean unbind')
`);
for(const f of ['send_compile.c','guest-run.py','ost_model.c'])copyFileSync(join(work,f),join(share,f));

const layout=[...articles['part11-06-mailbox.md'].matchAll(/^```c\n([\s\S]*?)^```/gm)].map(m=>m[1]).find(s=>s.includes('struct mbox_regs'));
put('layout.c',layout+'\n_Static_assert(sizeof(struct mbox_regs)==0x40,"size");\nint main(void){return 0;}\n');
run('clang',['-std=c11','-Wall','-Wextra','-Werror','layout.c','-o','layout']);run(join(work,'layout'),[]);
const leaf=articles['part11-05-ps-pl-communication.md'].match(/^```dts\n([\s\S]*?)^```/m)[1];
put('accel.dts',`/dts-v1/;
/ { #address-cells=<1>; #size-cells=<1>;
intc: interrupt-controller@100000 { compatible="arm,cortex-a9-gic"; interrupt-controller; #interrupt-cells=<3>; #address-cells=<0>; reg=<0x100000 0x1000>,<0x101000 0x1000>; };
${leaf}
};
`);
run('dtc',['-I','dts','-O','dtb','-o','accel.dtb','accel.dts']);
assert.equal(run('fdtget',['-t','x','accel.dtb','/my_accel@40000000','reg']).trim(),'40000000 1000');
assert.equal(run('fdtget',['-t','x','accel.dtb','/my_accel@40000000','interrupts']).trim(),'0 1d 4');
console.log('PASS register layout and compiled DTS address/interrupt cells');
