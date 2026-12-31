---
title: "Embedded Performance Engineering — 임베디드 성능 엔지니어링 시리즈 소개"
slug: "embedded/performance-engineering/00-preface"
date: 2026-04-23T09:00:00
description: "느린 원인을 짐작하지 않고 측정으로 가르는 방법을 다룹니다. mutex를 atomic으로 바꿨더니 더 느려진 것처럼 짐작이 빗나간 측정 여섯 건과, 캐시·버스·잠금·인터럽트를 다루는 본문 56편을 증상별로 안내합니다."
series: "Embedded Performance Engineering"
seriesOrder: 0
tags: [performance, profiling, cache, optimization, perf, embedded, arm, risc-v]
type: tech
featured: true
topics: ["embedded"]
---

"느려요"라는 버그 보고에는 원인이 들어 있지 않습니다. CPU가 바쁜지, 메모리를 기다리는지, 잠금을 기다리는지, 전송이 제때 시작되지 않는지에 따라 고칠 곳이 다릅니다. 서버라면 인스턴스를 늘려 넘어갈 수 있지만, 임베디드에서는 정해진 하드웨어 안에서 답을 찾아야 합니다.

이 시리즈는 **짐작한 원인을 측정으로 확인하거나 버리는 방법**을 다룹니다. 본문은 6개 Part 56편입니다. 이 소개 글에서는 증상에 맞는 글을 고르고, 짐작이 빗나간 사례로 왜 재야 하는지 확인합니다.

## 짐작과 측정이 달랐던 여섯 번

시리즈를 쓰며 잰 결과 가운데, 흔한 짐작과 다르게 나온 것을 모았습니다. Mpps는 1초에 처리한 패킷, Mops/s는 1초에 끝낸 연산을 백만 개 단위로 센 값이라 클수록 빠릅니다. mutex는 한 번에 한 스레드만 들여보내는 잠금이고, reader-writer lock은 읽는 스레드끼리는 함께 들여보냅니다. atomic은 잠금 없이 변수 하나를 안전하게 고치는 연산입니다.

| 흔한 짐작 | 재 보니 | 글 |
|---|---|---|
| 스레드를 늘리면 빨라진다 | 가상 머신에서 일을 전부 잠금 안에 두자 스레드 8개가 1개보다 느렸습니다 | [잠금 경합](/blog/embedded/performance-engineering/part4-03-lock-contention) |
| mutex를 atomic으로 바꾸면 빨라진다 | M2 Pro에서 스레드 8개일 때, 패킷 하나에 약 6 ns가 들면 67.1 → 21.2 Mpps로 느려졌고, 약 105 ns가 들면 4.95 → 13.4 Mpps로 빨라졌습니다. 105 ns에서도 스레드마다 나눈 카운터(71.1)에는 한참 못 미칩니다 | [사례: 잠금 경합](/blog/embedded/performance-engineering/part6-03-case-lock-contention) |
| 읽기만 한다면 reader-writer lock이 유리하다 | 가상 머신에서 짧게 읽자, 읽기 100%에서도 처리량이 mutex의 3분의 1 아래였습니다(스레드 4개, 9.70 대 34.50 Mops/s) | [Reader-Writer Lock](/blog/embedded/performance-engineering/part4-06-rw-lock) |
| 대역폭을 거의 안 쓰는 스레드는 옆 스레드의 영향을 안 받는다 | 다른 스레드 여섯이 `memcpy`를 돌리자 읽기 한 번이 121 ns에서 300~559 ns가 됐습니다 | [버스 경합](/blog/embedded/performance-engineering/part3-02-bus-contention) |
| 행렬 곱이 느린 것은 캐시 미스 때문이다 | 미스만 줄이자 가상 머신에서는 1,244 → 1,236 ms로 거의 그대로였고, Mac에서는 1.6배 빨라졌습니다. 앞 결과를 기다리는 덧셈까지 나누자 두 곳 모두 약 255 ms가 됐습니다. 병목은 둘이었습니다 | [사례: 행렬 곱](/blog/embedded/performance-engineering/part6-02-case-cache-thrashing) |
| 평균 지연 시간이 비슷하면 데드라인도 비슷하게 지킨다 | 평균은 32 µs와 38.5 µs였는데 데드라인을 넘긴 횟수는 두 배 가까이 차이 났습니다 | [사례: 인터럽트 지연](/blog/embedded/performance-engineering/part6-01-case-isr-latency) |

두 번째 줄을 보면 같은 M2 Pro인데도 macOS에서 바로 돌렸는지 Linux 가상 머신에서 돌렸는지에 따라, 같은 코드 변경이 반대 결과를 냈습니다. 그래서 이 시리즈의 수치를 자기 보드에 그대로 옮기면 안 됩니다. 옮길 수 있는 것은 **무엇을 고정하고 무엇 하나만 바꿔서 재는가**입니다.

위 값은 모두 Apple M2 Pro나 그 위의 arm64 Linux 가상 머신에서 잰 것입니다. 실행 조건과 반복 횟수는 연결한 글에 있습니다.

## 지금 겪는 문제에서 시작합니다

원인을 아직 모르면 [분석 방법론](/blog/embedded/performance-engineering/part1-01-methodology)과 [측정의 기본](/blog/embedded/performance-engineering/part1-03-measurement)부터 봅니다. 짐작 가는 곳이 있으면 아래에서 고릅니다. 마지막 칸은 그 짐작을 확인하거나 버리는 측정입니다.

| 증상 | 읽을 순서 | 짐작을 가르는 측정 |
|---|---|---|
| CPU 사용률이 100%입니다 | [perf 기초](/blog/embedded/performance-engineering/part5-01-perf-basics) → [Flamegraph](/blog/embedded/performance-engineering/part5-05-flamegraph) | 시간을 쓰는 함수가 한두 개로 모이는지 |
| CPU가 한가한데 느립니다 | [off-CPU 분석](/blog/embedded/performance-engineering/part5-05-flamegraph) → [사례: DMA](/blog/embedded/performance-engineering/part6-04-case-dma-tuning) | 기다리는 시간, 다음 전송이 미리 준비돼 있는지 |
| 스레드를 늘려도 빨라지지 않습니다 | [잠금 경합](/blog/embedded/performance-engineering/part4-03-lock-contention) → [False Sharing](/blog/embedded/performance-engineering/part4-02-false-sharing) | 변수 간격만 바꿨을 때 처리량이 달라지는지 |
| 데이터가 커지면 갑자기 느려집니다 | [캐시 미스](/blog/embedded/performance-engineering/part2-06-cache-miss) → [메모리 대역폭](/blog/embedded/performance-engineering/part2-08-memory-bandwidth) | 크기와 접근 간격을 따로 바꿨을 때의 변화 |
| 평소에는 괜찮은데 가끔 늦습니다 | [통계](/blog/embedded/performance-engineering/part1-04-statistics) → [실시간 성능](/blog/embedded/performance-engineering/part1-05-realtime) → [인터럽트 지연](/blog/embedded/performance-engineering/part3-05-interrupt-latency) → [사례](/blog/embedded/performance-engineering/part6-01-case-isr-latency) | 평균이 아니라 분포의 꼬리와, 그때 돈 인터럽트 |
| 인터럽트가 몰리면 본 작업이 멈춥니다 | [Interrupt Storm](/blog/embedded/performance-engineering/part3-06-interrupt-storm) | 인터럽트 처리에 쓰는 CPU 비율 |
| 버스나 DMA가 의심됩니다 | [버스 구조](/blog/embedded/performance-engineering/part3-01-bus-architecture) → [버스 경합](/blog/embedded/performance-engineering/part3-02-bus-contention) → [DMA와 CPU 복사](/blog/embedded/performance-engineering/part3-04-dma-vs-cpu) | 다른 버스 사용자를 켜고 껐을 때 읽기 한 번의 시간 |
| 처음에는 빠르다가 느려집니다 | [온도와 성능](/blog/embedded/performance-engineering/part3-10-thermal) | 시간에 따른 클록과 온도 |
| 운영체제가 없어 perf를 못 씁니다 | [Bare-metal 프로파일링](/blog/embedded/performance-engineering/part5-07-baremetal-profiling) | GPIO 파형이나 코어 안의 cycle 카운터 |

## 서버용 성능 책과 다른 점

Brendan Gregg의 [*Systems Performance*](https://www.brendangregg.com/systems-performance-2nd-edition-book.html) 2판(Addison-Wesley, 2020)은 이 분야의 표준 같은 책입니다. 다만 부제가 *Enterprise and the Cloud*이고, 목차도 서버 자원과 Linux 도구(13~15장 perf·Ftrace·BPF)를 중심으로 나뉩니다. 임베디드에서는 세 가지가 달라집니다.

- **도구가 없을 수 있습니다.** bare-metal이나 RTOS에서는 perf를 쓸 수 없습니다. Cortex-M에는 디버그 블록 DWT(Data Watchpoint and Trace)에 cycle 카운터가 들어 있기도 하지만, 없는 칩도 있어서 있는지부터 확인합니다([1-03](/blog/embedded/performance-engineering/part1-03-measurement)).
- **평균이 답이 아닐 수 있습니다.** 데드라인이 있는 일은 평균 처리량보다 가장 늦은 한 번이 중요합니다([1-05](/blog/embedded/performance-engineering/part1-05-realtime)).
- **빠른 것이 전력도 아낀다고 단정할 수 없습니다.** 일을 빨리 끝내고 쉬는 쪽과 낮은 클록으로 천천히 하는 쪽 가운데 무엇이 적게 쓰는지는 계산해 봐야 합니다([3-09](/blog/embedded/performance-engineering/part3-09-power-vs-performance)).

## 읽기 전에 알아 둘 것

C를 읽을 수 있고 CPU·메모리·캐시가 무엇인지 들어 본 정도면 시작할 수 있습니다. Part 5의 perf·ftrace·eBPF 글은 Linux 명령에 익숙해야 하고, Part 2에는 짧은 어셈블리가 나오지만 읽는 법을 함께 설명합니다. 레지스터와 빌드 과정이 낯설다면 [Modern Embedded Recipes](/blog/embedded/modern-recipes/00-preface)의 Part 2·3을 먼저 봅니다.

글에 반복해서 나오는 말 네 개만 먼저 정리합니다.

| 말 | 뜻 | 재는 방법 |
|---|---|---|
| 지연 시간(latency) | 일 하나가 시작해서 끝날 때까지의 시간 | 타이머, GPIO 파형 |
| 처리량(throughput) | 단위 시간에 끝낸 일의 수 | 끝낸 개수 ÷ 시간 |
| jitter | 같은 일의 지연 시간이 매번 달라지는 폭 | 여러 번 잰 값의 분포 |
| WCET(Worst-Case Execution Time) | 최악 실행 시간. 잰 값 중 최댓값과는 다릅니다 | 측정만으로는 증명할 수 없습니다([1-05](/blog/embedded/performance-engineering/part1-05-realtime)) |

CPU 안을 들여다볼 때는 PMU(Performance Monitoring Unit)를 씁니다. 캐시 미스, 분기 예측 실패, 실행한 명령 수를 세는 하드웨어 카운터입니다([2-10](/blog/embedded/performance-engineering/part2-10-pmu)).

## 어디서 잰 값인가

직접 돌린 결과는 대부분 아래 세 환경에서 얻었고, 환경마다 할 수 있는 말이 다릅니다. 다른 QEMU 보드나 캐시 시뮬레이터, 공개된 측정값을 쓴 글은 그 글에 환경과 출처를 적었습니다.

| 환경 | 할 수 있는 말 | 할 수 없는 말 |
|---|---|---|
| Mac (Apple M2 Pro) | 실제 하드웨어에서 걸린 시간과 두 방법의 차이 | 임베디드 보드에서 걸릴 시간 |
| Debian 13 arm64 가상 머신 (같은 Mac, QEMU HVF) | Linux 도구의 사용법과 출력, 소프트웨어 이벤트 | 하드웨어 카운터 값. 이 가상 머신의 `perf stat -e cycles`는 `<not supported>`를 돌려줍니다 |
| `arm-none-eabi-gcc`와 QEMU Cortex-M 보드 | 만들어진 명령과 코드 크기, 레지스터 동작 | 실행 시간. QEMU의 시간은 하드웨어 타이밍이 아닙니다 |

M2 Pro의 성능 코어는 L1 데이터 캐시 128 KB, 네 코어가 나눠 쓰는 L2 16 MB이고 캐시 라인이 128바이트입니다. 캐시 라인이 64바이트이고 L2가 1 MB 안팎인 보드에서는 같은 코드의 순위가 바뀔 수 있습니다. 돌리지 못한 내용은 글에서 그렇다고 밝히고 TRM(Technical Reference Manual)이나 논문의 위치를 적습니다.

보드에서 직접 잴 때는 결과와 함께 다음을 남겨 두면 나중에 비교할 수 있습니다. 칩과 클록, 컴파일러와 옵션, 입력 크기, 반복 횟수, 그리고 요약하기 전의 원래 값입니다.

## 본문 56편

| 목적 | 읽는 순서 |
|---|---|
| 성능 분석이 처음입니다 | Part 1 → [5-01](/blog/embedded/performance-engineering/part5-01-perf-basics) → [6-02](/blog/embedded/performance-engineering/part6-02-case-cache-thrashing) → Part 2 |
| 코드 한 덩어리를 빠르게 만들어야 합니다 | Part 2 → [6-02](/blog/embedded/performance-engineering/part6-02-case-cache-thrashing) |
| 멀티코어에서 확장이 안 됩니다 | [4-01](/blog/embedded/performance-engineering/part4-01-concurrency-basics)~[4-03](/blog/embedded/performance-engineering/part4-03-lock-contention) → [4-09](/blog/embedded/performance-engineering/part4-09-cache-coherency) → [6-03](/blog/embedded/performance-engineering/part6-03-case-lock-contention) |
| MCU에서 데드라인을 지켜야 합니다 | [1-05](/blog/embedded/performance-engineering/part1-05-realtime) → [5-07](/blog/embedded/performance-engineering/part5-07-baremetal-profiling) → [3-05](/blog/embedded/performance-engineering/part3-05-interrupt-latency) → [3-02](/blog/embedded/performance-engineering/part3-02-bus-contention) |

### Part 1: Performance Analysis Fundamentals (8편)

무엇을 재고 어떻게 요약할지 정합니다. 뒤 Part의 측정값을 읽을 때 필요한 기준입니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 1-01 | [성능 분석 방법론](/blog/embedded/performance-engineering/part1-01-methodology) | 측정 → 분석 → 최적화 사이클 |
| 1-02 | [성능 지표 정의](/blog/embedded/performance-engineering/part1-02-metrics) | Latency, throughput, utilization |
| 1-03 | [측정의 기본](/blog/embedded/performance-engineering/part1-03-measurement) | wall-clock, CPU cycle, instruction |
| 1-04 | [통계적 분석](/blog/embedded/performance-engineering/part1-04-statistics) | 평균, 분산, 백분위수, 히스토그램 |
| 1-05 | [실시간 성능 분석](/blog/embedded/performance-engineering/part1-05-realtime) | 데드라인을 가끔 놓칠 때 기록할 것, 최악을 만들어 재고 계산과 맞추기 |
| 1-06 | [벤치마킹 기초](/blog/embedded/performance-engineering/part1-06-benchmark) | 재현성·warmup·노이즈 제거 |
| 1-07 | [성능 모델링](/blog/embedded/performance-engineering/part1-07-modeling) | SIMD와 코어를 늘리기 전에 상한 계산(Amdahl의 법칙, Roofline) |
| 1-08 | [프로파일링 개요](/blog/embedded/performance-engineering/part1-08-profiling-overview) | Sampling vs instrumentation |

### Part 2: CPU & Microarchitecture (10편)

명령 수가 같은데 시간이 다른 이유를 CPU 안에서 찾습니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 2-01 | [CPU 파이프라인 기초](/blog/embedded/performance-engineering/part2-01-pipeline) | Fetch, decode, execute, writeback |
| 2-02 | [Pipeline Stall 분석](/blog/embedded/performance-engineering/part2-02-pipeline-stall) | data·structural·control hazard |
| 2-03 | [Branch Prediction](/blog/embedded/performance-engineering/part2-03-branch-prediction) | 예측기 구조, misprediction 비용 |
| 2-04 | [Speculative Execution](/blog/embedded/performance-engineering/part2-04-speculative-execution) | miss를 겹쳐 기다리는 조건, 분기와 barrier가 겹치기에 주는 영향 |
| 2-05 | [Cache 기초](/blog/embedded/performance-engineering/part2-05-cache-basics) | 캐시를 조금 넘칠 때의 miss, set·way·교체 정책 |
| 2-06 | [Cache Miss 분석](/blog/embedded/performance-engineering/part2-06-cache-miss) | Compulsory, capacity, conflict |
| 2-07 | [Cache Line 최적화](/blog/embedded/performance-engineering/part2-07-cache-line) | line 수로 정하는 배치와 prefetch |
| 2-08 | [Memory Bandwidth](/blog/embedded/performance-engineering/part2-08-memory-bandwidth) | 대역폭 측정, 병목 진단 |
| 2-09 | [SIMD/NEON 최적화](/blog/embedded/performance-engineering/part2-09-simd-neon) | 벡터화, intrinsics |
| 2-10 | [PMU와 하드웨어 카운터](/blog/embedded/performance-engineering/part2-10-pmu) | ARM PMU, RISC-V HPM |

### Part 3: System Level Performance (12편)

CPU 바깥의 병목인 버스, DMA, 인터럽트, 클록, 온도를 봅니다. 마지막 두 편은 메모리를 확장하는 CXL(Compute Express Link)입니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 3-01 | [Bus Architecture](/blog/embedded/performance-engineering/part3-01-bus-architecture) | AHB, AXI, 버스 대역폭 |
| 3-02 | [Bus Contention](/blog/embedded/performance-engineering/part3-02-bus-contention) | 버스트 길이·전송 간격·우선순위로 CPU 대기 줄이기 |
| 3-03 | [DMA 전송 설계](/blog/embedded/performance-engineering/part3-03-dma-performance) | 버스트·연결 목록·버퍼 재사용 |
| 3-04 | [DMA vs CPU Copy](/blog/embedded/performance-engineering/part3-04-dma-vs-cpu) | 몇 바이트부터 DMA가 이득인지 계산하고 재기 |
| 3-05 | [Interrupt Latency](/blog/embedded/performance-engineering/part3-05-interrupt-latency) | 최악 지연 계산, 가장 긴 마스킹 구간 재기, tail-chaining |
| 3-06 | [Interrupt Storm](/blog/embedded/performance-engineering/part3-06-interrupt-storm) | 처리량이 0이 되는 이유, 세 가지 대책, 한계 빈도 계산 |
| 3-07 | [Memory-Mapped I/O](/blog/embedded/performance-engineering/part3-07-mmio) | 읽기 부작용·W1C·순서와 완료 |
| 3-08 | [Peripheral Clock](/blog/embedded/performance-engineering/part3-08-peripheral-clock) | 클록 소스·통신 속도·전류 |
| 3-09 | [전력과 성능 선택](/blog/embedded/performance-engineering/part3-09-power-vs-performance) | 같은 작업의 완료 기한·총 에너지·전환 비용 |
| 3-10 | [Thermal Throttling](/blog/embedded/performance-engineering/part3-10-thermal) | 느려진 까닭이 열인지 확인하기 |
| 3-11 | [CXL·Interconnect](/blog/embedded/performance-engineering/part3-11-cxl-interconnect) | 복사와 CXL.cache 비교, 장치 Type 고르기 |
| 3-12 | [CXL 메모리 지연](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency) | 기다리는 시간의 비율로 감속 계산 |

### Part 4: Concurrency & Synchronization (10편)

코어를 늘려도 빨라지지 않는 이유를 잠금과 캐시 라인에서 찾습니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 4-01 | [Concurrency 기초](/blog/embedded/performance-engineering/part4-01-concurrency-basics) | 병렬성 vs 동시성 |
| 4-02 | [False Sharing](/blog/embedded/performance-engineering/part4-02-false-sharing) | 캐시라인 충돌, 패딩 해결 |
| 4-03 | [Lock Contention 측정](/blog/embedded/performance-engineering/part4-03-lock-contention) | 대기 시간·보유 시간·handoff |
| 4-04 | [Spinlock 성능](/blog/embedded/performance-engineering/part4-04-spinlock) | 언제 spinlock이 유리한가 |
| 4-05 | [Mutex 성능](/blog/embedded/performance-engineering/part4-05-mutex) | 컨텍스트 스위치 비용 |
| 4-06 | [Reader-Writer Lock](/blog/embedded/performance-engineering/part4-06-rw-lock) | 읽기 우선, 쓰기 우선 |
| 4-07 | [Lock-free 기초](/blog/embedded/performance-engineering/part4-07-lock-free) | 멈춘 스레드, 메모리 회수, 바꿀지 정하기 |
| 4-08 | [Memory Ordering](/blog/embedded/performance-engineering/part4-08-memory-ordering) | Acquire-release, barrier |
| 4-09 | [Cache Coherency](/blog/embedded/performance-engineering/part4-09-cache-coherency) | MESI, 멀티코어 동기화 |
| 4-10 | [SMP 성능 분석](/blog/embedded/performance-engineering/part4-10-smp-analysis) | 코어별 부하, affinity |

### Part 5: Profiling Tools (11편)

도구마다 답할 수 있는 질문과 답하지 못하는 질문을 나눕니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 5-01 | [perf 기초](/blog/embedded/performance-engineering/part5-01-perf-basics) | stat, record, report |
| 5-02 | [perf 고급](/blog/embedded/performance-engineering/part5-02-perf-advanced) | 이벤트, 필터, 스크립트 |
| 5-03 | [ftrace 활용](/blog/embedded/performance-engineering/part5-03-ftrace) | function tracer, latency tracer |
| 5-04 | [eBPF/bpftrace](/blog/embedded/performance-engineering/part5-04-ebpf) | 커널 안에서 집계·동적 추적 |
| 5-05 | [Flamegraph 분석](/blog/embedded/performance-engineering/part5-05-flamegraph) | CPU flamegraph, off-cpu |
| 5-06 | [ARM DS / Lauterbach](/blog/embedded/performance-engineering/part5-06-arm-ds-lauterbach) | ETM·PTM 하드웨어 trace |
| 5-07 | [Bare-metal 프로파일링](/blog/embedded/performance-engineering/part5-07-baremetal-profiling) | GPIO, DWT, cycle counter |
| 5-08 | [Nsight Systems](/blog/embedded/performance-engineering/part5-08-nsight) | CUDA 호출·GPU kernel·NVTX timeline |
| 5-09 | [Tracy·Hotspot·uftrace](/blog/embedded/performance-engineering/part5-09-tracy-hotspot) | zone 측정·함수 trace·Coz |
| 5-10 | [Parca·Pixie·Pyroscope](/blog/embedded/performance-engineering/part5-10-ebpf-continuous) | 낮은 주기의 연속 프로파일링 |
| 5-11 | [CXL 프로파일링 도구](/blog/embedded/performance-engineering/part5-11-cxl-profiling-tools) | cxl-cli·DAMON·perf-mem·numastat |

### Part 6: Real-World Case Studies (5편)

증상에서 시작해 가설을 하나씩 확인하거나 버립니다. 6-01~6-03은 증상을 직접 만들어 잰 기록이고, 6-04는 계산과 시뮬레이션을, 6-05는 공개 자료의 숫자로 한 계산을 씁니다. 제품 보드에서 모은 보고서는 아닙니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 6-01 | [사례: ISR Latency 문제](/blog/embedded/performance-engineering/part6-01-case-isr-latency) | 꼬리 분포·IRQ가 도는 CPU |
| 6-02 | [사례: 행렬 곱의 메모리 접근](/blog/embedded/performance-engineering/part6-02-case-cache-thrashing) | 가설마다 하나만 바꾼 변형 |
| 6-03 | [사례: Lock Contention](/blog/embedded/performance-engineering/part6-03-case-lock-contention) | 공유 쓰기 찾기·스레드별 합산 |
| 6-04 | [사례: DMA 성능 튜닝](/blog/embedded/performance-engineering/part6-04-case-dma-tuning) | 전송 크기·다음 descriptor 준비 |
| 6-05 | [사례: CXL LLM KV cache](/blog/embedded/performance-engineering/part6-05-case-cxl-llm-kv-cache) | 용량·전송 시간 계산(설계 시나리오) |

## 레퍼런스

- Brendan Gregg, *Systems Performance: Enterprise and the Cloud*, 2nd ed., Addison-Wesley, 2020 ([목차](https://www.brendangregg.com/systems-performance-2nd-edition-book.html)). 저자 사이트의 [perf](https://www.brendangregg.com/perf.html)·[eBPF](https://www.brendangregg.com/ebpf.html)·[Flame Graphs](https://www.brendangregg.com/flamegraphs.html) 페이지는 Part 5와 함께 봅니다
- Denis Bakhvalov 외, [*Performance Analysis and Tuning on Modern CPUs*](https://github.com/dendibakh/perf-book) — Part 2. 저자 블로그는 [easyperf.net](https://easyperf.net/)입니다
- John L. Hennessy, David A. Patterson, *Computer Architecture: A Quantitative Approach*, 6th ed., Morgan Kaufmann, 2017 — Part 2, 4
- Ulrich Drepper, [*What Every Programmer Should Know About Memory*](https://www.akkadia.org/drepper/cpumemory.pdf), 2007 — 캐시와 메모리(Part 2)
- [perf Wiki](https://perfwiki.github.io/), [Daniel Lemire의 블로그](https://lemire.me/blog/) — 도구 사용법과 작은 벤치마크 사례

---

다음 글: [Part 1-01: 성능 분석 방법론](/blog/embedded/performance-engineering/part1-01-methodology)
