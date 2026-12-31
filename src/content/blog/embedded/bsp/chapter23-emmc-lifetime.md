---
title: "eMMC 수명 — 몇 년 가는지 계산하고 현장에서 닳는 것을 보기"
slug: "embedded/bsp/chapter23-emmc-lifetime"
date: 2026-12-31T18:20:00
description: "제품의 eMMC가 몇 년을 버티는지 하루 쓰기량으로 계산하고, 모르는 쓰기 증폭을 거꾸로 묻습니다. life_time과 pre_eol_info의 뜻, sysfs 값이 부팅 때에 멈춰 있는 함정, 많이 쓰는 프로세스를 찾아 줄이는 방법과 알람 기준을 정합니다."
series: "BSP Development"
seriesOrder: 23
tags: [embedded, bsp, emmc, flash, reliability]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **"수명 계산에는 모르는 값이 하나 있으므로, 계산으로 시작하고 현장의 기록으로 고칩니다."** 하루에 몇 GB를 쓰는지는 잴 수 있지만 칩 안에서 몇 배로 불어나는지는 밖에서 보이지 않습니다. 그래서 필요한 값을 거꾸로 구해 두고, 칩이 알려 주는 상태가 그보다 빨리 나빠지는지 봅니다.

## 어떤 상황에서 쓰나

로그를 남기는 게이트웨이를 만들었습니다. eMMC는 납땜되어 있어 갈아 끼울 수 없고, 제품은 10년을 써야 합니다. 두 가지를 묻게 됩니다.

**이 eMMC는 몇 년을 버티나? 그리고 이미 나간 제품에서 닳고 있는 것을 어떻게 알아채나?**

eMMC(embedded MultiMediaCard)는 NAND 플래시와 컨트롤러를 한 칩에 담은 저장 장치입니다. NAND의 블록은 쓰고 지울 때마다 조금씩 닳습니다. 컨트롤러가 쓰는 자리를 고르게 나누고 불량 블록을 바꿔 주지만, 지울 수 있는 횟수를 늘려 주지는 못합니다.

**실행한 것과 하지 않은 것을 나눠 적습니다.** 계산 프로그램은 PC에서 실행했고 그 출력을 실었습니다. 실제 eMMC는 쓰지 않았습니다. 보드에서 돌릴 셸 스크립트 두 개는 문법을 확인하고, EXT_CSD에서 바이트를 뽑는 부분과 프로세스를 줄 세우는 부분만 가짜 파일로 시험했습니다. 커널 동작은 Linux v6.12 소스에서 읽었습니다.

## 1. 계산: 쓰기 증폭을 빼면 틀린다

식은 짧습니다. eMMC 제조사 [KIOXIA의 기술 문서](https://americas.kioxia.com/content/dam/kioxia/en-us/business/memory/mlc-nand/asset/KIOXIA-TBW-vs-PE-Cycles-Tech-Brief.pdf)에 있는 식입니다.

```text
TBW = P/E cycles x capacity / WAF
```

- **TBW**(Terabytes Written)는 수명이 다할 때까지 호스트가 쓸 수 있는 양입니다.
- **P/E 횟수**(Program/Erase)는 블록 하나를 쓰고 지울 수 있는 횟수입니다. 데이터시트에 없으면 제조사에 묻습니다.
- **WAF**(Write Amplification Factor)는 쓰기 증폭입니다. 호스트가 1 GB를 쓸 때 플래시에는 몇 GB가 쓰이는지의 비율입니다.

WAF가 생기는 이유는 단위가 다르기 때문입니다. NAND는 페이지 단위로 쓰고 훨씬 큰 블록 단위로 지웁니다. 100바이트를 고쳐도 컨트롤러는 페이지를 새로 쓰고, 나중에 블록을 비우려고 아직 쓸모 있는 데이터를 옮겨 씁니다.

8 GB eMMC에 하루 4 GB를 쓴다고 하겠습니다. P/E는 3,000회로 둡니다. 모듈 제조사 [congatec의 응용 노트](https://www.congatec.com/fileadmin/user_upload/Documents/Application_Notes/AN50_eMMC_Lifetime.pdf)가 3D TLC(Triple-Level Cell, 셀 하나에 세 비트를 담는 플래시)의 참고값으로 든 숫자이고, 내 칩의 값이 아닙니다.

처음에는 이렇게 계산하기 쉽습니다. 8 × 3,000 ÷ 4 = 6,000일, 16년. 10년 제품이니 넉넉해 보입니다. WAF를 1로 놓은 계산입니다.

<details>
<summary>emmc_life.py 전체</summary>

```python title="emmc_life.py"
"""emmc_life.py: turn a measured write volume into a life estimate.

plan  <capacity_GB> <pe_cycles> <host_GB_per_day> <target_years>
trend <life_time step> <days_in_service>
"""
import sys

DAYS = 365.25


def plan(cap, cycles, per_day, target):
    raw = cap * cycles                      # GB the flash itself can take
    print("WAF   years")
    for waf in (1, 2, 4, 8, 20):
        print(f"{waf:3d}  {raw / waf / per_day / DAYS:6.1f}")
    print(f"largest WAF that still gives {target:g} years: "
          f"{raw / per_day / (target * DAYS):.1f}")


def trend(step, days):
    if step == 0:
        sys.exit("0x00: no estimate from this device")
    if step >= 0x0B:
        sys.exit("0x0b or above: the estimated life is already used up")
    low, high = (step - 1) * 10, step * 10  # percent used
    shortest = days * 100 / high / DAYS
    longest = f"{days * 100 / low / DAYS:.1f}" if low else "unknown"
    print(f"used {low}-{high} %, total life {shortest:.1f} to {longest} years "
          "at the same write load")


if __name__ == "__main__":
    if sys.argv[1] == "plan":
        plan(*map(float, sys.argv[2:6]))
    else:
        trend(int(sys.argv[2], 0), float(sys.argv[3]))
```

</details>

```bash
python3 emmc_life.py plan 8 3000 4 10
```

```text
WAF   years
  1    16.4
  2     8.2
  4     4.1
  8     2.1
 20     0.8
largest WAF that still gives 10 years: 1.6
```

같은 제품이 16년일 수도, 1년이 안 될 수도 있습니다. congatec 노트는 WAF가 보통 8에서 20이라고 하고, 예제에서는 20을 넣습니다. KIOXIA는 작은 조각을 흩어 쓰면 크게 이어 쓸 때보다 WAF가 커지므로 **애플리케이션마다 따로 구해야 한다**고 합니다. 남의 값을 가져와 답을 하나로 만들면 안 되는 이유입니다.

그래서 마지막 줄을 씁니다. 10년을 버티려면 WAF가 1.6보다 작아야 합니다. 로그를 작은 조각으로 쓰는 제품에서 바라기 어려운 값이니, **쓰기를 줄이거나 용량을 키워야 한다**는 결론은 WAF를 몰라도 나옵니다. 하루 0.5 GB로 줄이면 어떻게 될까요?

```text
$ python3 emmc_life.py plan 8 3000 0.5 10
WAF   years
  1   131.4
  2    65.7
  4    32.9
  8    16.4
 20     6.6
largest WAF that still gives 10 years: 13.1
```

이제 WAF가 13까지 올라가도 됩니다. 다만 WAF 20이면 여전히 모자랍니다. 설계 단계에서는 이 표와 내 쓰기 형태(크기, 간격, fsync 빈도)를 제조사에 주고 WAF나 TBW를 받아 확인합니다. 데이터시트의 TBW도 어떤 쓰기 형태로 잰 값인지 물어야 합니다.

## 2. 하루에 얼마나 쓰는지 잰다

`/sys/block/mmcblk0/stat`의 일곱째 값이 쓴 섹터 수입니다. 섹터는 장치와 상관없이 [늘 512바이트](https://github.com/torvalds/linux/blob/v6.12/Documentation/block/stat.rst)입니다.

```bash
awk '{ printf "%.0f\n", $7 * 512 }' /sys/block/mmcblk0/stat
```

하루 간격으로 두 번 읽어 뺍니다. 이 숫자는 재부팅하면 0으로 돌아가므로, 사이에 재부팅이 있었다면 버립니다. 파일시스템이 ext4라면 `/sys/fs/ext4/<파티션>/lifetime_write_kbytes`에 만든 뒤로 쓴 총량이 남습니다. 이 값은 그 파티션만 셉니다.

재는 날이 실제 제품의 하루와 같아야 합니다. 책상 위에서 노는 보드의 하루는 현장의 하루가 아닙니다. 네트워크가 끊겨 재시도 로그가 쏟아지는 날, 업데이트를 받는 날도 따로 잽니다.

## 3. 칩이 알려 주는 상태를 읽는다

eMMC 5.0부터 칩이 스스로 닳은 정도를 알려 줍니다. 512바이트짜리 정보 영역인 EXT_CSD(Extended Card-Specific Data)의 세 바이트입니다. v6.12는 [개정 번호가 7 이상일 때](https://github.com/torvalds/linux/blob/v6.12/drivers/mmc/core/mmc.c#L629-L642) 이 값을 읽어 sysfs에 내놓습니다.

| 바이트 | sysfs | 값 |
|---|---|---|
| 268, 269 | `life_time` (두 값) | 0x01은 수명의 0~10%를 썼음, 0x02는 10~20%, 이렇게 10%씩. 0x0A는 90~100%, 0x0B는 예상 수명을 넘김 |
| 267 | `pre_eol_info` | 예비 블록. 0x01은 80% 미만 사용, 0x02는 80% 사용(경고), 0x03은 90% 사용(긴급) |

두 값은 서로 다른 것을 봅니다. `life_time`은 정상적으로 닳는 정도이고, `pre_eol_info`는 불량 블록을 바꿔 줄 여분이 남았는지입니다. 수명이 30%만 지나도 불량이 많으면 여분이 먼저 바닥날 수 있으니 둘 다 봅니다. congatec 노트는 여분을 모두 쓰면 eMMC가 **읽기 전용**이 된다고 적습니다.

`life_time`의 두 값을 A와 B라고 부르는데, 무엇을 가리키는지는 자료마다 다릅니다. congatec은 A가 기본 셀, B가 pSLC로 바꾼 영역이라고 하고, [NetModule의 문서](https://netmodule-linux.readthedocs.io/en/1.8.1/howto/mmc.html)는 A가 SLC(셀 하나에 한 비트), B가 MLC(셀 하나에 두 비트)라고 합니다. pSLC(pseudo-SLC)는 여러 비트를 담는 셀에 한 비트만 넣어 오래 쓰는 방식입니다. 칩의 데이터시트로 확인하고, 확인하지 못했다면 **큰 쪽**을 기준으로 삼습니다.

### 함정: sysfs의 값은 부팅할 때의 값이다

현장에서 몇 달째 켜져 있는 제품이 `life_time`을 매일 서버에 보냅니다. 값은 계속 0x01입니다. 안심해도 될까요?

```bash
cat /sys/block/mmcblk0/device/life_time
```

이 파일은 칩에 묻지 않습니다. 커널이 [카드를 처음 찾았을 때](https://github.com/torvalds/linux/blob/v6.12/drivers/mmc/core/mmc.c#L1712-L1716) EXT_CSD를 한 번 읽어 둔 값을 [그대로 찍습니다](https://github.com/torvalds/linux/blob/v6.12/drivers/mmc/core/mmc.c#L794-L797). 절전에서 깨어날 때도 이미 아는 카드면 다시 읽지 않습니다. 재부팅하지 않는 제품에서는 **몇 달 전 값**입니다.

지금 값은 칩에 물어야 합니다. 길은 두 가지입니다.

```bash
mmc extcsd read /dev/mmcblk0 | grep -E 'LIFE_TIME|PRE_EOL'
```

`mmc`는 mmc-utils의 명령이고, 실행할 때마다 [칩에 명령을 보내](https://git.kernel.org/pub/scm/utils/mmc/mmc-utils.git/tree/mmc_cmds.c?h=v1.0#n77) 읽습니다. 파티션이 아니라 장치 전체를 주어야 하고 root 권한이 필요합니다. 같은 `mmc`에 있는 `extcsd write`는 되돌릴 수 없는 설정까지 바꿀 수 있으니 점검용 스크립트에 넣지 않습니다.

debugfs가 있으면 도구 없이도 됩니다. `ext_csd` 파일은 열 때마다 [칩에서 새로 읽습니다](https://github.com/torvalds/linux/blob/v6.12/drivers/mmc/core/block.c#L3080-L3129). 아래 스크립트는 이 파일에서 세 바이트를 뽑고 쓰기량과 함께 한 줄로 남깁니다.

```bash title="emmc_health.sh"
#!/bin/sh
# emmc_health.sh [mmcblk0]: read the health bytes from the device itself.
# Needs root, debugfs and an eMMC of revision 5.0 or later.
dev=${1:-mmcblk0}
card=$(basename "$(readlink -f "/sys/block/$dev/device")")   # mmc0:0001
csd=$(cat "/sys/kernel/debug/${card%%:*}/$card/ext_csd") || exit 1
[ "${#csd}" -eq 1024 ] || { echo "unexpected EXT_CSD length ${#csd}" >&2; exit 1; }

# byte N of EXT_CSD is hex digits 2N+1 and 2N+2
byte() { printf '%s' "$csd" | cut -c$(($1 * 2 + 1))-$(($1 * 2 + 2)); }

written=$(awk '{ printf "%.0f", $7 * 512 }' "/sys/block/$dev/stat")
echo "$(date -u +%FT%TZ) cid=$(cat "/sys/block/$dev/device/cid")" \
     "rev=0x$(byte 192) pre_eol=0x$(byte 267)" \
     "life_a=0x$(byte 268) life_b=0x$(byte 269)" \
     "written_since_boot=$written"
```

CID는 칩마다 다른 번호입니다. 수리하면서 보드를 바꾼 제품의 기록이 섞이지 않게 함께 적습니다. 제품에서 debugfs를 꺼 두었다면 `mmc` 쪽을 씁니다.

## 4. 현장 기록으로 계산을 고친다

이제 모르던 WAF를 건너뛸 수 있습니다. 칩이 "10~20%를 썼다"고 하면 그 안에는 WAF가 이미 들어 있습니다. 400일 된 제품의 값이 0x02라면 이렇습니다.

```text
$ python3 emmc_life.py trend 0x02 400
used 10-20 %, total life 5.5 to 11.0 years at the same write load
$ python3 emmc_life.py trend 0x01 400
used 0-10 %, total life 11.0 to unknown years at the same write load
```

0x02가 나온 제품은 10년을 장담할 수 없습니다. 0x01이면 적어도 11년입니다. 이 계산은 닳는 속도가 앞으로도 같다고 보므로, 업데이트로 로그가 늘면 다시 합니다. 한 단계가 10%라서 처음에는 범위가 넓습니다. **단계가 바뀐 날짜**를 기록하면 좁힐 수 있습니다. 0x01에서 0x02로 바뀐 날은 10%를 막 넘긴 날이기 때문입니다.

이 방법은 개발 중에도 씁니다. 시제품 한 대에 현장과 같은 형태의 쓰기를 빠르게 반복해 단계가 바뀔 때까지 쓴 양을 재면, 그 형태에서의 실제 TBW를 어림할 수 있습니다. 칩을 정말로 닳게 하는 시험이므로 버릴 보드로 합니다.

## 5. 누가 쓰는지 찾는다

프로세스마다 `/proc/<pid>/io`에 `write_bytes`가 있습니다. 두 번 읽어 늘어난 양을 줄 세웁니다.

```bash title="top_writers.sh"
#!/bin/sh
# top_writers.sh [seconds]: who made the most data dirty in this interval?
# Needs root and CONFIG_TASK_IO_ACCOUNTING.
P=${PROC:-/proc}
t=$(mktemp -d) || exit 1
trap 'rm -rf "$t"' EXIT
snap() {
    for d in "$P"/[0-9]*; do
        n=$(awk '$1 == "write_bytes:" { print $2 }' "$d/io" 2>/dev/null)
        [ -n "$n" ] && echo "${d##*/} $n $(tr ' ' '_' < "$d/comm" 2>/dev/null)"
    done
}
snap > "$t/a"; sleep "${1:-60}"; snap > "$t/b"
awk 'NR == FNR { old[$1] = $2; next }
     { d = $2 - old[$1]; if (d > 0) print d, $1, $3 }' "$t/a" "$t/b" |
    sort -rn | head
```

숫자를 읽을 때 조심할 점이 있습니다.

- [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/proc.rst)에 따르면 이 값은 디스크에 쓸 때가 아니라 **메모리의 페이지를 더럽힐 때** 셉니다. 쓰고 바로 지운 파일도 포함됩니다.
- 파일시스템의 저널은 애플리케이션 대신 커널 스레드가 쓰므로 원인 프로세스의 줄에 나오지 않습니다. 합계가 2번에서 잰 장치의 쓰기량보다 많이 작으면, 작은 쓰기와 `fsync()`가 저널을 부풀리는지 봅니다.
- 재는 사이에 시작했다가 끝난 프로세스는 빠집니다. cron처럼 짧게 도는 작업은 따로 확인합니다.
- `io` 파일이 없으면 커널에 `CONFIG_TASK_IO_ACCOUNTING`이 꺼져 있는 것입니다.

## 6. 줄인다

효과가 큰 순서는 제품마다 다르니, 바꿀 때마다 2번의 값을 다시 잽니다.

1. **남길 필요가 없는 것을 쓰지 않습니다.** 디버그 로그를 끄고, 주기적으로 갱신하는 상태 파일은 `tmpfs`에 둡니다.
2. **로그를 메모리에 모읍니다.** systemd를 쓴다면 [`Storage=volatile`](https://github.com/systemd/systemd/blob/v256/man/journald.conf.xml)이 journal을 메모리에만 둡니다. 전원이 끊기면 로그가 사라지므로, 고장 직전 기록이 필요하면 오류만 골라 플래시에 남깁니다.
3. **모아서 씁니다.** 1초마다 100바이트를 쓰고 `fsync()`하는 대신 1분에 한 번 씁니다. 양은 같아 보여도 페이지와 저널을 쓰는 횟수가 줄어듭니다. 잃어도 되는 시간이 간격을 정합니다.
4. **ext4의 `commit=`을 늘립니다.** 저널을 묶는 간격이며 [기본은 5초](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/ext4.rst)입니다. 그만큼 전원이 끊겼을 때 잃는 시간이 길어집니다. 애플리케이션이 직접 부르는 `fsync()`는 이 값과 상관없이 바로 씁니다.
5. **용량을 키웁니다.** 식에서 용량은 수명에 그대로 곱해집니다. 생산 전이라면 가장 간단한 방법일 수 있습니다.

일부 영역을 pSLC로 바꾸는 방법도 있습니다. 많이 견디지만 용량이 크게 줄고, **한 번 정하면 되돌릴 수 없으며 칩의 데이터가 지워집니다.** 그래서 명령은 싣지 않았습니다. 개발용 보드에서 절차를 확인한 뒤 생산 공정에서 정할 일입니다.

줄인 뒤에는 [Ch 19](/blog/embedded/bsp/chapter19-stability-testing)의 전원 차단 시험을 다시 합니다. 쓰기를 미루는 변경은 모두 전원이 끊겼을 때 잃는 것을 바꿉니다.

## 7. 무엇에 알람을 거나

현장 제품은 하루 한 번 `emmc_health.sh`의 줄을 서버로 보냅니다. 플래시에 쌓으면 그것도 쓰기입니다. 기준은 이렇게 잡아 볼 수 있습니다. 비율은 규격이 정한 값이 아니라 교체를 준비할 시간에 맞춰 정하는 값입니다.

| 보이는 것 | 할 일 |
|---|---|
| `trend`의 짧은 쪽이 목표 수명보다 짧음 | 쓰기량부터 확인. 업데이트 뒤에 늘었는지 봄 |
| 하루 쓰기량이 설계값의 두 배 | 닳기 전에 알 수 있는 가장 빠른 신호. 로그 폭주를 의심 |
| `life_time`이 0x08 이상 | 70%를 넘김. 교체 일정을 잡음 |
| `pre_eol_info`가 0x02 | `life_time`과 상관없이 교체 대상 |
| `pre_eol_info`가 0x03, 또는 `life_time`이 0x0B | 꼭 필요한 쓰기만 남기고 데이터를 옮김. 곧바로 교체 |
| 모두 0x00 | 건강하다는 뜻이 아님. `rev`가 0x07보다 작으면 이 기능이 없는 칩이고, 아니면 제조사에 문의 |

0x0B는 고장이 아니라 제조사가 보장한 범위를 넘었다는 뜻입니다. 더 쓸 수 있을지는 아무도 약속하지 않습니다. 반대로 0x01이라고 고장이 나지 않는 것도 아닙니다. 이 값은 닳은 정도만 말하고, 납땜 불량이나 전원 문제는 말해 주지 않습니다.

저장 장치가 읽기 전용이 됐을 때 제품이 어떻게 행동하는지도 미리 시험합니다. 부팅할 때 반드시 어떤 파일을 써야 하는 제품은 그날부터 켜지지 않습니다.

## 정리

- 수명은 용량 × P/E 횟수 ÷ WAF입니다. WAF는 모르는 채로 두고, 목표 수명에 필요한 WAF를 거꾸로 구해 여유를 판단합니다.
- 하루 쓰기량은 `/sys/block/mmcblk0/stat`으로 직접 잽니다.
- sysfs의 `life_time`은 부팅할 때의 값입니다. 지금 값은 `mmc extcsd read`나 debugfs로 읽습니다.
- `life_time`과 `pre_eol_info`를 함께 보고, 단계가 바뀐 날짜와 쓰기량을 같이 기록합니다.
- 쓰기를 줄인 변경은 전원 차단 시험으로 다시 확인합니다.

## 근거 자료

- Linux v6.12: [`drivers/mmc/core/mmc.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/mmc/core/mmc.c), [`drivers/mmc/core/block.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/mmc/core/block.c), [`stat.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/block/stat.rst), [`sysfs-fs-ext4`](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-fs-ext4)
- [mmc-utils v1.0](https://git.kernel.org/pub/scm/utils/mmc/mmc-utils.git/tree/?h=v1.0)
- congatec: [AN50 How to Estimate, Increase, and Monitor eMMC Lifetime](https://www.congatec.com/fileadmin/user_upload/Documents/Application_Notes/AN50_eMMC_Lifetime.pdf) — 값의 뜻과 계산 예
- KIOXIA: [Understanding TBW versus P/E Cycles in Managed Flash Memory](https://americas.kioxia.com/content/dam/kioxia/en-us/business/memory/mlc-nand/asset/KIOXIA-TBW-vs-PE-Cycles-Tech-Brief.pdf) — 쓰기 크기에 따라 TBW가 달라지는 예

## 관련 항목

- [Ch 17: 이미지 패키징](/blog/embedded/bsp/chapter17-image-packaging) — 자주 쓰는 데이터를 어느 파티션에 둘지 정할 때
- [Ch 19: 안정성 시험](/blog/embedded/bsp/chapter19-stability-testing) — 전원 차단과 저장 장치 시험
- [Ch 20: 양산 환경 구축](/blog/embedded/bsp/chapter20-production) — 출하할 때 CID를 기록해 두는 방법
- [Bootloader Ch 28: Flash Layout](/blog/embedded/bootloader/chapter28-flash-layout) — 컨트롤러가 없는 raw 플래시에서 UBI가 같은 일을 할 때
