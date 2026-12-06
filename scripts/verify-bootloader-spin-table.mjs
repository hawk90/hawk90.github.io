#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
const work = resolve(process.env.BOOT_REVIEW_WORK ?? '/private/tmp/bootloader-review-20261130');
const source = process.env.UBOOT_REVIEW_SOURCE ?? '/Users/hawk/Workspaces/code-review-sources/u-boot-v2024.04';
const lab = join(work, 'ch31-33/spin');
for (const dir of ['', 'include', 'include/linux', 'include/asm']) mkdirSync(join(lab, dir), {recursive:true});
const put = (name, value) => writeFileSync(join(lab, name), value);
put('include/common.h', '#include <stdio.h>\n#include <stdint.h>\n#include <string.h>\n#include <errno.h>\n');
put('include/linux/libfdt.h', '#include <libfdt.h>\n');
// Only linker labels are translated; the original DT update function is unchanged.
put('include/asm/spin_table.h', 'extern char spin_storage[40];\n#define spin_table_reserve_begin spin_storage[0]\n#define spin_table_cpu_release_addr spin_storage[32]\n#define spin_table_reserve_end spin_storage[40]\n');
put('cases.c', `#include <assert.h>
#include "${join(source, 'arch/arm/cpu/armv8/spin_table.c')}"
char spin_storage[40] __attribute__((aligned(8)));
static void make_tree(void *fdt) {
  assert(!fdt_create_empty_tree(fdt, 4096));
  int cpus = fdt_add_subnode(fdt, 0, "cpus"); assert(cpus >= 0);
  for (int i = 0; i < 4; i++) {
    char name[32]; snprintf(name, sizeof(name), "cpu@%d", i);
    int cpu = fdt_add_subnode(fdt, cpus, name); assert(cpu >= 0);
    assert(!fdt_setprop_string(fdt, cpu, "device_type", "cpu"));
    assert(!fdt_setprop_string(fdt, cpu, "enable-method", "spin-table"));
  }
}
int main(void) {
  unsigned char fdt[4096], before[4096]; make_tree(fdt);
  assert(!spin_table_update_dt(fdt));
  for (int i = 0; i < 4; i++) {
    char path[32]; snprintf(path, sizeof(path), "/cpus/cpu@%d", i);
    int len = 0, cpu = fdt_path_offset(fdt, path);
    const fdt64_t *addr = fdt_getprop(fdt, cpu, "cpu-release-addr", &len);
    assert(addr && len == 8);
    assert(fdt64_to_cpu(*addr) == (uintptr_t)&spin_storage[32]);
  }
  uint64_t address, size; assert(fdt_num_mem_rsv(fdt) == 1);
  assert(!fdt_get_mem_rsv(fdt, 0, &address, &size));
  assert(address == (uintptr_t)spin_storage && size == 40);
  puts("PASS all-spin-table: four shared release properties and exact reserved region");
  make_tree(fdt); int cpu = fdt_path_offset(fdt, "/cpus/cpu@2");
  assert(!fdt_setprop_string(fdt, cpu, "enable-method", "psci"));
  memcpy(before, fdt, sizeof(fdt)); assert(!spin_table_update_dt(fdt));
  assert(!memcmp(before, fdt, sizeof(fdt)));
  puts("PASS mixed-methods: complete DT remains unchanged");
  make_tree(fdt); cpu = fdt_path_offset(fdt, "/cpus/cpu@1");
  assert(!fdt_delprop(fdt, cpu, "enable-method"));
  memcpy(before, fdt, sizeof(fdt)); assert(!spin_table_update_dt(fdt));
  assert(!memcmp(before, fdt, sizeof(fdt)));
  puts("PASS missing-method: complete DT remains unchanged");
  assert(!fdt_create_empty_tree(fdt, sizeof(fdt)));
  assert(spin_table_update_dt(fdt) == -ENODEV);
  puts("PASS missing-cpus: explicit ENODEV");
  make_tree(fdt); assert(!fdt_pack(fdt));
  assert(spin_table_update_dt(fdt) == -ENOSPC);
  puts("PASS packed-no-space: explicit ENOSPC");
  return 0;
}
`);
const prefix = process.env.LIBFDT_PREFIX ?? '/opt/homebrew/opt/dtc';
const compile = spawnSync('cc', ['-Wall','-Wextra','-Werror','-Iinclude','-I'+join(prefix,'include'),'cases.c','-L'+join(prefix,'lib'),'-lfdt','-o','cases'], {cwd:lab,encoding:'utf8'});
put('compile.log', (compile.stdout ?? '') + (compile.stderr ?? '')); assert.equal(compile.status,0,compile.stderr);
const test = spawnSync('./cases', [], {cwd:lab,encoding:'utf8',timeout:10000});
put('results.log',(test.stdout ?? '')+(test.stderr ?? '')); assert.equal(test.status,0,test.stderr);
assert.equal((test.stdout.match(/^PASS /gm) ?? []).length,5);
console.log(test.stdout.trim());
function run(command, args) {
  const result=spawnSync(command,args,{cwd:lab,encoding:'utf8',timeout:30000});
  assert.equal(result.status,0,result.stderr); return result.stdout;
}
run('aarch64-elf-ld',['-Ttext=0x40220000','-e','spin_table_secondary_jump','-o','loop.elf',join(work,'uboot-smc/arch/arm/cpu/armv8/spin_table_v8.o')]);
run('aarch64-elf-objcopy',['-O','binary','loop.elf','loop.bin']);
const symbols=run('aarch64-elf-nm',['-n','loop.elf']);put('loop-nm.log',symbols);
const release=parseInt(symbols.match(/^([0-9a-f]+)\s+\w\s+spin_table_cpu_release_addr$/m)[1],16);
assert.equal(readFileSync(join(lab,'loop.bin')).readBigUInt64LE(release-0x40220000),0n);
// Minimal owned EL3 harness. Both CPUs enter at reset; only CPU1 enters
// the genuine relocated U-Boot loop. Primary supplies the release protocol.
put('boot.S',`.text
.global _start
_start:
 mrs x0, MPIDR_EL1
 and x0, x0, #0xff
 cbnz x0, secondary
 ldr x10, =0x40230000
1: ldr x1, [x10]
 cbz x1, 1b
 sev
 mov x2, #0xffff
2: subs x2, x2, #1
 b.ne 2b
 ldr x1, [x10, #8]
 cbnz x1, failed
 adr x0, zero_ok
 bl puts
 ldr x1, =${release}
 ldr x2, =0x40221000
 str x2, [x1]
 dsb sy
 sev
3: ldr x1, [x10, #8]
 cbz x1, 3b
 cmp x1, #1
 b.ne failed
 adr x0, release_ok
 bl puts
4: wfe
 b 4b
secondary:
 ldr x10, =0x40230000
 mov x1, #1
 str x1, [x10]
 dsb sy
 ldr x1, =0x40220000
 br x1
failed:
 adr x0, fail
 bl puts
 b 4b
puts:
 ldr x3, =0x09000000
5: ldrb w1, [x0], #1
 cbz w1, 6f
 str w1, [x3]
 b 5b
6: ret
zero_ok: .asciz "SPIN_ZERO_OK\\n"
release_ok: .asciz "SPIN_RELEASE_OK\\n"
fail: .asciz "SPIN_FAIL\\n"
`);
put('entry.S',`.text\n.global _start\n_start:\n mrs x0, MPIDR_EL1\n and x0, x0, #0xff\n ldr x1, =0x40230008\n str x0, [x1]\n dsb sy\n1: wfe\n b 1b\n`);
for(const [name,base] of [['boot','0'],['entry','0x40221000']]) {
  run('aarch64-elf-as',['-o',name+'.o',name+'.S']);
  run('aarch64-elf-ld',['-Ttext='+base,'-e','_start','-o',name+'.elf',name+'.o']);
  run('aarch64-elf-objcopy',['-O','binary',name+'.elf',name+'.bin']);
}
const args=['-machine','virt,secure=on','-cpu','cortex-a57','-smp','2','-m','1024','-nographic','-monitor','none','-nic','none','-bios',join(lab,'boot.bin'),'-device','loader,file='+join(lab,'loop.bin')+',addr=0x40220000','-device','loader,file='+join(lab,'entry.bin')+',addr=0x40221000'];
put('loop-args.json',JSON.stringify(args,null,2));
let output='',expired=false;
const child=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['ignore','pipe','pipe']});
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},15000);
const collect=buffer=>{output+=buffer.toString();put('loop.log',output);if(/SPIN_RELEASE_OK|SPIN_FAIL/.test(output))child.kill('SIGTERM');};
child.stdout.on('data',collect);child.stderr.on('data',collect);
try {await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});} finally {clearTimeout(timer);}
assert.equal(expired,false,'isolated spin-loop timeout');assert.match(output,/SPIN_ZERO_OK[\s\S]*SPIN_RELEASE_OK/);assert.doesNotMatch(output,/SPIN_FAIL/);
const message='PASS actual relocated U-Boot assembly loop parks at zero, then releases CPU1 after primary writes entry and sends SEV';
console.log(message);writeFileSync(join(lab,'results.log'),message+'\n',{flag:'a'});
put('scope.json',JSON.stringify({source:join(source,'arch/arm/cpu/armv8/spin_table.c'),scope:'unmodified DT helper with host libfdt and translated linker labels; real cross-built U-Boot assembly loop in isolated owned QEMU EL3 harness; no full qemu_arm64 spin-table/Linux integration',sourceBytes:readFileSync(join(source,'arch/arm/cpu/armv8/spin_table.c')).length,release},null,2)+'\n');
