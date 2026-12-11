---
title: "ARM Cortex-A 코어 비교 — A7부터 Neoverse V1까지, Linux에서 코어 확인하기"
slug: "embedded/modern-recipes/part2-02-cortex-a-comparison"
date: 2026-04-11T09:14:00
description: "Cortex-A7·A9·A53·A55·A72·A78·Neoverse V1의 pipeline 방식·cache 구성·AArch32 지원을 TRM 기준으로 비교하고, Linux에서 cpu_capacity·affinity로 코어를 확인하고 고르는 방법을 실행 출력과 함께 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 14
tags: [recipes, arm, cortex-a]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"Cortex-A는 MMU를 갖춘 application 코어이고, 코어마다 pipeline 방식과 cache 구성 범위가 다릅니다."** 같은 SoC 안의 big.LITTLE 배치는 Linux scheduler가 `cpu_capacity`로 구분합니다.

## 어떤 상황에서 쓰나

- 임베디드 Linux 보드 SoC 선택
- 산업용 게이트웨이, IoT edge 디바이스
- 자동차 IVI(In-Vehicle Infotainment)
- 라즈베리파이, BeagleBone 같은 SBC

이 글의 코어 정보는 각 코어의 TRM(Technical Reference Manual)에서, Linux 동작은 Linux v6.12 문서와 Debian 13 arm64 guest에서 돌린 출력으로 확인했습니다. guest는 QEMU 11.1.3 `virt` 머신에 커널 `6.12.116+deb13-arm64`, 4 vCPU로 띄웠고, `-accel hvf -cpu host`로 Apple Silicon host의 CPU를 그대로 쓰게 했습니다. HVF(Hypervisor.framework)는 macOS의 하드웨어 가상화 기능이라, guest 안에서 보이는 CPU는 Arm Cortex 코어가 아니라 Apple 코어입니다. 그래서 아래 출력은 Linux가 코어 정보를 *어디에* 보여 주는지 확인하는 용도이고, Cortex-A 코어끼리의 성능 비교는 아닙니다.

## 핵심 개념

### 1) Cortex-A 패밀리 한눈에

아래 표는 각 코어 TRM의 "Features"와 "implementation options" 절에서 옮겼습니다. cache 크기는 고정값이 아니라 SoC 벤더가 고르는 *구성 범위*입니다.

| 코어 | 아키텍처 (TRM) | pipeline (TRM 문구) | L1 I/D cache | L2 cache |
| --- | --- | --- | --- | --- |
| A7 | ARMv7-A | in-order | 각 8/16/32/64 KB | 없음 또는 128 KB~1024 KB (cluster 공유) |
| A9 | ARMv7-A | superscalar, out-of-order | 각 16/32/64 KB | 코어 밖 L2C-310 같은 외부 controller |
| A53 | Armv8-A | in-order, symmetric dual-issue | 각 8/16/32/64 KB | 없음 또는 128 KB~2 MB (cluster 공유) |
| A55 | Armv8.2-A | in-order | 각 16/32/64 KB | 없음 또는 64/128/256 KB (코어별) |
| A72 | ARMv8-A | superscalar, out-of-order | 48 KB / 32 KB 고정 | 512 KB/1 MB/2 MB/4 MB 공유 |
| A78 | Armv8.2-A | superscalar, out-of-order | 각 32/64 KB | 256/512 KB (코어별) |
| Neoverse V1 | Armv8.4-A | superscalar, out-of-order | 64 KB / 64 KB 고정 | 512/1024 KB (코어별) |

출처는 Cortex-A7 MPCore TRM r0p5, Cortex-A9 TRM r4p1, Cortex-A53 MPCore TRM r0p4, Cortex-A55 Core TRM(문서 100442), Cortex-A72 MPCore TRM r0p3 "Features", Cortex-A78 Core TRM r1p2, Neoverse V1 Core TRM r1p2입니다. TRM은 pipeline 단수를 적지 않으므로 표에도 넣지 않았습니다.

### 2) In-order vs Out-of-Order

In-order 코어는 명령을 프로그램 순서대로 실행 유닛으로 내보냅니다(issue). 앞 명령이 issue를 막으면 뒤 명령도 그 지점에서 기다립니다. 다만 nonblocking load를 지원하는 코어는 load가 끝나기 전에도 그 값을 쓰지 않는 뒤 명령을 계속 내보냅니다. 이런 기능으로 일부 지연을 가릴 수 있으므로 모든 load miss가 뒤 명령 전체를 정지시킨다는 뜻은 아닙니다. Out-of-order 코어는 의존성이 없는 뒤 명령을 먼저 실행해 그 대기 시간을 가립니다. 대신 register renaming과 재정렬 버퍼 같은 하드웨어가 더 필요합니다.

식당에 비유하면 in-order는 주문 순서대로만 요리하는 주방이고, out-of-order는 재료가 먼저 준비된 주문부터 내보내는 주방입니다. 표에서 A7·A53·A55가 in-order, A9·A72·A78·V1이 out-of-order입니다.

### 3) big.LITTLE과 Linux의 capacity

한 SoC에 성능 위주 코어(big)와 효율 위주 코어(LITTLE)를 함께 두는 구성을 big.LITTLE이라고 합니다. Linux 문서 `Documentation/scheduler/sched-capacity.rst`는 이런 시스템을 "asymmetric CPU capacity systems"라고 부르고, 각 CPU의 성능을 가장 빠른 CPU 기준으로 정규화한 `capacity`로 표현합니다. 문서는 CPU마다 최대 성능이 달라지는 원인을 두 가지로 듭니다. 하나는 µarch(microarchitecture), 곧 pipeline·cache·분기 예측 같은 코어 내부 설계가 다른 경우이고, 다른 하나는 DVFS(Dynamic Voltage and Frequency Scaling) 때문에 어떤 CPU는 높은 주파수까지 올라가지 못하는 경우입니다. big.LITTLE은 이 둘을 *모두* 가진 예입니다.

capacity 값은 sysfs로 바로 보입니다. 아래는 Debian guest에서 읽은 값입니다. QEMU `virt` 머신은 device tree나 ACPI(Advanced Configuration and Power Interface, 펌웨어가 하드웨어 정보를 OS에 넘기는 표준 표)로 CPU capacity 정보를 주지 않으므로, 커널이 기본값 1024를 모든 CPU에 씁니다.

```text
# cat /sys/devices/system/cpu/cpu*/cpu_capacity
1024
1024
1024
1024
```

big.LITTLE 보드에서 device tree가 모든 CPU 노드에 `capacity-dmips-mhz`를 주면 LITTLE 코어의 값이 1024보다 작게 나옵니다. 이 속성이 한 노드라도 빠지면 모든 CPU가 기본값 1024로 돌아갑니다(`Documentation/devicetree/bindings/cpu/cpu-capacity.txt`). 값이 같다고 해서 cache 크기까지 같다는 뜻은 아닙니다. capacity는 성능을 숫자 하나로 줄인 값이기 때문입니다.

capacity가 서로 다르다고 Linux가 전력까지 고려해 task를 배치하는 것은 아닙니다. 그 일은 EAS(Energy Aware Scheduling)가 맡고, EAS는 CPU마다 주파수별 전력 소비를 적은 Energy Model이 있어야 동작합니다. `sched-energy.rst`는 EAS가 "heterogeneous CPU topologies (such as Arm big.LITTLE)"에서만 동작한다고 하고, "EAS does not support platforms with symmetric CPU topologies"라고 못 박습니다. 같은 문서 6.4절은 EAS와 함께 쓸 수 있는 cpufreq governor(CPU 주파수를 언제 올리고 내릴지 정하는 정책)가 schedutil뿐이라고 합니다.

### 4) cluster와 L2의 위치

같은 big.LITTLE이라도 L2가 어디에 붙는지는 세대마다 다릅니다. A53 세대는 코어 여러 개가 한 cluster를 이루고 L2를 함께 씁니다. Cortex-A55 TRM은 A55가 DSU(DynamIQ Shared Unit) 안에 "Little core"로 구현되고 L2 cache는 "private to each core"라고 설명합니다. 즉 DynamIQ 세대에서는 LITTLE 코어도 L2를 넣으면 코어 전용으로 갖고(A55는 L2를 빼는 구성도 가능), 코어들은 DSU를 거쳐 외부 메모리에 연결됩니다. Cortex-A78 TRM도 A78이 "implemented inside the DynamIQ Shared Unit (DSU) cluster"라고 적고, Arm의 A78 소개 글은 A78 네 개와 A55 네 개를 한 cluster에 두는 구성을 예로 듭니다.

![왼쪽은 A53 네 개가 한 L2를 공유하는 cluster, 오른쪽은 A55 두 개와 A78 두 개가 각자 L2를 갖고 DSU를 거쳐 외부 메모리에 연결되는 DynamIQ 구성](/images/blog/modern-recipes/diagrams/part2-02-cortex-a-l2.svg)

그림에서 볼 곳은 L2 상자의 개수입니다. 왼쪽은 L2가 하나라 한 코어가 cache를 많이 쓰면 같은 cluster의 다른 코어가 쓸 자리가 줄어듭니다. 오른쪽은 코어마다 L2가 있어 그런 간섭이 L2에서는 없고, 대신 SoC 벤더가 코어마다 L2 크기를 따로 고릅니다. 1절 표에서 A55·A78의 L2를 "코어별"로 적은 이유가 이것입니다.

### 5) AArch64 레지스터와 AArch32 지원

Arm의 *Learn the architecture - A64 Instruction Set Architecture Guide*(102374, 1.4)는 A64 레지스터를 다음과 같이 설명합니다.

| 항목 | AArch64 (A64 guide 102374) |
| --- | --- |
| 범용 레지스터 | 31개, 64-bit `X0`~`X30` 또는 32-bit `W0`~`W30` |
| Stack pointer | 범용 레지스터가 아님. Exception level마다 별도 SP |
| Link register | `X30` (`LR`이라고도 부름). 예외 복귀는 `ELR_ELx` 사용 |
| PC | 범용 레지스터가 아니며 데이터 처리 명령에 쓸 수 없음 |

A64 명령은 모두 4바이트입니다. guest에서 함수 하나를 컴파일해 보면 주소가 4씩 증가합니다.

```text
# gcc -O2 -c add3.c && objdump -d add3.o     # long add3(long a, long b, long c)
0000000000000000 <add3>:
   0:	8b010000 	add	x0, x0, x1
   4:	8b020000 	add	x0, x0, x2
   8:	d65f03c0 	ret
```

가상 주소를 몇 bit로 쓸지는 커널 설정과 page 크기에 따라 달라지고, 이 내용은 [2-08: AArch64 Linux MMU 기초](/blog/embedded/modern-recipes/part2-08-arm-mmu)에서 다룹니다.

AArch32 지원은 코어마다 다릅니다. Cortex-A78 TRM과 Neoverse V1 TRM은 둘 다 "AArch32 Execution state at Exception level EL0 only"라고 적습니다. 즉 32-bit 커널은 올릴 수 없고, 64-bit 커널 위의 32-bit 사용자 프로세스만 돌 수 있습니다. 커널에서 32-bit 사용자 공간을 지원하는 설정은 `CONFIG_COMPAT=y`이고, guest 커널의 설정 파일에서 확인할 수 있습니다.

```text
# grep CONFIG_COMPAT= /boot/config-6.12.116+deb13-arm64
CONFIG_COMPAT=y
```

### 6) Neoverse — 인프라용 코어

Neoverse는 Arm의 인프라·서버용 코어 라인입니다. Neoverse V1 TRM은 V1이 Armv8.4-A를 구현하고 Armv8.5-A·8.6-A의 일부 명령(BFloat16, Int8 matrix multiply 등)을 r1p0에서 추가했다고 적습니다. 또 "There can only be one Neoverse V1 core per cluster"라고 적고, L2는 코어별 512 KB 또는 1024 KB입니다.

## 코드 / 실제 사용 예

먼저 Linux에서 코어 정보를 확인합니다. 아래 출력은 HVF guest라 Arm 코어 이름 대신 `Vendor ID: Apple`, `CPU part: 0x000`이 나옵니다. 실제 Cortex-A 보드에서는 `CPU implementer : 0x41`(Arm)과 코어별 `CPU part`가 나옵니다.

```text
# lscpu | head -8
Architecture:                            aarch64
CPU op-mode(s):                          64-bit
Byte Order:                              Little Endian
CPU(s):                                  4
On-line CPU(s) list:                     0-3
Vendor ID:                               Apple
BIOS Vendor ID:                          QEMU
Model name:                              -

# head -9 /proc/cpuinfo
processor	: 0
BogoMIPS	: 48.00
Features	: fp asimd evtstrm aes pmull sha1 sha2 crc32 atomics fphp asimdhp cpuid asimdrdm jscvt fcma lrcpc dcpop sha3 asimddp sha512 asimdfhm dit uscat ilrcpc flagm sb paca pacg dcpodp flagm2 frint i8mm bf16 bti
CPU implementer	: 0x61
CPU architecture: 8
CPU variant	: 0x0
CPU part	: 0x000
CPU revision	: 0
```

`CPU op-mode(s)`에 `64-bit`만 나온 것도 눈여겨볼 점입니다. `lscpu`는 커널에 32-bit 실행 모드를 요청해 보고 이 줄을 채우는데, arm64 커널은 CPU가 AArch32 EL0를 지원하지 않으면 그 요청을 거부합니다. 그래서 이 guest에서는 `CONFIG_COMPAT=y` 커널이라도 32-bit 사용자 프로그램을 직접(native) 돌릴 수 없습니다.

cpufreq governor는 cpufreq driver가 있어야 보입니다. guest에는 cpufreq driver가 없어 디렉터리 자체가 없습니다.

```text
# cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor
cat: /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor: No such file or directory
```

big 코어에만 작업을 묶고 싶으면 affinity를 씁니다. 아래 프로그램은 호출한 thread를 CPU 2~3에 묶고, 실제로 허용된 CPU 집합과 실행 중인 CPU를 출력합니다.

```c
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <stdio.h>

/* pin the calling thread to CPUs [first, last] and report where it runs */
static int pin_range(int first, int last) {
    if (first < 0 || last < first || last >= CPU_SETSIZE) return EINVAL;
    cpu_set_t set;
    CPU_ZERO(&set);
    for (int i = first; i <= last; i++) CPU_SET(i, &set);
    return pthread_setaffinity_np(pthread_self(), sizeof(set), &set);
}

int main(void) {
    int err = pin_range(2, 3);
    if (err) { fprintf(stderr, "pthread_setaffinity_np: %d\n", err); return 1; }
    cpu_set_t got;
    err = pthread_getaffinity_np(pthread_self(), sizeof(got), &got);
    if (err) { fprintf(stderr, "pthread_getaffinity_np: %d\n", err); return 1; }
    printf("allowed:");
    for (int i = 0; i < CPU_SETSIZE; i++) if (CPU_ISSET(i, &got)) printf(" %d", i);
    int cpu = sched_getcpu();
    if (cpu < 0) { perror("sched_getcpu"); return 1; }
    if (!CPU_ISSET(cpu, &got)) { fprintf(stderr, "CPU outside affinity mask\n"); return 1; }
    printf("\nrunning on CPU %d\n", cpu);
    return 0;
}
```

이 프로그램을 `p2-02-pin.c`로 저장해 Debian guest의 GCC 14.2.0으로 빌드해 실행하고, `taskset -c 1`로 프로세스를 CPU 1에 묶은 뒤에도 실행했습니다.

```text
# gcc -O2 -Wall -pthread p2-02-pin.c -o pin && ./pin
allowed: 2 3
running on CPU 3
# taskset -c 1 ./pin
allowed: 2 3
running on CPU 2
```

두 번째 실행이 보여 주듯 `pthread_setaffinity_np`는 시작 시점의 `taskset` mask를 덮어씁니다. 프로세스 밖에서 걸어 둔 제한이 프로그램 안의 affinity 호출로 풀릴 수 있다는 뜻이므로, 운영 환경에서 CPU를 격리하려면 cgroup cpuset 같은 상위 제한을 함께 씁니다. 실제 big.LITTLE 보드에서는 어느 CPU 번호가 big인지 먼저 `cpu_capacity`로 확인하고 번호를 고릅니다.

## 코어를 고르는 기준

코어 사이의 DMIPS·SPEC 점수나 big.LITTLE 전력 수치는 Arm이 코어마다 같은 형식으로 공개한 자료를 찾지 못해 싣지 않았습니다. 대신 이 글에서 TRM으로 확인한 구조 차이만으로도 후보를 좁힐 수 있습니다.

| 요구 사항 | 볼 곳 | 이 글에서 확인한 내용 |
| --- | --- | --- |
| 32-bit 커널을 계속 써야 함 | TRM의 AArch32 지원 범위 | A78·Neoverse V1은 AArch32가 EL0뿐이라 32-bit 커널을 올릴 수 없음 |
| 메모리 대기가 잦은 단일 thread 성능 | in-order / out-of-order | A7·A53·A55는 in-order, A9·A72·A78·V1은 out-of-order |
| 여러 코어가 cache를 많이 씀 | L2가 공유인지 코어별인지 | A7·A53·A72는 cluster 공유, A55·A78·V1은 코어별 |
| 전력에 맞춘 task 배치 | CPU capacity가 비대칭인지, governor | EAS는 비대칭 capacity topology·Energy Model·schedutil이 모두 있어야 동작 |

예를 들어 32-bit 커널을 바꿀 수 없는 기존 제품이면 A78·V1은 후보에서 빠집니다. 메모리 대기가 많은 단일 thread가 병목이면 out-of-order 코어(A72·A78)를, 여러 코어가 cache를 두고 다투면 L2가 코어별인 DynamIQ 세대(A55·A78)를 먼저 봅니다. 이렇게 후보를 두세 개로 줄인 다음, 실제 성능과 전력은 후보 SoC 보드에서 같은 바이너리로 잽니다. 같은 코어라도 SoC 벤더가 고른 cache 크기와 클럭이 다르기 때문입니다.

## 자주 보는 함정

> ⚠️ governor를 확인하지 않고 big 코어 성능을 기대함

`Documentation/admin-guide/pm/cpufreq.rst`의 `powersave` governor는 정책의 최저 주파수를 요청합니다. 이 상태에서는 big 코어도 최저 클럭으로 돕니다. EAS를 쓰려면 `sched-energy.rst` 6.4절대로 schedutil이 필요합니다. 먼저 `scaling_governor`가 있는지, 무엇인지 읽습니다.

> ⚠️ 32-bit 사용자 공간을 새 코어로 그대로 옮김

A78·Neoverse V1은 AArch32를 EL0에서만 지원하고, 위 guest처럼 AArch32를 아예 지원하지 않는 CPU도 있습니다. `CONFIG_COMPAT=y`는 커널이 지원한다는 뜻일 뿐이고, CPU 쪽은 `lscpu`의 `CPU op-mode(s)`에 `32-bit`가 있는지로 봅니다. 마지막으로 32-bit 프로그램 하나를 보드에서 실행해 봅니다. 이때 qemu-user(다른 아키텍처의 프로그램을 명령 단위로 흉내 내 실행하는 에뮬레이터)가 binfmt_misc(실행 파일 형식에 따라 지정한 프로그램으로 넘기는 커널 기능)로 등록돼 있으면 CPU가 AArch32를 지원하지 않아도 실행되는 것처럼 보이므로, 등록된 binfmt 항목도 함께 봅니다. 새 시스템은 사용자 공간까지 AArch64로 빌드합니다.

> ⚠️ `cpu_capacity`를 보지 않고 CPU 번호로 big을 짐작

CPU 번호와 big·LITTLE 코어의 대응은 SoC와 device tree가 정합니다. `taskset -c 4-7` 같은 번호를 다른 보드에 그대로 옮기지 말고 `cpu_capacity`로 확인합니다.

## 정리

- Cortex-A 코어의 pipeline 방식과 cache 구성 범위는 TRM의 Features·implementation options 절에 있습니다.
- A7·A53·A55는 in-order, A9·A72·A78·Neoverse V1은 out-of-order입니다.
- Linux는 big.LITTLE을 `cpu_capacity`로 구분하고, EAS는 비대칭 capacity topology·Energy Model·schedutil이 모두 있어야 동작합니다.
- A53 세대는 cluster가 L2를 공유하고, DynamIQ 세대(A55·A78)는 L2가 있으면 코어마다 따로 붙고, 코어들은 DSU로 묶입니다.
- A64는 31개 범용 레지스터와 4바이트 고정 길이 명령을 쓰며, `LR`은 `X30`입니다.
- A78·V1은 AArch32를 EL0에서만 지원하므로 32-bit 커널은 올릴 수 없습니다.
- `pthread_setaffinity_np`는 바깥에서 건 `taskset` mask를 덮어쓰므로, CPU 격리는 cgroup cpuset으로 합니다.

다음 글 [2-03: Cortex-M 레지스터 구조](/blog/embedded/modern-recipes/part2-03-arm-registers)는 다시 Cortex-M으로 돌아가 R0~R15와 xPSR·PRIMASK·BASEPRI·CONTROL을 다룹니다. 이 시리즈의 context switch·fault handler 예제가 모두 Cortex-M에서 돌기 때문에, 그 코드를 읽으려면 이 레지스터부터 알아야 합니다.

## 참고 자료

- Arm TRM: [Cortex-A7 MPCore r0p5](https://developer.arm.com/documentation/ddi0464/f/), [Cortex-A9 r4p1](https://developer.arm.com/documentation/100511/0401/), [Cortex-A53 MPCore r0p4](https://developer.arm.com/documentation/ddi0500/j/), [Cortex-A55](https://developer.arm.com/documentation/100442/0200/), [Cortex-A72 MPCore r0p3](https://developer.arm.com/documentation/100095/0003/), [Cortex-A78 r1p2](https://documentation-service.arm.com/static/64bea12b38511951cb7a0ee8), [Neoverse V1 r1p2](https://documentation-service.arm.com/static/6333fe3fda191e7fe057d03b): 아키텍처·pipeline·cache 구성 범위·AArch32 EL0 범위.
- [Arm, *Learn the architecture - A64 Instruction Set Architecture Guide* 102374 1.4](https://developer.arm.com/documentation/102374/0104/): A64 레지스터와 명령 길이.
- [Arm Cortex-A78 CPU 소개 글](https://developer.arm.com/community/arm-community-blogs/b/architectures-and-processors-blog/posts/arm-cortex-a78-cpu): A78과 A55를 한 cluster에 두는 구성.
- Linux v6.12 [sched-capacity.rst](https://github.com/torvalds/linux/blob/v6.12/Documentation/scheduler/sched-capacity.rst)·[sched-energy.rst](https://github.com/torvalds/linux/blob/v6.12/Documentation/scheduler/sched-energy.rst)·[cpu-capacity.txt](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/cpu/cpu-capacity.txt)·[cpufreq.rst](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/pm/cpufreq.rst): capacity·EAS 조건과 governor.

## 관련 항목

- [2-01: Cortex-M 시리즈 비교](/blog/embedded/modern-recipes/part2-01-cortex-m-comparison) — MMU 없는 마이크로컨트롤러 코어를 같은 형식으로 비교
- [2-08: AArch64 Linux MMU 기초](/blog/embedded/modern-recipes/part2-08-arm-mmu) — 이 글에서 넘긴 가상 주소 폭과 page 크기
- [3-12: Bootloader 체인](/blog/embedded/modern-recipes/part3-12-bootloader-chain) — Cortex-A 보드가 커널까지 올라오는 과정
- [Embedded Performance Engineering 2-01: CPU 파이프라인 분석](/blog/embedded/performance-engineering/part2-01-pipeline) — A53의 in-order dual-issue와 A72의 dispatch 이후 out-of-order issue를 Arm 문서로 정리
- [Embedded Performance Engineering 4-10: SMP 성능 분석](/blog/embedded/performance-engineering/part4-10-smp-analysis) — affinity로 코어를 묶을 때의 utilization·migration 비용 측정과, isolcpus 대신 cpuset을 권하는 이유
