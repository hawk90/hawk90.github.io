#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const source=process.env.UBOOT_REVIEW_SOURCE??'/Users/hawk/Workspaces/code-review-sources/u-boot-v2024.04';
const build=join(work,'imx8mm-full'),lab=join(work,'ch23-25/imx');mkdirSync(lab,{recursive:true});
const put=(n,v)=>writeFileSync(join(lab,n),v);put('results.log','');put('commands.log','');
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
const spawnOptions={encoding:'utf8',timeout:120000,maxBuffer:5_000_000};
function finish(r,c,a,expected){writeFileSync(join(lab,'commands.log'),c+' '+a.join(' ')+'\n'+(r.stdout??'')+(r.stderr??'')+'\n',{flag:'a'});assert.equal(r.status,expected,r.stderr??r.error?.message);return(r.stdout??'')+(r.stderr??'');}
function run(c,a,{cwd=lab,expected=0}={}){return finish(spawnSync(c,a,{...spawnOptions,cwd}),c,a,expected);}
const config=readFileSync(join(build,'.config'),'utf8');
const cfg=n=>{const m=config.match(new RegExp('^CONFIG_'+n+'=(.+)$','m'));assert.ok(m,n);return Number(m[1]);};
const flash=readFileSync(join(build,'flash.bin')),map=readFileSync(join(build,'imx-boot.map'),'utf8');
assert.equal(flash[0],0xd1);assert.equal(flash.readUInt16BE(1),0x20);assert.equal(flash[3],0x41);
const header={entry:flash.readUInt32LE(4),bootDataPointer:flash.readUInt32LE(16),self:flash.readUInt32LE(20),csf:flash.readUInt32LE(24)};
assert.equal(header.entry,cfg('SPL_TEXT_BASE'));assert.equal(header.bootDataPointer,header.self+0x20);
const bootAt=header.bootDataPointer-header.self;header.bootStart=flash.readUInt32LE(bootAt);header.bootSize=flash.readUInt32LE(bootAt+4);
assert.equal(header.self-header.bootStart,0x400);assert.equal(header.csf-header.bootStart,header.bootSize-0x2000);
const fitOffset=parseInt(map.match(/^([0-9a-f]+)\s+[0-9a-f]+\s+[0-9a-f]+\s+uboot$/mi)[1],16);assert.equal(33*1024+fitOffset,cfg('SYS_MMCSD_RAW_MODE_U_BOOT_SECTOR')*512);
assert.ok(readFileSync(join(work,'ch23-25/imx-build-final.log'),'utf8').includes('missing external blobs and is non-functional'));
put('header.json',JSON.stringify({...header,fitOffset,sdImageOffset:33*1024,nextStageSector:cfg('SYS_MMCSD_RAW_MODE_U_BOOT_SECTOR'),functional:false},null,2));pass('actual nonfunctional i.MX image has correct IVT entry, boot-data/CSF reservation and SD-to-FIT sector arithmetic');
const symbols=run('aarch64-elf-nm',['-n',join(build,'spl/u-boot-spl')]);put('symbols.log',symbols);
const sym=n=>parseInt(symbols.match(new RegExp('^([0-9a-f]+) [A-Za-z] '+n+'$','m'))[1],16);
const codeBytes=sym('_image_binary_end')-sym('_start'),splBytes=readFileSync(join(build,'spl/u-boot-spl.bin')).length,dtbBytes=readFileSync(join(build,'spl/u-boot-spl.dtb')).length;
assert.equal(sym('_start'),cfg('SPL_TEXT_BASE'));assert.equal(sym('__bss_start'),cfg('SPL_BSS_START_ADDR'));assert.ok(splBytes>=codeBytes+dtbBytes);assert.ok(codeBytes<cfg('SPL_MAX_SIZE'));assert.equal(cfg('SPL_SIZE_LIMIT'),0);
const full=run(join(build,'scripts/dtc/dtc'),['-I','dtb','-O','dts',join(build,'arch/arm/dts/imx8mm-evk.dtb')]);const filtered=run(join(build,'scripts/dtc/dtc'),['-I','dtb','-O','dts',join(build,'spl/u-boot-spl.dtb')]);put('full.dts',full);put('spl.dts',filtered);
const count=s=>(s.match(/^\s*[^=;\n]+\{\s*$/gm)??[]).length;
assert.ok(count(filtered)<count(full));assert.match(filtered,/pmic@4b/);assert.match(filtered,/serial@30890000/);assert.doesNotMatch(filtered,/bootph-(?:all|pre-ram);/);
const pmic=readFileSync(join(source,'board/freescale/imx8mm_evk/spl.c'),'utf8');assert.match(pmic,/pmic_get\("pca9450@25"/);assert.doesNotMatch(filtered,/pca9450@25/);
put('sizes.json',JSON.stringify({codeBytes,splBytes,dtbBytes,bssBytes:sym('__bss_end')-sym('__bss_start'),fullNodes:count(full),splNodes:count(filtered),stack:cfg('SPL_STACK'),linkedDriverCount:(symbols.match(/_u_boot_list_2_driver_2_/g)??[]).length},null,2));pass('actual SPL ELF/DTB sizes distinguish linked and appended data; filtered tree retains PMIC/UART and confirms PMIC lookup mismatch');
const before=createHash('sha256').update(readFileSync(join(build,'spl/u-boot-spl'))).digest('hex');
const lds=readFileSync(join(build,'spl/u-boot-spl.lds'),'utf8');assert.match(lds,/LENGTH = 0x27000/);put('overflow.lds',lds.replace('LENGTH = 0x27000','LENGTH = 0x20000'));
// The lab paths reach the shell through the environment, never as part of the command text.
const original=readFileSync(join(build,'spl/.u-boot-spl.cmd'),'utf8').split('\n')[0].split(' := ')[1];assert.ok(original);
const command=original.replace('-Wl,u-boot-spl.lds','-Wl,"$OVERFLOW_LDS"').replace('-Wl,-Map,u-boot-spl.map','-Wl,-Map,"$OVERFLOW_MAP"').replace(' -o u-boot-spl )',' -o "$OVERFLOW_ELF" )');assert.notEqual(command,original);assert.ok(['$OVERFLOW_LDS','$OVERFLOW_MAP','$OVERFLOW_ELF'].every(s=>command.includes(s)));put('negative-link-command.txt',command);
// The only shell call. It stays out of run() so that no path passed to run() can reach a shell.
const overflowEnv={...process.env,OVERFLOW_LDS:join(lab,'overflow.lds'),OVERFLOW_MAP:join(lab,'overflow.map'),OVERFLOW_ELF:join(lab,'overflow.elf')};
const failure=finish(spawnSync('/bin/sh',['-c',command],{...spawnOptions,cwd:build,env:overflowEnv}),'/bin/sh',['-c',command],1);put('overflow.log',failure);assert.match(failure,/region.*\.sram.*overflowed/);assert.ok(failure.includes('overflowed by '+(codeBytes-0x20000)+' bytes'));assert.equal(createHash('sha256').update(readFileSync(join(build,'spl/u-boot-spl'))).digest('hex'),before);
pass('actual original LTO link command with smaller SRAM rejects overflow; normal ELF and source remain untouched');
const fit=run(join(build,'tools/mkimage'),['-l',join(build,'u-boot.itb')]);put('fit-info.log',fit);assert.match(fit,/ARM Trusted Firmware/);assert.match(fit,/Data Size:\s+0 Bytes/);
// Compile real ROM-log/status function bodies with only physical/API access shimmed.
const soc=readFileSync(join(source,'arch/arm/mach-imx/imx8m/soc.c'),'utf8');let parser=soc.match(/^int imx8m_detect_secondary_image_boot\(void\)[\s\S]*?^}/m)[0];parser=parser.replace('u32 *rom_log_addr = (u32 *)0x9e0;','u32 *rom_log_addr = &test_addr;').replace('rom_log = (u32 *)(uintptr_t)(*rom_log_addr);','rom_log = test_log;');
const hab=readFileSync(join(source,'arch/arm/mach-imx/hab.c'),'utf8').match(/^static int get_hab_status\(void\)[\s\S]*?^}/m)[0];
put('rom-cases.c',`#include <stdint.h>\n#include <stdio.h>\n#include <string.h>\n#include <errno.h>\n#include <assert.h>\ntypedef uint32_t u32;typedef uint8_t u8;static u32 test_addr=0x900000,test_log[128];\n${parser}\nenum hab_config { C0 };enum hab_state { S0 };enum {HAB_SUCCESS=0xf0,HAB_STS_ANY=0};static int mode;static int imx_hab_is_enabled(void){return mode!=0;}static int hab_rvt_report_status(enum hab_config *c,enum hab_state*s){*c=0;*s=0;return mode?0:HAB_SUCCESS;}static int hab_rvt_report_event(int t,uint32_t i,uint8_t*d,size_t*n){(void)t;(void)d;(void)n;return mode==1&&i==0?HAB_SUCCESS:0;}static void display_event(uint8_t*d,size_t n){(void)d;(void)n;}\n${hab}\nint main(void){assert(imx8m_detect_secondary_image_boot()==0);test_log[0]=0x51000000;assert(imx8m_detect_secondary_image_boot()==1);memset(test_log,0,sizeof(test_log));test_log[0]=0x80000000;test_log[1]=0x51000000;assert(imx8m_detect_secondary_image_boot()==0);test_log[0]=0xa0000000;test_log[2]=0x51000000;assert(imx8m_detect_secondary_image_boot()==0);for(int i=0;i<3;i++){test_addr=(u32[]){0x8ffffc,0xb00000,0x900002}[i];assert(imx8m_detect_secondary_image_boot()==-EINVAL);}for(mode=0;mode<3;mode++)assert(get_hab_status()==0);puts("ROM_STATUS_CASES_PASS");return 0;}\n`);
run('cc',['-Wall','-Wextra','-Werror','rom-cases.c','-o','rom-cases']);const cases=run('./rom-cases',[]);put('rom-cases.log',cases);assert.match(cases,/No HAB Events Found/);assert.match(cases,/HAB Event 1/);assert.match(cases,/ROM_STATUS_CASES_PASS/);pass('actual ROM-log parsing skips event parameters and checks pointer bounds; HAB status helper returns zero for clean/error reports');
put('manifest.json',JSON.stringify({elfSha256:before,flashSha256:createHash('sha256').update(flash).digest('hex'),scope:'actual missing-blob full build, IVT/FIT/ELF/DTB artifacts, real negative LTO link, upstream C logic with physical/API shims',excluded:['physical BootROM execution','fuse read/program','DDR firmware execution','functional i.MX boot']},null,2)+'\n');
