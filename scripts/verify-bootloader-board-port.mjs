#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync,existsSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const upstream=process.env.UBOOT_REVIEW_SOURCE??'/Users/hawk/Workspaces/code-review-sources/u-boot-v2024.04';
const lab=join(work,'ch19-21'),source=join(lab,'u-boot-demo'),build=join(lab,'demo-build');mkdirSync(lab,{recursive:true});
assert.ok(existsSync(join(source,'Makefile')),'Prepare an isolated git archive of pinned U-Boot in '+source);
const put=(n,v)=>{mkdirSync(dirname(join(lab,n)),{recursive:true});writeFileSync(join(lab,n),v);};put('board-results.log','');put('board-commands.log','');
function run(c,a,{cwd=lab,expected=0}={}){const r=spawnSync(c,a,{cwd,encoding:'utf8',timeout:240000,maxBuffer:12_000_000});writeFileSync(join(lab,'board-commands.log'),c+' '+a.join(' ')+'\n'+(r.stdout??'')+(r.stderr??'')+'\n',{flag:'a'});assert.equal(r.status,expected,r.stderr??r.error?.message);return(r.stdout??'')+(r.stderr??'');}
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'board-results.log'),'PASS '+s+'\n',{flag:'a'});};
const changes=[];
function changed(n,s){const path=join(source,n);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,s);put('changes/'+n,s);changes.push(n);}
let machine=readFileSync(join(upstream,'arch/arm/mach-qemu/Kconfig'),'utf8');
machine=machine.replace('config SYS_VENDOR\n','config SYS_VENDOR\n\tdefault "demo" if TARGET_DEMO_VIRT\n').replace('config SYS_BOARD\n','config SYS_BOARD\n\tdefault "demo-virt" if TARGET_DEMO_VIRT\n').replace('endchoice','config TARGET_DEMO_VIRT\n\tbool "Demo board on QEMU virt (ARMv8, 64bit)"\n\tselect ARM64\n\tselect BOARD_LATE_INIT\n\nendchoice');changed('arch/arm/mach-qemu/Kconfig',machine);
const arm=readFileSync(join(upstream,'arch/arm/Kconfig'),'utf8');const line='source "board/emulation/qemu-arm/Kconfig"';assert.ok(arm.includes(line));changed('arch/arm/Kconfig',arm.replace(line,line+'\nsource "board/demo/demo-virt/Kconfig"'));
let board=readFileSync(join(upstream,'board/emulation/qemu-arm/qemu-arm.c'),'utf8');
board=board.replace(/#if IS_ENABLED\(CONFIG_EFI_HAVE_CAPSULE_SUPPORT\)[\s\S]*?#endif \/\* EFI_HAVE_CAPSULE_SUPPORT \*\//,'');
board+='\nint checkboard(void)\n{\n\tputs("Board: Demo Virt rev A (QEMU virt)\\n");\n\treturn 0;\n}\n';changed('board/demo/demo-virt/demo-virt.c',board);
changed('board/demo/demo-virt/Makefile','obj-y += demo-virt.o\n');
const kconfig=readFileSync(join(upstream,'board/emulation/qemu-arm/Kconfig'),'utf8').split('\nendif')[0].replace('if TARGET_QEMU_ARM_32BIT || TARGET_QEMU_ARM_64BIT','if TARGET_DEMO_VIRT')+'\nendif\n';changed('board/demo/demo-virt/Kconfig',kconfig);
let env=readFileSync(join(upstream,'board/emulation/qemu-arm/qemu-arm.env'),'utf8');env=env.replace(/^boot_targets=.*$/m,'boot_targets=virtio')+'\nfdt_addr_r=0x43e00000\n';changed('board/demo/demo-virt/demo-virt.env',env);
changed('board/demo/demo-virt/MAINTAINERS','DEMO VIRT BOARD\nM:\tDemo Maintainer <maintainer@example.invalid>\nS:\tMaintained\nF:\tboard/demo/demo-virt/\nF:\tconfigs/demo_virt_defconfig\n');
const base=['-C',source,'O='+build,'CROSS_COMPILE=aarch64-elf-'];
run('gmake',[...base,'qemu_arm64_defconfig']);
run(join(source,'scripts/config'),['--file',join(build,'.config'),'--disable','TARGET_QEMU_ARM_64BIT','--enable','TARGET_DEMO_VIRT','--set-str','SYS_PROMPT','demo=> ','--enable','DISPLAY_BOARDINFO','--disable','SET_DFU_ALT_INFO','--disable','SYS_MTDPARTS_RUNTIME']);
run('gmake',[...base,'olddefconfig']);run('gmake',[...base,'savedefconfig']);changed('configs/demo_virt_defconfig',readFileSync(join(build,'defconfig'),'utf8'));
const config=readFileSync(join(build,'.config'),'utf8');assert.match(config,/CONFIG_SYS_VENDOR="demo"/);assert.match(config,/CONFIG_SYS_BOARD="demo-virt"/);assert.match(config,/CONFIG_TARGET_DEMO_VIRT=y/);assert.doesNotMatch(config,/^CONFIG_(SET_DFU_ALT_INFO|SYS_MTDPARTS_RUNTIME)=y$/m);
const finalMake=[...base,'-j4','HOSTCFLAGS=-I/opt/homebrew/opt/openssl@3/include','HOSTLDFLAGS=-L/opt/homebrew/opt/openssl@3/lib'];
run('gmake',finalMake);copyFileSync(join(build,'u-boot.bin'),join(lab,'demo-good.bin'));copyFileSync(join(build,'u-boot'),join(lab,'demo-good.elf'));
pass('isolated new target builds with demo vendor/board, prompt and normalized defconfig; redundant DFU/MTD defaults disabled');
async function boot(name,binary,fail=false){let out='',armed=false,sent=false,expired=false;const args=['-machine','virt','-cpu','cortex-a57','-m','1024','-nographic','-monitor','none','-nic','none','-bios',binary];put(name+'-args.json',JSON.stringify(args,null,2));const p=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});const timer=setTimeout(()=>{expired=true;p.kill('SIGTERM');},30000);const collect=b=>{out+=b.toString();put(name+'.log',out);if(!armed&&/Hit any key to stop autoboot/.test(out)){armed=true;p.stdin.write('\n');}if(!sent&&/demo=> /.test(out)){sent=true;p.stdin.write('printenv board board_name vendor fdt_addr_r boot_targets\necho REVIEW_DONE\n');}if((fail&&/initcall failed[^\n]+err=-22/.test(out))||/\r?\nREVIEW_DONE\r?\n/.test(out))p.kill('SIGTERM');};p.stdout.on('data',collect);p.stderr.on('data',collect);await new Promise((ok,bad)=>{p.on('error',bad);p.on('close',ok);});clearTimeout(timer);assert.equal(expired,false,name+' timeout');return out;}
const good=await boot('demo-good',join(lab,'demo-good.bin'));for(const x of ['Board: Demo Virt rev A','board=demo-virt','vendor=demo','fdt_addr_r=0x43e00000','boot_targets=virtio'])assert.ok(good.includes(x),x);
pass('actual new-board QEMU boot displays checkboard banner and new environment values');
const boardPath=join(source,'board/demo/demo-virt/demo-virt.c');
try{
 const failed=board.replace(/int dram_init\(void\)\n\{[\s\S]*?\n\}/,'int dram_init(void)\n{\n\treturn -EINVAL;\n}');assert.notEqual(failed,board);writeFileSync(boardPath,failed);run('gmake',finalMake);copyFileSync(join(build,'u-boot.bin'),join(lab,'demo-failed.bin'));copyFileSync(join(build,'u-boot'),join(lab,'demo-failed.elf'));
 const bad=await boot('demo-failed',join(lab,'demo-failed.bin'),true);assert.match(bad,/initcall failed.*err=-22/);const address=bad.match(/initcall failed at call ([0-9a-f]+)/i)?.[1];assert.ok(address);const symbol=run('aarch64-elf-addr2line',['-f','-e','demo-failed.elf','0x'+address]);assert.match(symbol,/setup_dest_addr/);put('failure-symbol.txt',symbol);
 pass('real dram_init -EINVAL build stops and reported ordinary-call address resolves to following setup_dest_addr');
}finally{writeFileSync(boardPath,board);run('gmake',finalMake);}
put('board-manifest.json',JSON.stringify({changes,sha256:createHash('sha256').update(readFileSync(join(lab,'demo-good.bin'))).digest('hex'),scope:'real isolated board port, build, QEMU normal boot and injected initcall failure',excluded:['physical board','pin mux','DDR training','SoC Boot ROM'],upstream},null,2)+'\n');
