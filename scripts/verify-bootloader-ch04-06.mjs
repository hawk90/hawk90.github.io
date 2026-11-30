#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../', import.meta.url));
const work = resolve(process.env.BOOT_REVIEW_WORK ?? '/private/tmp/bootloader-review-20261130');
const source = process.env.UBOOT_REVIEW_SOURCE ?? '/Users/hawk/Workspaces/code-review-sources/u-boot-v2024.04';
const uboot = join(work, 'uboot-qemu');
const lab = join(work, 'ch04-06'); mkdirSync(lab, { recursive: true });
const put = (n, v) => writeFileSync(join(lab, n), v);
const pass = s => { writeFileSync(join(lab, 'results.log'), 'PASS ' + s + '\n', { flag: 'a' }); console.log('PASS ' + s); };
put('results.log', '');
const hashes = {};
for (const file of ['chapter04-boot-stages.md', 'chapter05-falcon-mode.md', 'chapter06-device-tree.md']) {
  const path = 'src/content/blog/embedded/bootloader/' + file;
  const text = readFileSync(join(repo, path), 'utf8');
  const old = spawnSync('git', ['show', 'HEAD:' + path], { cwd: repo, encoding: 'utf8' });
  assert.equal(old.status, 0); assert.equal(text.split('---')[1], old.stdout.split('---')[1]);
  assert.match(text, /^draft: false$/m);
  hashes[file] = { beforeSha256: createHash('sha256').update(old.stdout).digest('hex'), afterSha256: createHash('sha256').update(text).digest('hex') };
}
function run(cmd, args, { expected = 0, input } = {}) {
  const r = spawnSync(cmd, args, { cwd: lab, encoding: 'utf8', input, timeout: 60000, maxBuffer: 4_000_000 });
  writeFileSync(join(lab, 'commands.log'), cmd + ' ' + args.join(' ') + '\n' + (r.stdout ?? '') + (r.stderr ?? '') + '\n', { flag: 'a' });
  assert.equal(r.status, expected, r.stderr ?? r.error?.message);
  return (r.stdout ?? '') + (r.stderr ?? '');
}
const bl1 = run('aarch64-elf-readelf', ['-l', join(work, 'tfa-gnu/qemu/debug/bl1/bl1.elf')]);
assert.match(bl1, /0x0000000000000000/);
assert.match(bl1, /0x000000000e0ee000/);
pass('real BL1 ELF has ROM code at zero and separate SRAM data');
put('selection.dts', '/dts-v1/; / { chosen {}; config {}; parent { all-node { bootph-all; }; pre-node { bootph-pre-ram; }; omitted-node {}; }; };\n');
run('dtc', ['-I', 'dts', '-O', 'dtb', '-o', 'selection.dtb', 'selection.dts']);
run(join(uboot, 'tools/fdtgrep'), ['-b', 'bootph-all', '-b', 'bootph-pre-ram', '-u', '-R', '-T', '-n', '/chosen', '-n', '/config', '-O', 'dtb', '-o', 'selected.dtb', 'selection.dtb']);
run(join(uboot, 'tools/fdtgrep'), ['-r', '-O', 'dtb', 'selected.dtb', '-o', 'filtered.dtb', '-P', 'bootph-all', '-P', 'bootph-pre-ram', '-P', 'bootph-pre-sram', '-P', 'bootph-verify']);
const nodes = run('fdtget', ['-l', 'filtered.dtb', '/parent']);
assert.match(nodes, /all-node/); assert.match(nodes, /pre-node/); assert.doesNotMatch(nodes, /omitted-node/);
run('fdtget', ['filtered.dtb', '/parent/all-node', 'bootph-all'], { expected: 1 });
pass('real fdtgrep retains bootph-all, pre-ram and required parent; removes tags and unselected sibling');
run('qemu-system-aarch64', ['-machine', 'virt,dumpdtb=' + join(lab, 'qemu.dtb'), '-cpu', 'cortex-a57', '-m', '1024', '-display', 'none', '-serial', 'null', '-nic', 'none']);
run('dtc', ['-I', 'dtb', '-O', 'dtb', '-o', 'packed.dtb', 'qemu.dtb']);
const packed = readFileSync(join(lab, 'packed.dtb'));
assert.equal(packed.readUInt32BE(4), packed.length);
// This payload exercises bootm preparation only; it is not a Linux kernel.
const payload = Buffer.alloc(4096); payload.writeUInt32LE(0x14000000, 0); payload.writeBigUInt64LE(4096n, 16); payload.writeUInt32LE(0x644d5241, 56);
put('protocol-fixture.bin', payload);
run(join(uboot, 'tools/mkimage'), ['-f', 'auto', '-A', 'arm64', '-O', 'linux', '-T', 'kernel', '-C', 'none', '-a', '0x40400000', '-e', '0x40400000', '-d', 'protocol-fixture.bin', '-b', 'packed.dtb', 'fixture.itb']);
const commands = [
 'printenv fdtcontroladdr',
 'fdt addr 0x48000000',
 'fdt set /chosen new-review-property needs-space',
 'fdt resize 4096',
 'fdt set /chosen new-review-property now-fits',
 'fdt print /chosen new-review-property',
 'fdt header',
 'fdt addr -c',
 'setenv bootargs console=ttyAMA0 review=prepare-only',
 'bootm start 0x44000000',
 'bootm loados',
 'bootm fdt',
 'bootm cmdline',
 'bootm bdt',
 'bootm prep',
 'fdt print /chosen bootargs',
 'echo REVIEW_COMPLETE',
 ].join('\n') + '\n';
put('uboot-commands.txt', commands);
let out = '', sent = false, timedOut = false;
const child = spawn('qemu-system-aarch64', ['-machine', 'virt', '-cpu', 'cortex-a57', '-m', '1024', '-nographic', '-monitor', 'none', '-nic', 'none', '-bios', join(uboot, 'u-boot.bin'), '-device', 'loader,file=' + join(lab, 'packed.dtb') + ',addr=0x48000000', '-device', 'loader,file=' + join(lab, 'fixture.itb') + ',addr=0x44000000'], { cwd: lab, stdio: ['pipe', 'pipe', 'pipe'] });
const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, 20000);
function collect(chunk) {
 out += chunk.toString();
 if (!sent && /Hit any key to stop autoboot/.test(out)) { sent = true; child.stdin.write('\n' + commands); }
 if (/\r?\nREVIEW_COMPLETE\r?\n/.test(out)) child.kill('SIGTERM');
}
child.stdout.on('data', collect); child.stderr.on('data', collect);
await new Promise((ok, fail) => { child.on('error', fail); child.on('close', ok); });
clearTimeout(timer); put('runtime.log', out);
assert.equal(timedOut, false, 'U-Boot command run timed out');
assert.match(out, /FDT_ERR_NOSPACE/); assert.match(out, /now-fits/);
assert.match(out, /review=prepare-only/);
assert.equal((out.match(/subcommand failed \(err=-1\)/g) ?? []).length, 2);
assert.doesNotMatch(out, /Starting kernel/);
pass('real U-Boot rejects packed FDT edit, grows it, and bootm prep applies chosen bootargs without executing payload');
const total = out.match(/totalsize:\s*0x([0-9a-f]+)/i)?.[1];
assert.ok(total);
assert.ok(parseInt(total, 16) >= packed.length + 0x4096);
assert.ok(parseInt(total, 16) < packed.length + 0x4096 + 8192);
pass('fdt resize 4096 uses hexadecimal padding; ARM cmdline/bdt errors do not execute a kernel');
const falcon = readFileSync(join(source, 'common/spl/spl.c'), 'utf8');
assert.match(falcon, /__weak int spl_start_uboot\(void\)[\s\S]*?return 1;/);
const defconfigs = spawnSync('rg', ['-l', '^CONFIG_SPL_OS_BOOT=y$', join(source, 'configs')], { encoding: 'utf8' });
assert.equal(defconfigs.status, 0); assert.equal(defconfigs.stdout.trim().split('\n').length, 38);
pass('Falcon weak default returns U-Boot path and pinned source has 38 OS_BOOT defconfigs');
put('manifest.json', JSON.stringify({ hashes, scope: 'real ELF, fdtgrep, QEMU U-Boot commands; synthetic protocol payload is never entered', excluded: ['physical board', 'DDR initialization', 'Falcon kernel boot', 'boot-time measurement'] }, null, 2) + '\n');
