#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const lab=join(work,'ch19-21/guest-export');mkdirSync(lab,{recursive:true});
if(process.argv.includes('--check')){
 const log=readFileSync(join(lab,'update-results.log'),'utf8');
 for(const x of ['RAUC_REAL_INSTALL','RAUC_REJECTION','SWUPDATE_REJECTION','SWUPDATE_BACKENDS','CERT_PURPOSE','UPDATE_CONTRACTS_COMPLETE'])assert.match(log,new RegExp('^PASS '+x+'$','m'));
 assert.equal(readFileSync(join(lab,'update-exit.txt'),'utf8').trim(),'0');
 assert.match(readFileSync(join(lab,'swupdate-debian-defconfig'),'utf8'),/^CONFIG_SSL_IMPL_WOLFSSL=y$/m);
 for(const eku of ['emailProtection','codeSigning'])for(const mode of ['default','codesign'])assert.equal(readFileSync(join(lab,'update-evidence',`cert-${eku}-${mode}.txt`),'utf8').trim(),'0');
 console.log(log.trim());process.exit(0);
}
if(process.argv.includes('--roundtrip')){
 const env=readFileSync(join(lab,'env-returned.raw')).subarray(0,0x40000);let crc=0xffffffff;for(const b of env.subarray(4)){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}assert.equal(env.readUInt32LE(0),(crc^0xffffffff)>>>0);
 const args=['-machine','virt','-cpu','cortex-a57','-m','1024','-nographic','-monitor','none','-nic','none','-drive','if=pflash,unit=0,format=raw,readonly=on,file='+join(work,'ch16-18/rauc0.raw'),'-drive','if=pflash,unit=1,format=raw,readonly=on,file='+join(lab,'env-returned.raw')];
 writeFileSync(join(lab,'roundtrip-args.json'),JSON.stringify(args,null,2));let out='',armed=false,index=0,expired=false;
 const p=spawn('qemu-system-aarch64',args,{stdio:['pipe','pipe','pipe']});const timer=setTimeout(()=>{expired=true;p.kill('SIGTERM');},20000);
 const commands=['printenv BOOT_ORDER BOOT_A_LEFT BOOT_B_LEFT ustate','echo REVIEW_DONE'];
 const collect=b=>{out+=b.toString();if(!armed&&/Hit any key to stop autoboot/.test(out)){armed=true;p.stdin.write('\n');}const prompts=(out.match(/(?:^|[\r\n])=> /g)??[]).length;if(armed&&prompts>index&&index<commands.length)p.stdin.write(commands[index++]+'\n');if(/\r?\nREVIEW_DONE\r?\n/.test(out))p.kill('SIGTERM');};p.stdout.on('data',collect);p.stderr.on('data',collect);await new Promise((ok,fail)=>{p.on('error',fail);p.on('close',ok);});clearTimeout(timer);writeFileSync(join(lab,'roundtrip.log'),out);assert.equal(expired,false,'roundtrip timeout');assert.match(out,/Loading Environment from Flash\.\.\. OK/);for(const value of ['BOOT_ORDER=A B','BOOT_A_LEFT=3','BOOT_B_LEFT=0','ustate=1'])assert.ok(out.includes('\n'+value+'\r\n'),value);
 writeFileSync(join(lab,'roundtrip-manifest.json'),JSON.stringify({environmentSha256:createHash('sha256').update(env).digest('hex'),crc32:env.readUInt32LE(0).toString(16),scope:'actual Linux updater/libubootenv write followed by real U-Boot pflash read; dedicated files, no physical media'},null,2)+'\n');console.log('PASS Linux→U-Boot environment CRC and four update variables');process.exit(0);
}
assert.ok(process.argv.includes('--prepare'),'Use --prepare to create guest fixture, --check after guest execution');
copyFileSync(join(work,'ch16-18/rauc1.raw'),join(lab,'uboot-env-seed.raw'));
const script=String.raw`#!/bin/bash
set -Eeuo pipefail
export LC_ALL=C
out=/mnt/reviewout
lab=$(mktemp -d /var/tmp/bootloader-update-review.XXXXXX)
printf '%s\n' "$lab" > "$out/last-update-lab.txt"
cd "$lab"
loops=()
rauc_pid=
fw_existing=0
hw_existing=0
if test -f /etc/fw_env.config; then cp /etc/fw_env.config fw_env.original; fw_existing=1; fi
if test -f /etc/hwrevision; then cp /etc/hwrevision hwrevision.original; hw_existing=1; fi
cleanup() {
 local rc=$?
 trap - EXIT
 cd "$lab"
 if test -n "$rauc_pid"; then kill "$rauc_pid" 2>/dev/null || true; wait "$rauc_pid" 2>/dev/null || true; fi
 for dev in "\${loops[@]}"; do losetup -d "$dev" 2>/dev/null || true; done
 if test "$fw_existing" = 1; then cp fw_env.original /etc/fw_env.config; else unlink /etc/fw_env.config 2>/dev/null || true; fi
 if test "$hw_existing" = 1; then cp hwrevision.original /etc/hwrevision; else unlink /etc/hwrevision 2>/dev/null || true; fi
 cp env.raw "$out/env-returned.raw" 2>/dev/null || true
 mkdir -p "$out/update-evidence"
 find . -maxdepth 1 -type f \( -name '*.log' -o -name '*.txt' -o -name 'system.conf' -o -name 'manifest.raucm' -o -name 'sw-description' -o -name '*.env' \) -exec cp '{}' "$out/update-evidence/" \;
 cp results.log "$out/update-results.log" 2>/dev/null || true
 printf '%s\n' "$rc" > "$out/update-exit.txt"
 exit "$rc"
}
trap cleanup EXIT
: > results.log
pass() { printf 'PASS %s\n' "$1" | tee -a "$lab/results.log"; }
expect_fail() { local logfile=$1; shift; if "$@" > "$logfile" 2>&1; then printf 'Unexpected success: %s\n' "$logfile"; return 1; fi; }
systemctl stop rauc.service swupdate.service swupdate.socket swupdate-progress.service 2>/dev/null || true
cp "$out/uboot-env-seed.raw" env.raw
printf '%s 0x0 0x40000\n' "$lab/env.raw" > /etc/fw_env.config
fw_printenv > initial.env
fw_setenv BOOT_ORDER 'A B'; fw_setenv BOOT_A_LEFT 3; fw_setenv BOOT_B_LEFT 3
for n in A B; do truncate -s 32M "slot$n.raw"; dev=$(losetup --find --show "slot$n.raw"); loops+=("$dev"); mkfs.ext4 -q -F "$dev"; done
slot_a=\${loops[0]}; slot_b=\${loops[1]}
sha256sum "$slot_a" > slot-a-before.txt
openssl req -x509 -newkey rsa:2048 -nodes -keyout dev.key -out dev.crt -subj /CN=review-rauc -days 2 > keygen.log 2>&1
openssl req -x509 -newkey rsa:2048 -nodes -keyout other.key -out other.crt -subj /CN=review-other -days 2 >> keygen.log 2>&1
mkdir -p bundle root data mounts
printf 'rootfs version 1.0.0\n' > root/VERSION
dd if=/dev/urandom of=root/padding bs=1M count=2 status=none
truncate -s 16M bundle/rootfs.ext4
mkfs.ext4 -q -F -d root bundle/rootfs.ext4
cat > bundle/manifest.raucm <<'EOF'
[update]
compatible=qemu-demo
version=1.0.0
[bundle]
format=verity
[image.rootfs]
filename=rootfs.ext4
EOF
cp bundle/manifest.raucm manifest.raucm
cat > system.conf <<EOF
[system]
compatible=qemu-demo
bootloader=uboot
data-directory=$lab/data
mountprefix=$lab/mounts
[keyring]
path=$lab/dev.crt
[slot.rootfs.0]
device=$slot_a
type=ext4
bootname=A
[slot.rootfs.1]
device=$slot_b
type=ext4
bootname=B
EOF
rauc --conf="$lab/system.conf" --cert=dev.crt --key=dev.key bundle bundle good.raucb > rauc-bundle.log 2>&1
rauc --conf="$lab/system.conf" --keyring=other.crt --cert=other.crt --key=other.key bundle bundle other.raucb > rauc-other-bundle.log 2>&1
rauc --conf="$lab/system.conf" info good.raucb > rauc-info.log 2>&1
expect_fail rauc-other-info.log rauc --conf="$lab/system.conf" info other.raucb
cp good.raucb damaged.raucb
python3 - <<'PY'
from pathlib import Path
p=Path('damaged.raucb');d=bytearray(p.read_bytes());d[4096]^=1;p.write_bytes(d)
PY
rauc --conf="$lab/system.conf" info damaged.raucb > rauc-damaged-info.log 2>&1
rauc --conf="$lab/system.conf" service --override-boot-slot=A > rauc-service.log 2>&1 &
rauc_pid=$!
for i in $(seq 1 30); do if rauc status > rauc-status.log 2>&1; then break; fi; sleep 0.2; done
grep -q 'rootfs.0 (A)' rauc-status.log
expect_fail rauc-damaged-install.log rauc install "$lab/damaged.raucb"
rauc install "$lab/good.raucb" > rauc-install.log 2>&1
fw_printenv BOOT_ORDER BOOT_A_LEFT BOOT_B_LEFT > rauc-installed.env
grep -qx 'BOOT_ORDER=B A' rauc-installed.env
head -c 16777216 "$slot_b" | cmp - bundle/rootfs.ext4
sha256sum -c slot-a-before.txt > slot-a-preserved.log
rauc status mark-bad other > rauc-mark-bad.log 2>&1
fw_printenv BOOT_ORDER BOOT_A_LEFT BOOT_B_LEFT > rauc-mark-bad.env
grep -qx 'BOOT_ORDER=A' rauc-mark-bad.env
grep -qx 'BOOT_B_LEFT=0' rauc-mark-bad.env
pass RAUC_REAL_INSTALL
pass RAUC_REJECTION
kill "$rauc_pid"; wait "$rauc_pid" || true; rauc_pid=

mkdir -p swu
cd swu
dd if=/dev/urandom of=image.raw bs=1M count=1 status=none
printf '\252' | dd of=image.raw bs=1 count=1 conv=notrunc status=none
hash=$(sha256sum image.raw | cut -d' ' -f1)
cat > sw-description <<EOF
software = {
 version = "2.0.0";
 hardware-compatibility: [ "1.0" ];
 images: ( { filename = "image.raw"; device = "$slot_a"; type = "raw"; sha256 = "$hash"; } );
 bootenv: ( { name = "BOOT_ORDER"; value = "A B"; }, { name = "BOOT_A_LEFT"; value = "3"; } );
};
EOF
cp sw-description "$lab/sw-description"
printf 'qemu-virt 1.0\n' > /etc/hwrevision
openssl cms -sign -in sw-description -out sw-description.sig -signer ../dev.crt -inkey ../dev.key -outform DER -nosmimecap -binary
printf 'sw-description\nsw-description.sig\nimage.raw\n' | cpio -o -H crc > good.swu 2> "$lab/cpio.log"
swupdate -v -c -k ../dev.crt -i good.swu > "$lab/swu-check.log" 2>&1
expect_fail "$lab/swu-missing-key.log" swupdate -c -i good.swu
expect_fail "$lab/swu-untrusted-key.log" swupdate -c -k ../other.crt -i good.swu
cp sw-description original-description
sed 's/value = "A B"/value = "B A"/' original-description > sw-description
printf 'sw-description\nsw-description.sig\nimage.raw\n' | cpio -o -H crc > damaged-description.swu 2>> "$lab/cpio.log"
cp original-description sw-description
expect_fail "$lab/swu-damaged-description.log" swupdate -c -k ../dev.crt -i damaged-description.swu
cp image.raw original-image.raw
printf '\000' | dd of=image.raw bs=1 count=1 conv=notrunc status=none
printf 'sw-description\nsw-description.sig\nimage.raw\n' | cpio -o -H crc > damaged-image.swu 2>> "$lab/cpio.log"
cp original-image.raw image.raw
expect_fail "$lab/swu-damaged-image.log" swupdate -c -k ../dev.crt -i damaged-image.swu
printf 'qemu-virt wrong\n' > /etc/hwrevision
expect_fail "$lab/swu-wrong-hardware.log" swupdate -c -k ../dev.crt -i good.swu
printf 'qemu-virt 1.0\n' > /etc/hwrevision
pass SWUPDATE_REJECTION
fw_setenv BOOT_ORDER 'B A'; fw_setenv BOOT_A_LEFT 1
swupdate -v -k ../dev.crt -i good.swu > "$lab/swu-default-install.log" 2>&1
fw_printenv BOOT_ORDER BOOT_A_LEFT BOOT_B_LEFT > "$lab/swu-default.env"
grep -qx 'BOOT_ORDER=B A' "$lab/swu-default.env"
head -c 1048576 "$slot_a" | cmp - image.raw
swupdate -v -B uboot -k ../dev.crt -i good.swu > "$lab/swu-uboot-install.log" 2>&1
fw_printenv BOOT_ORDER BOOT_A_LEFT BOOT_B_LEFT ustate > "$lab/swu-uboot.env"
grep -qx 'BOOT_ORDER=A B' "$lab/swu-uboot.env"
grep -qx 'BOOT_A_LEFT=3' "$lab/swu-uboot.env"
grep -qx 'BOOT_B_LEFT=0' "$lab/swu-uboot.env"
pass SWUPDATE_BACKENDS
for kind in emailProtection codeSigning; do
 openssl req -x509 -newkey rsa:2048 -nodes -keyout "$kind.key" -out "$kind.crt" -subj "/CN=review-$kind" -days 2 -addext keyUsage=digitalSignature -addext "extendedKeyUsage=$kind" > "$lab/keygen-$kind.log" 2>&1
 openssl cms -sign -in sw-description -out sw-description.sig -signer "$kind.crt" -inkey "$kind.key" -outform DER -nosmimecap -binary
 printf 'sw-description\nsw-description.sig\nimage.raw\n' | cpio -o -H crc > "$kind.swu" 2>> "$lab/cpio.log"
 set +e
 swupdate -v -c -k "$kind.crt" -i "$kind.swu" > "$lab/cert-$kind-default.log" 2>&1
 printf '%s\n' "$?" > "$lab/cert-$kind-default.txt"
 swupdate -v --cert-purpose codeSigning -c -k "$kind.crt" -i "$kind.swu" > "$lab/cert-$kind-codesign.log" 2>&1
 printf '%s\n' "$?" > "$lab/cert-$kind-codesign.txt"
 set -e
done
test "$(cat "$lab/cert-emailProtection-default.txt")" = 0
test "$(cat "$lab/cert-codeSigning-default.txt")" = 0
test "$(cat "$lab/cert-codeSigning-codesign.txt")" = 0
test "$(cat "$lab/cert-emailProtection-codesign.txt")" = 0
cd "$lab"
pass CERT_PURPOSE
pass UPDATE_CONTRACTS_COMPLETE
`;
writeFileSync(join(lab,'update-review.sh'),script.replaceAll('\\${','${'),{mode:0o755});
console.log('Guest fixture prepared. Run bash /mnt/reviewout/update-review.sh in the dedicated Debian guest.');
