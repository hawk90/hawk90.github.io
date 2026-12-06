#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const source=process.env.LINUX_REVIEW_SOURCE??'/Users/hawk/Workspaces/code-review-sources/linux-v6.12';
const lab=join(work,'ch34-36/memory');mkdirSync(lab,{recursive:true});
const put=(n,v)=>writeFileSync(join(lab,n),v);put('results.log','');
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
const text=readFileSync(join(source,'mm/memory-tiers.c'),'utf8');
const body=text.match(/^int mt_perf_to_adistance\([\s\S]*?^}/m)[0];
put('tier.c',`#include <assert.h>\n#include <stdbool.h>\n#include <stdio.h>\n#include <errno.h>\n#define guard(x) (void)\n#define NUMA_NO_NODE -1\n#define MEMTIER_ADISTANCE_DRAM 576\nstatic int default_dram_perf_lock,default_dram_perf_ref_nid; static bool default_dram_perf_error;\nstruct access_coordinate {unsigned int read_bandwidth,write_bandwidth,read_latency,write_latency;};\nstatic struct access_coordinate default_dram_perf={20480,20480,100,100};\n${body}\nint main(void){int d=0;struct access_coordinate p={20480,20480,100,100};assert(!mt_perf_to_adistance(&p,&d)&&d==576&&(d>>7)==4);p=(struct access_coordinate){5120,5120,300,300};assert(!mt_perf_to_adistance(&p,&d)&&d==6912&&(d>>7)==54);p.read_bandwidth=p.write_bandwidth=0;assert(mt_perf_to_adistance(&p,&d)==-EINVAL);p=default_dram_perf;default_dram_perf_ref_nid=-1;assert(mt_perf_to_adistance(&p,&d)==-ENOENT);default_dram_perf_error=true;assert(mt_perf_to_adistance(&p,&d)==-EIO);puts("PASS actual tier formula: DRAM4, slower54, invalid metrics, missing reference and inconsistent reference");}\n`);
const compile=spawnSync('cc',['-Wall','-Wextra','-Werror','tier.c','-o','tier'],{cwd:lab,encoding:'utf8'});assert.equal(compile.status,0,compile.stderr);
const test=spawnSync('./tier',[],{cwd:lab,encoding:'utf8'});assert.equal(test.status,0,test.stderr);put('tier.log',test.stdout);pass('actual upstream tier function validates 576/6912 distances and three failure conditions with only lock/config globals shimmed');
const cedt=readFileSync(join(work,'ch34-36/cxl/CEDT.bin'));
assert.equal(cedt.subarray(0,4).toString(),'CEDT');assert.equal(cedt.readUInt32LE(4),cedt.length);assert.equal(cedt.reduce((a,b)=>(a+b)&255,0),0);assert.equal(cedt.length,108);
let offset=36;const records=[];while(offset<cedt.length){const size=cedt.readUInt16LE(offset+2);assert.ok(size>=4&&offset+size<=cedt.length);records.push({type:cedt[offset],offset,size});offset+=size;}assert.deepEqual(records.map(r=>[r.type,r.size]),[[0,32],[1,40]]);
const chbs=records[0].offset,cfmws=records[1].offset;
const decoded={uid:cedt.readUInt32LE(chbs+4),componentBase:'0x'+cedt.readBigUInt64LE(chbs+16).toString(16),hpa:'0x'+cedt.readBigUInt64LE(cfmws+8).toString(16),size:'0x'+cedt.readBigUInt64LE(cfmws+16).toString(16),restrictions:cedt.readUInt16LE(cfmws+32),target:cedt.readUInt32LE(cfmws+36)};
assert.deepEqual(decoded,{uid:12,componentBase:'0x4004000000',hpa:'0x10000000000',size:'0x100000000',restrictions:0x2f,target:12});put('cedt.json',JSON.stringify(decoded,null,2)+'\n');pass('actual guest CEDT checksum, CHBS/CFMWS structure and all window/target fields match');
const cxl=JSON.parse(readFileSync(join(work,'ch34-36/cxl/before.json'),'utf8'));assert.equal(cxl.not_ready_errno,6);assert.equal(cxl.commit_errno,6);assert.match(cxl.dmesg,/Failed to synchronize CPU cache state/);pass('same ENXIO occurs for not-ready state and missing cache-invalidate support; only second path produces cache-state warning');
for(const mode of ['hmat','slit']){
 const before=JSON.parse(readFileSync(join(work,'ch34-36',mode,'before.json'),'utf8'));
 const after=JSON.parse(readFileSync(join(work,'ch34-36',mode,'after.json'),'utf8'));
 assert.equal(before.blocks,32);assert.equal(after.blocks,32);assert.equal(after.online_policy,'online_movable');assert.match(after.config,/# CONFIG_ACPI_HOTPLUG_MEMORY is not set/);
 assert.deepEqual(before.tiers,mode==='hmat'?{memory_tier4:'0',memory_tier54:'1'}:{memory_tier4:'0-1'});
 const zones={};for(const m of before.zoneinfo.matchAll(/Node\s+(\d+), zone\s+(\w+)\n([\s\S]*?)(?=Node\s+\d+, zone|$)/g))zones[m[1]+':'+m[2]]=Number(m[3].match(/\bpresent\s+(\d+)/)[1]);
 assert.equal(zones['0:DMA'],524288);assert.equal(zones['1:DMA'],262144);assert.equal(zones['1:Normal'],262144);assert.equal(zones['1:Movable'],0);put(mode+'-zones.json',JSON.stringify(zones,null,2)+'\n');
 pass('real '+mode+' guest validates tier grouping, address-based zone split, online policy and unchanged blocks after monitor DIMM insertion');
}
