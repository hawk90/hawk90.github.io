#!/usr/bin/env node
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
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
// Chapter 4: rerun both files, compare the quoted output, and check the model against a random-noise simulation.
const ch4='chapter04-gddr.md';
const {eye}=await load(ch4,'gddr-eye.mjs');const {link,useful,breakEven:clockBreakEven,step21to22}=await load(ch4,'gddr-replay.mjs');
const post=readFileSync(base+ch4,'utf8');
const clean=s=>s.split('\n').map(l=>l.trimEnd()).join('\n').trimEnd();
for(const file of ['gddr-eye.mjs','gddr-replay.mjs']){
 const quoted=post.split('```text\n$ node '+file+'\n')[1].split('\n```')[0];
 const run=spawnSync(process.execPath,[join(work,file)],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);
 assert.equal(clean(quoted),clean(run.stdout),file);
}
const close=(a,b,tol)=>assert.ok(Math.abs(a/b-1)<tol,`${a} vs ${b}`);
// Each sentence is quoted with its numbers in {braces}; the values are recomputed from the model or the products' figures.
const says=(text,...values)=>{
 assert.ok(post.includes(text.replace(/[{}]/g,'')),`post no longer says: ${text}`);
 const quoted=[...text.matchAll(/\{([\d.,]+)\}/g)].map(m=>[Number(m[1].replaceAll(',','')),(m[1].split('.')[1]??'').length]);
 assert.equal(quoted.length,values.length,text);
 values.forEach((v,k)=>assert.ok(Math.abs(v-quoted[k][0])<=0.5001*10**-quoted[k][1],`${text}: ${v}`));
};
const N=[2,320],P3=[3,176],P4=[4,160],swing=(rate,name)=>eye(rate,name).ps;
const crossing=(encoding,test,cost)=>{let lo=0.01,hi=0.2;for(let i=0;i<60;i++){const mid=(lo+hi)/2;test(link(encoding,mid,cost))?hi=mid:lo=mid;}return lo*100;};
const first=crossing(P4,l=>l.replays>1),five=c=>crossing(P4,l=>l.share<0.95,c);
says('RTX 3070은 {71.4} ps에 전압 {100}%인 창 하나, RTX 4070은 {95.2} ps에 {33}%인 창 셋, RTX 5070은 {71.4} ps에 {50}%인 창 둘',swing(14,'NRZ'),100,swing(21,'PAM4'),100/3,swing(28,'PAM3'),50);
says('{448}, {504}, {672} GB/s',14*256/8,21*192/8,28*192/8);says('대역폭이 {12.5}%만',(21*192/(14*256)-1)*100);
says('오히려 {71} ps에서 {95} ps로',swing(14,'NRZ'),swing(21,'PAM4'));says('같은 {71} ps로 돌아왔고, 창의 높이는 {33}%에서 {50}%로',swing(28,'PAM3'),100/3,50);
says('PAM4와 PAM3은 UI가 {71.4} ps로 같습니다',swing(28,'PAM4'));assert.equal(swing(28,'PAM4'),swing(28,'PAM3'));
says('symbol 16개가 지나가니 하나에 {62.5} ps',32/(128/4)/16*1000);close(eye(32,'PAM3').ps,62.5,1e-9);
says('UI가 {41.7} ps입니다. 규격의 최대치인 48 Gbps의 GDDR7도 {41.7} ps',swing(24,'NRZ'),swing(48,'PAM3'));
says('PAM4는 {32} Gbps까지',2*1000/62.5);says('1.5로 나눠 {18.7} Gbaud다',28/1.5);says('실제는 {14} Gbaud로',eye(28,'PAM3').gbaud);
says('간격이 {300} mV',1200*0.25);says('전체 폭은 {750} mV에서 {600} mV',250*3,300*2);says('mV로 재면 1.5배가 아니라 {1.2}배',300/250);
const loss=(a,b)=>20*Math.log10(eye(28,a).step/eye(28,b).step);
says('| NRZ와 PAM4 | {14}, {7} GHz | {9.5} dB',14,eye(28,'PAM4').gbaud/2,loss('NRZ','PAM4'));says('| NRZ와 PAM3 | {14}, {7} GHz | {6.0} dB',14,eye(28,'PAM3').gbaud/2,loss('NRZ','PAM3'));
says('약 {2.3}%에서 초당 한 번',first);says('지점({2.3}%)에서 대역폭이 5% 깎이는 지점({4.1}%)까지 잡음이 {1.8}배',first,five(10),five(10)/first);
says('비용이 0이면 {4.7}%, 100배면 {3.6}%',five(0),five(100));
says('초당 {720}만 번을 다시 보내는데 대역폭은 {0.3}%만',Math.round(link(P4,0.035).replays/1e5)*10,(1-link(P4,0.035).share)*100);
says('남는 대역폭은 {961}에서 {456} GB/s',link(P4,0.04).share*1000,link(P4,0.05).share*1000);
says('PAM4는 대역폭의 {22}%를 잃고',(1-link(P4,0.045).share)*100);assert.ok(link(P3,0.045).share>0.999);
says('PAM4보다 {1.5}배 큰 잡음',crossing(P3,l=>l.share<0.95)/five(10));
says('0이면 {21}개에 하나, 10배면 {221}개에 하나, 100배면 {2,021}개',...[0,10,100].map(c=>1/clockBreakEven(0.05,c)));
says('초당 {1,500}만 번은',Math.round(useful(clockBreakEven(0.05,100),100).replays/1e6)*100);
for(const cost of [0,10,100])close(1.05*useful(clockBreakEven(0.05,cost),cost).share,1,1e-9);
says('21 Gbps에서 {0.9}%를 잃던 카드는 22 Gbps에서 오히려 {3.3}% 빨라집니다',(1-link(P4,0.037).share)*100,step21to22(0.037)*100);
assert.ok(step21to22(0.0425)>-0.1&&step21to22(0.045)<-0.1);says('이미 {10}~{22}%를',Math.floor((1-link(P4,0.0425).share)*100),(1-link(P4,0.045).share)*100);
says('그 {58}%입니다',28/48*100);says('28 × 512 ÷ 8 = {1,792} GB/s',28*512/8);says('256 × 8 ÷ 8 = {256} GB/s',256);
// Figures taken from the review; checked only for being unchanged, they cannot be recomputed.
says('58 FPS에서 52 FPS로');says('58 FPS가 나온 메모리 클록');
{
 // Seeded Gaussian noise against the closed form, at noise levels where errors are common enough to count.
 let seed=12345;const rnd=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed+0.5)/2**32;};
 for(const [encoding,noise] of [[N,0.25],[P3,0.12],[P4,0.08]]){
  const [levels,symbols]=encoding,n=400000;let wrong=0;
  for(let i=0;i<n;i++){
   const level=Math.floor(rnd()*levels),v=level/(levels-1)+noise*Math.sqrt(-2*Math.log(rnd()))*Math.cos(2*Math.PI*rnd());
   if(Math.min(levels-1,Math.max(0,Math.round(v*(levels-1))))!==level)wrong++;
  }
  close(wrong/n,1-(1-link(encoding,noise).burstError)**(1/symbols),0.03);
 }
}
// The cliff figure must be drawn from the same model.
const cliff=readFileSync('public/images/blog/hardware/hbm/diagrams/ch04-replay-cliff.tex','utf8');
for(const [encoding,color] of [[P4,'conbord'],[P3,'hibord']]){
 const points=[...cliff.match(new RegExp(`draw=${color}, line width=1.3pt\\] (.*);`))[1].matchAll(/\(([\d.]+),([\d.]+)\)/g)];assert.equal(points.length,51);
 for(const [,x,y] of points)assert.ok(Math.abs(link(encoding,(x/2.1+2)/100).share*4.5-y)<0.003);
}
const chart=readFileSync('public/images/blog/hardware/hbm/diagrams/ch03-stack-bw.tex','utf8');
assert.match(chart,/\\v\/300/);assert.match(chart,/11\/2048\/HBM4\/2025/);
console.log(JSON.stringify({status:'PASS',checks:['extracted stack height solution, spare-lane simulation against closed forms, cost break-even','extracted GDDR eye and replay models: quoted output, listed prose and alt-text numbers, seeded noise simulation, cliff figure points','diagram linear-axis source'],limits:'Hypothetical arithmetic only. No DRAM device execution, actual yield, BER, link qualification or sustained bandwidth measurement. Source review and publication gates are separate.'},null,2));
