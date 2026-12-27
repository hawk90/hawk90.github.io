---
title: "Ch 8: CXL.mem — M2S·S2M·HDM Decoder"
slug: "embedded/hardware/cxl/chapter08-cxl-mem"
date: 2026-05-16T09:08:00
description: "호스트가 디바이스 메모리를 load/store하는 프로토콜."
series: "CXL 4.0 Internals"
seriesOrder: 8
tags: [cxl-mem, m2s, s2m, hdm-decoder, interleave]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CXL.mem은 host가 device memory에 접근하는 메모리 프로토콜입니다. CPU 명령 하나와 wire 트랜잭션 하나가 항상 일대일로 대응하지는 않습니다.** — *M2S Req·RwD*가 명령을, *S2M NDR·DRS*가 응답을 전달합니다. *HDM Decoder*가 *system physical address → device physical address* 매핑을 담당하고, 응답은 요청의 *Tag*로 짝지어집니다.

[Ch 7](/blog/embedded/hardware/cxl/chapter07-cxl-cache)에서 *디바이스가 host memory를 cache*하는 *CXL.cache*를 봤습니다. 이 장은 *반대 방향* — *host가 device memory를 load/store*하는 *CXL.mem*입니다.

## CXL.mem의 매력 — Native load/store

설정된 HDM을 CPU가 읽을 때 cache hit이면 기존 cache data로 처리할 수 있습니다. 아래는 CXL 접근이 필요한 cache miss의 단순화한 경로이며, instruction 자체가 링크를 이동한다는 뜻은 아닙니다.

| 단계 | 처리 |
|------|------|
| 1 | CPU 명령 — `mov rax, [VA]` |
| 2 | MMU가 VA → PA 변환 |
| 3 | host의 물리 주소 라우팅과 플랫폼 window·decoder 구성이 대상 경로를 정합니다. |
| 4 | CXL Root Port → CXL link → CXL device |
| 5 | Device가 요청에 필요한 data를 읽음 (이 예의 CXL data 단위는 64 B) |
| 6 | Device → host로 응답 |
| 7 | CPU가 데이터 받음, load 완료 |

매 load마다 명시적인 DMA setup이나 driver 호출을 하는 API 모델과 다릅니다. 다만 해당 mapping·page fault·권한·OS 메모리 상태는 먼저 준비되어야 합니다. NVMe의 block IO와 CXL의 메모리 주소 접근도 구분합니다.

이게 가능한 이유는 *HDM Decoder*가 해당 물리 주소 범위를 CXL 디바이스로 보내도록 설정되기 때문입니다.

## 메시지 채널

CXL.mem은 CXL 3.0부터 *방향마다 세 채널*, 모두 6개입니다([Hot Chips 2022 Coherence Deep Dive](https://hc34.hotchips.org/assets/program/tutorials/CXL/Hot%20Chips%202022%20CXL3%20Coherence%20Deep%20Dive.pdf) 25쪽). 그 전에는 방향마다 두 채널이었고, 3.0이 HDM-DB의 일관성을 관리하려고 BI* 두 채널(S2M BISnp·M2S BIRsp)을 더했습니다. 아래 메시지 이름은 [Linux v6.12 `cxl_pmu.c` 380~414행](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/cxl_pmu.c#L380-L414)이 성능 이벤트로 나열한 opcode와 대조할 수 있습니다.

| 방향 | 채널 | 메시지 | 의미 |
|------|------|--------|------|
| Host → Device | M2S Req | MemRd·MemRdData·MemInv | host의 *read* 요청. MemInv는 data 없이 메타 상태만 읽거나 고침 |
| Host → Device | M2S RwD | MemWr·MemWrPtl | host의 *write* 요청 + data |
| Device → Host | S2M NDR | Cmp·Cmp-S·Cmp-E 등 | no-data completion·상태 응답 |
| Device → Host | S2M DRS | MemData | *data response* (read 결과 64 B) |
| Device → Host | S2M BISnp | BISnp | *Back-Invalidate Snoop* (HDM-DB 영역) |
| Host → Device | M2S BIRsp | BIRsp | BISnp에 대한 host 응답 (HDM-DB 영역) |

read의 응답은 장치 유형에 따라 다릅니다. [CXL 소개 논문](https://arxiv.org/abs/2306.11227) 6.3절에 따르면 Type 3의 read에는 DRS의 MemData가 돌아오고, Type 2의 read에는 여기에 NDR의 completion이 하나 더 붙습니다. BISnp는 *HDM-DB* 영역에서 씁니다. 같은 논문 5.3절은 그 쓰임으로 CXL.io UIO를 이용한 peer-to-peer 접근, Type 2의 snoop filter, 여러 host 사이의 하드웨어 일관성 공유 메모리를 듭니다([Ch 3](/blog/embedded/hardware/cxl/chapter03-coherency-model)).

## Read 트랜잭션 흐름

다음 표는 data만 반환하는 단순 read 경로의 예입니다. 다른 영역·요청에 필요한 coherency completion과 ordering을 생략한 모델이며 모든 CPU load의 실행 trace가 아닙니다.

| 단계 | 동작 |
|------|------|
| 1 | CPU 명령: `mov rax, [0x12345000]` |
| 2 | MMU가 VA → PA 변환 (예: 0x80000000) |
| 3 | HDM Decoder가 PA를 CXL device로 라우팅 |
| 4 | Host → Device: *M2S Req* MemRd, addr=0x80000000, tag=42 |
| 5 | Device가 DRAM read (64 B cache line) |
| 6 | Device → Host: *S2M DRS* MemData, tag=42, payload 64 B |
| 7 | CPU 데이터 수령, load 완료 |

*Tag*는 요청에 붙는 번호입니다. CXL.mem 트랜잭션을 중계하는 장치를 설명한 [공개 특허 US20250199969A1](https://patents.google.com/patent/US20250199969A1/en)의 흐름을 보면, host가 `Addr`와 `Tag`를 담아 M2S 요청을 보내고 같은 `Tag`가 DRS 데이터와 NDR `Cmp`에 실려 돌아옵니다. host는 그것으로 응답을 원래 요청에 연결합니다. 식당 주문표 번호처럼 음식이 나오는 순서가 아니라 번호로 짝을 맞춥니다. 소개 논문 3.5절은 채널 사이에 순서가 없다고 쓰고, Hot Chips 자료 25쪽은 순서 규칙을 일부 경우로 한정합니다. 그래서 응답이 요청 순서대로 온다고 가정할 수 없습니다.

## Write 트랜잭션 흐름

Write는 *RwD 채널*로 *명령과 데이터를 함께* 보냅니다:

| 단계 | 동작 |
|------|------|
| 1 | CPU store는 cache·store buffer 등의 경로를 거칩니다. 아래는 이후 device로 내보내는 write transaction의 예입니다. |
| 2 | Host → Device: *M2S RwD* MemWr, addr=0x80000000, tag=43, 64 B payload |
| 3 | Device DRAM write |
| 4 | Device → Host: *S2M NDR* Cmp, tag=43 (write completion) |

RwD는 write 명령과 데이터를 함께 전달하고 NDR의 Cmp가 해당 트랜잭션을 완료합니다(소개 논문 6.3절). Hot Chips 자료 26쪽의 write 예는 이 완료를 쓴 데이터가 이후의 read에 보이게 된 시점에 보낸다고 표시합니다. RwD에는 `MemWr` 말고 partial write용 opcode `MemWrPtl`도 있습니다(`cxl_pmu.c:391`).

## HDM Decoder — 주소 매핑의 핵심

CPU의 가상 주소 변환 뒤 host 물리 주소가 `0x80000000`일 때, 그 주소가 어느 CXL target의 어느 DPA에 대응하는지 decoder 구성으로 결정합니다. 아래 표는 HPA 범위이며 애플리케이션이 그대로 포인터로 쓸 가상 주소 표가 아닙니다.

| 항목 | 의미 |
|------|------|
| Input | System Physical Address (SPA) |
| Output | Device Physical Address (DPA) + target device |
| Configurable | host CPU·CXL switch·CXL device 각 단계에 |
| Programming | firmware가 구성하거나 Linux가 region 생성·발견 과정에서 관리합니다. |

단일 디바이스 매핑:

| SPA Range | Device DPA |
|-----------|-----------|
| 0x0000_8000_0000 ~ 0x0000_FFFF_FFFF | Device A: 0x0 ~ 0x7FFF_FFFF (2 GiB) |

2-way interleave (256 B 단위):

| 구간 | SPA | Device | DPA |
|-----------|-----|--------|-----|
| 0 | 0x80000000 | A | 0x0 |
| 1 | 0x80000100 | B | 0x0 |
| 2 | 0x80000200 | A | 0x100 |
| 3 | 0x80000300 | B | 0x100 |

(interleave granularity = 256 B)

## 주소 분산을 검산하는 작은 예제

위 2-way 표는 host base를 뺀 offset을 256 B stripe로 나누고 두 target에 번갈아 배치한 모델입니다. 아래 함수는 **직접 연결된 동일 크기 target 두 개, DPA base 0, 단일 stripe 단계**만 가정합니다. 실제 다단 decoder·DPA skip·root window와 3/6/12-way 등의 별도 인코딩을 구현한 것은 아닙니다. 아래 base 검사는 수학적 범위 계산용이며, 실제 HDM register의 base/size alignment·target 제약까지 검증하지 않습니다.

```js title="cxl-two-way-address.mjs"
export function translateTwoWay(hpa, base, size, granularity) {
  const values = [hpa, base, size, granularity];
  const limit = 1n << 64n;
  if (!values.every(x => typeof x === 'bigint' && x >= 0n) ||
      size === 0n || base + size > limit ||
      granularity < 256n || granularity > 16384n ||
      (granularity & (granularity - 1n)) !== 0n ||
      size % (2n * granularity) !== 0n ||
      hpa < base || hpa >= base + size) {
    throw new RangeError('invalid two-way teaching-map input');
  }
  const offset = hpa - base;
  const stripe = offset / granularity;
  return {
    target: Number(stripe % 2n),
    dpa: (stripe / 2n) * granularity + offset % granularity,
  };
}
```

`base=0x80000000n`, `size=0x80000000n`, `granularity=256n`으로 두면 전체 2 GiB를 target당 1 GiB로 나눕니다. `0x80000100n`은 target 1의 DPA 0, `0x80000200n`은 target 0의 DPA `0x100n`으로 갑니다. 범위 끝은 포함하지 않으며 중간 target의 순서는 예제 입력의 정책입니다.

최초 Node.js 24.21.0 실행 결과입니다. 24.22.3 재검증에서도 65536개 역변환·큰 BigInt 주소·범위/타입/크기의 음성 사례를 확인했습니다. 앞의 표와 같은 값이 나오고, 범위 끝(`0x100000000`)은 예외를 던집니다.

```text
80000000 -> target 0 dpa 0x0
80000100 -> target 1 dpa 0x0
80000200 -> target 0 dpa 0x100
80000300 -> target 1 dpa 0x100
ffffffff -> target 1 dpa 0x3fffffff
end-exclusive: invalid two-way teaching-map input
```

함수의 granularity 검사는 Linux v6.12 `drivers/cxl/cxl.h:108-115`의 `granularity_to_eig()`를 따랐습니다. 이 함수는 `CXL_DECODER_MIN_GRANULARITY`(72행, 256)보다 작거나 `SZ_16K`보다 크거나 2의 거듭제곱이 아니면 `-EINVAL`을 돌려주고, 나머지는 `ilog2(granularity) - 8`로 인코딩합니다.

## BISnp — HDM-DB의 Coherency Maintenance

HDM-DB 영역에서는 host가 디바이스 메모리의 line을 cache하고 있어도, 디바이스가 그 line을 무효화해야 할 때가 있습니다. Type 2라면 디바이스 자신이 쓰려 할 때, Type 3라면 다른 host나 peer가 접근할 때입니다. 이때 디바이스가 host에 보내는 것이 *BISnp (Back-Invalidate Snoop)*이고, host는 M2S BIRsp로 답합니다. 자세한 흐름은 [Ch 3 메모리 일관성](/blog/embedded/hardware/cxl/chapter03-coherency-model)에서 다뤘습니다.

## Flit Packing과 Credit Flow Control

CXL.mem 메시지는 *flit (flow control unit)*에 packing되어 *PCIe PHY*로 전송됩니다.

| Flit 모드 | 크기 | 비고 |
|---------|----------|-----|
| 68B flit | 68 B | Protocol ID 2 B + payload 64 B(16 B slot 4개) + CRC 2 B. 1.0·1.1·2.0 |
| 256B flit | 256 B | 3.0에서 추가. 4.0의 128 GT/s도 사용 |

자세한 flit 구조는 [Ch 9 Flit Format](/blog/embedded/hardware/cxl/chapter09-flit-format)에서.

*Credit-based flow control*은 *받는 쪽 버퍼가 넘치지 않게* 하는 장치입니다. 받는 쪽이 받을 수 있는 만큼 credit을 주고, 보내는 쪽은 credit이 있을 때만 보냅니다. 받는 쪽이 처리하면 credit이 반환됩니다.

## Linux 측: HDM decoder가 실제로 채워지는 순서

Root window에서 region의 HPA를 할당하는 단계, target을 연결해 소프트웨어 decoder 구성을 채우는 단계, hardware commit은 구분해야 합니다. Linux v6.12 `cxl_region_decode_commit()`은 endpoint부터 상위 port로 진행하는 bottom-up 순서를 사용합니다. 한 port 안의 decoder ID commit 순서도 별도 제약입니다. QEMU 게스트(Type 3 `mem0`, 256 MiB volatile)에서 [Linux v6.12 sysfs ABI](https://github.com/torvalds/linux/blob/adc218676eef25575469234709c2d87185ca223a/Documentation/ABI/testing/sysfs-bus-cxl)의 순서대로 region을 손으로 만들어 봤습니다. `cxl create-region`이 내부에서 하는 일과 같은 단계입니다.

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

이 블록은 commit ENXIO가 예상되는 전용 arm64 게스트의 음성 시험입니다. Root/endpoint 이름은 이 실행에서 확인한 값이며 다른 환경에서는 `cxl list -vvv`와 sysfs로 먼저 대조합니다. 모든 파일을 전역 sysfs의 절대 경로로 접근하고, 실패 뒤 region·DPA도 해제합니다. Endpoint ID는 재탐색 후 달라질 수 있습니다.

`size`를 쓴 직후 `resource`는 `0x10000000000`이 됐습니다. root decoder가 CFMWS window(시작 `0x10000000000`, 4 GiB)에서 256 MiB를 떼어 준 것입니다. `target0`까지 쓰자 경로의 decoder가 모두 같은 HPA 범위로 채워졌습니다.

| decoder | 위치 | start | size | 기타 |
|---|---|---|---|---|
| `decoder1.0` | host bridge | `0x10000000000` | `0x10000000` | |
| `decoder2.0` | switch upstream port | `0x10000000000` | `0x10000000` | |
| `decoder3.0` | endpoint (`mem0`) | `0x10000000000` | `0x10000000` | `dpa_resource` `0x0`, mode `ram` |

마지막 `commit`은 실패했습니다. 아래는 최초 실행의 발췌이며, 위 정리용 셸 블록으로 재검증할 때도 같은 errno와 cache 동기화 경고를 확인했습니다.

```text
bash: line 17: echo: write error: No such device or address
[  135.680487] WARNING: CPU: 3 PID: 899 at drivers/cxl/core/region.c:235 cxl_region_invalidate_memregion.isra.0+0x3c/0x58
```

`cxl list -R -i -u`는 이 region을 `"decode_state":"reset"`, `"state":"disabled"`로 보여 줬습니다. 소프트웨어 쪽 decoder 값은 채워졌지만 하드웨어 decoder에 commit되지는 않았다는 뜻입니다. v6.12 `core/region.c:353`의 `commit_store()`가 385행에서 decoder commit(390행)보다 먼저 `cxl_region_invalidate_memregion()`을 부르고, 이 함수(226-243행)는 CPU가 메모리 범위 캐시 무효화를 지원하지 않으면 `-ENXIO`를 돌려줍니다. v6.12에서 그 지원(`ARCH_HAS_CPU_CACHE_INVALIDATE_MEMREGION`)을 선언하는 아키텍처는 x86뿐이라, arm64 게스트에서는 여기서 멈춥니다([Perf Eng 3-11](/blog/embedded/performance-engineering/part3-11-cxl-interconnect)과 같은 결과). 그래서 이 장의 HPA→DPA 변환을 실제 load로 따라가는 실험은 하지 못했습니다.

[ndctl v81 `cxl-create-region` 문서](https://github.com/pmem/ndctl/blob/v81/Documentation/cxl/cxl-create-region.txt)에 따르면 `-m`은 뒤의 target 이름을 memdev로 해석하라는 옵션이고, `-t`는 `pmem`/`ram` region type입니다. 같은 명령 `cxl create-region -m -d decoder0.0 -w 1 -t ram mem0`도 게스트에서 `failed to commit decode: No such device or address`로 끝났습니다.

자세한 driver 경로는 [Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver), 실습 구성은 [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation)에서 다룹니다.

### 같은 ENXIO라도 실패 지점을 구분하기

6.12.118 재검증에서 target·size를 채우지 않은 region의 commit도 `ENXIO`였지만 cache 동기화 경고는 없었습니다. 준비를 끝낸 region에서는 같은 errno와 함께 `Failed to synchronize CPU cache state`가 나왔습니다. 잘못된 ways 5와 granularity 128은 각각 `EINVAL`로 거절됐습니다. Errno 하나를 원인 이름처럼 쓰지 않고 구성 상태와 로그를 함께 대조합니다.

### Window·장치 용량·region 크기가 다른 실제 예

[Ch 12의 guest 실험](/blog/embedded/hardware/cxl/chapter12-qemu-emulation#guest-linux에서-확인한-것)에서는 root decoder의 window가 4 GiB이고 memdev의 volatile 용량은 256 MiB였습니다. 그 안에 256 MiB region을 구성했지만 commit이 실패해 사용 가능한 RAM으로 노출되지 않았습니다. Window는 대상 주소 공간의 경계이며, 그 크기 전체가 물리 장치 용량이나 online RAM을 뜻하지 않습니다.

## 자주 하는 실수

### "CPU load마다 CXL.mem 요청 하나가 나간다"

CXL.mem 요청을 내는 쪽은 CPU 명령이 아니라 host 안의 Home Agent입니다. 소개 논문 3.6절은 CXL.mem이 host 캐시들의 일관성을 푸는 Home Agent 뒤에 놓인다고 설명합니다. CPU 캐시에서 끝나는 load는 링크로 나가지 않고, write-back처럼 명령과 직접 대응하지 않는 요청도 있습니다.

### "Type 3 디바이스는 BISnp와 무관하다"

*HDM-H* Type 3면 그렇습니다. 하지만 Type 3도 direct P2P나 multi-host 일관성을 위해 *HDM-DB*를 쓸 수 있고, 그때는 BISnp 채널을 지원해야 합니다.

### "region 객체가 보이면 메모리를 쓸 수 있다"

QEMU 게스트에서 `region0`은 sysfs에 생겼고 경로의 decoder 값도 채워졌지만, commit이 `-ENXIO`로 실패해 `decode_state`가 `reset`으로 남았습니다. `commit`·`decode_state`는 decoder 활성화의 증거입니다. 그것만으로 System RAM이 online됐다는 뜻은 아니므로 region driver binding·DAX mode·memory block의 online 상태를 단계별로 확인합니다.

### "CXL.mem load는 DDR load와 동일"

*Latency가 다릅니다*. [Sun et al., MICRO '23](https://tianyin.github.io/pub/cxl-mem.pdf)은 Xeon 6430 두 소켓, Linux v6.2(Table 1)에 CXL 장치 3종을 붙여 쟀습니다. §4.1의 관찰 O2에 따르면 CXL-A는 원격 소켓 DDR5(DDR5-R)보다 `ld` 지연이 35% 길었고, CXL-B와 CXL-C는 거의 2배와 3배였습니다. 논문은 지연이 CXL controller 설계에 크게 좌우된다고 결론짓습니다.

## 정리

- CXL.mem은 host의 device memory 접근을 전달합니다. CPU cache hit·prefetch·writeback을 구분하며 명령 수와 wire 요청 수를 일대일로 대응시키지 않습니다.
- *M2S Req·RwD*가 명령, *S2M NDR·DRS*가 응답. 응답은 *Tag*로 요청과 짝지음.
- *HDM Decoder*가 *SPA → DPA + target device* 매핑. *interleave* 설정 가능.
- Linux v6.12는 interleave granularity를 256 B~16 KiB의 2의 거듭제곱으로 인코딩합니다(`cxl.h:108-115`).
- QEMU arm64 게스트에서 region의 decoder 값은 채워졌지만 commit은 `region.c:235`의 경고와 함께 `-ENXIO`로 실패했습니다.
- *BISnp*는 *HDM-DB* 영역에서 씁니다(Type 2·3). HDM-H Type 3는 쓰지 않습니다.

## 다음 편

[Ch 9: Flit Format — 68B vs 256B vs Latency-Optimized](/blog/embedded/hardware/cxl/chapter09-flit-format)에서 *CXL의 데이터 단위인 flit 구조*가 *세대별로 어떻게 진화*했는지를 본격적으로 분해합니다.

## 관련 항목

- [Ch 3: 메모리 일관성 모델](/blog/embedded/hardware/cxl/chapter03-coherency-model)
- [Ch 11: Linux drivers/cxl/ 분석](/blog/embedded/hardware/cxl/chapter11-linux-driver)
- [HBM·GDDR 심화 Ch 10: CXL.mem 프로토콜 분해](/blog/embedded/hardware/hbm/chapter10-cxl-mem-protocol)
- [Embedded Performance Engineering Ch 54: CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)

## 시리즈 자료 출처 안내

이 글은 CXL 소개 논문(arXiv 2306.11227), Hot Chips 2022 Coherence Deep Dive, 공개 특허 US20250199969A1, Linux v6.12 `drivers/cxl/`·`drivers/perf/cxl_pmu.c` 소스와 ABI 문서, ndctl v81 문서, Sun et al. MICRO '23, QEMU 11.1.3 게스트의 sysfs·dmesg 출력과 Node.js 24.21.0 실행 결과를 근거로 합니다. 시리즈 전체의 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.
