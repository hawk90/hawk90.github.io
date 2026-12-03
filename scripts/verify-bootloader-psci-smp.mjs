#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';

const work = resolve(process.env.BOOT_REVIEW_WORK ?? '/private/tmp/bootloader-review-20261130');
const lab = join(work, 'ch31-33');
const build = join(lab, 'tfa/qemu/release');
mkdirSync(lab, {recursive: true});
const put = (name, value) => writeFileSync(join(lab, name), value);
const sha = buffer => createHash('sha256').update(buffer).digest('hex');
put('results.log', '');
const pass = message => {
  console.log('PASS ' + message);
  writeFileSync(join(lab, 'results.log'), 'PASS ' + message + '\n', {flag: 'a'});
};
function run(command, args) {
  const result = spawnSync(command, args, {cwd: lab, encoding: 'utf8', timeout: 30000});
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

// Read actual ELF section bytes by virtual address, without assuming file offsets.
const elf = readFileSync(join(build, 'bl31/bl31.elf'));
const symbols = run('aarch64-elf-nm', ['-n', join(build, 'bl31/bl31.elf')]);
put('bl31-nm.log', symbols);
function address(name) {
  const match = symbols.match(new RegExp('^([0-9a-f]+)\\s+\\w\\s+' + name + '$', 'm'));
  assert.ok(match, name);
  return parseInt(match[1], 16);
}
function bytesAt(address, size) {
  const table = Number(elf.readBigUInt64LE(40)), stride = elf.readUInt16LE(58);
  for (let i = 0; i < elf.readUInt16LE(60); i++) {
    const header = table + i * stride;
    if (elf.readUInt32LE(header + 4) === 8) continue; // SHT_NOBITS
    const start = Number(elf.readBigUInt64LE(header + 16));
    const length = Number(elf.readBigUInt64LE(header + 32));
    if (address >= start && address + size <= start + length) {
      const offset = Number(elf.readBigUInt64LE(header + 24)) + address - start;
      return elf.subarray(offset, offset + size);
    }
  }
  throw new Error('No section for address ' + address.toString(16));
}
const start = address('__RT_SVC_DESCS_START__'), end = address('__RT_SVC_DESCS_END__');
assert.equal(end - start, 64);
const descriptors = [];
for (let at = start; at < end; at += 32) {
  const bytes = bytesAt(at, 32);
  const pointer = index => Number(bytes.readBigUInt64LE(index));
  const nameBytes = bytesAt(pointer(8), 32);
  const name = nameBytes.subarray(0, nameBytes.indexOf(0)).toString();
  const d = {address: at, startOen: bytes[0], endOen: bytes[1], type: bytes[2], name, init: pointer(16), handle: pointer(24)};
  assert.equal(d.type, 1);
  assert.equal(d.startOen, name === 'std_svc' ? 4 : 0);
  assert.equal(d.endOen, d.startOen);
  assert.equal(d.handle, address(name + '_smc_handler'));
  assert.equal(d.init, name === 'std_svc' ? address('std_svc_setup') : 0);
  descriptors.push(d);
}
assert.deepEqual(descriptors.map(d => d.name).sort(), ['arm_arch_svc', 'std_svc']);
put('descriptors.json', JSON.stringify(descriptors, null, 2) + '\n');
pass('real release BL31 has exactly two 32-byte service descriptors with matching names, OENs and function pointers');

// Owned protocol fixtures: record secondary state, then park or call CPU_OFF.
for (const [name, record, finish] of [
  ['park', '0x50000100', '1: wfe\n b 1b'],
  ['off', '0x50001100', 'mov w0, #2\n movk w0, #0x8400, lsl #16\n smc #0\n1: wfe\n b 1b'],
]) {
  put(name + '.S', `.text\n.global _start\n_start:\n ldr x1, =${record}\n str x0, [x1]\n mrs x2, CurrentEL\n str x2, [x1, #8]\n mrs x3, MPIDR_EL1\n str x3, [x1, #16]\n dsb sy\n${finish}\n`);
  run('aarch64-elf-as', ['-o', name + '.o', name + '.S']);
  run('aarch64-elf-objcopy', ['-O', 'binary', name + '.o', name + '.bin']);
}

async function boot(name, commands, {virtualization = false, kernel = false, stop = /\r?\nREVIEW_DONE\r?\n/} = {}) {
  let output = '', armed = false, index = 0, expired = false;
  const args = ['-machine', 'virt,secure=on' + (virtualization ? ',virtualization=on' : ''),
    '-cpu', 'cortex-a57', '-smp', '4', '-m', '1024', '-nographic', '-monitor', 'none', '-nic', 'none',
    '-bios', join(build, 'qemu_fw.bios')];
  if (kernel) args.push('-device', 'loader,file=' + join(work, 'linux-export/Image') + ',addr=0x40400000');
  else args.push('-device', 'loader,file=' + join(lab, 'park.bin') + ',addr=0x50000000',
    '-device', 'loader,file=' + join(lab, 'off.bin') + ',addr=0x50001000');
  put(name + '-args.json', JSON.stringify(args, null, 2));
  const child = spawn('qemu-system-aarch64', args, {cwd: lab, stdio: ['pipe', 'pipe', 'pipe']});
  const timer = setTimeout(() => {expired = true; child.kill('SIGTERM');}, 60000);
  const collect = buffer => {
    output += buffer.toString(); put(name + '.log', output);
    if (!armed && /Hit any key to stop autoboot/.test(output)) {armed = true; child.stdin.write('\n');}
    const prompts = (output.match(/(?:^|[\r\n])=> /g) ?? []).length;
    if (armed && prompts > index && index < commands.length) child.stdin.write(commands[index++] + '\n');
    if (stop.test(output)) child.kill('SIGTERM');
  };
  child.stdout.on('data', collect); child.stderr.on('data', collect);
  try {await new Promise((ok, fail) => {child.on('error', fail); child.on('close', ok);});}
  finally {clearTimeout(timer);}
  assert.equal(expired, false, name + ' timeout');
  assert.match(output, /U-Boot 2024\.04/);
  assert.match(output, stop);
  return output;
}
function reply(output, command) {
  const begin = output.indexOf('=> ' + command + '\r');
  assert.ok(begin >= 0, command);
  const section = output.slice(begin, output.indexOf('=> ', begin + 3));
  const match = section.match(/Res:\s+0x([0-9a-f]+)/);
  assert.ok(match, command + ' no result');
  return BigInt('0x' + match[1]);
}
const unknown = 0xffffffffffffffffn;
const queries = [['80000000', 0x10005n], ['80010000', 0x10005n], ['84000000', 0x10001n],
  ['8400000a c4000003', 0n], ['8400000a c4000012', unknown], ['c2000000', unknown],
  ['85000000', unknown], ['84800000', unknown], ['04000000', unknown], ['c4000020', unknown]];
const q = await boot('queries', [...queries.map(([fid]) => 'smc ' + fid), 'smc c2000000; echo shell_status=$?', 'echo REVIEW_DONE']);
for (const [fid, expected] of queries) assert.equal(reply(q, 'smc ' + fid), expected, fid);
assert.match(q, /shell_status=0/);
pass('actual SMC probes cover versions, SVE-hint masking, unsupported PSCI/SDEI, empty OENs, reserved bits and yielding calls; shell success differs from SMC success');

for (const virtualization of [false, true]) {
  const commands = ['mw.q 50000100 0 3', 'mw.q 50001100 0 3',
    'smc c4000004 1 0', 'smc c4000003 1 50000000 cafe', 'sleep 1',
    'md.q 50000100 3', 'smc c4000004 1 0', 'smc c4000003 1 50000000 0',
    'smc c4000003 7 50000000 0', 'smc c4000004 7 0', 'smc c4000003 7 50000000 1',
    'smc c4000003 10 50000000 0', 'smc c4000003 200 50000000 0',
    'smc c4000003 2 50000001 0', 'smc c4000004 2 0',
    'smc 84000003 3 150001000 feedfacecafecafe', 'sleep 1', 'md.q 50001100 3',
    'smc c4000004 3 0', 'smc c4000003 3 50001000 12345678abcdef01', 'sleep 1',
    'md.q 50001100 3', 'smc c4000004 3 0', 'echo REVIEW_DONE'];
  const text = await boot(virtualization ? 'cpu-el2' : 'cpu-el1', commands, {virtualization});
  // First result for AFFINITY_INFO(1) is OFF; second is ON.
  assert.equal(reply(text, 'smc c4000004 1 0'), 1n);
  assert.equal(reply(text, 'smc c4000003 1 50000000 cafe'), 0n);
  const states = [...text.matchAll(/=> smc c4000004 1 0\r[\s\S]*?Res:\s+0x([0-9a-f]+)/g)].map(m => BigInt('0x' + m[1]));
  assert.deepEqual(states, [1n, 0n]);
  assert.match(text, new RegExp('50000100: 000000000000cafe 000000000000000' + (virtualization ? '8' : '4')));
  assert.match(text, /50000110: 0000000080000001/);
  assert.equal(reply(text, 'smc c4000003 1 50000000 0'), 0xfffffffffffffffcn);
  assert.equal(reply(text, 'smc c4000003 7 50000000 0'), 0n);
  assert.equal(reply(text, 'smc c4000004 7 0'), 2n);
  assert.equal(reply(text, 'smc c4000003 7 50000000 1'), 0xfffffffffffffffbn);
  for (const command of ['smc c4000003 10 50000000 0', 'smc c4000003 200 50000000 0']) assert.equal(reply(text, command), 0xfffffffffffffffen);
  assert.equal(reply(text, 'smc c4000003 2 50000001 0'), 0xfffffffffffffff7n);
  assert.equal(reply(text, 'smc c4000004 2 0'), 1n);
  assert.equal(reply(text, 'smc 84000003 3 150001000 feedfacecafecafe'), 0n);
  assert.match(text, /50001100: 00000000cafecafe/);
  assert.equal(reply(text, 'smc c4000003 3 50001000 12345678abcdef01'), 0n);
  assert.match(text, /50001100: 12345678abcdef01/);
  const offStates = [...text.matchAll(/=> smc c4000004 3 0\r[\s\S]*?Res:\s+0x([0-9a-f]+)/g)].map(m => BigInt('0x' + m[1]));
  assert.deepEqual(offStates, [1n, 1n]);
  pass('real ' + (virtualization ? 'EL2' : 'EL1') + ' secondary entry records context/MPIDR; CPU_ON covers already-on/pending/invalid target/address, SMC32 truncation and CPU_OFF/restart');
}

const cases = [
  ['linux-normal', [], '', 4],
  ['linux-bad-methods', ['fdt rm /cpus/cpu@1 enable-method', 'fdt set /cpus/cpu@2 enable-method spin-table'], '', 2],
  ['linux-maxcpus', [], ' maxcpus=2', 2],
  ['linux-standard-ids', ['fdt set /psci cpu_on <0xffffffff>', 'fdt set /psci cpu_off <0xffffffff>', 'fdt set /psci cpu_suspend <0xffffffff>'], '', 4],
  ['linux-primary-no-method', ['fdt rm /cpus/cpu@0 enable-method'], '', 4],
];
for (const [name, edits, extra, count] of cases) {
  const text = await boot(name, ['fdt addr ${fdtcontroladdr}', 'fdt resize 4096', ...edits,
    'setenv bootargs console=ttyAMA0 earlycon=pl011,0x9000000' + extra,
    'booti 0x40400000 - ${fdtcontroladdr}'], {kernel: true, stop: /smp: Brought up 1 node, \d+ CPUs/});
  assert.match(text, new RegExp('smp: Brought up 1 node, ' + count + ' CPUs'));
  assert.match(text, /PSCIv1\.1 detected in firmware/); assert.match(text, /SMC Calling Convention v1\.5/);
  if (name === 'linux-bad-methods') {
    assert.match(text, /cpu@1: missing enable-method property/);
    assert.match(text, /CPU 2: missing or invalid cpu-release-addr property/);
    assert.match(text, /CPU3: Booted secondary processor/);
    assert.doesNotMatch(text, /CPU[12]: Booted secondary processor/);
  } else assert.doesNotMatch(text, /missing enable-method property|missing or invalid cpu-release-addr/);
  pass(name + ' real Debian kernel activates ' + count + ' CPUs with the expected DT/policy behavior');
}
put('manifest.json', JSON.stringify({descriptors, kernelPackage: readFileSync(join(work, 'linux-export/package-version.txt'), 'utf8').trim(),
  kernelSha256: sha(readFileSync(join(work, 'linux-export/Image'))), firmwareSha256: sha(readFileSync(join(build, 'qemu_fw.bios'))),
  scope: 'native non-TBB TF-A release and U-Boot SMC/HVC builds, owned QEMU CPU fixtures, actual Linux SMP initialization; no physical board or rootfs boot'}, null, 2) + '\n');
