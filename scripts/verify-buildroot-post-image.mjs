#!/usr/bin/env node
// Extract the scripts printed in Buildroot Ch 15 and run them on small fixtures.
// Needs python3. Optional inputs, each reported as SKIPPED when missing:
//   BUILDROOT_REVIEW_MAKEFILE  the Makefile of Buildroot 2026.02.3 (argument order)
//   MAKE                       GNU Make 4 or later (default: make)
//   UBOOT_TOOLS_DIR            tools/ of a U-Boot build with FIT signing; also needs dtc, fdtget, openssl
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const article = 'src/content/blog/embedded/buildroot/chapter15-post-build-deep.md';
const text = readFileSync(join(repo, article), 'utf8');
// Always a new directory, so nothing from an earlier run can pass.
const work = mkdtempSync(join(process.env.BUILDROOT_HOOK_REVIEW_WORK ?? tmpdir(), 'buildroot-post-image-'));
const results = [];
const pass = s => { results.push(`PASS ${s}`); console.log(`PASS ${s}`); };
const skip = s => { results.push(`SKIPPED ${s}`); console.log(`SKIPPED ${s}`); };

const blocks = new Map([...text.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)].map(m => [m[1], m[2]]));
const block = name => { assert.ok(blocks.has(name), `article example missing: ${name}`); return blocks.get(name); };
const put = (name, body) => {
  const file = join(work, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  return file;
};
const run = (args, { env = {}, status = 0, cwd = work } = {}) => {
  const r = spawnSync(args[0], args.slice(1), { cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60000 });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  if (status === 'fail') assert.ok(r.status > 0, `${args.join(' ')} should fail\n${out}`);
  else assert.equal(r.status, status, `${args.join(' ')}\n${r.error ?? ''}\n${out}`);
  return out;
};
const found = tool => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', tool]).status === 0;

for (const [name, body] of blocks) {
  if (body.startsWith('#!/bin/sh')) run(['sh', '-n', put(`syntax/${name.replaceAll('/', '_')}`, body)]);
}

// 1. post-build and post-image edit output/target, which survives between builds.
const line = '::respawn:/usr/bin/acmed';
const wrongBuild = put('post-build-wrong.sh', block('post-build.sh (wrong)'));
const wrongImage = put('post-image-wrong.sh', block('post-image.sh (wrong)'));
const fixedBuild = put('post-build.sh', block('post-build.sh'));
const newTarget = name => { put(`${name}/etc/inittab`, '::sysinit:/etc/init.d/rcS\n'); return join(work, name); };
const lines = dir => readFileSync(join(dir, 'etc/inittab'), 'utf8').split('\n').filter(x => x === line).length;
const stale = newTarget('stale');
const seen = [];
for (let build = 0; build < 3; build++) {
  run(['sh', wrongBuild], { env: { TARGET_DIR: stale } });
  // The image is made here, between post-build and post-image.
  seen.push([lines(stale), existsSync(join(stale, 'etc/acme-release'))]);
  run(['sh', wrongImage], { env: { TARGET_DIR: stale } });
}
assert.deepEqual(seen, [[1, false], [2, true], [3, true]]);
run(['sh', fixedBuild], { env: { TARGET_DIR: stale } });
assert.equal(lines(stale), 3, 'the fixed script must not hide lines left by the wrong one');
const clean = newTarget('clean');
for (let build = 0; build < 3; build++) {
  run(['sh', fixedBuild], { env: { TARGET_DIR: clean } });
  assert.equal(lines(clean), 1);
  assert.equal(readFileSync(join(clean, 'etc/acme-release'), 'utf8'), '1.4.2\n');
}
pass('post-build: wrong script repeats the line, fixed script does not, stale lines remain');

// 2. check-rootfs.py: one good image and one wrong image per kind of mistake.
const checker = put('board/check-rootfs.py', block('board/acme/check-rootfs.py'));
put('board/rootfs.expect', block('board/acme/rootfs.expect'));
const maker = put('make-tar.py', `import os, struct, sys, tarfile
out, kind = sys.argv[1:]
os.makedirs(out)
with tarfile.open(out + "/rootfs.tar", "w", format=tarfile.PAX_FORMAT) as tar:
    def add(name, mode, uid=0, type=tarfile.REGTYPE, cap=None):
        m = tarfile.TarInfo(name)
        m.mode, m.uid, m.gid, m.type = mode, uid, uid, type
        if cap is not None:
            raw = struct.pack("<5I", 0x02000000 | cap, 1 << 13, 0, 0, 0)
            m.pax_headers = {"SCHILY.xattr.security.capability": raw.decode("utf-8", "surrogateescape")}
        tar.addfile(m)
    bad = kind == "bad"
    add("./etc/hostname", 0o644 if bad else 0o600)
    add("./opt/acme", 0o700, 0 if bad else 500, tarfile.REGTYPE if kind == "file" else tarfile.DIRTYPE)
    add("./usr/bin/acme-ping", 0o755, cap=None if bad else 0 if kind == "permitted" else 1)
    if bad:
        add("./etc/init.d/S50telnet", 0o755)
`);
const check = (kind, status) => {
  run(['python3', '-I', maker, join(work, 'images', kind), kind]);
  return run(['python3', checker, join(work, 'images', kind)], { status });
};
assert.equal(check('good', 0), '');
const report = check('bad', 1);
assert.ok(text.includes('```text\n' + report + '```'), `the article does not print this report:\n${report}`);
assert.match(check('permitted', 1), /^\/usr\/bin\/acme-ping: .*have 755 0:0 caps=0x2000\+p\n$/);
assert.match(check('file', 1), /^\/opt\/acme: .*have 700 500:500\n$/);
pass('check-rootfs.py: good image, printed report, +p capability, file instead of directory');

// 3. The upstream recipe: argument order, and a failing script stops the later ones.
if (process.env.BUILDROOT_REVIEW_MAKEFILE) {
  const source = readFileSync(process.env.BUILDROOT_REVIEW_MAKEFILE, 'utf8');
  const recipe = source.match(/^\.PHONY: target-post-image\n([\s\S]*?)(?=^\.PHONY: source)/m)?.[0];
  assert.ok(recipe, 'upstream post-image recipe missing');
  put('upstream.mk', `qstrip = $(strip $(subst ",,$(1)))
define sep


endef
MESSAGE = printf '%s\\n' $(1)
EXTRA_ENV = env
target-finalize staging-finalize:
\t@:
${recipe}`);
  const capture = put('capture-args.sh', '#!/bin/sh\nset -eu\nprintf "%s\\n" "$@" > "$HOOK_ARGS_LOG"\n');
  chmodSync(capture, 0o755);
  chmodSync(checker, 0o755);
  const log = join(work, 'args.log');
  const target = (images, scripts, status) => {
    rmSync(log, { force: true });
    return run([process.env.MAKE ?? 'make', '-s', '-f', 'upstream.mk', 'target-post-image',
      `ROOTFS_COMMON_TAR=${join(work, 'unused.tar')}`, `BINARIES_DIR=${images}`,
      `BR2_ROOTFS_POST_IMAGE_SCRIPT=${scripts}`, 'BR2_ROOTFS_POST_SCRIPT_ARGS=acme-edge production',
      'BR2_ROOTFS_POST_IMAGE_SCRIPT_ARGS=-c board.cfg'], { env: { HOOK_ARGS_LOG: log }, status });
  };
  const good = join(work, 'images/good');
  target(good, `${checker} ${capture}`, 0);
  assert.equal(readFileSync(log, 'utf8'), [good, 'acme-edge', 'production', '-c', 'board.cfg', ''].join('\n'));
  target(join(work, 'images/bad'), `${checker} ${capture}`, 2);
  assert.ok(!existsSync(log), 'a script ran after the check had failed');
  pass('upstream recipe: argument order; a failed check stops the next script');
} else skip('upstream recipe: set BUILDROOT_REVIEW_MAKEFILE');

// 4. sign-fit.sh with real tools: it signs, and it stops when the build directory is ambiguous.
const tools = process.env.UBOOT_TOOLS_DIR && resolve(process.env.UBOOT_TOOLS_DIR);
if (tools && ['dtc', 'fdtget', 'openssl'].every(found)) {
  const sign = put('board/sign-fit.sh', block('board/acme/sign-fit.sh'));
  put('board/fit.its', `/dts-v1/;
/ {
    description = "signing fixture, not a bootable image";
    #address-cells = <1>;
    images {
        kernel-1 {
            data = /incbin/("zImage");
            type = "kernel"; arch = "arm"; os = "linux"; compression = "none";
            load = <0x80008000>; entry = <0x80008000>;
            hash-1 { algo = "sha256"; };
        };
        fdt-1 {
            data = /incbin/("u-boot.dtb");
            type = "flat_dt"; arch = "arm"; compression = "none";
            hash-1 { algo = "sha256"; };
        };
    };
${block('fit.its (configurations)')}};
`);
  put('sign/images/zImage', 'fixture payload\n');
  run(['dtc', '-I', 'dts', '-O', 'dtb', '-o', join(work, 'sign/images/u-boot.dtb'), put('empty.dts', '/dts-v1/;\n/ { model = "fixture"; };\n')]);
  mkdirSync(join(work, 'keys'));
  run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=dev', '-days', '30',
    '-keyout', join(work, 'keys/dev.key'), '-out', join(work, 'keys/dev.crt')]);
  const build = join(work, 'sign/build');
  const env = { BUILD_DIR: build, BINARIES_DIR: join(work, 'sign/images'), SIGNING_KEYDIR: join(work, 'keys') };
  mkdirSync(join(build, 'uboot-tools-2025.10/tools'), { recursive: true });
  assert.match(run(['sh', sign], { env, status: 1 }), /found: none/);
  for (const t of ['mkimage', 'fit_check_sign']) cpSync(join(tools, t), join(build, 'uboot-2026.01/tools', t));
  assert.match(run(['sh', sign], { env }), /Signature check OK/);
  assert.ok(!existsSync(join(work, 'sign/images/fit.its')));
  run(['sh', sign], { env: { ...env, SIGNING_KEYDIR: '' }, status: 'fail' });
  cpSync(join(build, 'uboot-2026.01'), join(build, 'uboot-2025.10'), { recursive: true });
  assert.match(run(['sh', sign], { env, status: 1 }), /need exactly one U-Boot build/);
  pass('sign-fit.sh: signs with uboot-tools present; stops with no key directory, no build and two builds');
} else skip('sign-fit.sh: set UBOOT_TOOLS_DIR and install dtc, fdtget, openssl');

put('manifest.json', JSON.stringify({
  article,
  sha256: createHash('sha256').update(text).digest('hex'),
  results,
  scope: 'article scripts on synthetic fixtures; no Buildroot image build, no genimage, no boot',
}, null, 2) + '\n');
console.log(`Fixtures and manifest: ${work}`);
