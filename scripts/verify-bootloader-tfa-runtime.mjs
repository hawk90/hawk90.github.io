#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const source=process.env.TFA_REVIEW_SOURCE??'/Users/hawk/Workspaces/code-review-sources/tf-a-v2.15.0';
const build=join(work,'tfa-gnu/qemu/debug'),lab=join(work,'ch23-25/tfa');mkdirSync(lab,{recursive:true});
const put=(n,v)=>writeFileSync(join(lab,n),v);put('results.log','');
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
const info=spawnSync(process.env.TFA_REVIEW_FIPTOOL??join(source,'tools/fiptool/fiptool'),['info',join(build,'fip.bin')],{encoding:'utf8'});assert.equal(info.status,0,info.stderr);put('fip-info.log',info.stdout);for(const n of ['BL2','BL31','BL33'])assert.ok(info.stdout.includes(n));assert.doesNotMatch(info.stdout,/BL32|certificate/i);pass('actual prebuilt FIP contains BL2/BL31/BL33 and no BL32 or certificates');
async function boot(name,machine,bios,reset=false){
 let out='',armed=false,index=0,expired=false;
 const args=['-machine',machine,'-cpu','cortex-a57','-smp','2','-m','1024','-nographic','-monitor','none','-nic','none','-bios',bios];put(name+'-args.json',JSON.stringify(args,null,2));
 const p=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});const timer=setTimeout(()=>{expired=true;p.kill('SIGTERM');},30000);
 const commands=['fdt addr ${fdtcontroladdr}','fdt print /psci','fdt print /cpus/cpu@1',reset?'reset':'echo REVIEW_DONE'];
 const collect=b=>{out+=b.toString();put(name+'.log',out);if(!armed&&/Hit any key to stop autoboot/.test(out)){armed=true;p.stdin.write('\n');}const prompts=(out.match(/(?:^|[\r\n])=> /g)??[]).length;if(armed&&prompts>index&&index<commands.length)p.stdin.write(commands[index++]+'\n');if((reset&&/QEMU System Reset: with GPIO\.[\s\S]*BL1: v2\.15\.0/.test(out))||/\r?\nREVIEW_DONE\r?\n/.test(out))p.kill('SIGTERM');};p.stdout.on('data',collect);p.stderr.on('data',collect);await new Promise((ok,bad)=>{p.on('error',bad);p.on('close',ok);});clearTimeout(timer);assert.equal(expired,false,name+' timeout');assert.match(out,/U-Boot 2024\.04/);assert.match(out,/enable-method = "psci"/);return out;
}
for(const [name,machine,mode] of [['tfa-el1','virt,secure=on','3c5'],['tfa-el2','virt,secure=on,virtualization=on','3c9']]){
 const out=await boot(name,machine,join(build,'qemu_fw.bios'),true);
 assert.match(out,/method = "smc"/);assert.match(out,new RegExp('Entry point address = 0x60000000[\\s\\S]*?SPSR = 0x'+mode));assert.match(out,/BL1: Booting BL2[\s\S]*BL2:[\s\S]*BL1: Booting BL31[\s\S]*BL31:/);assert.match(out,/QEMU System Reset: with GPIO\.[\s\S]*BL1: v2\.15\.0/);
 pass('real '+name+' boots all TF-A stages, supplies SMC PSCI and resets through BL31 to BL1');
}
const direct=await boot('direct','virt',join(work,'uboot-qemu/u-boot.bin'));assert.match(direct,/method = "hvc"/);pass('same U-Boot without TF-A sees QEMU HVC PSCI instead');
put('manifest.json',JSON.stringify({firmwareSha256:createHash('sha256').update(readFileSync(join(build,'qemu_fw.bios'))).digest('hex'),scope:'new real runtime using previously fully built TF-A v2.15.0 debug/QEMU firmware; two CPUs; no BL32/TBB',excluded:['OP-TEE execution','production secure boot','physical board'],build},null,2)+'\n');
