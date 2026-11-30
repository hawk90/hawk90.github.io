#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const work = resolve(process.env.BOOT_REVIEW_WORK ?? '/private/tmp/bootloader-review-20261130');
const source = process.env.UBOOT_REVIEW_SOURCE ?? '/Users/hawk/Workspaces/code-review-sources/u-boot-v2024.04';
const uboot = join(work, 'uboot-qemu');
mkdirSync(work, { recursive: true });
const put = (n, s) => writeFileSync(join(work, n), s);
const results = [];
const pass = s => { results.push(`PASS ${s}`); console.log(results.at(-1)); };
const hashes = {};
for (const name of ['chapter01-boot-problem.md', 'chapter02-u-boot-position.md', 'chapter03-build-system.md']) {
  const p = 'src/content/blog/embedded/bootloader/' + name;
  const text = readFileSync(join(repo, p), 'utf8');
  const old = spawnSync('git', ['show', 'HEAD:' + p], { cwd: repo, encoding: 'utf8' });
  assert.equal(old.status, 0);
  assert.equal(text.split('---')[1], old.stdout.split('---')[1]);
  assert.match(text, /^draft: false$/m);
  hashes[name] = { beforeSha256: createHash('sha256').update(old.stdout).digest('hex'), afterSha256: createHash('sha256').update(text).digest('hex') };
}
function run(cmd, args, { expected = 0, input, cwd = work } = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', input, timeout: 60000, maxBuffer: 4_000_000 });
  writeFileSync(join(work, 'verification-commands.log'), `${cmd} ${args.join(' ')}\n${r.stdout ?? ''}${r.stderr ?? ''}\n`, { flag: 'a' });
  assert.equal(r.status, expected, r.stderr ?? r.error?.message);
  return (r.stdout ?? '') + (r.stderr ?? '');
}
const configs = (...args) => run('gmake', ['-C', source, 'O=' + uboot, 'CROSS_COMPILE=aarch64-elf-', ...args]);
configs('savedefconfig');
assert.equal(readFileSync(join(uboot, 'defconfig'), 'utf8'), readFileSync(join(source, 'configs/qemu_arm64_defconfig'), 'utf8'));
pass('qemu_arm64 original savedefconfig round trip');
copyFileSync(join(uboot, '.config'), join(work, 'qemu-config-original'));
run('bash', [join(source, 'scripts/config'), '--file', join(uboot, '.config'), '--set-val', 'BOOTDELAY', '7']);
configs('olddefconfig', 'savedefconfig');
assert.match(readFileSync(join(uboot, 'defconfig'), 'utf8'), /^CONFIG_BOOTDELAY=7$/m);
assert.notEqual(readFileSync(join(uboot, 'defconfig'), 'utf8'), readFileSync(join(source, 'configs/qemu_arm64_defconfig'), 'utf8'));
configs('qemu_arm64_defconfig', 'savedefconfig');
assert.equal(readFileSync(join(uboot, '.config'), 'utf8'), readFileSync(join(work, 'qemu-config-original'), 'utf8'));
pass('changed configuration is preserved; original settings restored');
const bad = run('gmake', ['-C', source, 'O=' + join(work, 'imx-host-cpp'), 'imx8mm_evk_defconfig']);
const good = run('gmake', ['-C', source, 'O=' + join(work, 'imx-cross-cpp'), 'CROSS_COMPILE=aarch64-elf-', 'imx8mm_evk_defconfig']);
assert.match(bad, /unexpected data/);
assert.doesNotMatch(good, /unexpected data/);
const wrong = readFileSync(join(work, 'imx-host-cpp/.config'), 'utf8');
const right = readFileSync(join(work, 'imx-cross-cpp/.config'), 'utf8');
assert.match(wrong, /^CONFIG_SPL_SHARES_INIT_SP_ADDR=y$/m);
assert.match(right, /^# CONFIG_SPL_SHARES_INIT_SP_ADDR is not set$/m);
pass('real i.MX Kconfig with Apple clang vs cross GCC changes ignored negative options');
assert.deepEqual(readFileSync(join(uboot, 'u-boot.bin')), readFileSync(join(uboot, 'u-boot-nodtb.bin')));
pass('QEMU OF_OMIT_DTB produces identical u-boot and nodtb binaries');
put('fit.s', '.global _start\n.text\n_start:\n.space 64\n');
put('overflow.s', '.global _start\n.text\n_start:\n.space 256\n');
put('limit.lds', 'ENTRY(_start)\nMEMORY { SRAM (rx) : ORIGIN = 0x1000, LENGTH = 0x80 }\nSECTIONS { .text : { *(.text*) } > SRAM }\n');
run('aarch64-elf-as', ['-o', 'fit.o', 'fit.s']);
run('aarch64-elf-as', ['-o', 'overflow.o', 'overflow.s']);
run('aarch64-elf-ld', ['-T', 'limit.lds', '-o', 'fit.elf', 'fit.o']);
run('aarch64-elf-ld', ['-T', 'limit.lds', '-o', 'overflow.elf', 'overflow.o'], { expected: 1 });
run('aarch64-elf-objcopy', ['-O', 'binary', 'fit.elf', 'fit.bin']);
put('trailer.dts', '/dts-v1/; / { compatible = "link-limit-fixture"; };\n');
run('dtc', ['-I', 'dts', '-O', 'dtb', '-o', 'trailer.dtb', 'trailer.dts']);
const appended = Buffer.concat([readFileSync(join(work, 'fit.bin')), readFileSync(join(work, 'trailer.dtb'))]);
put('appended.bin', appended);
assert.equal(readFileSync(join(work, 'fit.bin')).length, 64);
assert.ok(appended.length > 128);
pass('real linker SRAM overflow rejected; post-link appended DTB can exceed that limit');
assert.match(readFileSync(join(source, 'common/bootstage.c'), 'utf8'), /bootstage_add_record\(BOOTSTAGE_ID_AWAKE, "reset", 0, 0\)/);
pass('upstream bootstage initializes a reset record; no automatic BootROM internal trace');
for (const [mode, expected] of [['virt', 'EL1h'], ['virt,virtualization=on', 'EL2h'], ['virt,secure=on', 'EL3h']]) {
  const out = run('qemu-system-aarch64', ['-machine', mode, '-cpu', 'cortex-a57', '-m', '1024', '-S', '-display', 'none', '-serial', 'null', '-monitor', 'stdio', '-nic', 'none'], { input: 'info registers\nquit\n' });
  put('reset-' + expected + '.log', out);
  assert.match(out, new RegExp(expected));
  assert.match(out, /PC=0{16}/);
}
pass('real QEMU reset PC and EL1/EL2/EL3 modes');

async function boot(name, args, complete, command) {
  let out = '', sent = false;
  const child = spawn('qemu-system-' + (name === 'opensbi' ? 'riscv64' : 'aarch64'), args, { cwd: work, stdio: ['pipe', 'pipe', 'pipe'] });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, 20000);
  function collect(chunk) {
    out += chunk.toString();
    if (command && !sent && /Hit any key to stop autoboot/.test(out)) { sent = true; child.stdin.write('\n' + command); }
    if (complete.test(out)) child.kill('SIGTERM');
  }
  child.stdout.on('data', collect); child.stderr.on('data', collect);
  await new Promise((ok, fail) => { child.on('error', fail); child.on('close', ok); });
  clearTimeout(timer); put(name + '.log', out);
  assert.equal(timedOut, false, name + ' timed out');
  assert.match(out, complete);
  return out;
}
const base = ['-machine', 'virt', '-cpu', 'cortex-a57', '-m', '1024', '-nographic', '-monitor', 'none', '-nic', 'none'];
const direct = await boot('uboot-direct', [...base, '-bios', join(uboot, 'u-boot.bin')], /fdt_blob\s*=/, 'version\nbdinfo\n');
assert.match(direct, /U-Boot 2024\.04/); assert.match(direct, /DRAM:\s+1 GiB/);
pass('newly built U-Boot reaches prompt and reports relocated FDT');
const tfa = await boot('tfa-chain', ['-machine', 'virt,secure=on', '-cpu', 'cortex-a57', '-m', '1024', '-nographic', '-monitor', 'none', '-nic', 'none', '-bios', join(work, 'tfa-gnu/qemu/debug/qemu_fw.bios')], /U-Boot 2024\.04/);
for (const phase of ['BL1', 'BL2', 'BL31']) assert.match(tfa, new RegExp(phase + ':'));
assert.match(tfa, /Entry point address = 0x60000000/);
pass('newly built TF-A BL1/BL2/BL31 boots U-Boot BL33');
const sbi = await boot('opensbi', ['-machine', 'virt', '-m', '512', '-nographic', '-monitor', 'none', '-nic', 'none'], /Domain0 Next Mode\s*:\s*S-mode/);
assert.match(sbi, /OpenSBI v/); assert.match(sbi, /Domain0 Next Address\s*:\s*0x0+/);
pass('real OpenSBI default firmware reaches S-mode handoff with no payload');
put('verification-results.log', results.join('\n') + '\n');
put('manifest.json', JSON.stringify({ hashes, scopes: ['QEMU runtime', 'real Kconfig and defconfig', 'real host U-Boot/TF-A builds'], excluded: ['physical board', 'DDR training', 'hardware boot timings'] }, null, 2) + '\n');
