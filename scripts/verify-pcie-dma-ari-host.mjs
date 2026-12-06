#!/usr/bin/env node
// Execute pinned upstream functions; only platform backends are mocked.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
const root=process.env.PCIE_LINUX_SOURCE??'/Users/hawk/Workspaces/code-review-sources/linux-v6.12';
const lab=process.env.PCIE_REVIEW_WORK??'/private/tmp/pcie-review-20261201/ch11-14-15';
mkdirSync(lab,{recursive:true});const inputs={};
function extract(file,signature){
 const source=readFileSync(join(root,file),'utf8');inputs[file]=createHash('sha256').update(source).digest('hex');
 const start=source.indexOf(signature);assert(start>=0,signature);
 const body=source.indexOf('{',start);let depth=1,end=body+1;
 for(;depth;end++){if(source[end]==='{')depth++;if(source[end]==='}')depth--;assert(end<source.length);}
 return source.slice(start,end);
}
const mask=extract('kernel/dma/mapping.c','int dma_set_mask(');
const coherent=extract('kernel/dma/mapping.c','int dma_set_coherent_mask(');
const both=extract('include/linux/dma-mapping.h','static inline int dma_set_mask_and_coherent(');
const ari=extract('drivers/pci/pci.c','void pci_configure_ari(');
const c=String.raw`#include <assert.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
#include <stdio.h>
typedef uint64_t u64;typedef uint64_t dma_addr_t;typedef uint32_t u32;
struct device {u64 *dma_mask,coherent_dma_mask;bool supported;};
static int arch_calls,sync_calls,supported_calls;
static bool dma_supported(struct device *d,u64 m){(void)m;supported_calls++;return d->supported;}
static void arch_dma_set_mask(struct device *d,u64 m){(void)d;(void)m;arch_calls++;}
static void dma_setup_need_sync(struct device *d){(void)d;sync_calls++;}
`+mask+'\n'+coherent+'\n'+both+String.raw`
#define PCI_EXP_DEVCAP2 0x24
#define PCI_EXP_DEVCAP2_ARI 0x20
#define PCI_EXP_DEVCTL2 0x28
#define PCI_EXP_DEVCTL2_ARI 0x20
#define PCI_EXT_CAP_ID_ARI 0xe
struct pci_dev;struct pci_bus{struct pci_dev *self;};
struct pci_dev{struct pci_bus *bus;unsigned devfn;bool pcie,ari_enabled,has_ari;u32 cap,ctl;};
static bool pcie_ari_disabled;static int reads,writes;
static bool pci_is_pcie(struct pci_dev *p){return p->pcie;}
static void pcie_capability_read_dword(struct pci_dev *p,int r,u32 *v){assert(r==PCI_EXP_DEVCAP2);reads++;*v=p->cap;}
static int pci_find_ext_capability(struct pci_dev *p,int id){assert(id==PCI_EXT_CAP_ID_ARI);return p->has_ari?0x100:0;}
static void pcie_capability_set_word(struct pci_dev *p,int r,int m){assert(r==PCI_EXP_DEVCTL2);writes++;p->ctl|=m;}
static void pcie_capability_clear_word(struct pci_dev *p,int r,int m){assert(r==PCI_EXP_DEVCTL2);writes++;p->ctl&=~m;}
`+ari+String.raw`
int main(void){
 const u64 m=0xfffffff;u64 streaming=0x1234;struct device d={&streaming,0x5678,true};
 assert(!dma_set_mask_and_coherent(&d,m));assert(streaming==m&&d.coherent_dma_mask==m&&arch_calls==1&&sync_calls==1&&supported_calls==2);
 d.supported=false;d.coherent_dma_mask=0x5678;streaming=0x1234;
 assert(dma_set_mask_and_coherent(&d,m)==-EIO);assert(streaming==0x1234&&d.coherent_dma_mask==0x5678&&arch_calls==1&&sync_calls==1&&supported_calls==3);
 d.supported=true;d.dma_mask=NULL;assert(dma_set_mask_and_coherent(&d,m)==-EIO);assert(supported_calls==3&&d.coherent_dma_mask==0x5678);
 d.supported=false;assert(dma_set_coherent_mask(&d,m)==-EIO);assert(d.coherent_dma_mask==0x5678);
 puts("PASS four DMA mask success/failure contracts, including unchanged masks and skipped coherent update");
 for(int k=0;k<8;k++){
  struct pci_dev bridge={.cap=0x20,.ctl=0x120,.ari_enabled=true};struct pci_bus bus={&bridge};
  struct pci_dev dev={.bus=&bus,.pcie=true,.has_ari=true};pcie_ari_disabled=false;reads=writes=0;
  if(k==0)pcie_ari_disabled=true;
  if(k==1)dev.pcie=false;
  if(k==2)dev.devfn=1;
  if(k==3)bus.self=NULL;
  if(k==4)bridge.cap=0;
  if(k==6)dev.has_ari=false;
  if(k==7){bridge.ctl=0x100;bridge.ari_enabled=false;}
  pci_configure_ari(&dev);
  if(k<5){assert(!writes);assert(bridge.ctl==0x120&&bridge.ari_enabled);assert(reads==(k==4));}
  else if(k==6){assert(writes==1&&bridge.ctl==0x100&&!bridge.ari_enabled);}
  else {assert(writes==1&&bridge.ctl==0x120&&bridge.ari_enabled);}
 }
 puts("PASS eight upstream ARI gate/set/clear cases; unrelated DevCtl2 bits preserved");
}
`;
writeFileSync(join(lab,'host-contracts.c'),c);
const build=spawnSync('cc',['-std=c11','-Wall','-Wextra','-Werror',join(lab,'host-contracts.c'),'-o',join(lab,'host-contracts')],{encoding:'utf8'});assert.equal(build.status,0,build.stderr);
const run=spawnSync(join(lab,'host-contracts'),[],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);
writeFileSync(join(lab,'host-contracts.log'),run.stdout);writeFileSync(join(lab,'host-source-sha256.json'),JSON.stringify(inputs,null,2)+'\n');process.stdout.write(run.stdout);
