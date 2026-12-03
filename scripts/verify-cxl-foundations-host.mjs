#!/usr/bin/env node
// Execute the actual CFMWS parser with explicit NUMA backends, plus QEMU CLI boundaries.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const root=process.env.CXL_LINUX_SOURCE??'/Users/hawk/Workspaces/code-review-sources/linux-v6.12';
const lab=process.env.CXL_HOST_WORK??'/private/tmp/cxl-review-20261201/ch01-04-05';mkdirSync(lab,{recursive:true});
const source=join(root,'drivers/acpi/numa/srat.c');const s=readFileSync(source,'utf8');const start=s.indexOf('static int __init acpi_parse_cfmws(');assert(start>=0);let end=s.indexOf('{',start)+1,depth=1;for(;depth;end++){if(s[end]==='{')depth++;if(s[end]==='}')depth--;assert(end<s.length);}const fn=s.slice(start,end);
const c=String.raw`#include <stdint.h>
#include <assert.h>
#include <errno.h>
#include <stdbool.h>
#include <stdio.h>
typedef uint64_t u64;
#define __init
#define NUMA_NO_NODE -1
#define pr_err(...) ((void)0)
#define pr_warn(...) ((void)0)
struct acpi_cedt_cfmws {u64 base_hpa,window_size;};union acpi_subtable_headers {struct acpi_cedt_cfmws cfmws;};
static int fill_rc,map_rc,add_rc,fill_calls,map_calls,add_calls,set_calls;static u64 got_start,got_end;
struct {int dummy;} numa_nodes_parsed;
static int numa_fill_memblks(u64 start,u64 end){fill_calls++;got_start=start;got_end=end;return fill_rc;}
static int acpi_map_pxm_to_node(int pxm){assert(pxm==8);map_calls++;return map_rc;}
static int numa_add_memblk(int node,u64 start,u64 end){assert(node==3&&start==got_start&&end==got_end);add_calls++;return add_rc;}
#define node_set(node,mask) do {assert((node)==3);(void)(mask);set_calls++;}while(0)
`+fn+String.raw`
int main(void){
 union acpi_subtable_headers h={.cfmws={0x10000000000ULL,0x100000000ULL}};int pxm;
 fill_rc=0;pxm=8;assert(!acpi_parse_cfmws(&h,&pxm,0));assert(pxm==8&&fill_calls==1&&!map_calls&&!add_calls&&!set_calls);
 fill_rc=-1;map_rc=NUMA_NO_NODE;pxm=8;assert(acpi_parse_cfmws(&h,&pxm,0)==-EINVAL);assert(pxm==8&&map_calls==1&&!add_calls&&!set_calls);
 map_rc=3;add_rc=0;pxm=8;assert(!acpi_parse_cfmws(&h,&pxm,0));assert(pxm==9&&add_calls==1&&set_calls==1);assert(got_start==0x10000000000ULL&&got_end==0x10100000000ULL);
 add_rc=-EINVAL;pxm=8;assert(!acpi_parse_cfmws(&h,&pxm,0));assert(pxm==9&&add_calls==2&&set_calls==2);
 puts("PASS four upstream CFMWS cases: SRAT reuse, no node, new node, memblk failure handled by CXL driver");
}
`;
writeFileSync(join(lab,'numa-host.c'),c);
const b=spawnSync('clang',['-std=c11','-Wall','-Wextra','-Werror','-Wno-unused-parameter','-fsanitize=address,undefined',join(lab,'numa-host.c'),'-o',join(lab,'numa-host')],{encoding:'utf8'});assert.equal(b.status,0,b.stderr);
const run=spawnSync(join(lab,'numa-host'),[],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);process.stdout.write(run.stdout);
const qemu=process.env.CXL_QEMU??'qemu-system-aarch64';const help=spawnSync(qemu,['-device','cxl-type3,help'],{encoding:'utf8'});assert.equal(help.status,0,help.stderr);assert.match(help.stdout,/x-speed=<PCIELinkSpeed> - 2_5\/5\/8\/16\/32\/64/);assert.match(help.stdout,/x-256b-flit/);assert.doesNotMatch(help.stdout,/bundled|streamlined/i);writeFileSync(join(lab,'type3-help.log'),help.stdout);
const args=['-machine','virt,gic-version=3,cxl=on','-accel','tcg','-m','128M,maxmem=1G,slots=2','-nodefaults','-display','none','-monitor','none','-serial','none','-S','-object','memory-backend-ram,id=v,size=256M','-device','pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1','-device','cxl-rp,port=0,bus=cxl.1,id=rp,chassis=0,slot=2'];
const negatives=[];
for(const [name,extra,pattern] of [
 ['128 GT/s unsupported',['-device','cxl-type3,bus=rp,volatile-memdev=v,x-speed=128'],/does not accept value '128'/],
 ['HDM-DB needs 256B mode',['-device','cxl-type3,bus=rp,volatile-memdev=v,hdm-db=on'],/hdm-db requires operating in 256b flit/],
 ['misaligned CFMWS size',['-device','cxl-type3,bus=rp,volatile-memdev=v','-M','cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=257M'],/multiple of 256MiB/]
]){const r=spawnSync(qemu,[...args,...extra],{encoding:'utf8',timeout:20000});assert(!r.error,r.error?.message);assert.notEqual(r.status,0,name);assert.match(r.stderr,pattern,name);negatives.push({name,args:[...args,...extra],status:r.status,stderr:r.stderr});}
writeFileSync(join(lab,'qemu-negative.json'),JSON.stringify(negatives,null,2)+'\n');
const speeds=[2,4,8,16].map(width=>({width,oneDirectionGBps:128*width/8}));assert.deepEqual(speeds.map(x=>x.oneDirectionGBps),[32,64,128,256]);assert.equal(speeds[3].oneDirectionGBps*3,768);assert.equal(768*2/1000,1.536);
const log=run.stdout+'PASS actual QEMU type3 properties and three rejected configurations\nPASS CXL4 raw-rate arithmetic; no payload/latency/power measurement\n';writeFileSync(join(lab,'host.log'),log);process.stdout.write(log.slice(run.stdout.length));writeFileSync(join(lab,'bandwidth-arithmetic.json'),JSON.stringify({speeds,threePortOneDirectionGBps:768,threePortBidirectionalTBps:1.536},null,2)+'\n');
writeFileSync(join(lab,'host-source-hashes.json'),JSON.stringify({[source]:createHash('sha256').update(s).digest('hex')},null,2)+'\n');
