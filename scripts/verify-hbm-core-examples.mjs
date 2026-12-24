#!/usr/bin/env node
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const base='src/content/blog/embedded/hardware/hbm/';
const work=mkdtempSync(join(tmpdir(),'hbm-core-'));
async function load(ch,title){
 const s=readFileSync(base+ch,'utf8');
 const match=[...s.matchAll(/^```js title="([^"]+)"\n([\s\S]*?)^```/gm)].find(m=>m[1]===title);
 assert.ok(match,title);const p=join(work,title);writeFileSync(p,match[2]);return import(pathToFileURL(p));
}
const {solve}=await load('chapter02-hbm-stack.md','hbm-stack-height.mjs');
for(const fixed of [50,100,150]){
 const s=solve(fixed);
 // Put the solution back into the two published height equations.
 assert.ok(Math.abs(12*(s.t+s.g)+fixed-720)<1e-9);assert.ok(Math.abs(16*(s.t16+s.g16)+fixed-775)<1e-9);
 assert.ok(s.t>38&&s.t<44&&s.g>9&&s.g<12.5);
}
const {simulate}=await load('chapter02-hbm-stack.md','hbm-stack-lanes.mjs');
{
 const f=1e-4,groups=128*12,group=(1-f)**9+9*f*(1-f)**8;
 const near=(a,b)=>assert.ok(Math.abs(a-b)<0.005,`${a} vs ${b}`);
 near(simulate({rate:f,width:1,groupOf:w=>Math.floor(w/9)}),group**groups);
 near(simulate({rate:f,width:2,groupOf:w=>Math.floor(w/9)}),Math.exp(-1152*12*f/2*8/9));
}
const {costPerGoodDie,breakEven}=await load('chapter02-hbm-stack.md','hbm-stack-cost.mjs');
for(const fixed of [1,2,4])for(const [a,b] of [[4,8],[8,12],[12,16]]){
 const y=breakEven(a,b,fixed);assert.ok(Math.abs(costPerGoodDie(a,y,fixed)-costPerGoodDie(b,y,fixed))<1e-12);
}
const {symbolRate}=await load('chapter04-gddr.md','gddr-symbol-rate.mjs');
for(const [rate,encoding,baud,ui] of [[21,'PAM4',10.5,95.23809523809524],[48,'PAM3',32,31.25],[32,'PAM3',64/3,46.875],[16,'NRZ',16,62.5]]){
 const a=symbolRate(rate,encoding);assert.ok(Math.abs(a.gbaud-baud)<1e-12);assert.ok(Math.abs(a.uiPicoseconds-ui)<1e-12);
}
for(const [rate,encoding] of [[0,'PAM4'],[-1,'NRZ'],[NaN,'NRZ'],[Infinity,'PAM3'],[21,'toString'],[21,'pam4'],[Number.MIN_VALUE,'PAM4']])assert.throws(()=>symbolRate(rate,encoding),RangeError);
// Independent unit arithmetic checks for numerical comparisons in the prose.
assert.equal(21*384/8,1008);assert.equal(21*32/8,84);assert.equal(48*32/8,192);assert.equal(192/64,3);
assert.equal(8*2048/8,2048);assert.equal(32*16/8,64);
assert.ok(Math.abs(20*Math.log10(1/3)+9.54242509439325)<1e-12);
assert.ok(Math.abs(20*Math.log10(1/2)+6.020599913279624)<1e-12);
const chart=readFileSync('public/images/blog/hardware/hbm/diagrams/ch03-stack-bw.tex','utf8');
assert.match(chart,/\\v\/300/);assert.match(chart,/11\/2048\/HBM4\/2025/);
console.log(JSON.stringify({status:'PASS',checks:['extracted stack height solution, spare-lane simulation against closed forms, cost break-even','unchanged extracted symbol calculator: NRZ/PAM3/PAM4, unknown encoding, nonfinite/underflow','dimensional bandwidth/capacity/dB arithmetic; diagram linear-axis source'],limits:'Hypothetical arithmetic only. No DRAM device execution, actual yield, BER, link qualification or sustained bandwidth measurement. Source review and publication gates are separate.'},null,2));
