#!/usr/bin/env node
// Extract the published examples; --prepare emits a Linux runner for a guest.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const article = 'src/content/blog/embedded/buildroot/chapter15-post-build-deep.md';
const work = resolve(process.env.BUILDROOT_HOOK_REVIEW_WORK ?? '/private/tmp/buildroot-post-image-review');
mkdirSync(work, { recursive: true });
const current = readFileSync(join(repo, article), 'utf8');
const baseline = spawnSync('git', ['show', `HEAD:${article}`], { cwd: repo, encoding: 'utf8' });
assert.equal(baseline.status, 0, baseline.stderr);
assert.equal(current.split('---')[1], baseline.stdout.split('---')[1], 'frontmatter changed');
assert.match(current, /^draft: false$/m);
const blocks = s => [...s.matchAll(/^```bash\n([\s\S]*?)^```/gm)].map(m => m[1]);
// Historical broken invocation remains reproducible after the repair is committed.
const oldHelper = '#!/bin/sh\nset -e\nexport PATH="${HOST_DIR}/bin:${HOST_DIR}/sbin:${PATH}"\nmkimage -f "${BOARD_DIR}/u-boot.its" "${BINARIES_DIR}/fitImage"\n';
const helper = blocks(current).find(s => s.includes('export PATH='));
const postImage = blocks(current).find(s => s.includes('BOARD_DIR=') && s.includes('u-boot.its') && !s.includes('export PATH='));
assert.ok(oldHelper && helper && postImage, 'article examples missing');
const put = (name, body) => writeFileSync(join(work, name), body);
put('old-helper.sh', oldHelper);
put('helper.sh', helper);
put('post-image.sh', postImage);
for (const body of blocks(current).filter(s => s.startsWith('#!/bin/sh'))) {
  const result = spawnSync('sh', ['-n'], { input: body, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}
put('u-boot.its', `/dts-v1/;
/ {
    description = "post-image path regression";
    #address-cells = <1>;
    images {
        kernel-1 {
            description = "fixture payload, not a bootable kernel";
            data = /incbin/("zImage");
            type = "kernel"; arch = "arm"; os = "linux";
            compression = "none"; load = <0x80008000>; entry = <0x80008000>;
            hash-1 { algo = "sha256"; };
        };
    };
    configurations {
        default = "conf-1";
        conf-1 { description = "fixture"; kernel = "kernel-1"; };
    };
};
`);
// Run the exact upstream target-post-image recipe, without building a rootfs.
if (process.env.BUILDROOT_REVIEW_MAKEFILE) {
  const source = readFileSync(process.env.BUILDROOT_REVIEW_MAKEFILE, 'utf8');
  const recipe = source.match(/^\.PHONY: target-post-image\n([\s\S]*?)(?=^\.PHONY: source)/m)?.[0];
  assert.ok(recipe, 'upstream post-image recipe missing');
  put('upstream-target.mk', `qstrip = $(strip $(subst ",,$(1)))
define sep


endef
MESSAGE = printf '%s\\n' $(1)
EXTRA_ENV = env
target-finalize staging-finalize:
\t@:
${recipe}`);
  put('upstream-Makefile.sha256', createHash('sha256').update(source).digest('hex') + '\n');
} else {
  throw new Error('Set BUILDROOT_REVIEW_MAKEFILE to the pinned 2026.02.3 Makefile');
}
put('capture-args.sh', '#!/bin/sh\nset -eu\nprintf "%s\\n" "$@" > "$HOOK_ARGS_LOG"\n');
put('run.sh', `#!/bin/sh
set -eu
cd "$(dirname "$0")"
fixture_dir="$PWD"
export SOURCE_DATE_EPOCH=1700000000
mkdir -p board images host/bin
cp u-boot.its board/u-boot.its
cp post-image.sh board/post-image.sh
printf 'known kernel payload\\n' > images/zImage
export BINARIES_DIR="$fixture_dir/images" HOST_DIR="$fixture_dir/host"
mkimage -V
dtc --version
if BOARD_DIR="$fixture_dir/board" sh old-helper.sh > old-helper.log 2>&1; then
    echo 'FAIL old helper unexpectedly succeeded'; exit 1
fi
grep 'zImage' old-helper.log
echo 'PASS original helper fails when payload exists only in images/'
cp helper.sh board/helper.sh
sh board/helper.sh > helper.log 2>&1
test ! -e images/u-boot.its
dumpimage -T flat_dt -p 0 -o extracted.bin images/fitImage >> helper.log 2>&1
cmp extracted.bin images/zImage
cp images/fitImage first.fit
sh board/helper.sh >> helper.log 2>&1
cmp first.fit images/fitImage
echo 'PASS corrected helper: exact payload, cleanup, repeat with fixed timestamp'
sh board/post-image.sh > post-image.log 2>&1
cmp first.fit images/fitImage
test ! -e images/u-boot.its
echo 'PASS full post-image example'
mkdir -p 'board with spaces'
cp u-boot.its post-image.sh 'board with spaces/'
sh 'board with spaces/post-image.sh' >> post-image.log 2>&1
cmp first.fit images/fitImage
echo 'PASS quoted script path (standalone invocation)'
mv images/zImage images/saved-payload
if sh board/helper.sh > missing.log 2>&1; then
    echo 'FAIL missing payload was accepted'; exit 1
fi
mv images/saved-payload images/zImage
sh board/helper.sh >> helper.log 2>&1
cmp first.fit images/fitImage
echo 'PASS missing payload fails and retry recovers'
chmod +x capture-args.sh
export HOOK_ARGS_LOG="$fixture_dir/args.log"
make -s -f upstream-target.mk target-post-image \\
    ROOTFS_COMMON_TAR="$fixture_dir/unused-common.tar" \\
    BINARIES_DIR="$BINARIES_DIR" \\
    BR2_ROOTFS_POST_IMAGE_SCRIPT="$fixture_dir/capture-args.sh" \\
    BR2_ROOTFS_POST_SCRIPT_ARGS='acme-edge production' \\
    BR2_ROOTFS_POST_IMAGE_SCRIPT_ARGS='-c board.cfg'
printf '%s\\n' "$BINARIES_DIR" acme-edge production -c board.cfg > expected-args
cmp expected-args args.log
echo 'PASS upstream recipe: images path, common args, post-image args in order'
`);
put('manifest.json', JSON.stringify({
  article, head: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim(),
  beforeSha256: createHash('sha256').update(baseline.stdout).digest('hex'),
  afterSha256: createHash('sha256').update(current).digest('hex'),
  scope: 'standalone FIT assembly with a synthetic payload and extracted upstream argument recipe; no image build or boot',
}, null, 2) + '\n');
if (!process.argv.includes('--prepare')) {
  const result = spawnSync('sh', [join(work, 'run.sh')], { encoding: 'utf8' });
  put('results.log', (result.stdout ?? '') + (result.stderr ?? ''));
  process.stdout.write(readFileSync(join(work, 'results.log')));
  assert.equal(result.status, 0, result.error?.message ?? 'Linux runner failed');
}
console.log(`Prepared article-derived fixtures: ${work}`);
