---
title: "Ch 8: CXL.mem — M2S·S2M·HDM Decoder"
slug: "embedded/hardware/cxl/chapter08-cxl-mem"
date: 2026-05-16T09:08:00
description: "CPU의 읽기 하나가 CXL 장치 두 대 가운데 어느 장치의 몇 번지로 가는지 따라갑니다. 메시지와 HDM decoder의 주소 계산을 Python으로 확인하고, decoder 하나를 잘못 적었을 때 나타나는 증상으로 틀린 곳을 찾습니다."
series: "CXL 4.0 Internals"
seriesOrder: 8
tags: [cxl-mem, m2s, s2m, hdm-decoder, interleave]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CXL.mem은 CPU가 장치의 메모리를 load와 store로 쓰게 하는 프로토콜입니다. 어느 장치의 몇 번지인지는 메시지가 아니라 길목마다 있는 HDM decoder가 정합니다.** decoder들이 같은 규칙으로 맞춰져 있어야 합니다. 하나만 틀려도 서로 다른 두 주소가 한 자리를 쓰는데, 오류는 나지 않습니다.

## 어떤 문제를 푸는가

CXL 메모리 장치 `mem0`과 `mem1`을 256 MB씩 달고, 둘을 번갈아 쓰도록 묶었습니다. CPU에는 `0x80000000`에서 시작하는 512 MB로 보입니다. 이제 프로그램이 `0x80000300`에서 64 B를 읽습니다.

이 읽기는 어느 장치의 몇 번지로 갈까요? 그리고 그 계산이 틀리면 **무엇을 보고 알 수 있을까요?** 앞의 질문은 장치가 보고한 오류의 위치를 CPU 주소로 바꿀 때 필요하고, 뒤의 질문은 펌웨어나 드라이버로 decoder를 직접 설정할 때 필요합니다.

[Ch 7](/blog/embedded/hardware/cxl/chapter07-cxl-cache)의 CXL.cache는 장치가 host의 메모리를 캐시하는 길이었습니다. 이 장은 반대 방향입니다. 커널 소스는 v6.12 기준이고, 두 장치의 주소 계산은 PC에서 Python으로 돌립니다. 실제 장치는 쓰지 않았습니다.

## 읽기 하나에 메시지 두 개

NVMe의 데이터를 읽으려면 드라이버가 명령을 만들고 DMA가 끝나기를 기다려야 합니다. CXL.mem에서는 그런 준비가 없습니다. 프로그램은 보통의 load 명령을 실행하고, 나머지는 하드웨어가 합니다.

| 순서 | 어디서 | 하는 일 |
|---|---|---|
| 1 | CPU | 가상 주소를 물리 주소 `0x80000300`으로 바꿈. 캐시에 있으면 여기서 끝 |
| 2 | host | 이 주소가 CXL 구간인지 보고, host bridge의 decoder가 **어느 포트로 내보낼지** 고름 |
| 3 | 링크 | host가 장치로 `MemRd`를 보냄. 주소와 번호표(`Tag`)가 실림 |
| 4 | 장치 | 자기 decoder로 주소를 **DPA**로 바꾸고 DRAM을 읽음 |
| 5 | 링크 | 장치가 `MemData`와 64 B를 돌려보냄. 같은 `Tag`가 붙음 |
| 6 | CPU | 번호표로 어느 요청의 답인지 찾아 load를 끝냄 |

3번에서 실려 가는 것은 host가 쓰는 물리 주소, 곧 **HPA**(Host Physical Address)입니다. 장치 안의 주소인 **DPA**(Device Physical Address)로 바꾸는 것은 장치의 몫입니다([소개 논문](https://arxiv.org/abs/2306.11227) 3.5절). 그래서 host와 장치가 같은 규칙을 알고 있어야 합니다.

번호표가 필요한 이유는 답이 요청한 순서대로 온다고 볼 수 없기 때문입니다. 같은 절은 채널 사이에 순서가 없다고 적습니다. 식당의 주문 번호처럼, 먼저 나온 음식이 아니라 번호로 자기 것을 찾습니다. [중계 장치를 설명한 공개 특허](https://patents.google.com/patent/US20250199969A1/en)에 요청의 `Addr`와 `Tag`, 응답의 `Tag`가 오가는 흐름이 있습니다.

쓰기는 데이터가 요청과 함께 갑니다. host가 `MemWr`와 64 B를 보내면 장치가 데이터 없는 답 `Cmp`를 돌려줍니다. 이 `Cmp`는 [이후의 읽기에 새 값이 보이게 된 때](https://hc34.hotchips.org/assets/program/tutorials/CXL/Hot%20Chips%202022%20CXL3%20Coherence%20Deep%20Dive.pdf) 옵니다(26쪽). 전원이 꺼져도 남는다는 뜻은 아닙니다.

명령과 메시지의 수는 같지 않습니다. 캐시에서 끝난 load는 링크로 나가지 않고, 캐시에서 밀려난 줄은 프로그램이 시키지 않아도 `MemWr`가 됩니다. 요청을 내는 쪽은 CPU 명령이 아니라 캐시들의 일관성을 관리하는 host 안의 Home Agent입니다(소개 논문 3.6절).

### 채널 여섯 개

메시지는 종류별로 다른 채널을 지납니다. M2S(Master to Subordinate)는 host에서 장치로, S2M은 그 반대입니다.

| 방향 | 채널 | 대표 메시지 | 쓰임 |
|------|------|--------|------|
| M2S | Req | `MemRd`, `MemInv` | 데이터 없는 요청. `MemInv`는 일관성 정보만 다룸 |
| M2S | RwD(Request with Data) | `MemWr`, `MemWrPtl` | 데이터가 붙은 요청. `MemWrPtl`은 64 B의 일부만 씀 |
| S2M | DRS(Data Response) | `MemData` | 읽은 데이터 |
| S2M | NDR(Non-Data Response) | `Cmp`, `Cmp-S`, `Cmp-E` | 데이터 없는 완료 |
| S2M | BISnp | `BISnpInv` 등 | 장치가 host에 "그 줄의 사본을 돌려 달라"고 요청 |
| M2S | BIRsp | `BIRspI` 등 | 그 답 |

아래 두 채널은 CXL 3.0에서 생겼고, 일관성을 장치가 관리하는 영역(HDM-DB)에서만 씁니다. host만 캐시하는 보통의 메모리 확장 장치(HDM-H)에서는 위의 네 채널만 봅니다. 자세한 흐름은 [Ch 3](/blog/embedded/hardware/cxl/chapter03-coherency-model)에 있습니다. 장치가 가속기(Type 2)이면 읽기에 `MemData`와 함께 `Cmp`가 하나 더 옵니다(소개 논문 6.3절).

메시지의 전체 이름은 Linux가 성능 카운터로 세는 [목록](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/cxl_pmu.c#L380-L414)에서 볼 수 있습니다. 메시지가 flit에 담기는 모양과, 받는 쪽 버퍼가 넘치지 않게 하는 credit은 [Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)에서 다룹니다.

## HDM Decoder가 주소를 나누는 방법

**HDM(Host-managed Device Memory) decoder**는 "이 주소 범위는 이렇게 나누어라"라고 적는 레지스터 묶음입니다. 한 곳이 아니라 길목마다 있습니다. 두 장치를 번갈아 쓰는 것을 2-way interleave라고 하고, 한 장치에 연달아 두는 크기를 granularity라고 합니다. 여기서는 256 B입니다.

![region 안의 위치 0x300을 세 칸으로 나눈 그림. bit 8이 1이라 host bridge가 1번 포트를 고르고, 장치는 그 비트를 빼고 위의 비트를 한 칸 내려 mem1의 DPA 0x100을 만든다. 아래 8비트는 그대로다](/images/blog/cxl/diagrams/ch08-address-split.svg)

`0x80000300`에서 시작 주소를 빼면 `0x300`입니다. bit 8이 1이므로 host bridge는 둘째 포트, 곧 `mem1`로 보냅니다. `mem1`의 decoder는 **같은 비트를 빼고** 위의 비트를 한 칸 내립니다. 결과는 DPA `0x100`입니다. 비트를 빼지 않으면 `mem1`의 메모리는 256 B마다 구멍이 납니다.

[글 끝의 `hdm_path.py`](#전체-코드)는 두 decoder를 따로 계산합니다. 옵션 없이 돌리면 모두 256 B로 맞춘 상태입니다.

```bash
python3 hdm_path.py
```

```text
0x80000000 -> mem0 dpa 0x0
0x80000100 -> mem1 dpa 0x0
0x80000200 -> mem0 dpa 0x100
0x80000300 -> mem1 dpa 0x100
devices used 2 of 2; of 8192 chunks: clash 0, past the end 0, off plan 0
```

끝줄은 구간의 앞과 뒤 1 MB씩을 256 B 조각으로 훑은 결과입니다. `clash`는 서로 다른 주소가 한 자리로 간 횟수, `past the end`는 장치 용량을 넘어간 횟수, `off plan`은 "256 B씩, `mem0`부터"라는 계획으로 되돌렸을 때 원래 주소가 나오지 않는 횟수입니다. 모두 0이면 맞습니다.

계산식은 커널의 [`cxl_dpa_to_hpa()`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L2866-L2934)와 QEMU 11.1.3의 [`cxl_type3_dpa()`](https://github.com/qemu/qemu/blob/v11.1.3/hw/mem/cxl_type3.c#L1159-L1228)의 식을 Python으로 옮겨, 장치 1, 2, 3, 4, 6, 8, 12, 16개(interleave로 쓸 수 있는 수)와 256 B~16 KB의 임의 주소 168,000개에서 같은 값이 나오는 것을 확인했습니다. granularity로 쓸 수 있는 값은 이 범위의 2의 거듭제곱입니다([`cxl.h` 108~115행](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/cxl.h#L108-L115)).

### DPA를 CPU 주소로 되돌리기

장치가 "`mem1`의 DPA `0x100`에 오류가 있다"고 알렸다면 CPU 주소는 얼마일까요? 시작 주소에 그냥 더하면 `0x80000100`이지만, 위의 출력에서 그 주소는 `mem1`의 DPA 0입니다. 답은 `0x80000300`입니다. 뺐던 비트를 제자리에 도로 넣어야 합니다.

$$
\text{HPA} = \text{시작} + \left(\left\lfloor \frac{\text{DPA}}{g} \right\rfloor \times w + p\right) \times g + (\text{DPA} \bmod g)
$$

$g$는 granularity, $w$는 장치 수, $p$는 region 안에서 그 장치의 자리입니다. DPA는 이 region에 내준 구간의 시작부터 셉니다. 장치의 앞부분을 다른 region이 쓰고 있으면 그만큼 먼저 뺍니다. 하드웨어가 주소를 XOR로 섞는 서버에서는 이 식이 맞지 않습니다. 직접 계산하기보다 커널이 이벤트에 적어 주는 `hpa`를 쓰는 편이 안전합니다([Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance)).

## 하나만 틀리면 어떻게 보이나

장치의 decoder만 512 B로 잘못 적었다고 합시다. host bridge는 여전히 bit 8로 길을 고르고, 장치는 bit 9를 뺍니다.

```bash
python3 hdm_path.py dev=512
```

```text
0x80000000 -> mem0 dpa 0x0
0x80000100 -> mem1 dpa 0x100
0x80000200 -> mem0 dpa 0x0
0x80000300 -> mem1 dpa 0x100
devices used 2 of 2; of 8192 chunks: clash 4096, past the end 0, off plan 4096
first clash: 0x80000000 and 0x80000200 share one place
```

`0x80000200`에 쓰면 `0x80000000`의 값이 바뀝니다. 읽기도 쓰기도 성공하고, 두 장치도 모두 바쁩니다. 메모리의 절반은 아무도 쓰지 않습니다. **주소 하나에 쓰고 바로 읽는 시험은 통과합니다.** 두 주소를 다 쓴 뒤에 처음 것을 다시 읽어야 드러납니다. 이때 자리마다 다른 값, 예를 들어 그 자리의 주소를 씁니다. 모두 같은 값으로 채우면 두 주소가 겹쳐도 읽은 값이 같아 통과합니다.

장치가 넷이면 길목이 하나 더 늘고, 틀리기 쉬운 규칙도 하나 생깁니다. host bridge 두 개에 장치를 두 대씩 달면 먼저 bit 8로 host bridge를 고릅니다. 그러면 host bridge는 **다음 비트**를 봐야 합니다. 곧 host bridge의 granularity는 256 B가 아니라 `256 × 2 = 512 B`입니다. 커널도 [위 단계의 granularity에 위 단계의 갈래 수를 곱해](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L1385-L1395) 정합니다. 올바르게 적으면 이렇습니다.

```bash
python3 hdm_path.py four
```

```text
0x80000000 -> mem0 dpa 0x0
0x80000100 -> mem2 dpa 0x0
0x80000200 -> mem1 dpa 0x0
0x80000300 -> mem3 dpa 0x0
devices used 4 of 4; of 8192 chunks: clash 0, past the end 0, off plan 0
```

맨 위에서 3, 6, 12갈래로 나누면 이 곱셈을 그대로 쓰지 않습니다. 커널은 갈래 수를 [먼저 3으로 나눈 뒤](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L1345-L1350) 곱합니다. 맨 위가 3갈래면 1을, 6갈래면 2를 곱합니다.

이제 host bridge의 granularity만 256 B로 잘못 적습니다.

```bash
python3 hdm_path.py four bridge=256
```

```text
0x80000000 -> mem0 dpa 0x0
0x80000100 -> mem3 dpa 0x0
0x80000200 -> mem0 dpa 0x0
0x80000300 -> mem3 dpa 0x0
devices used 2 of 4; of 8192 chunks: clash 4096, past the end 0, off plan 4096
first clash: 0x80000000 and 0x80000200 share one place
```

두 길목이 같은 비트를 보니 `mem1`과 `mem2`에는 아무것도 가지 않습니다. 대역폭이 기대의 절반이고 장치 둘이 놀고 있다면 이 모양입니다. 옵션을 바꿔 얻은 결과를 모으면 이렇습니다.

| 옵션 | 틀린 곳 | 결과 | 어떻게 드러나나 |
|---|---|---|---|
| `dev=512` | 장치만 다름 | `0x200` 떨어진 두 주소가 한 자리로 | 구간 전체를 쓴 뒤 다시 읽으면 값이 다름 |
| `bridge=512` | host bridge만 다름 | `0x100` 떨어진 두 주소가 한 자리로 | 위와 같음. 겹친 두 주소의 거리로 앞의 경우와 구분함 |
| `four bridge=256` | 두 길목이 같은 비트를 봄 | 두 주소가 한 자리로, 장치 둘이 놂 | 위와 같음. 장치별 트래픽도 치우침 |
| `devways=1` | 장치가 혼자인 줄 앎 | 구간 뒷부분에서 용량을 넘음 | 앞부분만 시험하면 통과. 뒤쪽에서 실패 |
| `dev=512 bridge=512` | 모두 똑같이 다름 | 겹치지 않음 | 쓰고 읽기로는 안 보임. 256 B로 저장해 둔 영속 메모리의 내용이 섞여 나옴 |
| `swap` | 순서가 뒤바뀜 | 겹치지 않음 | 위와 같음. `mem0`부터라고 믿고 계산한 주소도 다른 장치를 가리킴 |

아래 두 줄은 **쓰고 다시 읽는 시험을 아무리 해도 통과합니다.** 휘발성 메모리로 새로 쓰기 시작한다면 해가 없습니다. 저장해 둔 데이터를 읽거나, 오류가 난 장치를 찾아 바꿀 때 문제가 됩니다. 이때는 장치 쪽에서 실제로 어디에 쓰였는지를 봐야 합니다. QEMU로 확인하는 순서는 [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation#qemu에서-통과한-것을-어디까지-믿을까)에 있습니다.

이 표는 장치가 받은 주소를 그대로 계산한다고 볼 때의 결과입니다. 자기 차례가 아닌 주소를 거절하는 장치라면 조용한 충돌 대신 오류가 날 수 있습니다. 제품이 어떻게 하는지는 여기서 확인하지 않았습니다.

### 실제 시스템에서 규칙을 맞춰 봅니다

root 셸에서 decoder마다 적힌 값을 모두 꺼냅니다. `target_list`는 갈래를 고르는 decoder에만 있습니다.

```bash
cd /sys/bus/cxl/devices
grep . decoder*/{start,size,interleave_ways,interleave_granularity,target_list}
```

같은 `start`와 `size`를 가진 것끼리 묶고, 위에서 아래로 셋을 확인합니다.

1. 장치(endpoint)의 `interleave_ways`는 region에 묶인 장치 수와 같습니다.
2. 장치의 `interleave_granularity`는 맨 위에서 고른 크기와 같습니다. 이 예에서는 256입니다.
3. 가운데 단계의 granularity는 바로 위의 granularity에 위의 갈래 수를 곱한 값입니다. 바로 위가 맨 위의 decoder(`decoder0.x`)이고 3, 6, 12갈래라면 갈래 수를 3으로 나눈 뒤 곱합니다.

`cxl create-region`으로 만들면 커널이 이 값을 계산해 채우므로 어긋날 일이 적습니다. 펌웨어가 미리 켜 둔 decoder를 받아들일 때는 커널이 같은 규칙으로 검사하고, 틀리면 [기대한 값과 읽은 값을 dmesg에 남깁니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L1413-L1431). `expected iw: 2 ig: 512`와 `got iw: 2 ig: 256`처럼 나오며, iw는 갈래 수, ig는 granularity입니다. 기대한 값은 커널이 [장치의 decoder에서 읽은 값](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L3278-L3279)으로 계산한 것입니다. 그래서 메시지에 나온 가운데 단계가 아니라 장치 쪽이 틀렸을 수도 있으니 양쪽을 다 봅니다. 그 뒤에도 안심할 수 없습니다. 펌웨어가 그 구간을 이미 일반 RAM으로 넘겼다면 region이 없어도 프로그램은 그 메모리를 쓰고 있습니다.

`swap`과 `dev=512 bridge=512`에는 이 메시지가 나오지 않습니다. 규칙에는 맞기 때문입니다. 커널은 장치의 자리를 이름 순서가 아니라 [decoder에 적힌 순서로 계산합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L1791-L1845). 그 주석의 예에서도 네 장치의 순서는 `mem0`, `mem2`, `mem1`, `mem3`입니다. 직접 만든 스크립트가 `mem0`, `mem1` 순서로 가정했다면 틀리는 쪽은 스크립트입니다.

## Linux에서 decoder가 채워지는 순서

region은 CPU 주소의 한 구간을 어느 장치의 메모리로 채울지 정한 묶음입니다. 보통은 `cxl create-region` 한 줄로 만들지만, 어디서 막혔는지 보려면 단계를 나누어 봅니다. 다음은 [sysfs ABI](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-cxl)의 순서대로 장치 한 대짜리 region을 만드는 스크립트입니다. QEMU 11.1.3의 arm64 게스트에서 실행했습니다.

```bash title="cxl-region-example.sh"
set -e
D=/sys/bus/cxl/devices
root="$D/decoder0.0"; endpoint="$D/decoder3.0"
R=$(cat "$root/create_ram_region")
printf '%s' "$R" > "$root/create_ram_region"
cleanup() {
  printf '%s' "$R" > "$root/delete_region"
  printf '0' > "$endpoint/dpa_size"
}
trap cleanup EXIT
printf '1' > "$D/$R/interleave_ways"
printf '256' > "$D/$R/interleave_granularity"
printf '0x10000000' > "$D/$R/size"
printf 'ram' > "$endpoint/mode"
printf '0x10000000' > "$endpoint/dpa_size"
printf '%s' "${endpoint##*/}" > "$D/$R/target0"
if printf '1' > "$D/$R/commit"; then
  echo 'unexpected commit success in this arm64 fixture' >&2
  exit 1
fi
test "$(cat "$D/$R/commit")" = 0
printf 'commit=0; region/DPA cleanup follows\n'
```

> ⚠️ 이 스크립트는 **commit이 실패해야 정상인 게스트**에서 만든 시험입니다. 성공하면 오류로 끝내고, 끝날 때 만든 region을 지웁니다. 메모리를 쓰고 있는 시스템에서 실행하지 않습니다. `decoder0.0`과 `decoder3.0`은 이 게스트의 이름이므로 `cxl list -vvv`로 먼저 확인합니다.

`size`를 쓰자 커널이 CXL용 주소 창(`0x10000000000`에서 시작하는 4 GB)에서 256 MB를 떼어 냈습니다. `target0`까지 쓰자 길목의 decoder가 모두 같은 범위로 채워졌습니다.

| decoder | 위치 | start | size |
|---|---|---|---|
| `decoder1.0` | host bridge | `0x10000000000` | `0x10000000` |
| `decoder2.0` | switch | `0x10000000000` | `0x10000000` |
| `decoder3.0` | `mem0` | `0x10000000000` | `0x10000000` |

여기까지는 커널이 **적어 둔 계획**입니다. 하드웨어의 decoder를 켜는 것은 `commit`입니다. 커널은 장치 쪽부터 host 쪽으로 올라가며 켭니다. 길이 끝까지 준비되기 전에 요청이 먼저 들어오지 않게 하는 순서로 볼 수 있습니다.

### 같은 오류라도 막힌 곳이 다릅니다

이 게스트의 `commit`은 `No such device or address`(`ENXIO`)로 실패했습니다. 이름만 보면 장치가 없다는 말 같지만 아닙니다. 상태를 바꿔 가며 써 본 결과입니다.

| 상태 | 오류 | dmesg | 뜻 |
|---|---|---|---|
| `size`나 `target0`을 쓰지 않음 | `ENXIO` | 없음 | 아직 채울 것이 남음 |
| 모두 채움 | `ENXIO` | `Failed to synchronize CPU cache state` | 켜기 전에 CPU 캐시를 비우지 못함 |
| `interleave_ways`에 5 | `EINVAL` | 없음 | 쓸 수 없는 갈래 수 |
| `interleave_granularity`에 128 | `EINVAL` | 없음 | 256 B보다 작음 |

둘째 줄이 이 게스트의 원인입니다. v6.12의 arm64에는 캐시를 통째로 비우는 기능이 없어 커널이 [decoder를 건드리기 전에 돌아섭니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L381-L390). `cxl create-region`으로 한 번에 만들어도 같은 곳에서 `failed to commit decode`로 끝납니다. `cxl list -R -i`에는 region이 `"decode_state":"reset"`으로 남습니다. region이 **보인다는 것과 켜졌다는 것은 다릅니다.** 켜진 뒤에도 메모리로 쓰려면 DAX 장치와 온라인 단계가 더 있습니다. 이 게스트에서 넘어가는 방법은 [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation#5단계-region-commit에서-멈춥니다)에, 커널 코드의 흐름은 [Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)에 있습니다.

크기 세 가지도 섞지 않습니다. 주소 창 4 GB는 CXL에 내줄 수 있는 주소의 범위이고, 장치의 용량은 256 MB이며, region은 그 가운데 실제로 이은 부분입니다. 창이 크다고 메모리가 있는 것은 아닙니다.

## 자주 하는 실수

| 생각 | 실제로는 |
|---|---|
| "load마다 CXL 요청이 하나 나간다" | 캐시에서 끝나면 나가지 않음. 밀려난 줄은 시키지 않아도 나감 |
| "쓰고 바로 읽어 같으니 주소 계산이 맞다" | 똑같이 틀린 곳을 쓰고 읽어도 같음. 구간 전체를 다 쓴 뒤 읽음 |
| "시작 주소에 DPA를 더하면 CPU 주소다" | 장치가 둘 이상이면 틀림 |
| "메모리 장치는 BISnp와 무관하다" | HDM-H라면 그렇지만, 여러 host가 나누어 쓰는 메모리는 HDM-DB일 수 있음 |
| "load로 읽으니 DDR과 같다" | 방법이 같을 뿐 시간은 다름. 공개된 측정값은 로컬 메모리의 1.9배부터 시작함([Performance Engineering 3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)) |

## 정리

- 읽기는 `MemRd`와 `MemData`, 쓰기는 `MemWr`와 `Cmp`로 끝납니다. 답은 `Tag`로 짝을 찾습니다.
- 요청에는 HPA가 실립니다. host 쪽 decoder가 길을 고르고, 장치의 decoder가 그 비트를 빼서 DPA를 만듭니다.
- 가운데 단계의 granularity는 위의 granularity에 위의 갈래 수를 곱한 값입니다. 맨 위가 3, 6, 12갈래면 3으로 나눈 뒤 곱합니다.
- 한쪽만 틀리면 두 주소가 겹치고, 모두 똑같이 틀리면 쓰고 읽는 시험으로는 보이지 않습니다.
- region이 보여도 `decode_state`가 `commit`이 아니면 켜지지 않은 것입니다.

## 다음 편

[Ch 9: Flit Format — 68B vs 256B vs Latency-Optimized](/blog/embedded/hardware/cxl/chapter09-flit-format)에서는 이 메시지들이 링크를 지날 때 담기는 상자, flit의 구조를 봅니다. 64 B를 읽는 데 상자의 얼마를 쓰는지가 대역폭을 정합니다.

## 전체 코드

`BASE`와 `DEV_SIZE`를 내 region에 맞춰 바꾸면 다른 구성도 볼 수 있습니다. `four`는 host bridge 두 개에 장치를 두 대씩 단 구성입니다.

```python title="hdm_path.py"
# hdm_path.py - follow a host address through HDM decoders and test the set-up
import sys

BASE, DEV_SIZE = 0x80000000, 256 << 20         # region start, bytes per device
arg = dict(a.partition("=")[::2] for a in sys.argv[1:])

if "four" in arg:        # two host bridges: mem0, mem1 under one, mem2, mem3 under the other
    plan = [0, 2, 1, 3]                        # region position -> device
    path = [(2, 256), (2, int(arg.get("bridge", 512)))]
else:                    # one host bridge with mem0 and mem1
    plan = [0, 1]
    path = [(1, 256), (2, int(arg.get("bridge", 256)))]
ways = len(plan)
wiring = list(range(ways))                     # (window, port) index -> device
if "swap" in arg:
    wiring.reverse()
dev_ways = int(arg.get("devways", ways))       # what the device decoders hold
dev_gran = int(arg.get("dev", 256))
SIZE = ways * DEV_SIZE

def split(offset, ways, gran):
    """Return (which target, offset with the target choice taken out)."""
    chunk = offset // gran
    return chunk % ways, chunk // ways * gran + offset % gran

def route(hpa):
    offset, index = hpa - BASE, 0
    for w, g in path:                          # window first, then host bridge
        index = index * w + split(offset, w, g)[0]
    return wiring[index], split(offset, dev_ways, dev_gran)[1]

def to_hpa(dev, dpa, gran=256):
    """Turn a DPA back into an HPA, trusting the plan."""
    return BASE + (dpa // gran * ways + plan.index(dev)) * gran + dpa % gran

for hpa in range(BASE, BASE + 4 * 256, 256):
    dev, dpa = route(hpa)
    print(f"{hpa:#x} -> mem{dev} dpa {dpa:#x}")

seen, clash, outside, off_plan = {}, [], 0, 0  # test 1 MB at each end
for start in (BASE, BASE + SIZE - (1 << 20)):
    for hpa in range(start, start + (1 << 20), 256):
        dev, dpa = place = route(hpa)
        if place in seen:
            clash.append((seen[place], hpa))
        seen.setdefault(place, hpa)
        outside += dpa >= DEV_SIZE
        off_plan += to_hpa(dev, dpa) != hpa
print(f"devices used {len({dev for dev, _ in seen})} of {ways}; of 8192 chunks: "
      f"clash {len(clash)}, past the end {outside}, off plan {off_plan}")
if clash:
    print(f"first clash: {clash[0][0]:#x} and {clash[0][1]:#x} share one place")
```

## 관련 항목

- [Ch 3: 메모리 일관성 모델](/blog/embedded/hardware/cxl/chapter03-coherency-model) — BISnp가 필요한 이유와 순서
- [Ch 12: QEMU CXL 에뮬레이션](/blog/embedded/hardware/cxl/chapter12-qemu-emulation) — 주소 계산을 장치 쪽 파일까지 열어 확인하는 방법
- [HBM·GDDR 심화 Ch 10: CXL.mem 프로토콜 분해](/blog/embedded/hardware/hbm/chapter10-cxl-mem-protocol) — 메시지의 지연을 메모리 쪽에서 본 글
- [Postmortem Debugging Ch 6](/blog/tools/debugging/postmortem/chapter06-cxl-fabric-postmortem) — 같은 계산으로 사라진 장치의 피해 범위를 찾는 방법

## 시리즈 자료 출처 안내

이 글은 CXL 소개 논문(arXiv 2306.11227), Hot Chips 2022 Coherence Deep Dive, 공개 특허 US20250199969A1, Linux v6.12의 `drivers/cxl/`과 `drivers/perf/cxl_pmu.c`, ABI 문서, QEMU v11.1.3 소스를 근거로 합니다. region의 출력은 커널 6.12.116과 6.12.118의 Debian 13 arm64 게스트에서 얻었습니다. 전체 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.
