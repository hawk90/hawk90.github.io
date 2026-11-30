#!/usr/bin/env node
// Verify shell failure propagation, upstream Kconfig, and isolated artifact jobs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';

const repo = fileURLToPath(new URL('../', import.meta.url));
const work = resolve(process.env.BUILDROOT_CI_REVIEW_WORK ?? '/private/tmp/buildroot-ci-review');
mkdirSync(work, { recursive: true });
const put = (name, data) => writeFileSync(join(work, name), data);
const texts = {};
const hashes = {};
for (const file of ['chapter04-first-build.md', 'chapter19-cicd.md']) {
  const path = `src/content/blog/embedded/buildroot/${file}`;
  const text = texts[file] = readFileSync(join(repo, path), 'utf8');
  const before = spawnSync('git', ['show', `HEAD:${path}`], { cwd: repo, encoding: 'utf8' });
  assert.equal(before.status, 0, before.stderr);
  assert.equal(text.split('---')[1], before.stdout.split('---')[1]);
  assert.match(text, /^draft: false$/m);
  hashes[file] = { beforeSha256: createHash('sha256').update(before.stdout).digest('hex'),
    afterSha256: createHash('sha256').update(text).digest('hex') };
}
const text = texts['chapter19-cicd.md'];
const body = [...text.matchAll(/^```yaml\n([\s\S]*?)^```/gm)]
  .map(m => m[1]).find(s => s.startsWith('# .gitlab-ci.yml'));
assert.ok(body, 'GitLab example missing');
const ci = yaml.load(body);
const build = ci['.build_template'];
for (const key of ['build:imx8mp', 'build:rpi4']) {
  // js-yaml preserves the merge key on versions that do not apply YAML 1.1 merges.
  const job = ci[key];
  assert.ok(job.variables.BOARD);
  assert.ok(job.script || job['<<']?.script, 'build template not referenced');
}
assert.deepEqual(build.artifacts.paths, ['artifacts/${BOARD}/']);
assert.ok(build.script.indexOf('make sdk') < build.script.findIndex(s => s.startsWith('cp -a output/images')));
assert.ok(build.script.includes('make legal-info'));
put('example.gitlab-ci.yml', body);
for (const [name, commands] of Object.entries({
  'build-job.sh': [...ci.default.before_script, ...build.script],
  'package-job.sh': ci['package:sdk'].script,
  'deploy-job.sh': ci['deploy:artifacts'].script,
})) {
  assert.ok(commands.every(s => typeof s === 'string'), 'YAML script must contain strings');
  put(name, '#!/usr/bin/env bash\nset -e\n' + commands.join('\n') + '\n');
}
const firstBuild = [...texts['chapter04-first-build.md'].matchAll(/^```bash\n([\s\S]*?)^```/gm)]
  .map(m => m[1]).find(s => s.includes('tee build.log'));
assert.ok(firstBuild);
put('first-build.sh', firstBuild);
put('Kconfig', `mainmenu "CI cache path fixture"
config BR2_CCACHE
    bool "ccache"
config BR2_CCACHE_DIR
    string "ccache directory"
    depends on BR2_CCACHE
    default "fallback-cache"
`);
// These deliberately small make targets model the job boundary, not Buildroot.
put('fixture.mk', `.DEFAULT_GOAL := all
.PHONY: all olddefconfig sdk legal-info
%_defconfig:
\tprintf 'BR2_CCACHE=y\\n' > .config
olddefconfig:
\tKCONFIG_CONFIG=.config "$(KCONFIG_CONF)" --olddefconfig "$(KCONFIG_FIXTURE)"
all:
\t@echo fixture-build-stdout
\t@echo fixture-build-stderr >&2
\t@test "$(FIXTURE_FAIL)" != 1
\t@grep -F 'BR2_CCACHE_DIR="$(CI_PROJECT_DIR)/cache/ccache"' .config
\tmkdir -p output/images output/host
\tprintf '%s\\n' "$(BOARD)" > output/images/rootfs.ext4
\tprintf '%s\\n' "$(BOARD)" > output/host/toolchain-marker
sdk:
\ttest -f .config
\ttest -f output/host/toolchain-marker
\ttar -czf output/images/aarch64_sdk-buildroot.tar.gz -C output/host toolchain-marker
legal-info:
\tmkdir -p output/legal-info
\tprintf '%s\\n' "$(BOARD)" > output/legal-info/manifest.csv
`);
mkdirSync(join(work, 'bin'), { recursive: true });
put('bin/ccache', '#!/bin/sh\nprintf "fixture ccache %s\\n" "$*"\n');
put('bin/aws', `#!/bin/sh
set -eu
test "$1" = s3
case "$2" in
    sync) test -d "$3" ;;
    cp) test -f "$3" ;;
    *) exit 1 ;;
esac
printf '%s\\n' "$*" >> "$AWS_FIXTURE_LOG"
`);
put('run.sh', `#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
fixture_dir="$PWD"
test -x "$KCONFIG_CONF"
export KCONFIG_CONF KCONFIG_FIXTURE="$fixture_dir/Kconfig"
chmod +x bin/ccache bin/aws
export PATH="$fixture_dir/bin:$PATH"
export MAKEFILES="$fixture_dir/fixture.mk"
run_dir="$(mktemp -d "$fixture_dir/run.XXXXXX")"
cd "$run_dir"
mkdir -p pipeline-success pipeline-fail config-old
cd config-old
printf 'BR2_CCACHE=y\\nBR2_CCACHE_DIR=/tmp/ci-cache\\n' > .config
KCONFIG_CONFIG=.config "$KCONFIG_CONF" --olddefconfig "$KCONFIG_FIXTURE" > config.log 2>&1
grep '^BR2_CCACHE_DIR="fallback-cache"$' .config
echo 'PASS upstream Kconfig drops historical unquoted string'
cd ../pipeline-success
export FIXTURE_FAIL=0 BOARD=fixture CI_PROJECT_DIR="$PWD"
printf 'BR2_CCACHE=y\\nBR2_CCACHE_DIR="%s/cache/ccache"\\n' "$PWD" > .config
bash "$fixture_dir/first-build.sh" > run.log 2>&1
grep fixture-build-stdout build.log
grep fixture-build-stderr build.log
echo 'PASS first-build success and combined log'
cd ../pipeline-fail
export FIXTURE_FAIL=1 CI_PROJECT_DIR="$PWD"
set +e
bash -c 'make 2>&1 | tee build.log' > old.log 2>&1
old_rc=$?
bash "$fixture_dir/first-build.sh" > corrected.log 2>&1
new_rc=$?
set -e
test "$old_rc" = 0
test "$new_rc" != 0
echo 'PASS old pipeline masks failure; corrected pipeline fails'
cd "$run_dir"
export FIXTURE_FAIL=0
for BOARD in imx8mp_evk raspberrypi4_64; do
    export BOARD
    mkdir -p "$run_dir/jobs/$BOARD"
    cd "$run_dir/jobs/$BOARD"
    export CI_PROJECT_DIR="$PWD" BR2_DL_DIR="$PWD/cache/dl" CCACHE_DIR="$PWD/cache/ccache"
    bash "$fixture_dir/build-job.sh" > job.log 2>&1
    grep -F "BR2_CCACHE_DIR=\\"$CCACHE_DIR\\"" .config
    test -f "artifacts/$BOARD/images/aarch64_sdk-buildroot.tar.gz"
    test -f "artifacts/$BOARD/legal-info/manifest.csv"
    cmp output/images/rootfs.ext4 "artifacts/$BOARD/images/rootfs.ext4"
    tar -czf "$run_dir/$BOARD-artifacts.tgz" artifacts
done
echo 'PASS two isolated build jobs: quoted Kconfig, SDK and legal-info before archive'
cd "$run_dir"
mkdir -p failed-job
cd failed-job
export FIXTURE_FAIL=1 BOARD=imx8mp_evk CI_PROJECT_DIR="$PWD" BR2_DL_DIR="$PWD/cache/dl" CCACHE_DIR="$PWD/cache/ccache"
if bash "$fixture_dir/build-job.sh" > job.log 2>&1; then exit 1; fi
test ! -d artifacts
test ! -f output/images/aarch64_sdk-buildroot.tar.gz
echo 'PASS failed build stops before SDK and artifact assembly'
export FIXTURE_FAIL=0
cd "$run_dir"
mkdir -p package-job
cd package-job
tar -xzf "$run_dir/imx8mp_evk-artifacts.tgz"
test ! -f .config
test ! -d output/host
if make sdk > old-sdk.log 2>&1; then exit 1; fi
bash "$fixture_dir/package-job.sh"
tar -xzf sdk.tar.gz
test "$(cat toolchain-marker)" = imx8mp_evk
echo 'PASS SDK handoff works in a fresh job with artifacts only'
cd "$run_dir"
mkdir -p deploy-job
cd deploy-job
tar -xzf "$run_dir/imx8mp_evk-artifacts.tgz"
tar -xzf "$run_dir/raspberrypi4_64-artifacts.tgz"
cp "$run_dir/package-job/sdk.tar.gz" .
test "$(cat artifacts/imx8mp_evk/images/rootfs.ext4)" = imx8mp_evk
test "$(cat artifacts/raspberrypi4_64/images/rootfs.ext4)" = raspberrypi4_64
export CI_COMMIT_SHA=fixture-commit AWS_FIXTURE_LOG="$PWD/aws.log"
bash "$fixture_dir/deploy-job.sh"
test "$(wc -l < aws.log | tr -d ' ')" = 2
echo 'PASS both board payloads survive extraction; upload commands consume local files (AWS stub)'
`);
put('manifest.json', JSON.stringify({ hashes,
  head: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim(),
  scope: 'real upstream Kconfig; shell/job and tar handoff fixtures; make targets, ccache and AWS are fixtures, not full builds or remote services',
}, null, 2) + '\n');
if (!process.argv.includes('--prepare')) {
  const r = spawnSync('bash', [join(work, 'run.sh')], { encoding: 'utf8', maxBuffer: 2_000_000 });
  put('results.log', (r.stdout ?? '') + (r.stderr ?? ''));
  process.stdout.write(readFileSync(join(work, 'results.log')));
  assert.equal(r.status, 0, r.error?.message ?? 'runner failed');
}
console.log(`Prepared CI review fixtures: ${work}`);
