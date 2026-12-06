#!/usr/bin/env node
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
const source=process.env.LINUX_ARTICLE_SOURCE??'/Users/hawk/Workspaces/code-review-sources/linux-v6.12';
const lab=resolve(process.env.PCIE_REVIEW_WORK??'/private/tmp/pcie-review-20261201/ch04-05-07');mkdirSync(lab,{recursive:true});
const read=p=>readFileSync(join(source,p),'utf8');
function func(s,name){const start=s.search(new RegExp('^(?:static )?(?:inline )?(?:int|u64|pci_ers_result_t) '+name+'\\(','m'));assert.ok(start>=0,name);const brace=s.indexOf('{',start);let depth=1,i=brace+1;for(;depth;i++){if(s[i]==='{')depth++;if(s[i]==='}')depth--;assert.ok(i<s.length);}return s.slice(start,i);}
function run(exe,args){const r=spawnSync(exe,args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,r.stderr||r.stdout);return r.stdout;}
function check(name,c){const file=join(lab,name+'.c'),exe=join(lab,name);writeFileSync(file,c);run('clang',['-std=c11','-Wall','-Wextra','-Werror','-Wno-unused-parameter','-fsanitize=address,undefined','-fno-omit-frame-pointer',file,'-o',exe]);const output=run(exe,[]);writeFileSync(join(lab,name+'.log'),output);console.log(output.trim());}
const regs=join(source,'include/uapi/linux/pci_regs.h');
const common=`#include <assert.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <errno.h>
#include "${regs}"
typedef uint64_t u64;typedef uint32_t u32;typedef uint16_t u16;
`;
const header=read('include/linux/pci.h');
const ers=header.match(/enum pci_ers_result \{[\s\S]*?\n\};/)[0];
const recovery=read('drivers/pci/pcie/err.c').slice(read('drivers/pci/pcie/err.c').indexOf('static pci_ers_result_t merge_result'));
check('recovery',common+`
#define __force
typedef unsigned int pci_ers_result_t;
${ers}
typedef enum {pci_channel_io_normal=1,pci_channel_io_frozen,pci_channel_io_perm_failure} pci_channel_state_t;
struct pci_dev;struct pci_bus {struct pci_dev **devices;int count;};
struct device {int unused;};
struct pci_error_handlers {pci_ers_result_t (*error_detected)(struct pci_dev*,pci_channel_state_t);pci_ers_result_t (*mmio_enabled)(struct pci_dev*);pci_ers_result_t (*slot_reset)(struct pci_dev*);void (*resume)(struct pci_dev*);};
struct pci_driver {const struct pci_error_handlers *err_handler;};
struct pci_dev {struct device dev;struct pci_driver *driver;unsigned hdr_type;int type;bool disconnected,reject_state;pci_channel_state_t error_state;struct pci_bus *bus,*subordinate;struct pci_dev *upstream;};
struct pci_host_bridge {bool native_aer;};
static struct pci_host_bridge host={true};static int pcie_ports_native,pm_gets,puts_count,clears,resets,detected,mmios,slots,resumes;static struct pci_dev *reset_target;static pci_channel_state_t seen_state;
static pci_ers_result_t detect_vote,mmio_vote,slot_vote,reset_vote;
static void device_lock(struct device*d){}static void device_unlock(struct device*d){}
static bool pci_dev_is_disconnected(struct pci_dev*d){return d->disconnected;}
static bool pci_dev_set_io_state(struct pci_dev*d,pci_channel_state_t state){if(d->reject_state)return false;d->error_state=state;return true;}
#define pci_info(...) ((void)0)
#define pci_warn(...) ((void)0)
#define pci_dbg(...) ((void)0)
static void pci_uevent_ers(struct pci_dev*d,pci_ers_result_t v){}
static void pm_runtime_get_sync(struct device*d){pm_gets++;}static void pm_runtime_put(struct device*d){puts_count++;}
static void pci_walk_bus(struct pci_bus*b,int(*cb)(struct pci_dev*,void*),void*x){for(int i=0;i<b->count;i++)cb(b->devices[i],x);}
static int pci_pcie_type(struct pci_dev*d){return d->type;}
static struct pci_host_bridge *pci_find_host_bridge(struct pci_bus*b){return &host;}
static struct pci_dev *pci_upstream_bridge(struct pci_dev*d){return d->upstream;}
static void pcie_clear_device_status(struct pci_dev*d){clears++;}static void pci_aer_clear_nonfatal_status(struct pci_dev*d){clears++;}
${recovery}
static pci_ers_result_t on_detect(struct pci_dev*d,pci_channel_state_t s){detected++;seen_state=s;return detect_vote;}
static pci_ers_result_t on_mmio(struct pci_dev*d){mmios++;return mmio_vote;}
static pci_ers_result_t on_slot(struct pci_dev*d){slots++;return slot_vote;}
static void on_resume(struct pci_dev*d){resumes++;}
static pci_ers_result_t on_reset(struct pci_dev*d){resets++;reset_target=d;return reset_vote;}
static void init(void){pm_gets=puts_count=clears=resets=detected=mmios=slots=resumes=0;detect_vote=PCI_ERS_RESULT_CAN_RECOVER;mmio_vote=slot_vote=reset_vote=PCI_ERS_RESULT_RECOVERED;host.native_aer=true;pcie_ports_native=0;reset_target=NULL;}
int main(void){
 struct pci_error_handlers callbacks={on_detect,on_mmio,on_slot,on_resume};struct pci_driver driver={&callbacks};
 struct pci_dev endpoint={.driver=&driver,.hdr_type=0,.type=PCI_EXP_TYPE_ENDPOINT};struct pci_dev *nodes[]={&endpoint};struct pci_bus bus={nodes,1};
 struct pci_dev bridge={.hdr_type=PCI_HEADER_TYPE_BRIDGE,.type=PCI_EXP_TYPE_ROOT_PORT,.subordinate=&bus};endpoint.bus=&bus;endpoint.upstream=&bridge;bridge.bus=&bus;
 unsigned checks=0;
 init();assert(pcie_do_recovery(&endpoint,pci_channel_io_normal,on_reset)==PCI_ERS_RESULT_RECOVERED);assert(detected==1&&mmios==1&&slots==0&&resumes==1&&resets==0&&clears==2&&pm_gets==puts_count);checks++;
 init();mmio_vote=PCI_ERS_RESULT_NEED_RESET;assert(pcie_do_recovery(&endpoint,pci_channel_io_normal,on_reset)==PCI_ERS_RESULT_RECOVERED);assert(slots==1&&resumes==1&&resets==0);checks++;
 init();detect_vote=PCI_ERS_RESULT_NEED_RESET;assert(pcie_do_recovery(&endpoint,pci_channel_io_normal,on_reset)==PCI_ERS_RESULT_RECOVERED);assert(mmios==0&&slots==1&&resets==0);checks++;
 init();assert(pcie_do_recovery(&endpoint,pci_channel_io_frozen,on_reset)==PCI_ERS_RESULT_RECOVERED);assert(resets==1&&reset_target==&bridge&&seen_state==pci_channel_io_frozen&&resumes==1);checks++;
 init();reset_vote=PCI_ERS_RESULT_DISCONNECT;assert(pcie_do_recovery(&endpoint,pci_channel_io_frozen,on_reset)!=PCI_ERS_RESULT_RECOVERED);assert(resets==1&&resumes==0&&clears==0&&pm_gets==puts_count);checks++;
 init();detect_vote=PCI_ERS_RESULT_DISCONNECT;assert(pcie_do_recovery(&endpoint,pci_channel_io_normal,on_reset)==PCI_ERS_RESULT_DISCONNECT);assert(resumes==0&&pm_gets==puts_count);checks++;
 init();endpoint.driver=NULL;assert(pcie_do_recovery(&endpoint,pci_channel_io_frozen,on_reset)==PCI_ERS_RESULT_NO_AER_DRIVER);assert(resets==1&&resumes==0);checks++;
 init();bus.count=0;assert(pcie_do_recovery(&bridge,pci_channel_io_normal,on_reset)==PCI_ERS_RESULT_RECOVERED);assert(detected==0&&resets==0);checks++;
 init();bridge.subordinate=NULL;assert(pcie_do_recovery(&bridge,pci_channel_io_normal,on_reset)==PCI_ERS_RESULT_RECOVERED);assert(detected==0&&resumes==0);checks++;
 bridge.subordinate=&bus;bus.count=1;endpoint.driver=&driver;
 init();slot_vote=PCI_ERS_RESULT_DISCONNECT;detect_vote=PCI_ERS_RESULT_NEED_RESET;assert(pcie_do_recovery(&endpoint,pci_channel_io_normal,on_reset)==PCI_ERS_RESULT_DISCONNECT);assert(resumes==0);checks++;
 init();host.native_aer=false;assert(pcie_do_recovery(&endpoint,pci_channel_io_normal,on_reset)==PCI_ERS_RESULT_RECOVERED&&clears==0);checks++;
 init();host.native_aer=false;pcie_ports_native=1;assert(pcie_do_recovery(&endpoint,pci_channel_io_normal,on_reset)==PCI_ERS_RESULT_RECOVERED&&clears==2);checks++;
 for(int type=0;type<4;type++){init();bridge.type=(int[]){PCI_EXP_TYPE_ROOT_PORT,PCI_EXP_TYPE_DOWNSTREAM,PCI_EXP_TYPE_RC_EC,PCI_EXP_TYPE_RC_END}[type];bridge.subordinate=NULL;assert(pcie_do_recovery(&bridge,pci_channel_io_frozen,on_reset)==PCI_ERS_RESULT_RECOVERED&&reset_target==&bridge);checks++;}
 assert(merge_result(PCI_ERS_RESULT_CAN_RECOVER,PCI_ERS_RESULT_NONE)==PCI_ERS_RESULT_CAN_RECOVER);
 assert(merge_result(PCI_ERS_RESULT_NEED_RESET,PCI_ERS_RESULT_NO_AER_DRIVER)==PCI_ERS_RESULT_NO_AER_DRIVER);
 printf("PASS %u actual pcie_do_recovery cases including missing endpoint callback vs bridge/empty subtree, frozen reset, failure/no-resume, and native status cleanup\\n",checks);
}
`);
const resize=func(read('drivers/pci/setup-res.c'),'pci_resize_resource');
check('resize',common+`
#define ENOTSUPP ENOTSUP
#define IORESOURCE_UNSET 0x20000000
#define BIT(n) (1u<<(n))
struct resource {u64 start,end;unsigned long flags;};struct pci_dev;struct pci_bus {struct pci_dev *self;};struct pci_dev {struct resource resource[6];struct pci_bus *bus;};struct pci_host_bridge {bool preserve_config;};
static struct pci_host_bridge host;static u16 command;static u32 possible;static int current,set_error,assign_error,sets,assigns,chosen;
static struct pci_host_bridge *pci_find_host_bridge(struct pci_bus*b){return &host;}
static int pci_read_config_word(struct pci_dev*d,int pos,u16*v){assert(pos==PCI_COMMAND);*v=command;return 0;}
static u32 pci_rebar_get_possible_sizes(struct pci_dev*d,int n){return possible;}
static int pci_rebar_get_current_size(struct pci_dev*d,int n){return current;}
static int pci_rebar_set_size(struct pci_dev*d,int n,int size){sets++;chosen=size;return set_error;}
static int pci_reassign_bridge_resources(struct pci_dev*d,unsigned long f){assigns++;return assign_error;}
${func(read('drivers/pci/pci.h'),'pci_rebar_size_to_bytes')}
${resize}
typedef uint64_t u64;
${func(read('drivers/pci/probe.c'),'pci_size')}
int main(void){
 struct pci_dev parent={0};struct pci_bus bus={.self=&parent};struct pci_dev d={.bus=&bus};unsigned checks=0;
 for(int scenario=0;scenario<10;scenario++){
  host.preserve_config=false;command=0;possible=0x1c0;current=7;set_error=assign_error=sets=assigns=0;bus.self=&parent;d.resource[0]=(struct resource){.start=0,.end=(1ULL<<27)-1,.flags=IORESOURCE_UNSET};
  int expected=0;
  switch(scenario){case 0:host.preserve_config=true;expected=-ENOTSUP;break;case 1:d.resource[0].flags=0;expected=-EBUSY;break;case 2:command=PCI_COMMAND_MEMORY;expected=-EBUSY;break;case 3:possible=0;expected=-ENOTSUP;break;case 4:possible=1;expected=-EINVAL;break;case 5:current=-ENODEV;expected=-ENODEV;break;case 6:set_error=-EIO;expected=-EIO;break;case 7:assign_error=-ENOSPC;expected=-ENOSPC;break;case 9:bus.self=NULL;break;}
  assert(pci_resize_resource(&d,0,6)==expected);
  if(scenario==7)assert(sets==2&&chosen==7&&d.resource[0].end==((1ULL<<27)-1));
  if(scenario>=8)assert(sets==1&&chosen==6&&d.resource[0].end==((1ULL<<26)-1)&&assigns==(scenario==8));checks++;
 }
 for(int s=0;s<32;s++)assert(pci_rebar_size_to_bytes(s)==1048576ULL*(1ULL<<s));
 assert(pci_size(0x10600000,0xfff00000,0xfffffff0)==0x100000);
 assert(pci_size(0x10000000,0xffffffffffffc000ULL,0xfffffffffffffff0ULL)==0x4000);
 assert(pci_size(0,0,0xfffffff0)==0);
 printf("PASS %u actual ReBAR resize paths, rollback/root-bus cases,32 size encodings and upstream BAR sizing masks\\n",checks);
}
`);
const irqFlags=['PCI_IRQ_INTX','PCI_IRQ_MSI','PCI_IRQ_MSIX','PCI_IRQ_AFFINITY'].map(n=>header.match(new RegExp('^#define '+n+'\\s+[^\\n]+','m'))[0]).join('\n');
check('irq',common+`
${irqFlags}
struct irq_affinity {int unused;};struct pci_dev {int irq;};static int xr,mr,xc,mc,ic;
#define WARN_ON(x) (!!(x))
static int __pci_enable_msix_range(struct pci_dev*d,void*t,unsigned lo,unsigned hi,struct irq_affinity*a,unsigned f){xc++;return xr;}
static int __pci_enable_msi_range(struct pci_dev*d,unsigned lo,unsigned hi,struct irq_affinity*a){mc++;return mr;}
static void irq_create_affinity_masks(int n,struct irq_affinity*a){}
static void pci_intx(struct pci_dev*d,int on){assert(on==1);ic++;}
${func(read('drivers/pci/msi/api.c'),'pci_alloc_irq_vectors_affinity')}
int main(void){struct pci_dev d;unsigned checks=0;
 for(unsigned flags=0;flags<16;flags++)for(unsigned lo=1;lo<=3;lo++)for(int has=0;has<2;has++)for(int x=0;x<3;x++)for(int m=0;m<3;m++){
  int values[]={-ENOSPC,(int)lo,4};xr=values[x];mr=values[m];xc=mc=ic=0;d.irq=has?50:0;
  int expected=-ENOSPC,ex=0,em=0,ei=0;
  if(flags&PCI_IRQ_MSIX){ex=1;expected=xr;}
  if(expected<=0&&(flags&PCI_IRQ_MSI)){em=1;expected=mr;}
  if(expected<=0&&(flags&PCI_IRQ_INTX)&&lo==1&&d.irq){ei=1;expected=1;}
  assert(pci_alloc_irq_vectors_affinity(&d,lo,4,flags,NULL)==expected&&xc==ex&&mc==em&&ic==ei);checks++;
 }
 printf("PASS %u actual PCI IRQ allocator selection/fallback cases with contract-valid simulated backend results\\n",checks);
}
`);
console.log('Host fixtures simulate kernel objects, callbacks, config reads, allocators and bridge assignment. No full kernel ABI/build or physical ReBAR/DPC/IRQ test. Guest results are recorded separately.');
const article4=readFileSync('src/content/blog/embedded/hardware/pcie/chapter04-bar-mmio.md','utf8');
const sizingExcerpt=article4.match(/```c\n([\s\S]*?)\n```/)[1];
assert.ok(read('drivers/pci/probe.c').includes(sizingExcerpt),'article BAR excerpt unchanged from upstream');
const igb=read('drivers/net/ethernet/intel/igb/igb_main.c');
const excerpt=igb.match(/static const struct pci_error_handlers igb_err_handler = \{[\s\S]*?\n\};/)[0];
assert.ok(readFileSync('src/content/blog/embedded/hardware/pcie/chapter07-error-handling.md','utf8').includes(excerpt),'article real driver callback registration unchanged from upstream');
console.log('PASS published BAR and igb callback excerpts exactly match pinned Linux v6.12 sources');
