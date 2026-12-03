#!/usr/bin/env node
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
const source=process.env.LINUX_ARTICLE_SOURCE??'/Users/hawk/Workspaces/code-review-sources/linux-v6.12';
const lab=resolve(process.env.PCIE_REVIEW_WORK??'/private/tmp/pcie-review-20261201/ch08-10');mkdirSync(lab,{recursive:true});
const read=p=>readFileSync(join(source,p),'utf8');
function func(s,name){const re=new RegExp('^(?:static )?(?:inline )?(?:const struct pci_device_id \\*|int)\\s*'+name+'\\(','m');const start=s.search(re);assert.ok(start>=0,name);const brace=s.indexOf('{',start);let depth=1,i=brace+1;for(;depth;i++){if(s[i]==='{')depth++;if(s[i]==='}')depth--;assert.ok(i<s.length);}return s.slice(start,i);}
const regs=join(source,'include/uapi/linux/pci_regs.h');
const common=`#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include "${regs}"
typedef uint16_t u16;typedef uint32_t u32;
`;
function check(name,code){const c=join(lab,name+'.c'),exe=join(lab,name);writeFileSync(c,code);let r=spawnSync('clang',['-std=c11','-Wall','-Wextra','-Werror','-Wno-unused-parameter','-fsanitize=address,undefined','-fno-omit-frame-pointer',c,'-o',exe],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);r=spawnSync(exe,[],{encoding:'utf8',timeout:30000});assert.equal(r.status,0,r.stderr);writeFileSync(join(lab,name+'.log'),r.stdout);console.log(r.stdout.trim());}
const pci=read('drivers/pci/pci.c');
check('retrain',common+`
struct pci_dev {bool clear_retrain_link;};static unsigned long jiffies;static u16 sequence[16];static int reads,sets,clears,status_writes;
#define PCIE_LINK_RETRAIN_TIMEOUT_MS 3
#define msecs_to_jiffies(x) (x)
#define time_before(a,b) ((a)<(b))
static void msleep(int n){jiffies+=n;}
static int pcie_capability_read_word(struct pci_dev*p,int reg,u16*v){assert(reg==PCI_EXP_LNKSTA);*v=sequence[reads<15?reads:15];reads++;return 0;}
static void pcie_capability_set_word(struct pci_dev*p,int r,u16 v){assert(r==PCI_EXP_LNKCTL&&v==PCI_EXP_LNKCTL_RL);sets++;}
static void pcie_capability_clear_word(struct pci_dev*p,int r,u16 v){assert(r==PCI_EXP_LNKCTL&&v==PCI_EXP_LNKCTL_RL);clears++;}
static void pcie_capability_write_word(struct pci_dev*p,int r,u16 v){assert(r==PCI_EXP_LNKSTA&&v==PCI_EXP_LNKSTA_LBMS);status_writes++;}
${func(pci,'pcie_wait_for_link_status')}
${func(pci,'pcie_retrain_link')}
static void init(u16 value){jiffies=0;reads=sets=clears=status_writes=0;for(int i=0;i<16;i++)sequence[i]=value;}
int main(void){struct pci_dev d={0};unsigned checks=0;
 init(0);assert(pcie_retrain_link(&d,true)==0&&sets==1&&clears==0&&status_writes==1);checks++;
 init(0);sequence[0]=PCI_EXP_LNKSTA_LT;sequence[2]=PCI_EXP_LNKSTA_LT;assert(pcie_retrain_link(&d,true)==0&&reads==4);checks++;
 init(PCI_EXP_LNKSTA_LT);assert(pcie_retrain_link(&d,true)==-ETIMEDOUT&&sets==0&&status_writes==0);checks++;
 init(PCI_EXP_LNKSTA_LT);sequence[0]=0;assert(pcie_retrain_link(&d,true)==-ETIMEDOUT&&sets==1&&status_writes==1);checks++;
 init(PCI_EXP_LNKSTA_DLLLA);assert(pcie_retrain_link(&d,false)==0&&sets==1&&status_writes==1);checks++;
 init(0);assert(pcie_retrain_link(&d,false)==-ETIMEDOUT&&sets==1&&status_writes==1);checks++;
 init(0);d.clear_retrain_link=true;assert(pcie_retrain_link(&d,true)==0&&sets==1&&clears==1&&status_writes==1);checks++;
 printf("PASS %u actual Linux retrain paths: LT pre-wait, LT/DLLLA completion, both timeout stages, clear-RL quirk and LBMS cleanup\\n",checks);
}
`);
const driver=read('drivers/pci/pci-driver.c');
const any=driver.match(/static const struct pci_device_id pci_device_id_any = \{[\s\S]*?\n\};/)[0];
check('matching',common+`
#define PCI_ANY_ID (~0u)
struct pci_device_id {u32 vendor,device,subvendor,subdevice,class,class_mask;bool override_only;};
struct pci_dev {u32 vendor,device,subsystem_vendor,subsystem_device,class;const char *driver_override;};
struct pci_dynid {struct pci_device_id id;struct pci_dynid *next;};struct pci_dynids {int lock;struct {struct pci_dynid *first;} list;};struct pci_driver {const char *name;const struct pci_device_id *id_table;struct pci_dynids dynids;};
#define spin_lock(x) ((void)(x))
#define spin_unlock(x) ((void)(x))
#define list_for_each_entry(p,h,m) for((p)=(h)->first;(p);(p)=(p)->next)
${func(read('drivers/pci/pci.h'),'pci_match_one_device')}
${func(driver,'pci_match_id')}
${any}
${func(driver,'pci_match_device')}
int main(void){
 struct pci_dev dev={.vendor=0x1234,.device=0x11e8,.subsystem_vendor=0x1af4,.subsystem_device=0x1100,.class=0xff00};
 struct pci_device_id table[]={{.vendor=0x1234,.device=0x11e8,.subvendor=PCI_ANY_ID,.subdevice=PCI_ANY_ID},{0}};
 struct pci_driver drv={.name="edu_demo",.id_table=table};unsigned checks=0;
 assert(pci_match_device(&drv,&dev)==table);checks++;
 dev.driver_override="other";assert(!pci_match_device(&drv,&dev));checks++;
 dev.driver_override="edu_demo";assert(pci_match_device(&drv,&dev)==table);checks++;
 table[0].vendor=0xabcd;assert(pci_match_device(&drv,&dev)==&pci_device_id_any);checks++;
 dev.driver_override=NULL;assert(!pci_match_device(&drv,&dev));checks++;
 drv.id_table=NULL;assert(!pci_match_device(&drv,&dev));checks++;
 dev.driver_override="edu_demo";assert(pci_match_device(&drv,&dev)==&pci_device_id_any);checks++;
 drv.id_table=table;table[0].vendor=0x1234;table[0].override_only=true;dev.driver_override=NULL;assert(!pci_match_device(&drv,&dev));checks++;
 dev.driver_override="edu_demo";assert(pci_match_device(&drv,&dev)==table);checks++;
 struct pci_dynid dynamic={.id=table[0]};drv.dynids.list.first=&dynamic;dev.driver_override=NULL;assert(pci_match_device(&drv,&dev)==&dynamic.id);checks++;
 dev.driver_override="other";assert(!pci_match_device(&drv,&dev));checks++;
 drv.dynids.list.first=NULL;table[0].override_only=false;table[0].subvendor=0xabcd;dev.driver_override=NULL;assert(!pci_match_device(&drv,&dev));checks++;
 table[0].subvendor=PCI_ANY_ID;table[0].class=0x10000;table[0].class_mask=0xff0000;assert(!pci_match_device(&drv,&dev));checks++;
 table[0].class=dev.class;assert(pci_match_device(&drv,&dev)==table);checks++;
 printf("PASS %u actual PCI matching cases: static/dynamic precedence, name restriction, override-only, mismatching/null-table dummy ID and subsystem/class filters\\n",checks);
}
`);
console.log('Pinned Linux v6.12 function bodies, ASan/UBSan; simulated config reads, time and list/lock structures. No actual PHY training or kernel ABI/build claimed by these host tests.');
