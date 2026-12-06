#!/usr/bin/env node
// Execute pinned upstream decision functions/macros with simulated config reads.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
const src=process.env.LINUX_ARTICLE_SOURCE??'/Users/hawk/Workspaces/code-review-sources/linux-v6.12';
const lab=resolve(process.env.PCIE_REVIEW_WORK??'/private/tmp/pcie-review-20261201/ch01-03');mkdirSync(lab,{recursive:true});
const read=p=>readFileSync(join(src,p),'utf8');
const probe=read('drivers/pci/probe.c'),altera=read('drivers/pci/controller/pcie-altera.c');
function func(s,name){const start=s.search(new RegExp('^(?:static )?(?:int|bool) '+name+'\\(','m'));assert.ok(start>=0,name);const begin=s.indexOf('{',start);let depth=1,i=begin+1;for(;depth;i++){if(s[i]==='{')depth++;if(s[i]==='}')depth--;assert.ok(i<s.length);}return s.slice(start,i);}
const tlp=altera.slice(altera.indexOf('#define TLP_FMTTYPE_CFGRD0'),altera.indexOf('#define TLP_LOOP'));
const ecam=read('include/linux/pci-ecam.h');
const macros=ecam.slice(ecam.indexOf('#define PCIE_ECAM_BUS_SHIFT'),ecam.indexOf('/*\n * struct to hold'));
const bandwidth=read('drivers/pci/pci.h').match(/^#define PCIE_SPEED2MBS_ENC\(speed\)[\s\S]*?\n\t 0\)/m)?.[0];assert.ok(bandwidth);
const regs=join(src,'include/uapi/linux/pci_regs.h');
const code=`#include <assert.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include "${regs}"
typedef uint32_t u32;typedef uint16_t u16;typedef uint8_t u8;
#define CONFIG_PCI_IOV 1
#define PCIBIOS_SUCCESSFUL 0
#define PCI_POSSIBLE_ERROR(v) ((v)==UINT32_MAX)
#define PCI_CLASS_BRIDGE_HOST 0x0600
#define PCI_BUS_FLAGS_NO_EXTCFG 1
#define PCI_DEVID(b,d) ((((unsigned)(b))<<8)|(d))
struct pci_bus {unsigned bus_flags;};
struct pci_dev {bool is_virtfn,pcie,alias,pcix;unsigned class;struct pci_bus *bus;};
static int read_status,read_count;static u32 config_value;
static int pci_read_config_dword(struct pci_dev*d,int pos,u32*v){(void)d;(void)pos;read_count++;*v=config_value;return read_status;}
static bool pci_ext_cfg_is_aliased(struct pci_dev*d){return d->alias;}
static bool pci_is_pcie(struct pci_dev*d){return d->pcie;}
static int pci_find_capability(struct pci_dev*d,int id){assert(id==PCI_CAP_ID_PCIX);return d->pcix?0x40:0;}
${func(probe,'pci_cfg_space_size_ext')}
${func(probe,'pci_cfg_space_size')}
static u32 vendor_value;static int bus_read_status,rrs_calls;static bool rrs_result;
static int pci_bus_read_config_dword(struct pci_bus*b,int devfn,int pos,u32*v){(void)b;(void)devfn;assert(pos==PCI_VENDOR_ID);*v=vendor_value;return bus_read_status;}
static bool pci_bus_rrs_vendor_id(u32 v){return (v&65535)==1;}
static bool pci_bus_wait_rrs(struct pci_bus*b,int d,u32*v,int timeout){(void)b;(void)d;(void)v;assert(timeout==100);rrs_calls++;return rrs_result;}
${func(probe,'pci_bus_generic_read_dev_vendor_id')}
struct altera_pcie;
struct altera_ops {int (*rp_read_cfg)(struct altera_pcie*,int,int,u32*);};
struct altera_data {struct altera_ops *ops;};
struct altera_pcie {unsigned root_bus_nr;struct altera_data *pcie_data;};
#define DWORD_MASK 3
static unsigned last_where,last_be;static int tlp_status;
static int tlp_cfg_dword_read(struct altera_pcie*p,u8 b,unsigned d,int w,u8 be,u32*v){(void)p;(void)b;(void)d;last_where=w;last_be=be;*v=0x12345678;return tlp_status;}
${func(altera,'_altera_pcie_cfg_read')}
${tlp}
${macros}
enum {PCIE_SPEED_2_5GT,PCIE_SPEED_5_0GT,PCIE_SPEED_8_0GT,PCIE_SPEED_16_0GT,PCIE_SPEED_32_0GT,PCIE_SPEED_64_0GT};
${bandwidth}
int main(void){
 struct pci_bus bus={0};struct pci_dev d={.bus=&bus};unsigned checks=0;
 // VF bypass precedes NO_EXTCFG and never attempts a config read.
 d.is_virtfn=true;bus.bus_flags=PCI_BUS_FLAGS_NO_EXTCFG;read_status=1;config_value=UINT32_MAX;
 assert(pci_cfg_space_size(&d)==4096&&read_count==0);checks++;
 d.is_virtfn=false;assert(pci_cfg_space_size(&d)==256&&read_count==0);checks++;bus.bus_flags=0;
 for(int mode=0;mode<4;mode++)for(int error=0;error<2;error++)for(int alias=0;alias<2;alias++)for(int invalid=0;invalid<2;invalid++){
  d.pcie=mode==0;d.class=mode==1?PCI_CLASS_BRIDGE_HOST<<8:0;d.pcix=mode==2;d.alias=alias;
  read_status=error;config_value=invalid?UINT32_MAX:(mode==2?PCI_X_STATUS_266MHZ:0);read_count=0;
  int expected=mode==3?256:(!error&&!alias&&!invalid?4096:256);
  assert(pci_cfg_space_size(&d)==expected);assert(read_count==(mode==3?0:mode==2?2:1));checks++;
 }
 d.pcie=false;d.class=0;d.pcix=true;d.alias=false;read_status=0;config_value=PCI_X_STATUS_533MHZ;assert(pci_cfg_space_size(&d)==4096);checks++;
 config_value=0;assert(pci_cfg_space_size(&d)==256);checks++;
 u32 absent[]={UINT32_MAX,0,0x0000ffff,0xffff0000};
 for(unsigned i=0;i<4;i++){vendor_value=absent[i];assert(!pci_bus_generic_read_dev_vendor_id(&bus,0,&config_value,100));checks++;}
 vendor_value=0x10d38086;assert(pci_bus_generic_read_dev_vendor_id(&bus,0,&config_value,100));checks++;
 bus_read_status=1;assert(!pci_bus_generic_read_dev_vendor_id(&bus,0,&config_value,100));bus_read_status=0;checks++;
 vendor_value=0xffff0001;rrs_result=false;assert(!pci_bus_generic_read_dev_vendor_id(&bus,0,&config_value,100));rrs_result=true;assert(pci_bus_generic_read_dev_vendor_id(&bus,0,&config_value,100)&&rrs_calls==2);checks+=2;
 for(unsigned b=0;b<256;b++)for(unsigned f=0;f<256;f++){
  assert(PCIE_ECAM_OFFSET(b,f,0xffc)==b*1048576u+f*4096u+4092u);
  assert(TLP_CFG_DW2(b,f,0x100)==b*16777216u+f*65536u+256u);
 }
 struct {unsigned root_bus_nr;} port={.root_bus_nr=0};
 assert(TLP_CFG_DW0(&port,TLP_FMTTYPE_CFGRD0)==0x04000001);
 assert(TLP_CFG_DW0(&port,TLP_FMTTYPE_CFGWR1)==0x45000001);
 assert(TLP_CFG_DW1((&port),0x1d,15)==0x00001d0f);
 assert(TLP_CFG_DW2(7,0,0x100)==0x07000100);
 struct altera_ops ops={0};struct altera_data data={.ops=&ops};struct altera_pcie pcie={.root_bus_nr=0,.pcie_data=&data};
 unsigned byte_checks=0;
 for(unsigned off=0;off<4096;off++)for(unsigned size=1;size<=4;size*=2){
  if(off%size)continue;
  u32 value=0;assert(_altera_pcie_cfg_read(&pcie,1,0,off,size,&value)==0);
  unsigned expected_value=0;
  for(unsigned i=0;i<size;i++)expected_value|=((0x12345678u>>(8*((off%4)+i)))&255)<<(8*i);
  assert(value==expected_value&&last_where==off-off%4&&last_be==((1u<<size)-1)<<(off%4));byte_checks++;
 }
 tlp_status=7;u32 value;assert(_altera_pcie_cfg_read(&pcie,1,0,0x100,1,&value)==7);
 int expected[]={2000,4000,7876,15753,31507,64000};
 for(int s=0;s<6;s++)assert(PCIE_SPEED2MBS_ENC(s)==expected[s]);assert(PCIE_SPEED2MBS_ENC(99)==0);
 printf("PASS %u config-size/vendor-response decisions; 65536 BDF ECAM/TLP targets; %u actual Altera 1/2/4-byte config reads and error propagation; six upstream bandwidth cases and unknown speed\\n",checks,byte_checks);
}
`;
writeFileSync(join(lab,'host.c'),code);
function run(exe,args){const r=spawnSync(exe,args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,r.stderr||r.stdout);return r.stdout;}
run('clang',['-std=c11','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','-fno-omit-frame-pointer',join(lab,'host.c'),'-o',join(lab,'host')]);
const result=run(join(lab,'host'),[]);writeFileSync(join(lab,'host.log'),result);console.log(result.trim());
// Existence is a separate check from the executed semantics above. Account for
// explicitly newer definitions without pretending they exist in Linux v6.12.
const sourceTexts=[];
function collect(dir){for(const entry of readdirSync(dir,{withFileTypes:true})){const p=join(dir,entry.name);if(entry.isDirectory())collect(p);else if(/\.[ch]$/.test(entry.name))sourceTexts.push(readFileSync(p,'utf8'));}}
for(const sub of ['drivers/pci','include/linux','include/uapi/linux'])collect(join(src,sub));
for(const name of ['pcie.c','pcie_aer.c','pcie_regs.h','pciutils-header.h'])sourceTexts.push(readFileSync(join(lab,name),'utf8'));
const tokens=s=>new Set(s.match(/\b[A-Za-z_][A-Za-z_0-9]*\b/g));
const baseline=tokens(sourceTexts.join('\n')),newer=tokens(readFileSync(join(lab,'linux-v7.4-rc3-pci_regs.h'),'utf8'));
const explicitlyNew=new Set(['PCI_ERR_CAP_TLP_LOG_FLIT','PCI_ERR_CAP_TLP_LOG_SIZE','PCI_EXP_FLAGS_FLIT']);
const symbols={};let checks=0;
for(const name of ['chapter01-fundamentals.md','chapter02-tlp.md','chapter03-config-space.md']){
 const s=readFileSync(join('src/content/blog/embedded/hardware/pcie',name),'utf8');
 const names=[...new Set([...s.matchAll(/\bPCI_[A-Z][A-Z_0-9]*\b/g),...s.matchAll(/\b(?:pci|pcie)_[a-z_]+(?=\()/g)].map(m=>m[0]).filter(n=>!n.endsWith('_')))];
 const old=[],recent=[];
 for(const n of names){if(baseline.has(n))old.push(n);else{assert.ok(explicitlyNew.has(n)&&newer.has(n),name+': missing '+n);recent.push(n);}checks++;}
 symbols[name]={pinnedLinuxQemuPciutils:old.sort(),explicitLinuxV7_4_rc3Only:recent.sort()};
}
writeFileSync(join(lab,'symbols.json'),JSON.stringify({scope:'Identifier existence only; semantic checks reported separately',checks,symbols},null,2)+'\n');
console.log('PASS '+checks+' cited identifiers in explicitly scoped source versions');
console.log('Actual Linux v6.12 functions/macros; simulated config reads and alias predicate. Not a kernel ABI/build test or a physical PCIe test.');
