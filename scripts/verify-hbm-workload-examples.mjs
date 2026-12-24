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
const {serve,readArrays,U280}=await import(pathToFileURL(extract('chapter07-memory-controller.md','hbm-controller.mjs')));
// Address maps of Table II and GB/s read off Fig. 6a and 6b of Shuhai; strides 128 B to 32 KiB. Fields from bit 5 up; the rest is row.
const shuhai={
 RBC:['CCCCCbbgg',[6.65,6.65,6.6,6.6,4.8,2.4,1.2,.6,.6],[6,6.7,6.8,7,7.5,4.8,2.4,1.2,1.2]],
 RCB:['bbggCCCCC',[6.7,6.7,5.5,4.6,3.5,2.4,1.2,.6,.6],[8.4,8.35,6.05,5.6,4.8,3.8,2.4,1.2,1.2]],
 BRC:['CCCCCRRRRRRRRRRRRRRbbgg',[3.5,2.4,1.2,.6,.6,.6,.6,.6,.6],[4.2,3.5,2.4,1.2,1.2,1.2,1.2,1.2,1.2]],
 RGBCG:['gCCCCCbbg',[6.65,6.65,6.6,6.6,4.5,2.4,1.2,.6,.6],[12.9,13.2,13.1,13.1,6.6,4.8,2.4,1.2,1.2]],
 BRGCG:['gCCCCCgRRRRRRRRRRRRRRbb',[6.65,6.65,4.8,2.4,1.2,.6,.6,.6,.6],[13.2,13.2,9.2,4.8,2.4,1.2,1.2,1.2,1.2]]};
const mapOf=fields=>addr=>{let u=Math.floor(addr/32);const v={C:0,b:0,g:0,R:0},n={C:0,b:0,g:0,R:0};for(const f of fields.padEnd(23,'R')){v[f]|=(u&1)<<n[f]++;u=Math.floor(u/2);}return{row:v.R,bank:v.g*4+v.b};};
const off={false:0,true:0};let worst=0;
for(const reorder of [false,true])for(const [name,[fields,...sizes]] of Object.entries(shuhai))for(const [s,points] of sizes.entries())for(const [i,gbs] of points.entries()){
 const size=32<<s,addrs=[];for(let k=0;addrs.length<8192;k++)for(let o=0;o<size;o+=32)addrs.push((k*(128<<i)+o)%2**28);
 const ratio=serve(addrs,{reorder,map:mapOf(fields)})/gbs;
 if(!reorder)assert.ok(ratio>1,`${name} ${size} ${128<<i}: ${ratio}`);
 if(Math.abs(ratio-1)>0.19)off[reorder]++;
 worst=Math.max(worst,ratio);
}
assert.deepEqual(off,{false:2,true:16});assert.ok(worst>1.8&&worst<2.1,`worst ${worst}`);
// Share of peak (%) from Ramulator 2 (7bead6cb, HBM2_2Gb, HBM2_2000Mbps, FR-FCFS, open page) for the same request order.
const MB=2**20,arrays=(n,pad=0,chunk=64)=>readArrays(Array.from({length:n},(_,i)=>i*(MB+pad)),{chunk});
const ramulator=[[2,0,[55,74,85]],[4,0,[28,54,68]],[8,0,[8,34,52]],[2,2048,[83,91,93]],[4,2048,[86,90,93]],[8,2048,[92,91,91]]];
for(const [n,pad,share] of ramulator)for(const [i,window] of [12,32,64].entries())assert.ok(Math.abs(serve(arrays(n,pad),{window})/14.4*100-share[i])<8.5,`${n} arrays +${pad}, ${window}`);
const swing={};
for(const rowCycle of [40,45,50])for(const gap of [2,4,6])for(const same of [3,4])for(const open of [13,15.6,18]){
 const t={...U280,rowCycle,openGap:gap/0.9,sameGroup:same/0.9,close:open,open};
 for(const [name,addrs,o] of [['two',arrays(2),{reorder:false}],['eight',arrays(8),{}],['deep',arrays(8),{window:64}],['padded',arrays(8,2048),{}]]){const v=serve(addrs,{...o,t});swing[name]=[Math.min(v,swing[name]?.[0]??99),Math.max(v,swing[name]?.[1]??0)];}
}
assert.deepEqual(Object.values(swing).map(r=>r.map(v=>v.toFixed(1))),[['1.2','1.5'],['1.2','1.5'],['7.5','9.3'],['13.1','13.4']]);
const pad=(n,kb)=>serve(arrays(n,kb*1024)).toFixed(1);assert.deepEqual([pad(16,2),pad(8,1)],['6.7','10.8']);
for(const [lost,shares] of [[26,[24,55,83,95]],[24,[25,57,84,96]]])assert.deepEqual([64,256,1024,4096].map(b=>{const busy=2*b/32*2;return Math.round(100*busy/(busy+lost));}),shares);
const ch7=readFileSync(base+'chapter07-memory-controller.md','utf8');
for(const name of ['hbm-arrays.mjs','hbm-hash.mjs']){const r=spawnSync(process.execPath,[extract('chapter07-memory-controller.md',name)],{encoding:'utf8',timeout:120000});assert.equal(r.status,0,r.stderr);assert.ok(ch7.includes('$ node '+name+'\n'+r.stdout+'```'),name+' output differs from the post');}
// The same numbers must be the ones the post prints.
assert.deepEqual([[8,24],[8,128]].map(([n,window])=>serve(arrays(n),{window}).toFixed(1)),['4.3','10.3']);
assert.equal(serve(arrays(12,2048),{window:12}).toFixed(1),'12.9');
for(const s of ['여덟 개가 10.3 GB/s입니다','1.4가 아니라 4.3 GB/s입니다','배열 12개는 12.9 GB/s','16개는 6.7 GB/s','겹쳐서 10.8 GB/s에','88점이 19% 안에서','16점이 어긋납니다','| 배열 2개, 순서대로 | 1.2~1.5 GB/s |','| 배열 8개, 큐 12개 | 1.2~1.5 GB/s |','| 배열 8개, 큐 64개 | 7.5~9.3 GB/s |','큐 12개 | 13.1~13.4 GB/s |','= 24% |','| 256 B | 55% |','| 1 KB | 83% |','| 4 KB | 95% |','중앙값이 11.8 GB/s로'])assert.ok(ch7.includes(s),'post no longer says: '+s);
console.log(JSON.stringify({status:'PASS',checks:['extracted roofline bound, both sides of the knee','extracted HBM2 stride model vs 16 published U280 points, lookahead insensitivity','extracted uint64 hex mask normal/multiple/unknown bits and invalid/N/A cases','extracted KV formula exact BigInt counts incl 86/172/687GB and invalid inputs','extracted HBM2 controller model: 90 published U280 points over five address maps, Ramulator 2 shares, 54 timing sets, turnaround table, printed outputs'],limits:'CPU arithmetic and synthetic address/mask input only; no CUDA compile or GPU/FPGA memory, true DRAM timing/scheduling/thermal/BER or LLM serving execution.'},null,2));
