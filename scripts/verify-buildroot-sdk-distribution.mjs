#!/usr/bin/env node
// Prepare a Linux review of the article's unpack and relocate commands on a real Buildroot SDK.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const path = 'src/content/blog/embedded/buildroot/chapter17-sdk.md';
const source = readFileSync(join(repo, path), 'utf8');
const before = spawnSync('git', ['show', `HEAD:${path}`], { cwd: repo, encoding: 'utf8' });
assert.equal(before.status, 0);
assert.equal(source.split('---')[1], before.stdout.split('---')[1]);
assert.match(source, /^draft: false$/m);
const work = resolve(process.env.BUILDROOT_SDK_REVIEW_WORK ?? '/private/tmp/buildroot-sdk-review');
mkdirSync(work, { recursive: true });
const put = (n, v) => writeFileSync(join(work, n), v);
const blocks = [...source.matchAll(/^```bash\n([\s\S]*?)^```/gm)].map(m => m[1]);
const consume = blocks.find(s => s.includes('tar xzf aarch64-buildroot-linux-gnu_sdk-buildroot.tar.gz') && s.includes('./relocate-sdk.sh'));
assert.ok(consume);
put('consume.sh', 'set -eu\n' + consume);
put('sdk-review.defconfig', `BR2_aarch64=y
BR2_TOOLCHAIN_EXTERNAL=y
BR2_TOOLCHAIN_EXTERNAL_ARM_AARCH64=y
BR2_JLEVEL=2
BR2_INIT_NONE=y
BR2_SYSTEM_BIN_SH_NONE=y
# BR2_PACKAGE_BUSYBOX is not set
# BR2_TARGET_ROOTFS_TAR is not set
BR2_PACKAGE_HOST_ENVIRONMENT_SETUP=y
`);
put('build.sh', `#!/usr/bin/env bash
set -eu
cd "$SDK_REVIEW_ROOT/buildroot-2026.02.3"
make O="$SDK_REVIEW_ROOT/output" BR2_DEFCONFIG="$SDK_REVIEW_FIXTURES/sdk-review.defconfig" defconfig
make O="$SDK_REVIEW_ROOT/output" sdk
`);
put('verify.sh', `#!/usr/bin/env bash
set -eu
cd "$SDK_REVIEW_ROOT"
work_dir="$(mktemp -d "$PWD/verify.XXXXXX")"
archive="$SDK_REVIEW_ROOT/output/images/aarch64-buildroot-linux-gnu_sdk-buildroot.tar.gz"
test -f "$archive"
mkdir -p "$work_dir/consumer" "$work_dir/home"
ln "$archive" "$work_dir/consumer/"
cd "$work_dir/consumer"
HOME="$work_dir/home" bash "$SDK_REVIEW_FIXTURES/consume.sh" > "$work_dir/consume.log" 2>&1
sdk="$work_dir/home/sdk/aarch64-buildroot-linux-gnu_sdk-buildroot"
test "$(cat "$sdk/share/buildroot/sdk-location")" = "$(cd "$sdk"; pwd -P)"
"$sdk/relocate-sdk.sh" > "$work_dir/relocate-again.log"
grep 'already been relocated' "$work_dir/relocate-again.log"
echo 'PASS article extract/relocate on real SDK'
# Move after first relocation and relocate again before using the real tools.
mv "$sdk" "$work_dir/moved-sdk"
sdk="$work_dir/moved-sdk"
"$sdk/relocate-sdk.sh" > "$work_dir/relocate-moved.log"
echo 'PASS second relocation after moving SDK'
mkdir -p "$work_dir/apps/make" "$work_dir/apps/cmake" "$work_dir/apps/meson" "$work_dir/apps/autotools"
printf '#include <stdio.h>\\nint main(void){puts("SDK runtime OK");return 0;}\\n' > "$work_dir/main.c"
for kind in make cmake meson autotools; do cp "$work_dir/main.c" "$work_dir/apps/$kind/main.c"; done
printf 'hello: main.c\\n\\t$(CC) $(CFLAGS) $(LDFLAGS) -o $@ $<\\n' > "$work_dir/apps/make/Makefile"
printf 'cmake_minimum_required(VERSION 3.16)\\nproject(sdk_hello C)\\nadd_executable(hello main.c)\\n' > "$work_dir/apps/cmake/CMakeLists.txt"
printf "project('sdk-hello', 'c')\\nexecutable('hello', 'main.c')\\n" > "$work_dir/apps/meson/meson.build"
cat > "$work_dir/apps/autotools/configure.ac" <<'EOF'
AC_INIT([sdk-hello], [1.0])
AC_CONFIG_SRCDIR([main.c])
AM_INIT_AUTOMAKE([foreign])
AC_PROG_CC
AC_CONFIG_FILES([Makefile])
AC_OUTPUT
EOF
printf 'bin_PROGRAMS = hello\\nhello_SOURCES = main.c\\n' > "$work_dir/apps/autotools/Makefile.am"
(cd "$work_dir/apps/autotools"; autoreconf -fi) > "$work_dir/autoreconf.log" 2>&1
(cd "$work_dir/apps/autotools"; ./configure --with-sysroot=/tmp/sdk-sysroot) > "$work_dir/old-autotools-option.log" 2>&1
grep 'unrecognized options: --with-sysroot' "$work_dir/old-autotools-option.log"
echo 'PASS generic Autoconf does not recognize historical --with-sysroot'
# environment-setup uses variables that may be unset in the caller's shell.
set +u
. "$sdk/environment-setup" > "$work_dir/environment.log"
set -u
sysroot="$($CC -print-sysroot)"
printf 'CC=%s\\nCXX=%s\\nsysroot=%s\\n' "$CC" "$CXX" "$sysroot" > "$work_dir/toolchain.log"
"$CC" --version >> "$work_dir/toolchain.log"
make -C "$work_dir/apps/make" CC="$CC" CFLAGS="$CFLAGS" LDFLAGS="$LDFLAGS" > "$work_dir/make.log" 2>&1
cmake -S "$work_dir/apps/cmake" -B "$work_dir/apps/cmake/build" -DCMAKE_TOOLCHAIN_FILE="$sdk/share/buildroot/toolchainfile.cmake" > "$work_dir/cmake.log" 2>&1
cmake --build "$work_dir/apps/cmake/build" >> "$work_dir/cmake.log" 2>&1
meson setup "$work_dir/apps/meson/build" "$work_dir/apps/meson" --cross-file "$sdk/etc/meson/cross-compilation.conf" > "$work_dir/meson.log" 2>&1
meson compile -C "$work_dir/apps/meson/build" >> "$work_dir/meson.log" 2>&1
(cd "$work_dir/apps/autotools"; ./configure --host=aarch64-none-linux-gnu --prefix=/usr; make) > "$work_dir/autotools.log" 2>&1
loader="$sysroot/lib/ld-linux-aarch64.so.1"
test -e "$loader"
for binary in "$work_dir/apps/make/hello" "$work_dir/apps/cmake/build/hello" "$work_dir/apps/meson/build/hello" "$work_dir/apps/autotools/hello"; do
    file "$binary" >> "$work_dir/elf.log"
    "$loader" --library-path "$sysroot/lib:$sysroot/usr/lib" "$binary" | grep '^SDK runtime OK$'
done
echo 'PASS Make/CMake/Meson/Autotools compile and run with relocated SDK loader and libraries'
cat > "$work_dir/cxx.cpp" <<'EOF'
#include <iostream>
int main(){std::cout << "SDK C++ OK" << std::endl;}
EOF
$CXX $CXXFLAGS -o "$work_dir/hello-cxx" "$work_dir/cxx.cpp" > "$work_dir/cxx.log" 2>&1
"$loader" --library-path "$sysroot/lib:$sysroot/usr/lib" "$work_dir/hello-cxx" | grep '^SDK C++ OK$'
echo 'PASS C++ compiler and runtime from relocated SDK'
printf '%s\\n' "$work_dir" > "$SDK_REVIEW_ROOT/last-verify-dir"
`);
for (const name of ['consume.sh', 'build.sh', 'verify.sh']) {
  const r = spawnSync('bash', ['-n', join(work, name)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}
put('manifest.json', JSON.stringify({
  article: path, head: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim(),
  beforeSha256: createHash('sha256').update(before.stdout).digest('hex'),
  afterSha256: createHash('sha256').update(source).digest('hex'),
  scope: 'actual minimal Buildroot external-toolchain SDK; no firmware deployment',
}, null, 2) + '\n');
console.log(`Prepared SDK build and verification: ${work}`);
