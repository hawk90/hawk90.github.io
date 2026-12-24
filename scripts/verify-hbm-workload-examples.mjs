#!/usr/bin/env node
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
const work=mkdtempSync(join(tmpdir(),'hbm-workload-'));
const base='src/content/blog/embedded/hardware/hbm/';
function extract(ch,title){const s=readFileSync(base+ch,'utf8');const m=[...s.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)].find(m=>m[1]===title);assert.ok(m,title);const p=join(work,title);writeFileSync(p,m[2]);return p;}
const {bound}=await import(pathToFileURL(extract('chapter05-bandwidth-bottleneck.md','hbm-roofline.mjs')));
const h100={peakGBs:3350,peakTFLOPS:990};
assert.ok(Math.abs(bound(h100,0.9,1).tflops-3.015)<1e-12);assert.equal(bound(h100,0.9,1).limit,'memory');
assert.deepEqual(bound(h100,0.9,341),{tflops:990,limit:'compute'});
assert.ok(Math.abs(bound({...h100,peakTFLOPS:1980},0.9,341).tflops-1028.115)<1e-9);
const {strideBandwidth}=await import(pathToFileURL(extract('chapter05-bandwidth-bottleneck.md','hbm-stride.mjs')));
// GB/s read off Fig. 6a and 6b (default mapping) of Shuhai, arXiv 2005.04324; strides 128 B to 16 KiB.
const measured={32:[6.65,6.65,6.6,6.6,4.5,2.4,1.2,0.6],64:[12.9,13.2,13.1,13.1,6.6,4.8,2.4,1.2]};
for(const [size,points] of Object.entries(measured))for(const [i,gbs] of points.entries()){
 const model=strideBandwidth(Number(size),128<<i);assert.ok(Math.abs(model/gbs-1)<0.185,`${size} B every ${128<<i} B: ${model} vs ${gbs}`);
 for(const ahead of [8,64])assert.ok(Math.abs(strideBandwidth(Number(size),128<<i,{ahead})/model-1)<0.002);
}
const {clockMask}=await import(pathToFileURL(extract('chapter06-thermal-power.md','hbm-clock-mask.mjs')));
assert.deepEqual(clockMask('0x0'),{reasons:[],otherBits:'0x0'});
assert.deepEqual(clockMask('0x64'),{reasons:['SwPowerCap(power)','SwThermalSlowdown(thermal)','HwThermalSlowdown(thermal)'],otherBits:'0x0'});
assert.equal(clockMask('0x8000000000000020').otherBits,'0x8000000000000000');
assert.equal(clockMask('0xffffffffffffffff').otherBits,'0xffffffffffffff13');
for(const input of ['N/A','',32,'32','0x','-0x20','0x10000000000000000',' 0x20','0xzz'])assert.throws(()=>clockMask(input),RangeError);
const {kvBytes}=await import(pathToFileURL(extract('chapter08-npu-gpu-usage.md','hbm-kv-budget.mjs')));
const cfg={layers:80,kvHeads:8,headDim:128,elementBytes:2,batch:128,sequence:2048};
assert.equal(kvBytes({...cfg,batch:1,sequence:1}),327680n);
assert.equal(kvBytes(cfg),85899345920n);assert.equal(kvBytes({...cfg,sequence:4096}),171798691840n);assert.equal(kvBytes({...cfg,kvHeads:64}),687194767360n);
for(const key of Object.keys(cfg))for(const value of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>kvBytes({...cfg,[key]:value}),RangeError);
assert.equal(kvBytes({...cfg,batch:Number.MAX_SAFE_INTEGER}),327680n*BigInt(Number.MAX_SAFE_INTEGER)*2048n);
const mapping=extract('chapter07-memory-controller.md','hbm-toy-mapping.c');
writeFileSync(join(work,'test.c'),`#include <assert.h>\n#define main article_mapping_main\n#include "${mapping}"\n#undef main\nint main(void){unsigned counts[16]={0};for(uint64_t i=0;i<16;i++){struct mapping m=toy_mapping(i*(UINT64_C(1)<<21));assert(m.channel==0);counts[m.bank]++;}for(unsigned i=0;i<16;i++)assert(counts[i]==1);struct mapping a=toy_mapping(0),b=toy_mapping((UINT64_C(1)<<13)|(UINT64_C(1)<<21));assert(a.channel==b.channel&&a.bank==b.bank);for(uint64_t i=0;i<100000;i++){struct mapping m=toy_mapping(i*UINT64_C(0x9e3779b97f4a7c15));assert(m.channel<16&&m.bank<16);}struct mapping z=toy_mapping(UINT64_MAX);assert(z.channel<16&&z.bank<16);}\n`);
for(const [cmd,args]of [['clang',['-std=c11','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',join(work,'test.c'),'-o',join(work,'test')]],[join(work,'test'),[]]]){const r=spawnSync(cmd,args,{encoding:'utf8',timeout:60000});if(r.error)throw r.error;assert.equal(r.status,0,r.stderr);}
console.log(JSON.stringify({status:'PASS',checks:['extracted roofline bound, both sides of the knee','extracted HBM2 stride model vs 16 published U280 points, lookahead insensitivity','extracted uint64 hex mask normal/multiple/unknown bits and invalid/N/A cases','extracted KV formula exact BigInt counts incl 86/172/687GB and invalid inputs','extracted C toy address map compiled/ASan/UBSan: 2MiB stride banks, channel concentration, explicit XOR collision, 100000 sample addresses'],limits:'CPU arithmetic and synthetic address/mask input only; no CUDA compile or GPU/FPGA memory, true DRAM timing/scheduling/thermal/BER or LLM serving execution.'},null,2));
