#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const source=process.env.UBOOT_REVIEW_SOURCE??'/Users/hawk/Workspaces/code-review-sources/u-boot-v2024.04';
const lab=join(work,'ch26-28/ddr'),build=join(work,'imx8mm-full');mkdirSync(lab,{recursive:true});
const put=(n,v)=>writeFileSync(join(lab,n),v);put('results.log','');put('commands.log','');
function run(c,a,{expected=0,timeout=30000}={}){const r=spawnSync(c,a,{cwd:lab,encoding:'utf8',timeout,maxBuffer:4_000_000});writeFileSync(join(lab,'commands.log'),c+' '+a.join(' ')+'\n'+(r.stdout??'')+(r.stderr??'')+'\n',{flag:'a'});assert.equal(r.status,expected,r.stderr??r.error?.message);return(r.stdout??'')+(r.stderr??'');}
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
const symbols=run('aarch64-elf-nm',['-n',join(build,'spl/u-boot-spl')]);const sym=n=>parseInt(symbols.match(new RegExp('^([0-9a-f]+) [A-Za-z] '+n+'$','m'))[1],16);
const before=readFileSync(join(build,'spl/u-boot-spl.bin')),after=readFileSync(join(build,'u-boot-spl-ddr.bin')),base=sym('_start');
const values={};for(const n of ['_binman_ddr_1d_imem_fw_prop_image_pos','_binman_ddr_1d_imem_fw_prop_size','_binman_ddr_2d_dmem_fw_prop_image_pos','_binman_ddr_2d_dmem_fw_prop_size']){const at=sym(n)-base;values[n]={offset:at,before:Number(before.readBigUInt64LE(at)),after:Number(after.readBigUInt64LE(at))};assert.equal(values[n].before,0);if(n.endsWith('_size'))assert.equal(values[n].after,0);else assert.ok(values[n].after>=base+before.length);}
const magicAt=sym('_binman_sym_magic')-base;assert.equal(before.readUInt32LE(magicAt),0);assert.equal(after.readUInt32LE(magicAt),0x4d595342);put('binman-values.json',JSON.stringify(values,null,2));pass('actual SPL binary has patched BSYM and firmware addresses with zero sizes in missing-blob build');
const helper=readFileSync(join(source,'drivers/ddr/imx/phy/helper.c'),'utf8');let loader=helper.match(/^void ddr_load_train_firmware\(enum fw_type type\)[\s\S]*?^}/m)[0];loader=loader.replaceAll('_end','test_end');
put('loader.c',`#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <assert.h>
#include <stdlib.h>
typedef uint32_t u32;typedef unsigned long ulong;enum fw_type {FW_1D_IMAGE,FW_2D_IMAGE};
#define debug(...) ((void)0)
#define IS_ENABLED(x) 0
#define IMEM_LEN 32768
#define DMEM_LEN 16384
#define IMEM_2D_OFFSET 49152
#define IMEM_OFFSET_ADDR 0x50000
#define DMEM_OFFSET_ADDR 0x54000
static uint16_t phy[0x60000];static uint32_t one[4]={0x12345678,0xabcdef01,0x11223344,0x55667788},two[4]={0xaabbccdd,0x01234567,0x8899aabb,0x11112222};static uint8_t test_end[98304];static unsigned writes,reads;static int corrupt;
#define DDR_TRAIN_CODE_BASE_ADDR ((uintptr_t)phy)
#define BINMAN_SYMS_OK 1
#define binman_sym(t,n,p) n##_##p
static ulong ddr_1d_imem_fw_image_pos,ddr_1d_imem_fw_size,ddr_1d_dmem_fw_image_pos,ddr_1d_dmem_fw_size,ddr_2d_imem_fw_image_pos,ddr_2d_imem_fw_size,ddr_2d_dmem_fw_image_pos,ddr_2d_dmem_fw_size;
static uintptr_t ddrphy_addr_remap(ulong x){return x*2;}static u32 readl(ulong p){return *(u32*)p;}static void writew(uint16_t x,uintptr_t p){writes++;*(uint16_t*)p=x;}static uint16_t readw(uintptr_t p){uint16_t v=*(uint16_t*)p;reads++;if(corrupt&&reads==1)v^=1;return v;}
${loader}
int main(int argc,char**argv){assert(argc==2);ddr_1d_imem_fw_image_pos=(ulong)one;ddr_1d_dmem_fw_image_pos=(ulong)(one+2);ddr_2d_imem_fw_image_pos=(ulong)two;ddr_2d_dmem_fw_image_pos=(ulong)(two+2);if(strcmp(argv[1],"missing")){ddr_1d_imem_fw_size=ddr_1d_dmem_fw_size=8;ddr_2d_imem_fw_size=ddr_2d_dmem_fw_size=8;}corrupt=!strcmp(argv[1],"badread");ddr_load_train_firmware(FW_1D_IMAGE);if(!strcmp(argv[1],"missing")){assert(writes==0&&reads==0);}else{assert(writes==8);assert(phy[0x50000]==0x5678&&phy[0x50001]==0x1234);assert(phy[0x54000]==0x3344);}unsigned old=writes;ddr_load_train_firmware(FW_1D_IMAGE);assert(writes==old);ddr_load_train_firmware(FW_2D_IMAGE);if(strcmp(argv[1],"missing")){assert(writes==16);assert(phy[0x50000]==0xccdd);}puts("LOADER_CASE_PASS");return 0;}
`);
run('cc',['-Wall','-Wextra','-Werror','loader.c','-o','loader']);for(const scenario of ['missing','copy','badread']){const out=run('./loader',[scenario]);put('loader-'+scenario+'.log',out);assert.match(out,/LOADER_CASE_PASS/);if(scenario==='badread'){assert.match(out,/imem code fail=1/);assert.match(out,/dmem code fail=1/);}}
pass('upstream loader with translated MMIO covers missing data, 16-bit copies, type cache and non-propagating/cumulative read-back errors');
const utils=readFileSync(join(source,'drivers/ddr/imx/phy/ddrphy_utils.c'),'utf8');const mail=utils.slice(utils.indexOf('static inline void poll_pmu_message_ready'),utils.indexOf('\nvoid ddrphy_init_set_dfi_clk'));
put('mailbox.c',`#include <stdint.h>
#include <stdio.h>
#include <assert.h>
#include <string.h>
#define __maybe_unused __attribute__((unused))
#ifdef DEBUG
#define debug(...) printf(__VA_ARGS__)
#else
#define debug(...) ((void)0)
#endif
#define IP2APB_DDRPHY_IPS_BASE_ADDR(x) 0
static unsigned seq[16],idx,phase;static int stuck;
static unsigned ddrphy_addr_remap(unsigned x){return x;}
static unsigned reg32_read(unsigned addr){if(addr==0xd0004)return stuck==1?1:stuck==2?0:phase;if(addr==0xd0032)return seq[idx]&0xffff;if(addr==0xd0034)return seq[idx]>>16;assert(0);return 0;}
static void reg32_write(unsigned addr,unsigned value){assert(addr==0xd0031);if(!value)phase=1;else{phase=0;idx++;}}
${mail}
int main(int argc,char**argv){assert(argc==2);if(!strcmp(argv[1],"pass"))seq[0]=7;else if(!strcmp(argv[1],"fail"))seq[0]=255;else if(!strcmp(argv[1],"stream")){seq[0]=8;seq[1]=0x12340002;seq[2]=0xaabbccdd;seq[3]=0x11223344;seq[4]=7;}else if(!strcmp(argv[1],"ready-stuck"))stuck=1;else if(!strcmp(argv[1],"ack-stuck")){stuck=2;seq[0]=7;}else assert(0);int rc=wait_ddrphy_training_complete();assert(rc==(!strcmp(argv[1],"fail")?-1:0));puts("MAILBOX_CASE_PASS");return 0;}
`);
run('cc',['-Wall','-Werror','mailbox.c','-o','mailbox']);run('cc',['-Wall','-Werror','-DDEBUG','mailbox.c','-o','mailbox-debug']);
for(const c of ['pass','fail','stream']){const out=run('./mailbox',[c]);put('mailbox-'+c+'.log',out);assert.match(out,/MAILBOX_CASE_PASS/);if(c==='pass')assert.doesNotMatch(out,/Training PASS/);if(c==='fail')assert.match(out,/Training FAILED/);}
const debug=run('./mailbox-debug',['stream']);put('mailbox-debug.log',debug);assert.match(debug,/Training PASS/);assert.match(debug,/aabbccdd/);assert.match(debug,/11223344/);
for(const c of ['ready-stuck','ack-stuck']){const r=spawnSync('./mailbox',[c],{cwd:lab,encoding:'utf8',timeout:250});assert.equal(r.error?.code,'ETIMEDOUT');put(c+'.log','Host test timeout killed a non-terminating upstream polling loop; this is not a PHY execution result.\n');}
pass('actual mailbox functions handle PASS/FAIL/streamed words; controlled host timeouts confirm both unbounded polling loops');
const init=readFileSync(join(source,'drivers/ddr/imx/imx8m/ddr_init.c'),'utf8');const max=init.match(/^static unsigned int look_for_max\([\s\S]*?^}/m)[0];put('cdd.c',`#include <assert.h>\n#include <stdio.h>\n${max}\nint main(void){unsigned a[]={4,0xff,9,0x80,7};assert(look_for_max(a,0,4)==9);assert(look_for_max(a,1,1)==0);assert(look_for_max(a,4,4)==7);puts("CDD_CASE_PASS");}\n`);run('cc',['-Wall','-Wextra','-Werror','cdd.c','-o','cdd']);put('cdd.log',run('./cdd',[]));pass('actual CDD max helper excludes samples with the high bit set');
