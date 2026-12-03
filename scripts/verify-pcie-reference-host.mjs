#!/usr/bin/env node
// Check the published register table against pinned headers and execute ACS logic.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const root=process.env.PCIE_LINUX_SOURCE??'/Users/hawk/Workspaces/code-review-sources/linux-v6.12';
const lab=process.env.PCIE_REVIEW_WORK??'/private/tmp/pcie-review-20261201/ch16-18-19';mkdirSync(lab,{recursive:true});
const header=join(root,'include/uapi/linux/pci_regs.h');
const latest=process.env.PCIE_NEW_HEADER??'/private/tmp/pcie-review-20261201/ch01-03/linux-v7.4-rc3-pci_regs.h';
const text=readFileSync('src/content/blog/embedded/hardware/pcie/chapter18-register-maps.md','utf8');
const checks=[];
for(const line of text.split('\n')){
 if(!line.startsWith('|'))continue;
 const cols=line.split('|').map(x=>x.trim());const field=cols[1];const names=[...cols.slice(2).join(' ').matchAll(/`(PCI_[A-Z0-9_]+)`/g)].map(m=>m[1]);
 if(!names.length)continue;
 if(/^\d+(?::\d+)?$/.test(field)){
  const [high,lo=high]=field.split(':').map(Number);checks.push({symbol:names[0],expected:(2**(high+1)-2**lo),kind:'bit mask'});
 }else if(/^\+?0x[\da-f]+(?:\s*\/\s*\+?0x[\da-f]+)*~?$/i.test(field)){
  const offsets=[...field.matchAll(/0x[\da-f]+/gi)].map(m=>Number(m[0]));
  assert(names.length>=offsets.length,`expand shorthand symbols: ${line}`);
  offsets.forEach((expected,i)=>checks.push({symbol:names[i],expected,kind:'offset'}));
 }
}
assert(checks.length>=140,checks.length);
const extra=['PCI_ERR_UNC_IDE_CHECK','PCI_ERR_UNC_MISR_IDE'].map(n=>{const m=readFileSync(latest,'utf8').match(new RegExp('^#define\\s+'+n+'\\s+([^\\n]+)','m'));assert(m,n);return '#define '+n+' '+m[1];}).join('\n');
function fn(name){const s=readFileSync(join(root,'drivers/pci/pci.c'),'utf8');const start=s.search(new RegExp('^(?:static )?bool '+name+'\\(', 'm'));assert(start>=0,name);let end=s.indexOf('{',start)+1,d=1;for(;d;end++){if(s[end]==='{')d++;if(s[end]==='}')d--;assert(end<s.length);}return s.slice(start,end);}
const c=`#include <assert.h>\n#include <stdint.h>\n#include <stdbool.h>\n#include <stdio.h>\n#include "${header}"\n${extra}\n`+
 checks.map(x=>`_Static_assert(${x.symbol} == ${x.expected}u,"${x.symbol} ${x.kind}");`).join('\n')+String.raw`
struct pci_dev;struct pci_bus{struct pci_dev *self;bool root;};
struct pci_dev{int acs_cap,override,type;bool pcie,multifunction;uint16_t cap,ctrl;struct pci_bus *bus;};
typedef uint16_t u16;
static int pci_dev_specific_acs_enabled(struct pci_dev *p,u16 flags){(void)flags;return p->override;}
static bool pci_is_pcie(struct pci_dev *p){return p->pcie;}
static int pci_pcie_type(struct pci_dev *p){return p->type;}
static bool pci_is_root_bus(struct pci_bus *p){return p->root;}
static int pci_read_config_word(struct pci_dev *p,int off,u16 *v){assert(off==p->acs_cap+PCI_ACS_CAP||off==p->acs_cap+PCI_ACS_CTRL);*v=off==p->acs_cap+PCI_ACS_CAP?p->cap:p->ctrl;return 0;}
`+fn('pci_acs_flags_enabled')+'\n'+fn('pci_acs_enabled')+'\n'+fn('pci_acs_path_enabled')+String.raw`
int main(void){
 struct pci_bus bus={.root=true};struct pci_dev p={.acs_cap=0x148,.override=-1,.type=PCI_EXP_TYPE_ROOT_PORT,.pcie=true,.cap=0x5f,.ctrl=0x1d,.bus=&bus};
 assert(pci_acs_enabled(&p,PCI_ACS_SV|PCI_ACS_RR|PCI_ACS_CR|PCI_ACS_UF));
 assert(!pci_acs_enabled(&p,PCI_ACS_TB));
 p.cap=0;p.ctrl=0;assert(pci_acs_enabled(&p,PCI_ACS_RR));assert(!pci_acs_enabled(&p,PCI_ACS_EC));
 p.acs_cap=0;assert(!pci_acs_enabled(&p,PCI_ACS_RR));
 p.type=PCI_EXP_TYPE_ENDPOINT;assert(pci_acs_enabled(&p,PCI_ACS_RR));
 p.multifunction=true;assert(!pci_acs_enabled(&p,PCI_ACS_RR));
 p.pcie=false;assert(!pci_acs_enabled(&p,0));
 p.override=1;assert(pci_acs_enabled(&p,PCI_ACS_RR));
 p.override=0;assert(!pci_acs_enabled(&p,0));
 p.override=-1;p.pcie=true;p.type=PCI_EXP_TYPE_PCIE_BRIDGE;assert(!pci_acs_enabled(&p,0));
 p.type=PCI_EXP_TYPE_RC_EC;assert(!pci_acs_enabled(&p,0));
 p.type=PCI_EXP_TYPE_ENDPOINT;p.multifunction=false;
 assert(pci_acs_path_enabled(&p,NULL,PCI_ACS_RR));assert(!pci_acs_path_enabled(&p,&p,PCI_ACS_RR));
 struct pci_dev child={.override=-1,.pcie=true,.type=PCI_EXP_TYPE_ENDPOINT};struct pci_bus below={.self=&p};child.bus=&below;
 assert(pci_acs_path_enabled(&child,&child,PCI_ACS_RR));
 p.type=PCI_EXP_TYPE_DOWNSTREAM;p.acs_cap=0;assert(!pci_acs_path_enabled(&child,NULL,PCI_ACS_RR));
 puts("PASS 16 ACS effective-support/path assertions; mock config and topology only");
}
`;
writeFileSync(join(lab,'reference-host.c'),c);
const build=spawnSync('clang',['-std=c11','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',join(lab,'reference-host.c'),'-o',join(lab,'reference-host')],{encoding:'utf8'});assert.equal(build.status,0,build.stderr);
const run=spawnSync(join(lab,'reference-host'),[],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);const output=`PASS ${checks.length} published register bit/offset assertions against pinned headers\n`+run.stdout;process.stdout.write(output);writeFileSync(join(lab,'host.log'),output);writeFileSync(join(lab,'register-checks.json'),JSON.stringify(checks,null,2)+'\n');
const files=[header,latest,join(root,'drivers/pci/pci.c')];writeFileSync(join(lab,'host-source-hashes.json'),JSON.stringify(Object.fromEntries(files.map(p=>[p,createHash('sha256').update(readFileSync(p)).digest('hex')])),null,2)+'\n');
