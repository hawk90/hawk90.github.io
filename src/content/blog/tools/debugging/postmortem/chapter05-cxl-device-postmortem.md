---
title: "CXL 디바이스 Core Dump 분석 — Device State·Kernel Log·NUMA 토폴로지"
slug: "tools/debugging/postmortem/chapter05-cxl-device-postmortem"
date: 2026-06-18T09:07:00
description: "멈춘 서버의 vmcore에 CXL 메모리가 없습니다. 장치가 죽은 것인지 처음부터 올라오지 않은 것인지, 남은 커널 객체와 노드의 페이지, 로그를 맞춰 가려냅니다."
series: "Postmortem Debugging"
seriesOrder: 5
tags: [cxl, postmortem, core-dump, drgn, vmcore]
draft: false
topics: ["tools", "tools/debugging"]
---

서버가 멈췄고 메모리 덤프가 하나 남았습니다. 열어 보니 CXL(Compute Express Link) 메모리가 있어야 할 자리에 페이지가 하나도 없습니다. **쓰던 장치가 죽은 걸까요, 아니면 처음부터 메모리가 올라오지 않은 걸까요?** 앞이면 하드웨어를, 뒤면 커널과 설정을 봐야 하니 다음에 할 일이 전혀 다릅니다.

[Ch 4](/blog/tools/debugging/postmortem/chapter04-debuginfod-minidump-automation)까지는 프로그램 하나의 core를 읽었습니다. 이번에는 **vmcore**, 곧 커널이 쓰던 메모리 전체를 담은 덤프를 읽습니다. 도구는 커널의 구조체를 Python으로 읽는 drgn이고, 설치와 기본 사용법은 [Kernel Debugging Ch 6](/blog/tools/debugging/kernel/chapter06-crash-drgn)에 있습니다.

## 덤프를 열기 전에 알 것

### CXL 메모리는 네 단계를 거쳐 올라옵니다

PCIe 슬롯에 꽂힌 메모리 장치가 `numactl`에 용량으로 보이기까지, 커널은 객체를 차례로 만듭니다.

| 단계 | 커널의 객체 | 하는 일 |
| --- | --- | --- |
| 1 | memdev(`mem0`) | 장치를 찾아 드라이버를 붙인다 |
| 2 | endpoint decoder(`decoder2.0`) | 장치의 어느 부분을 쓸지 예약한다 |
| 3 | region(`region0`) | CPU가 볼 주소와 장치를 잇는다 |
| 4 | NUMA(Non-Uniform Memory Access) 노드의 페이지 | 그 주소를 일반 메모리로 등록한다 |

주소는 두 가지입니다. 장치가 자기 메모리에 매긴 주소가 DPA(Device Physical Address)이고, CPU가 쓰는 주소가 HPA(Host Physical Address)입니다. decoder는 둘을 바꿔 주는 장치 속의 주소 변환기입니다.

메모리가 없다면 **네 단계 가운데 어디까지 남아 있는지**를 봅니다. 그 모양이 "올라온 적 없음"과 "쓰다가 빠짐"에서 다릅니다.

![두 경우에 덤프에 남는 객체. 이 장의 덤프는 노드 1의 페이지가 0이고 region이 없으며 decoder2.0에 DPA 예약만 남았다. 쓰던 장치가 빠진 직후에는 노드의 페이지가 그대로이고 region의 target이 줄며 endpoint decoder가 없다. reset에 성공하면 decoder는 다시 생긴다](/images/blog/postmortem/diagrams/ch05-two-dumps.svg)

### 이 장의 덤프

실제 장치 대신 QEMU의 가상 CXL 장치를 썼습니다. 위 그림의 첫 줄은 이 덤프에서 읽은 것이고, 둘째 줄은 **일으켜 보지 못해 커널 소스로 예상한 것**입니다.

| 항목 | 값 |
| --- | --- |
| 에뮬레이터 | QEMU 11.1.3 TCG, `-M virt,gic-version=3,cxl=on -cpu max -smp 4 -m 2g` |
| CXL 장치 | `pxb-cxl` → `cxl-rp` → `cxl-type3`(volatile 256 MB), CXL용 주소 창 4 GB 하나 |
| 게스트 | Debian 13.7 arm64, 커널 `6.12.116+deb13-arm64`, ndctl/cxl 81 |
| vmcore | QEMU `-device vmcoreinfo` + QMP `dump-guest-memory`(ELF, paging 없음) |
| 분석 | `linux-image-6.12.116+deb13-arm64-dbg`의 vmlinux, drgn 0.3.0(pip) |

QMP(QEMU Machine Protocol)는 QEMU를 밖에서 조작하는 명령 통로입니다. 커널이 죽어서 생긴 덤프가 아니라, 돌고 있는 가상 머신을 그대로 떠낸 것입니다. 덤프를 뜨는 명령은 [Kernel Debugging Ch 6](/blog/tools/debugging/kernel/chapter06-crash-drgn#강제-패닉-테스트와-qemu-덤프-폐기-가능한-vm에서만)에 있습니다.

### 덤프에 없는 것

무엇이 들어 있는지부터 확인합니다.

```text
$ readelf -lW vmcore.elf
  Type           Offset   VirtAddr           PhysAddr           FileSiz  MemSiz   Flg Align
  NOTE           0x000130 0x0000000000000000 0x0000000000000000 0x003f74 0x003f74     0
  LOAD           0x0040a4 0x0000000040000000 0x0000000040000000 0x80000000 0x80000000     0
```

`LOAD` 하나가 게스트의 일반 메모리 2 GB입니다. **CXL 장치의 256 MB는 없습니다.** 이 덤프 방식이 일반 메모리만 담은 결과이므로 고장의 증거가 아닙니다. CXL 메모리가 올라왔는지는 다음 절에서 커널이 세어 둔 페이지 수로 봅니다. 장치 안에 있는 이벤트 기록과 poison(읽으면 안 되는 자리라는 표시) 목록도 덤프에 없습니다. 아직 살아 있는 시스템이라면 덤프를 뜨기 전에 따로 모읍니다. 이 실험에서는 QEMU로 DPA `0x1000`에 poison을 넣어 두었습니다.

```text
# cxl list -L -m mem0 -u
{
  "memdev":"mem0",
  "ram_size":"256.00 MiB (268.44 MB)",
  ...
  "media_errors":[
    {
      "offset":"0x1000",
      "length":64,
      "source":"Internal"
    }
  ]
}
```

같은 기록이 커널의 추적 이벤트에도 남았습니다.

```text
cxl-2484            [003] ..... 409.076977: cxl_poison: memdev=mem0 host=0000:0d:00.0 serial=0 trace_type=List region= ... hpa=0xffffffffffffffff dpa=0x1000 dpa_length=0x40 source=Internal flags= overflow_time=0
```

`region=`이 비었고 `hpa`는 모든 비트가 1입니다. 이 DPA를 CPU의 주소로 바꿔 줄 region이 없다는 뜻입니다. 첫 번째 단서입니다.

## 1. 노드에 페이지가 있었나

덤프를 뜬 때의 노드별 페이지 수를 읽습니다. 디버그용 vmlinux를 기본 위치(`/usr/lib/debug`)에 설치했다면 아래처럼 덤프만 주면 됩니다. 다른 곳에 있다면 `-s <vmlinux 경로>`를 더합니다.

```python title="drgn-cxl-nodes.py"
from drgn.helpers.linux.nodemask import for_each_online_node

for nid in for_each_online_node(prog):
    pgdat = prog["node_data"][nid]
    print(nid, pgdat.node_present_pages.value_(),
          pgdat.node_spanned_pages.value_())
```

```text
$ drgn -c vmcore.elf drgn-cxl-nodes.py
0 524288 524288
1 0 0
```

첫 숫자는 노드 번호, 둘째는 실제로 있는 페이지 수, 셋째는 구멍까지 포함한 범위입니다. 노드 0은 4 KB 페이지 524,288개, 곧 2 GB입니다. 노드 1은 0입니다.

노드 1이 있다고 해서 메모리가 있었던 것은 아닙니다. 펌웨어는 CXL 메모리를 놓을 수 있는 주소 창을 CFMWS(CXL Fixed Memory Window Structure)라는 표로 알려 줍니다. 리눅스는 부팅할 때 그 창에 해당하는 NUMA 정보가 없으면 [노드를 하나 만들어 둡니다](https://github.com/torvalds/linux/blob/v6.12/drivers/acpi/numa/srat.c#L337-L376). 노드 1은 **비어 있는 자리**일 수 있습니다.

여기서 벌써 한쪽으로 기웁니다. **쓰던 중에 장치가 죽었다면 페이지 수는 0이 되지 않습니다.** 리눅스는 온라인인 메모리를 노드에서 빼 주지 않습니다. 장치의 드라이버가 떨어져도 [온라인 블록이 하나라도 있으면 거절하고](https://github.com/torvalds/linux/blob/v6.12/mm/memory_hotplug.c#L2118-L2134) 숫자를 그대로 둡니다.

그러면 0으로 남는 설명은 셋입니다. 올라온 적이 없거나, 누군가 먼저 오프라인으로 내렸거나, region까지는 만들었지만 온라인으로 올리지 않았습니다. 어느 것인지는 남은 객체를 봐야 압니다.

## 2. 어떤 객체가 남아 있나

CXL 객체는 모두 커널의 CXL bus에 등록됩니다. 한 바퀴 돌며 이름과 종류를 찍습니다.

```python title="drgn-cxl-types.py"
from collections import Counter
from drgn.helpers.linux.device import bus_for_each_dev, dev_name
c = Counter()
for dev in bus_for_each_dev(prog["cxl_bus_type"].address_of_()):
    t = dev.type.name.string_().decode() if dev.type else "-"
    c[t] += 1
    print(f"{dev_name(dev).decode():14} {t}")
print(dict(c))
```

```text
$ drgn -c vmcore.elf drgn-cxl-types.py
root0          cxl_port
decoder0.0     cxl_decoder_root
port1          cxl_port
decoder1.0     cxl_decoder_switch
nvdimm-bridge0 cxl_nvdimm_bridge
mem0           cxl_memdev
endpoint2      cxl_port
decoder2.0     cxl_decoder_endpoint
decoder2.1     cxl_decoder_endpoint
decoder2.2     cxl_decoder_endpoint
decoder2.3     cxl_decoder_endpoint
{'cxl_port': 3, 'cxl_decoder_root': 1, 'cxl_decoder_switch': 1, 'cxl_nvdimm_bridge': 1, 'cxl_memdev': 1, 'cxl_decoder_endpoint': 4}
```

`root0`과 `decoder0.0`은 펌웨어가 알려 준 CXL 주소 창이고, `port1`과 `decoder1.0`은 장치로 가는 길목인 호스트 브리지입니다. 둘은 장치가 없어도 있을 수 있으므로 여기서는 장치 쪽만 봅니다. `mem0`과 `endpoint2`, 그 아래 decoder 네 개가 있습니다. 1단계는 멀쩡합니다. 그런데 `cxl_region`이 없습니다. 3단계가 비었습니다.

`endpoint2`도 단서입니다. 이 객체는 memdev의 드라이버가 떨어질 때 [함께 지워지도록 등록됩니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/port.c#L1396-L1424). 남아 있으니 덤프를 뜰 때 드라이버가 붙어 있었습니다. **장치가 건강하다는 증거는 아닙니다.** 오류가 나도 드라이버를 떼지 않는 경우가 있고, 떼었다가 다시 붙인 뒤일 수도 있습니다.

region이 있는 덤프라면 상태까지 봅니다. 이 덤프에서는 아무것도 찍히지 않았습니다.

```python title="drgn-cxl-region.py"
from drgn import container_of
from drgn.helpers.linux.device import bus_for_each_dev, dev_name

for dev in bus_for_each_dev(prog["cxl_bus_type"].address_of_()):
    if not dev.type or dev.type.name.string_() != b"cxl_region":
        continue
    cxlr = container_of(dev, "struct cxl_region", "dev")
    p = cxlr.params
    print(dev_name(dev).decode(), p.state.format_(type_name=False),
          "ways", p.interleave_ways.value_(), "targets", p.nr_targets.value_(),
          "flags", hex(cxlr.flags.value_()))
```

정상이면 상태는 `CXL_CONFIG_COMMIT`이고 `targets`가 `ways`와 같습니다. `flags`의 비트 1([`CXL_REGION_F_NEEDS_RESET`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/cxl.h#L506-L512))이 켜져 있으면 decoder를 일부만 내린 상태라 정리를 끝내야 한다는 뜻입니다. 상태 이름은 [`cxl.h`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/cxl.h#L459-L475)에 다섯 개가 있는데, "고장"을 뜻하는 값은 없습니다.

## 3. region을 만들려 한 흔적이 있나

아무도 만들지 않은 것과, 만들다 실패한 것은 다릅니다. endpoint decoder에 흔적이 남습니다.

```python title="drgn-cxl-epdec.py"
from drgn import container_of
from drgn.helpers.linux.device import bus_for_each_dev, dev_name

for dev in bus_for_each_dev(prog["cxl_bus_type"].address_of_()):
    if not dev.type or dev.type.name.string_() != b"cxl_decoder_endpoint":
        continue
    cxled = container_of(dev, "struct cxl_endpoint_decoder", "cxld.dev")
    res = cxled.dpa_res
    span = f"{res.start.value_():#x}-{res.end.value_():#x}" if res else "none"
    print(dev_name(dev).decode(), cxled.mode.format_(type_name=False),
          "dpa", span, "hpa", hex(cxled.cxld.hpa_range.start.value_()), hex(cxled.cxld.hpa_range.end.value_()),
          "flags", hex(cxled.cxld.flags.value_()))
```

```text
$ drgn -c vmcore.elf drgn-cxl-epdec.py
decoder2.0 CXL_DECODER_RAM dpa 0x0-0xfffffff hpa 0x0 0xffffffffffffffff flags 0x0
decoder2.1 CXL_DECODER_NONE dpa none hpa 0x0 0xffffffffffffffff flags 0x0
decoder2.2 CXL_DECODER_NONE dpa none hpa 0x0 0xffffffffffffffff flags 0x0
decoder2.3 CXL_DECODER_NONE dpa none hpa 0x0 0xffffffffffffffff flags 0x0
```

`decoder2.0`만 다릅니다. 장치의 256 MB(DPA `0x0`~`0xfffffff`)를 예약했습니다. **누군가 region을 만들려고 했습니다.**

`hpa`의 `0x0 0xffffffffffffffff`는 "비어 있음"을 뜻하는 초깃값입니다. 여기서 "HPA를 받은 적이 없다"고 읽으면 안 됩니다. 커널은 region에 decoder를 붙일 때 HPA를 채우고, 떼어 낼 때 [같은 초깃값으로 되돌립니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L2086-L2091). 빈 HPA는 **지금 이어져 있지 않다**까지만 말해 줍니다. `flags 0x0`도 하드웨어의 변환이 켜져 있지 않다는 뜻입니다.

## 4. 로그에서 이유를 찾는다

커널 로그도 덤프 안에 있습니다. CXL과 관련된 줄만 뽑습니다.

```python title="drgn-dmesg-cxl.py"
from drgn.helpers.linux.printk import get_printk_records
for r in get_printk_records(prog):
    t = r.text.decode(errors="replace")
    if "cxl" in t.lower() or "CPU cache" in t:
        print(f"[{r.timestamp / 1e9:12.6f}] {t}")
```

```text
$ drgn -c vmcore.elf drgn-dmesg-cxl.py
[    0.832788] acpi ACPI0016:00: _OSC: OS supports [CXL11PortRegAccess CXL20PortDevRegAccess CXLProtocolErrorReporting CXLNativeHot]
[    0.839021] acpi ACPI0016:00: _OSC: OS now controls [CXLMemErrorReporting]
[   23.655602]  pci0000:0c: host supports CXL
[   24.227956] cxl_pci 0000:0d:00.0: enabling device (0000 -> 0002)
[   70.080737] cxl region0: Failed to synchronize CPU cache state
[   70.081024] WARNING: CPU: 1 PID: 641 at drivers/cxl/core/region.c:235 cxl_region_invalidate_memregion.isra.0+0x3c/0x58
...
```

처음 두 줄은 CXL 기능을 누가 맡을지 펌웨어와 커널이 나눈 기록이고, 다음 두 줄은 장치를 찾은 기록입니다. 이유는 그 뒤에 있습니다. 70초에 `region0`이 있었습니다. 덤프에 없던 그 객체입니다. 덤프를 뜨기 전에 `cxl create-region -m -d decoder0.0 -t ram -w 1 mem0`을 실행했습니다. 그 출력과 맞춰 보면 앞뒤가 이어집니다.

```text
cxl region: create_region: region0: failed to commit decode: No such device or address
cxl region: cmd_create_region: created 0 regions
```

순서는 이렇습니다.

1. `cxl create-region`이 `region0`을 만들고, 장치에서 DPA를 예약한 다음, 그 decoder를 region에 붙였습니다.
2. 마지막의 commit(하드웨어에 변환을 켜는 단계)에서 커널이 거부했습니다. CXL 주소의 내용이 바뀌기 전에 CPU 캐시를 비워야 하는데, 이 커널에는 그 방법이 없었습니다. 그래서 [경고를 찍고 `-ENXIO`를 돌려줬습니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L226-L244).
3. `cxl` 명령은 실패하자 [region을 지웠습니다](https://github.com/pmem/ndctl/blob/v81/cxl/region.c#L775-L778). 이때 HPA도 지워졌고, DPA 예약은 남았습니다.

같은 경고는 **commit된 region에서 장치가 빠질 때도** [나옵니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L246-L256). 그때도 캐시를 비우려고 같은 함수를 부르기 때문입니다. 경고 뒤에 찍히는 호출 스택으로 가릅니다. 위의 스크립트는 `cxl`이나 `CPU cache`가 든 줄만 남기므로 스택의 `commit_store`가 빠집니다. 스택과 메모리 제거 메시지를 볼 때는 `if` 줄을 지우고 로그 전체를 찍습니다. `commit_store`가 있으면 도구가 commit을 켜거나 끄던 중이고, `cxl_region_detach`나 `cxl_decoder_kill_region`이 있으면 장치가 빠지던 중입니다. 이 실험에서는 스택을 남겨 두지 않았지만, `cxl` 명령의 출력이 commit 실패를 직접 알려 줍니다.

이제 첫 질문에 답할 수 있습니다. 이 커널은 region을 commit할 방법이 없으므로, 이번에만 실패한 것이 아니라 전에도 `cxl` 명령으로는 올릴 수 없었습니다. **장치가 죽은 것이 아니라, 메모리가 올라온 적이 없습니다.** 장치를 바꿔도 낫지 않습니다. 고칠 곳은 커널입니다.

다만 이것은 CXL 메모리가 왜 없는지에 대한 답입니다. 서버가 왜 멈췄는지는 로그의 panic 메시지와 멈춘 CPU의 스택에서 따로 찾습니다.

캐시를 비우는 기능은 리눅스 6.12에서 [x86만 켭니다](https://github.com/torvalds/linux/blob/v6.12/arch/x86/Kconfig#L76). arm64는 [6.19부터](https://github.com/torvalds/linux/blob/v6.19/arch/arm64/Kconfig#L24) 켜지만, 그때도 캐시를 비울 수 있는 하드웨어의 드라이버가 [등록되어 있어야](https://github.com/torvalds/linux/blob/v7.4/lib/cache_maint.c#L133-L137) 합니다. 커널만 올리면 된다고 단정할 수 없습니다. x86 가상 머신에서 같은 경고가 나오는 이유는 [Memory Diagnostics Ch 6](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics)에서 다룹니다.

## 장치가 정말 빠졌다면 무엇이 다를까

이번에는 반대의 경우입니다. 이 덤프에서는 일으켜 보지 못했으므로, 리눅스 6.12의 소스가 하는 일을 순서대로 따라갑니다. 링크가 얼고 reset으로 돌아오는 로그는 [CXL Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance)에서 QEMU로 확인했습니다. 다만 그때는 쓰던 region이 없었으므로, 페이지가 남는 모습은 여전히 예상입니다.

PCIe 오류로 링크가 얼면(frozen) 커널은 [경고를 찍고 memdev의 드라이버를 떼어 냅니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L956-L961). 링크가 얼지 않았어도 장치에 고칠 수 없는 오류가 기록돼 있으면 [경고 없이 드라이버를 떼어 냅니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L950-L954). 어느 쪽이든 `endpoint2`와 decoder들이 지워지고, region에서 그 장치가 빠집니다. region은 commit 상태에서 내려오지만 [객체는 지워지지 않습니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L2063-L2096).

노드의 메모리는 빠지지 않습니다. 커널은 이때 메모리를 오프라인으로 내려 보지도 않습니다. 빼 달라고 한 번 요청하고, 온라인이라 거절당하면 [다음 재부팅까지 뺄 수 없다는 메시지를 남깁니다](https://github.com/torvalds/linux/blob/v6.12/drivers/dax/kmem.c#L209-L235). **장치는 떨어졌는데 노드의 페이지 수는 그대로입니다.** 그 주소를 읽는 프로그램이나 커널이 다음 피해자가 됩니다.

객체의 모양은 그 뒤에 또 바뀔 수 있습니다.

- **reset에 성공하면** 커널이 [드라이버를 다시 붙입니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L961-L973). `endpoint`와 decoder가 다시 보입니다.
- **링크를 되살릴 수 없는 오류**라면 CXL 드라이버는 [연결을 끊으라는 답만 하고](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L962-L965) 자기를 떼지 않습니다. 죽은 장치의 `endpoint`가 남을 수 있습니다.
- **장치가 PCI 목록에서 제거되면** `mem0`까지 없어집니다.

그래서 decoder가 있는지보다 **페이지 수와 region의 상태를 먼저** 봅니다. 아래 표에서 이 덤프로 확인한 것은 "만들다 실패" 줄뿐이고, 나머지는 소스로 예상한 것입니다.

| 노드의 페이지 | region과 decoder | 뜻 | 다음에 할 일 |
| --- | --- | --- | --- |
| 0 | region과 endpoint decoder가 모두 없음 | 드라이버가 처음부터 붙지 못했거나, 내린 뒤에 장치를 뗌 | 로그에서 `cxl_pci`가 장치를 찾은 줄과 오류를 찾음 |
| 0 | region 없음, DPA `none` | 만든 적이 없거나, 만들었다가 정상적으로 치움 | `cxl destroy-region` 같은 작업 기록을 찾음 |
| 0 | region 없음, DPA 예약이 남음 | 만들다 실패(이 덤프) | 경고를 낸 커널 코드 확인 |
| 0 | region이 `CXL_CONFIG_COMMIT` | 만들었지만 온라인으로 올리지 않았거나 먼저 내림 | `daxctl` 설정과 작업 기록 확인 |
| 0 | region이 있지만 commit이 아님 | 만드는 중이었거나, 온라인이 아닌 상태에서 장치가 빠짐 | 로그에서 commit 실패와 장치 오류를 찾음 |
| 있음 | region이 commit이 아니거나 `targets`가 줄어듦 | 쓰던 장치가 빠짐 | 링크, 장치, PCIe 오류 기록 확인 |
| 있음 | region이 `CXL_CONFIG_COMMIT`, `targets` 그대로 | 이어져 있음. 장치가 건강한지는 모름 | 아래의 로그와 장치 기록 확인 |
| 있음 | region 없음 | 온라인인 채로 region을 강제로 지웠거나, CXL 드라이버가 만들지 않은 메모리 | `cxl destroy-region --force` 기록과 펌웨어 설정 확인 |

만든 적이 없는 것과 정상적으로 치운 것은 덤프로 가르기 어렵습니다. `cxl destroy-region`은 [DPA 예약까지 지우고](https://github.com/pmem/ndctl/blob/v81/cxl/region.c#L856-L895), 기본 로그 수준에서는 CXL 드라이버의 흔적도 남지 않습니다. 셸 기록이나 배포 도구의 로그가 필요합니다.

펌웨어가 부팅 전에 CXL 메모리를 켜서 일반 메모리로 넘긴 서버도 있습니다. 이때는 [CXL 드라이버가 그 메모리를 관리하지 않으므로](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L3436-L3446), 장치가 빠져도 "뺄 수 없다"는 메시지가 나오지 않습니다. 메시지가 없다고 안심하지 않습니다.

### 장치 고장을 가리키는 로그

장치 쪽 문제일 때 찾을 메시지입니다. 리눅스 6.12 소스의 문자열이고, 이 덤프에는 나오지 않았습니다.

| 메시지 | 출처 | 뜻 |
| --- | --- | --- |
| `mailbox timeout (opcode: %#x), device state %s%s` | [`pci.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L84-L88) | 장치가 명령에 답하지 않음. 상태에 ` fatal`이나 ` firmware-halt`가 붙으면 장치가 스스로 멈췄다고 알린 것 |
| `timeout waiting for background (%d ms)` | [`pci.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L330-L332) | 오래 걸리는 명령이 제때 끝나지 않음 |
| `%s: frozen state error detected, disable CXL.mem` | [`core/pci.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L956-L961) | PCIe 링크가 얼어 드라이버를 떼고 reset을 요청 |
| `%s: restart CXL.mem after slot reset` | [`pci.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L961-L973) | reset 뒤에 드라이버를 다시 붙이는 중. 이 줄이 있으면 decoder가 보여도 한 번 끊겼던 것 |
| `%s: memdev disabled, abort error handling` | [`core/pci.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L929-L935) | 드라이버가 이미 떨어진 장치에서 오류가 또 옴 |
| `failure state error detected, request disconnect` | [`core/pci.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L962-L965) | 링크를 되살릴 수 없음 |
| `mapping%d: %#llx-%#llx cannot be hotremoved until the next reboot` | [`kmem.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/dax/kmem.c#L231-L234) | 온라인인 메모리를 빼지 못하고 남겨 둠 |

mailbox는 커널이 장치에 명령을 보내는 창구입니다. 그 timeout 메시지는 짧은 시간에 되풀이되면 커널이 일부를 생략합니다. **한 줄이라고 한 번 일어난 것은 아닙니다.**

메시지가 없다고 오류가 없었던 것도 아닙니다. 이 실험에서 QEMU로 장치 오류(`cxl-inject-uncorrectable-errors`, `cxl-inject-correctable-error`)도 넣어 봤지만, 게스트의 로그와 추적 이벤트에는 아무것도 남지 않았습니다. 이 가상 머신에서는 이유를 확인하지 못했습니다. [CXL Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance)의 게스트에서는 AER의 내부 오류가 기본으로 가려져 있었고, 가린 것을 풀자 같은 주입이 로그에 나타났습니다. 실제 서버라면 BMC(Baseboard Management Controller)의 기록까지 함께 봅니다.

## 도구가 먼저 막힐 때

덤프를 읽기도 전에 막히는 일이 흔합니다.

| 증상 | 원인 | 할 일 |
| --- | --- | --- |
| `ImportError: cannot import name 'bus_for_each_dev'` | drgn이 오래됨. 이 함수는 0.0.33부터 있고 Debian 13의 꾸러미는 0.0.31 | `pip install drgn==0.3.0`처럼 새 버전을 씀 |
| `crash: invalid kernel virtual address` | crash 8.0.6이 이 덤프를 열지 못함. 같은 방식으로 뜬 다른 덤프에서는 주소 폭을 잘못 짐작한 것이 원인 | [Kernel Debugging Ch 6](/blog/tools/debugging/kernel/chapter06-crash-drgn#crash--전통-도구)의 `--machdep` 옵션을 시도하거나 drgn을 씀 |
| 구조체의 값이 말이 안 됨 | vmlinux가 덤프를 뜬 커널과 다름 | `readelf -n vmlinux`의 build ID를 덤프의 VMCOREINFO에 있는 `BUILD-ID`와 비교하고, 같은 버전의 디버그 꾸러미를 받음 |
| CXL 메모리의 내용을 읽을 수 없음 | 덤프에 일반 메모리만 있음 | `readelf -lW`로 `LOAD`의 범위를 확인 |

같은 이름의 구조체도 커널 버전에 따라 필드가 바뀝니다. 위의 스크립트는 6.12에서 확인했습니다. `AttributeError`가 나면 그 버전의 `drivers/cxl/cxl.h`를 봅니다.

## 확인 순서

1. 살아 있는 시스템이면 `cxl list -L`과 CXL 추적 이벤트를 먼저 모읍니다. 덤프에는 장치 안의 기록이 없습니다.
2. drgn과 커널의 버전, vmlinux의 build ID를 적어 둡니다. 나중에 다른 사람이 같은 결과를 얻으려면 필요합니다.
3. `readelf -lW`로 덤프에 담긴 범위를 봅니다.
4. 노드의 페이지 수를 봅니다. 0이면 "쓰던 중에 죽음"은 뒤로 미룹니다.
5. region의 상태와 `targets`, decoder의 DPA 예약을 표와 맞춰 봅니다.
6. 로그에서 마지막 CXL·PCIe 메시지를 찾아 앞의 모양과 맞는지 확인합니다. 경고라면 호출 스택까지 봅니다.

## 정리

- 이 덤프의 CXL 메모리는 죽은 것이 아니라 **올라온 적이 없었습니다.** 노드의 페이지가 0이고, DPA 예약만 남았고, region commit이 거부된 경고가 있었습니다.
- 페이지 0은 "쓰던 중에 죽음"과 맞지 않습니다. 온라인인 메모리는 장치가 빠져도 숫자가 남습니다. 거꾸로 페이지가 있다고 장치가 살아 있는 것은 아닙니다.
- endpoint decoder는 reset 뒤에 다시 생길 수 있습니다. 있다는 것만으로 장치가 멀쩡했다고 보지 않습니다.
- 빈 HPA는 "지금 이어져 있지 않다"는 뜻입니다. 붙인 적이 없는지, 떼어 냈는지는 로그가 알려 줍니다.
- 장치의 메모리와 장치 안의 기록은 덤프에 없습니다. 가능하면 먼저 모읍니다.

다음 장 [CXL Fabric Postmortem](/blog/tools/debugging/postmortem/chapter06-cxl-fabric-postmortem)에서는 host 두 대가 한 장치를 나누어 쓰다 함께 멈춘 사건을 봅니다. 덤프 하나로는 풀 수 없는 문제입니다.

## 관련 항목

- [Kernel Debugging Ch 6: crash와 drgn 분석](/blog/tools/debugging/kernel/chapter06-crash-drgn) — vmcore를 만들고 여는 방법
- [Kernel Debugging Ch 8: CXL 커널 드라이버 디버깅](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug) — 살아 있는 커널에서 같은 객체 보기
- [Memory Diagnostics Ch 6: CXL 메모리 진단](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics) — region이 commit된 뒤의 메모리 진단
- [CXL Ch 11: Linux drivers/cxl/ 분석](/blog/embedded/hardware/cxl/chapter11-linux-driver) — memdev, decoder, region이 만들어지는 과정
