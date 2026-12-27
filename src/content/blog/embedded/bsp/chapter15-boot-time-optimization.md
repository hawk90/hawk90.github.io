---
title: "BSP 부트 시간 최적화 — Bootchart·initcall_debug·부팅 경로 측정"
slug: "embedded/bsp/chapter15-boot-time-optimization"
date: 2026-05-18T09:15:00
description: "blame에서 1초 가까이 걸린 서비스를 끄면 부팅도 1초 빨라질까요. 실제 부팅 기록으로 줄어들 시간을 미리 계산하고, 부트로더부터 앱까지 손댈 순서를 정합니다."
series: "BSP Development"
seriesOrder: 15
tags: [embedded, bsp, boot-time, optimization, sub-second]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **오래 걸린 서비스를 끈다고 부팅이 그만큼 빨라지지는 않습니다.** 제품의 첫 동작까지 이어지는 길 위에 있는 것만 줄어듭니다. 끄기 전에 "이것이 0초가 되면 얼마나 당겨지나"를 먼저 계산합니다.

## 어떤 문제를 푸는가

Debian을 올린 카메라 보드가 켜지고 첫 화면이 나올 때까지 15초가 걸립니다. `systemd-analyze blame`을 보니 `grub-common.service`가 0.9초를 씁니다. 필요 없는 서비스라 끄려고 합니다. 그러면 부팅이 0.9초 빨라질까요? 아니라면 무엇을 꺼야 할까요?

이 글은 부팅 기록 하나를 끝까지 따라가며 답합니다. [Ch 10](/blog/embedded/bsp/chapter10-first-boot)에서 QEMU로 돌린 TF-A v2.15.0 → U-Boot v2024.04 → Linux 6.12 `defconfig` → Debian 13 부팅입니다. QEMU가 CPU의 명령을 소프트웨어로 흉내 내므로(TCG) **초 단위의 값은 보드와 다릅니다.** 가져갈 것은 숫자를 읽고 고를 것을 정하는 방법입니다. 서비스를 끄고 다시 재지는 않았으므로, 줄어드는 양은 모두 계산한 최대치입니다.

## 끝나는 때부터 정합니다

"부팅이 끝났다"의 뜻을 정하지 않으면 엉뚱한 것을 줄입니다. 후방 카메라라면 첫 영상이 나온 때이고, 제어기라면 출력을 안전한 값으로 잡은 때입니다. systemd가 말하는 `multi-user.target` 도달은 제품과 상관없는 서비스까지 모두 끝난 때입니다.

그 순간에 앱이 시리얼 콘솔에 한 줄을 찍게 합니다. 그러면 전원을 넣은 뒤부터 같은 시계로 모든 단계를 잴 수 있습니다. 아래 스크립트는 PC에서 시리얼을 읽으며 정한 문자열이 나온 시각과 앞 단계부터 걸린 시간을 적습니다.

```python title="bootstamp.py"
# usage: python3 bootstamp.py < /dev/ttyUSB0
import sys, time

MARKS = ["U-Boot SPL", "U-Boot 20", "Starting kernel", "systemd[1]: systemd", "camera: first frame"]
start = prev = None
for raw in sys.stdin.buffer:
    now = time.monotonic()
    line = raw.decode(errors="replace")
    for mark in MARKS:
        if mark in line:
            start, prev = start or now, prev or now
            print(f"{now - start:8.3f} s  +{now - prev:7.3f}  {mark}", flush=True)
            prev = now
```

실행하기 전에 포트부터 맞춥니다. `raw -echo`를 빼면 보드가 보낸 글자를 PC가 되돌려 보낼 수 있고, U-Boot는 그것을 자동 부팅을 멈추는 키로 받습니다.

```bash
stty -F /dev/ttyUSB0 115200 raw -echo
python3 bootstamp.py < /dev/ttyUSB0
```

시각의 기준은 첫 줄이 나온 때입니다. 전원을 넣고 SPL의 첫 줄이 나올 때까지는 들어 있지 않으므로, 그 구간은 전원과 시리얼 신호를 오실로스코프로 함께 봅니다. 리셋 버튼이 아니라 전원을 끊었다 넣고, 첫 부팅은 뺍니다. 처음에는 키를 만들거나 파티션을 늘리는 일이 섞입니다. 여러 번 재서 가운데 값과 가장 느린 값을 함께 적습니다.

Ch 10의 부팅을 같은 방법으로 나누면 이렇습니다.

![QEMU 부팅 15.22초를 단계별로 나눈 막대. TF-A는 0.1초 미만, U-Boot는 2.71초까지, 커널은 3.61초까지이고 나머지 11.6초가 사용자 공간](/images/blog/bsp/diagrams/ch15-boot-time-breakdown.svg)

| 단계 | 시작 줄 | 끝 줄 | 호스트 시각 |
|------|-------------|-----------|------------|
| TF-A | `Booting Trusted Firmware` | `EL3 exit to normal world` | 0.052 → 0.075 s |
| U-Boot | `U-Boot 2024.04` | `Starting kernel ...` | 0.085 → 2.713 s |
| 커널 | `Booting Linux` | `Run /sbin/init` | 2.742 → 3.609 s |
| 사용자 공간 | systemd 시작 | `Reached target multi-user.target` | 3.609 → 15.223 s |

사용자 공간이 11.6초로 전체의 76%입니다. 커널은 0.87초이므로 전부 없애도 6%입니다. U-Boot의 2.6초에는 명령을 손으로 넣은 시간과 커널 38 MB를 네트워크로 받은 시간이 들어 있어 그대로 줄일 대상은 아닙니다. 이 기록에서는 사용자 공간부터 봅니다.

## 사용자 공간 — 길 위에 있는 것만 줄어듭니다

같은 부팅에서 두 명령의 결과입니다.

```text
$ systemd-analyze blame --no-pager | head -8
6.831s dev-vda1.device
5.779s systemd-udev-trigger.service
1.588s user@0.service
1.112s systemd-resolved.service
 935ms grub-common.service
 855ms ssh.service
 854ms systemd-logind.service
 809ms dev-hugepages.mount
$ systemd-analyze critical-chain --no-pager | head -12
...
graphical.target @11.432s
└─multi-user.target @11.431s
  └─unattended-upgrades.service @11.421s
    └─systemd-logind.service @10.544s +854ms
      └─basic.target @10.225s
        └─sockets.target @10.224s
          └─uuidd.socket @10.223s
            └─sysinit.target @10.176s
              └─systemd-tmpfiles-setup.service @9.586s +565ms
```

`blame`은 서비스마다 걸린 시간이고, `critical-chain`은 목표에 닿기까지 서로를 기다린 순서입니다. `@`는 사용자 공간이 시작된 뒤 그 유닛이 시작하거나 활성화된 때이고, `+`는 시작을 마치는 데 걸린 시간입니다. 서비스가 그 뒤로 계속 돈 시간은 들어 있지 않습니다. systemd는 서비스를 동시에 여러 개 띄웁니다. 다른 서비스와 나란히 돈 0.9초는 없애도 끝나는 때가 달라지지 않습니다. 요리로 치면 밥이 익는 30분 동안 국을 끓인 10분과 같습니다. 국을 안 끓여도 밥은 30분 뒤에 됩니다.

`critical-chain`의 마지막 1.8초를 그리면 무엇이 끝을 정하는지 보입니다.

![사용자 공간의 마지막 2초를 그린 그림. tmpfiles-setup이 565 ms, 이어서 sysinit과 basic 도달, logind가 854 ms 걸려 11.398초에 끝난다. unattended-upgrades는 그 직후 11.421초에 시작하므로 없애도 최대 33 ms만 당겨진다](/images/blog/bsp/diagrams/ch15-critical-chain.svg)

이제 끄기 전에 계산할 수 있습니다.

| 끄려는 것 | `blame` | `critical-chain`에 | 줄어드는 최대치 |
|---|---:|---|---:|
| `grub-common.service` | 935 ms | 없음 | 0(CPU가 남을 때) |
| `unattended-upgrades.service` | 상위 8개에 없음 | 있음 | 33 ms |
| `sysinit.target`보다 앞의 일 | — | 있음 | 10.2초 가운데 일부 |

`grub-common`은 이 길에 보이지 않습니다. 잘린 앞쪽에 있을 가능성은 `head`를 빼고 확인합니다. 없다면 도입의 물음에는 0.9초를 기대할 수 없다고 답합니다. `unattended-upgrades`는 `multi-user.target` 바로 앞에 있어 범인처럼 보이지만, 그 앞의 `logind`가 끝난 때가 `10.544 + 0.854 = 11.398`초입니다. 없애도 11.431초가 11.398초로 33 ms 당겨질 뿐입니다. 정작 큰 몫은 10.176초에 닿은 `sysinit.target`보다 앞에 있고, 이것이 사용자 공간의 89%입니다.

> ⚠️ 이 계산은 CPU가 남을 때 맞습니다. CPU가 꽉 차 있으면 길 밖의 서비스도 CPU를 나눠 쓰므로, 꺼서 조금 빨라질 수 있습니다. 필요 없는 서비스는 빼는 것이 맞지만, 그것으로 몇 초가 줄어든다고 약속하지는 않습니다.

### 10초 앞에서는 디스크보다 udev를 먼저 의심합니다

`blame`의 첫 줄 `dev-vda1.device`는 6.8초입니다. 디스크가 느린 것처럼 보이지만, 커널 로그에는 `vda1`이 0.459초에 나타나고 0.667초에 root로 마운트되었습니다. 디스크는 systemd가 시작하기 전부터 쓰고 있었습니다. systemd의 `.device`는 장치가 생긴 때가 아니라 **udev가 그 장치를 처리하고 알려 준 때** [준비됩니다](https://github.com/systemd/systemd/blob/v257/man/systemd.device.xml#L40-L46). 바로 아래 줄의 `systemd-udev-trigger.service`가 부팅 때 모든 장치의 이벤트를 다시 일으키는 서비스이고, 5.8초가 걸렸습니다.

아직은 후보입니다. 위의 `critical-chain`은 9.586초에서 잘려 있어 udev가 정말 길 위에 있는지 보이지 않습니다. `head`를 빼고 다시 실행해 아래쪽에 `systemd-udev-trigger.service`나 `dev-vda1.device`가 나오는지 확인합니다.

길 위에 있다면 줄일 곳은 디스크 드라이버가 아니라 udev가 할 일의 양입니다. 제품에 없는 장치의 규칙과 모듈을 rootfs에 넣지 않습니다. 범용 Debian에서 하나씩 빼기보다 [Ch 16](/blog/embedded/bsp/chapter16-rootfs)처럼 필요한 것만 넣은 rootfs를 만드는 편이 빠릅니다. 누가 이 장치를 기다리는지는 `systemctl list-dependencies --before dev-vda1.device`로 봅니다.

### 막대가 길면 기다린 것인지 일한 것인지 봅니다

부팅 전체는 그림으로 보는 편이 낫습니다.

```bash
systemd-analyze plot > boot.svg            # when each unit ran
systemd-analyze critical-chain camera.service
```

`plot`은 서비스가 언제 돌았는지만 그립니다. 그동안 CPU가 바빴는지는 `systemd-bootchart`가 보여 줍니다. 커널 명령줄에 `init=/usr/lib/systemd/systemd-bootchart`를 주면 진짜 init을 띄운 뒤 옆에서 CPU와 디스크 사용량을 [기본 20초 동안 모아 SVG로 남깁니다](https://github.com/systemd/systemd-bootchart/blob/main/man/systemd-bootchart.xml). Buildroot에도 `systemd-bootchart` 패키지가 있습니다. 커널에는 [`CONFIG_SCHEDSTATS`](https://github.com/systemd/systemd-bootchart/blob/main/README)가 필요한데, arm64 `defconfig`에는 꺼져 있으므로 먼저 켭니다.

- CPU가 바쁘면 일을 줄입니다. 서비스를 빼거나, 부팅 뒤로 미룹니다.
- CPU도 디스크도 놀면 무언가를 기다리는 중입니다. 장치의 펌웨어 적재, 네트워크 연결, 정해진 시간의 `sleep`을 찾습니다.

### 앱을 앞으로 옮깁니다

앱이 `multi-user.target`이나 `network-online.target`을 기다리게 적혀 있다면 그 줄부터 봅니다. 카메라 화면에 네트워크가 필요하지 않다면 `After=network-online.target`을 지우는 것만으로 길이 짧아집니다.

그래도 보통의 서비스는 `sysinit.target`과 `basic.target`을 기다립니다. 이 기록이라면 10.2초보다 먼저 시작할 수 없습니다. 더 당기려면 기본 의존성을 끄고 정말 필요한 것만 적습니다.

```ini
# /etc/systemd/system/camera.service
[Unit]
DefaultDependencies=no
Conflicts=shutdown.target
Before=shutdown.target

[Service]
ExecStart=/usr/bin/camera --device /dev/video0
Restart=on-failure

[Install]
WantedBy=sysinit.target
```

이렇게 시작한 앱에는 아직 없는 것이 많습니다. `/var` 같은 다른 파티션도, `tmpfiles`가 만드는 디렉터리도 없습니다. udev가 붙이는 권한과 링크도 없으므로 장치 드라이버를 커널에 넣고(`=y`), 커널이 `/dev`에 바로 만드는 이름을 씁니다. [`systemd.service(5)`](https://github.com/systemd/systemd/blob/v257/man/systemd.service.xml#L108-L118)는 이 설정을 부팅 초기나 종료 끝에 관여하는 서비스에만 쓰라고 적습니다. 첫 화면만 띄우는 작은 프로그램을 따로 만들고 나머지는 보통 서비스로 두면 이 제약을 좁은 곳에 가둘 수 있습니다.

## 커널 — QEMU가 숨기는 콘솔 시간

커널은 드라이버의 초기화 함수(initcall)를 차례로 부릅니다. 서비스와 달리 대부분 한 줄로 돌기 때문에, 여기서는 하나를 빼면 거의 그만큼 줄어듭니다. 함수마다 걸린 시간은 커널 명령줄에 `initcall_debug ignore_loglevel`을 주고 봅니다([Ch 11](/blog/embedded/bsp/chapter11-bootlog-debugging)). 같은 커널을 따로 한 번 부팅한 로그에서 오래 걸린 10개입니다.

```bash
grep -a "initcall .* returned" initcall.log | \
  sed 's/.*initcall \(.*\) returned \(-*[0-9]*\) after \([0-9]*\) usecs/\3 \1 \2/' | \
  sort -rn | head -10
```

```text
36000 of_platform_default_populate_init+0x0/0x118 0
33720 jent_mod_init+0x0/0x114 0
18441 chr_dev_init+0x0/0xa8 0
17748 gen_pci_driver_init+0x0/0x28 0
16000 sock_init+0x0/0x100 0
10966 param_sysfs_builtin_init+0x0/0x1c4 0
10790 physmap_init+0x0/0x28 0
10418 loop_init+0x0/0x10c 0
9040 inet_init+0x0/0x2b0 0
8388 virtio_net_driver_init+0x0/0xb8 0
```

10개를 더하면 0.17초입니다. 첫 줄은 DT를 읽어 장치를 만드는 함수라 뺄 수 없고, 둘째 `jent_mod_init`은 난수 발생기의 초기화라 무엇이 쓰는지 확인하기 전에는 빼지 않습니다. 이 커널에서 제품에 없는 드라이버를 빼는 일은 이미지를 작게 하고 udev의 일을 줄이는 데 더 도움이 됩니다.

**실물 보드에서는 콘솔 출력이 이보다 클 수 있습니다.** 커널은 콘솔에 찍을 메시지가 있으면 [보통 그 자리에서 내보내고 다음으로 갑니다](https://github.com/torvalds/linux/blob/v6.12/kernel/printk/printk.c#L2391-L2409). 115200 bps, 8N1이면 한 글자에 10비트라 1초에 11,520글자입니다. 부팅 로그가 40 KB라면 `40,000 ÷ 11,520 ≈ 3.5`초입니다. QEMU의 시리얼은 이 속도에 묶이지 않아 앞의 0.87초에는 이 비용이 드러나지 않습니다. 내 보드의 값은 로그 크기로 계산합니다.

```bash
dmesg | wc -c      # divide by 11520 for seconds at 115200 bps
```

양산 이미지에서 `quiet`를 주면 메시지는 `dmesg`에 남고 콘솔로만 나가지 않습니다. bring-up 동안에는 끄지 않습니다. 멈춘 곳을 찾을 단서가 바로 이 출력이기 때문입니다. `initcall_debug`로 잴 때도 출력이 크게 늘어 전체 시간은 느려지므로, 전체 시간은 이 옵션 없이 따로 잽니다.

## 부트로더 — 2초는 기다리는 시간입니다

실물에서 가장 먼저 볼 것은 `bootdelay`입니다. 자동 부팅을 멈출 키를 기다리는 시간이고, U-Boot의 [기본값은 2초](https://github.com/u-boot/u-boot/blob/v2024.04/boot/Kconfig#L1252-L1265)입니다. i.MX 8M Plus EVK의 설정도 2입니다. `0`이면 기다리지 않지만 키를 누르고 있으면 멈출 수 있고, `-2`이면 키도 보지 않습니다. 양산 보드의 콘솔을 막으려는 것이 아니라면 `0`으로 충분합니다. `-2`로 두면 부팅이 실패할 때 들어갈 문이 하나 없어집니다.

나머지는 `bootstage`로 나눕니다. `CONFIG_BOOTSTAGE`, `CONFIG_CMD_BOOTSTAGE`, `CONFIG_BOOTSTAGE_REPORT`를 켜고 빌드해 QEMU에서 얻은 결과입니다.

```text
=> bootstage report
Timer summary in microseconds (9 records):
       Mark    Elapsed  Stage
          0          0  reset
      1,252      1,252  board_init_f
     17,584     16,332  board_init_r
     84,490     66,906  eth_common_init
     85,114        624  main_loop
     86,166      1,052  usb_start
    297,598    211,432  cli_loop

Accumulated time:
                 3,704  dm_f
                 9,856  dm_r
```

이 표는 이름을 그대로 믿으면 틀리게 읽습니다. `eth_common_init` 앞의 67 ms는 네트워크 초기화가 아닙니다. 이 함수는 [첫 줄에서 표시를 남기므로](https://github.com/u-boot/u-boot/blob/v2024.04/net/eth_common.c#L32-L34), 67 ms는 그 **앞**에서 플래시를 찾고 환경 변수를 읽고 콘솔을 여는 데 쓴 시간입니다. `cli_loop` 앞의 211 ms에는 `usb_start` 표시 뒤에 USB 장치를 찾은 시간과, 사람이 키를 눌러 자동 부팅을 멈출 때까지의 시간이 섞였습니다. 더 잘게 나누려면 사이의 함수에 `bootstage_mark_name()`을 넣습니다. `CONFIG_BOOTSTAGE_FDT`를 켜면 이 기록이 커널에 넘기는 DT에도 들어가, 콘솔이 없는 보드에서도 부팅한 뒤에 읽을 수 있습니다.

커널을 읽는 시간은 압축으로 줄일 수 있습니다. arm64 커널은 스스로 압축을 풀지 못하므로 푸는 시간은 부트로더가 냅니다. [Ch 8](/blog/embedded/bsp/chapter08-kernel-config)의 `Image`는 38.2 MB, `Image.gz`는 13.9 MB라 24.4 MB를 덜 읽습니다. 압축을 푸는 시간이 아래 값보다 짧을 때만 이득입니다.

| 저장 장치의 읽기 속도 | 덜 읽어서 버는 시간(계산) |
|---:|---:|
| 20 MB/s | 1.22 s |
| 90 MB/s | 0.27 s |
| 250 MB/s | 0.10 s |

빠른 eMMC일수록 압축이 손해가 되기 쉽습니다. 보드에서는 U-Boot의 `CONFIG_CMD_TIME`을 켜고 `time load ...`와 `time unzip ...`으로 두 값을 잽니다. `unzip`은 gzip만 풉니다. v2024.04에는 zstd를 푸는 명령이 따로 없으므로, 다른 압축은 FIT에 넣어 `bootm` 전체의 시간으로 비교합니다.

U-Boot를 통째로 건너뛰는 방법은 Falcon mode입니다. SPL이 커널을 바로 띄웁니다. 대신 U-Boot가 하던 슬롯 선택과 복구 메뉴도 함께 사라집니다. DT는 U-Boot로 미리 고쳐 저장해 둔 것을 쓰므로, [Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog)에서 본 온도 trip도 그 DT를 만든 칩의 등급으로 굳습니다. 커널이 뜨지 않을 때 U-Boot로 돌아가는 조건은 보드 코드로 직접 만들어야 하므로 마지막에 검토합니다. 만드는 과정은 [Bootloader Ch 5](/blog/embedded/bootloader/chapter05-falcon-mode)에 있습니다.

## 손댈 순서

재 본 표에서 가장 큰 구간을 고르고, 그 구간에서 싸고 되돌리기 쉬운 것부터 바꿉니다.

| 관찰 | 먼저 할 일 | 하지 말 것 |
|---|---|---|
| 앱이 `multi-user.target` 뒤에 뜬다 | 앱의 `critical-chain`을 보고 필요 없는 `After=`를 지운다 | `blame`의 위에서부터 끄기 |
| `sysinit.target`이 늦고 CPU가 바쁘다 | rootfs를 필요한 것만으로 다시 만든다 | 디스크 드라이버부터 의심하기 |
| `sysinit.target`이 늦고 CPU가 논다 | 기다리는 장치나 네트워크를 찾는다 | 서비스 수를 줄이기 |
| 커널 구간이 길다 | `dmesg` 크기로 콘솔 시간을 계산한다 | initcall부터 깎기 |
| U-Boot 구간이 2초를 넘는다 | `bootdelay`를 `0`으로 한다 | Falcon mode부터 넣기 |

바꿀 때는 하나씩 바꾸고, 계산한 최대치와 다시 잰 값을 나란히 적습니다. 계산보다 훨씬 많이 줄었다면 다른 것이 함께 바뀐 것이고, 거의 줄지 않았다면 길을 잘못 본 것입니다. 부팅 시간을 바꿨으면 [Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog)의 `watchdog.open_timeout`이 여전히 넉넉한지도 봅니다.

## 더 알아둘 규칙

<details>
<summary>끄는 방법 두 가지: disable과 mask</summary>

`systemctl disable`은 부팅 때 자동으로 시작하는 연결만 지웁니다. 다른 서비스가 필요로 하면 여전히 뜹니다. `systemctl mask`는 누가 불러도 시작하지 못하게 막습니다. 먼저 `disable`하고, 그래도 뜨면 누가 부르는지 확인한 뒤에 `mask`를 씁니다.

`init=/usr/bin/my-app`으로 systemd를 아예 빼는 방법도 있습니다. 마운트, 로그, 앱이 죽었을 때의 재시작을 앱이 모두 맡아야 합니다. 파일이 없거나 실행되지 않으면 커널이 panic합니다.

</details>

<details>
<summary>initramfs가 필요할 때의 가장 작은 /init</summary>

Ch 10의 부팅은 initramfs 없이 커널이 ext4를 바로 root로 마운트했습니다. rootfs를 검증하거나 암호화된 볼륨을 열어야 할 때만 initramfs를 넣습니다. 넣으면 그만큼 읽을 양과 실행할 일이 늘어납니다. 아래는 root를 마운트하고 넘기기만 하는 예입니다. 이미지에는 `mount`와 `switch_root`를 가진 BusyBox와 빈 디렉터리 `/proc`, `/sys`, `/dev`, `/newroot`가 있어야 합니다.

```bash
#!/bin/sh
mount -t devtmpfs none /dev
mount -t proc none /proc
mount -t sysfs none /sys
# Built-in drivers may still be probing, so wait for the root device.
while [ ! -b /dev/vda1 ]; do sleep 0.1; done
mount /dev/vda1 /newroot
umount /proc /sys
mount -o move /dev /newroot/dev
exec switch_root /newroot /sbin/init
```

</details>

## 정리

- 끝나는 때는 제품의 첫 동작으로 정하고, 앱이 찍은 한 줄까지 같은 시계로 잽니다.
- `blame`은 걸린 시간이고 `critical-chain`은 끝을 정한 길입니다. 0.9초를 쓴 서비스라도 길 위에 없으면 줄어들 시간은 0으로 계산됩니다.
- `.device`가 늦은 것은 장치가 아니라 udev가 늦은 것일 수 있습니다. 커널 로그의 시각과 맞춰 봅니다.
- 실물에서는 QEMU에 보이지 않던 `bootdelay`와 시리얼 출력 시간을 먼저 계산합니다.

## 다음 편 예고

[Ch 16: Buildroot/Yocto와 BSP](/blog/embedded/bsp/chapter16-rootfs)에서는 필요한 것만 넣은 rootfs를 만듭니다. 이 글에서 가장 컸던 `sysinit.target` 앞의 시간을 줄이는 길이기도 합니다.

## 관련 항목

- [Ch 10: 첫 부팅 추적](/blog/embedded/bsp/chapter10-first-boot) — 이 글이 따라간 부팅의 단계별 로그
- [Ch 11: 부트로그 디버깅](/blog/embedded/bsp/chapter11-bootlog-debugging) — `initcall_debug`로 멈춘 곳 찾기
- [Bootloader Ch 5: Falcon Mode](/blog/embedded/bootloader/chapter05-falcon-mode) — U-Boot를 건너뛰는 방법과 돌아올 길
- [Recipe 7-01: Linux 부팅 흐름](/blog/embedded/modern-recipes/part7-01-linux-boot-flow) — 부트로더부터 init까지의 전체 흐름
