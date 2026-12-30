---
title: "Apache NuttX 분석 — POSIX·PX4·빌드 모드"
slug: "embedded/rtos/practical-internals/part5-06-nuttx"
date: 2026-05-08T09:51:00
description: "Linux에서 돌던 센서 수집 프로그램을 소스 그대로 NuttX 13.1.0에 옮겨 봅니다. 같은 C 파일을 Linux와 Flat·Protected·Kernel 빌드에서 돌려 전역 변수, heap, 시그널, 잘못된 포인터에서 결과가 갈리는 곳을 찾고, 옮기기 전에 확인할 목록으로 정리합니다."
series: "Practical RTOS Internals"
seriesOrder: 51
tags: [nuttx, posix, px4, ingenuity, microkernel]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **NuttX에서 POSIX 함수는 소스 그대로 돌지만, "프로그램이 끝나면 운영체제가 치워 준다"는 가정은 빌드 모드에 따라 깨집니다.** Flat과 Protected 빌드에서는 전역 변수와 heap이 다음 실행까지 남고, Linux의 프로세스에 가까운 격리는 MMU를 쓰는 Kernel 빌드에만 있습니다.

## 어떤 문제를 푸는가

Linux 보드에서 잘 돌던 센서 수집 프로그램이 있습니다. `pthread` 스레드가 센서 파일을 읽어 `mqueue`에 넣으면, `main()`이 꺼내서 CSV 파일에 씁니다. 이 프로그램을 MCU로 옮기려고 합니다. FreeRTOS로 가면 `xTaskCreate()`와 `xQueueSend()`로 다시 써야 하고, 파일 시스템도 따로 붙여야 합니다. NuttX는 POSIX(Portable Operating System Interface)를 기본 API로 삼으므로 `open()`, `pthread_create()`, `mq_send()`가 처음부터 있습니다.

그래서 소스를 그대로 넣으면 컴파일이 되고, 첫 실행 결과도 Linux와 같습니다. 문제는 그다음입니다. 같은 프로그램을 한 번 더 실행하면 결과가 달라집니다. 콘센트 모양이 같아 플러그는 꽂히지만 전압까지 같은지는 따로 봐야 하는 것과 비슷합니다.

이 글은 질문 하나를 따라갑니다. **소스를 그대로 두어도 되는 곳은 어디이고, 컴파일은 되는데 다르게 동작하는 곳은 어디인가.** 같은 C 파일을 Linux와 NuttX 13.1.0에서 돌려 비교한 답을 먼저 적으면 다음과 같습니다.

| 코드가 기대는 것 | Linux와 비교 |
| --- | --- |
| `open()`·`read()`·`errno`, `pthread`, `mqueue`, fd(file descriptor) 공유 규칙 | 같습니다 |
| 실행할 때마다 0에서 시작하는 전역 변수 | Flat·Protected에서 다릅니다 |
| 종료하면 회수되는 `malloc()` 메모리 | Flat·Protected에서 다릅니다 |
| 다른 프로그램을 건드리지 못하는 포인터 | Flat·Protected에서 다릅니다 |
| `kill`로 끝나는 프로그램, 8 MB 스레드 스택 | 세 빌드 모두 기본 설정에서 다릅니다 |
| `fork()` | 컴파일이 멈춥니다 |

## 실험 구성

NuttX와 nuttx-apps의 `nuttx-13.1.0` 태그를 씁니다. 보드는 QEMU의 32비트 RISC-V 가상 보드 `rv-virt`입니다. 보드 하나로 세 빌드 모드를 모두 만들 수 있습니다. Linux 쪽은 Debian 13 arm64(커널 6.12, gcc 14.2.0)입니다.

NuttX는 같은 소스를 세 가지 방식으로 빌드합니다.

- **Flat**: 앱과 커널을 image 하나로 묶습니다.
- **Protected**: 앱 전체와 커널을 image 둘로 나눕니다.
- **Kernel**: Linux처럼 앱마다 주소 공간을 따로 줍니다.

세 빌드는 NuttX가 모드마다 제공하는 보드 구성에서 출발하므로 스택 크기, 진단 옵션, 파일 시스템 같은 설정은 조금씩 다릅니다. 이 글의 비교에 영향을 주는 시간 분할, 시그널, 우선순위 상속 설정은 세 구성이 같습니다. 가상 보드이므로 비교하는 것은 동작이 갈리는지까지이고, 실행 시간은 제품 보드에서 따로 잽니다.

프로그램은 두 개입니다.

- `logger <센서> <CSV> <횟수>`: 옮기려는 센서 수집 프로그램입니다. 횟수가 0이면 `kill`할 때까지 돕니다.
- `probe <명령>`: 가정을 하나씩 확인하는 시험 프로그램입니다.

센서는 숫자 하나가 든 파일 `/tmp/adc0`로 대신합니다. 전체 소스와 빌드 방법은 [끝의 재현 절](#전체-코드로-재현하기)에 있습니다.

## 그대로 두어도 되는 곳

센서를 읽는 함수부터 봅니다. Linux에서 쓰던 코드에 NuttX용 `#ifdef`를 하나도 넣지 않았습니다.

```c title="read-file-prefix.c"
#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <unistd.h>

/* Reads at most capacity bytes. Returns 0, or a negative errno. */
int read_file_prefix(const char *path, unsigned char *out,
                     size_t capacity, size_t *used)
{
    if (path == NULL || out == NULL || used == NULL || capacity == 0)
        return -EINVAL;
    *used = 0;
    int fd = open(path, O_RDONLY);
    if (fd < 0) return -errno;
    int result = 0;
    while (*used < capacity) {
        ssize_t n = read(fd, out + *used, capacity - *used);
        if (n < 0) {
            if (errno == EINTR) continue;
            result = -errno;
            break;
        }
        if (n == 0) break;
        *used += (size_t)n;
    }
    if (close(fd) < 0 && result == 0) result = -errno;
    return result;
}
```

성공하면 0, 실패하면 음수 `errno`를 돌려줍니다. 읽은 길이는 `used`에 들어가며, 끝에 `\0`을 붙이지 않으므로 문자열로 쓰려면 호출하는 쪽이 붙입니다. `logger`의 스레드가 10 ms마다 이 함수를 부르고, 순번을 붙여 큐에 넣습니다.

NuttX의 shell인 NSH(NuttShell)에서 실행합니다. 사용법은 Linux shell과 거의 같습니다.

```text
nsh> echo 512 > /tmp/adc0
nsh> logger /tmp/adc0 /tmp/log.csv 3
nsh> cat /tmp/log.csv
1,512
2,512
3,512
```

첫 실행은 Linux와 똑같습니다. 스레드끼리 fd를 공유하는 규칙도 같습니다. `probe thread`는 스레드 하나를 만들어 전역 변수 `limit`을 바꾸고 fd 3을 닫습니다.

```text
before       limit=10 fd 3 open
after thread limit=20 fd 3 closed
```

이 출력은 Linux와 세 빌드 모드에서 모두 같습니다. 프로그램 하나의 안쪽만 보면 옮긴 티가 나지 않습니다.

다만 경로가 같다고 그 아래 저장 장치까지 같지는 않습니다. 이 보드에서 `mount`를 치면 `/tmp`는 RAM에 두는 `tmpfs`라서 재부팅하면 CSV가 사라집니다. SD 카드에 남기려면 `/dev/mmcsd0` 같은 블록 장치를 파일 시스템으로 mount하고 그 아래 경로를 넘깁니다. 블록 장치 이름에 CSV를 바로 쓰지 않습니다.

## 두 번째 실행에서 번호가 이어집니다

같은 명령을 한 번 더 실행하고 CSV를 봅니다.

| | Linux | NuttX Flat | NuttX Protected | NuttX Kernel |
| --- | --- | --- | --- | --- |
| CSV의 순번 | 1, 2, 3, 1, 2, 3 | 1, 2, 3, 4, 5, 6 | 1, 2, 3, 4, 5, 6 | 1, 2, 3, 1, 2, 3 |

순번은 `static unsigned seq;`에서 나옵니다. Linux는 프로그램을 실행할 때마다 새 주소 공간을 만들고 `.bss`를 0으로 채웁니다. Flat 빌드에는 그 단계가 없습니다. `logger`는 커널과 함께 링크된 함수이고, NSH는 그 함수를 새 태스크로 띄울 뿐입니다. `.bss`는 부팅할 때 한 번만 0이 되므로 `seq`에는 지난 실행의 3이 남아 있습니다. 앱을 커널 image에 함께 링크했을 때의 이야기입니다. Flat에서도 앱을 ELF 파일로 두고 실행할 때 적재하면 [전역 변수의 자리를 매번 새로 잡습니다](https://github.com/apache/nuttx/blob/nuttx-13.1.0/libs/libc/elf/elf_load.c#L482).

Flat과 Protected에서 NuttX의 **태스크**는 이렇게 프로세스처럼 보이지만 자기 주소 공간은 없는 실행 단위입니다. Kernel 빌드에서는 태스크마다 주소 공간이 붙습니다. 그럼 태스크마다 따로 갖는 것은 무엇일까요. TCB(Task Control Block)인 [`struct tcb_s`](https://github.com/apache/nuttx/blob/nuttx-13.1.0/include/nuttx/sched.h#L577)에는 우선순위와 스택처럼 스레드마다 다른 것이 있고, `group` 포인터가 [`struct task_group_s`](https://github.com/apache/nuttx/blob/nuttx-13.1.0/include/nuttx/sched.h#L454)를 가리킵니다. fd 목록 `tg_fdlist`와 환경 변수 `tg_envp`가 여기에 있습니다. 태스크를 만들면 group이 새로 생기고, `pthread_create()`로 만든 스레드는 부모의 group에 들어갑니다.

![Flat 빌드에서 logger의 두 스레드 TCB가 task group 하나를 함께 가리키고 probe는 자기 group을 갖는다. fd 목록과 환경 변수는 group마다 있고, 전역 변수와 heap은 image 전체에 하나뿐이다.](/images/blog/rtos/diagrams/part5-06-task-group.svg)

위 그림은 Flat 빌드입니다. 그림대로라면 두 태스크 사이에서 fd는 나뉘고 전역 변수는 섞여야 합니다. `probe hold`를 백그라운드로 띄워 두고 `probe change`로 `limit`과 fd 3을 건드려 봅니다.

```text
nsh> probe hold &
hold: &limit = 0x80024e90
hold         limit=10 fd 3 open
nsh> probe change
change       limit=10 fd 3 closed
hold         limit=20 fd 3 open
```

`change`에게 fd 3은 처음부터 닫혀 있습니다. fd 목록이 다르기 때문입니다. 그런데 `hold`의 `limit`은 20으로 바뀌었습니다. Linux와 Kernel 빌드에서는 마지막 줄도 10입니다.

같은 프로그램을 두 개 동시에 띄울 때 특히 위험합니다. Flat과 Protected에서는 `logger` 두 개가 `seq`와 센서 경로, 큐 디스크립터를 서로 덮어씁니다. 게다가 큐 이름 `/samples`는 시스템 전체에서 하나입니다. 그래서 전역 변수가 나뉘는 Linux와 Kernel에서도 두 센서의 값이 한 CSV에 섞입니다.

### 끝나도 돌아오지 않는 heap

`logger`는 줄 버퍼로 `malloc(4096)`을 하고 `free()`를 하지 않습니다. Linux에서는 종료할 때 메모리가 통째로 회수되니 문제가 드러나지 않습니다. NSH의 `free`로 두 번 실행한 앞뒤를 비교합니다.

| | 실행 전 사용량 | 두 번 실행한 뒤 |
| --- | --- | --- |
| Flat, `Umem` | 7,016 byte | 15,920 byte |
| Protected, `Umem` | 5,312 byte | 13,520 byte |
| Kernel, `Page` | 606,208 byte | 606,208 byte |

Flat과 Protected에서는 실행할 때마다 4 KB 넘게 사라집니다. 태스크가 끝나면 NuttX는 [group에 달린 fd와 환경 변수를 정리](https://github.com/apache/nuttx/blob/nuttx-13.1.0/sched/group/group_leave.c#L99-L109)하지만, 이 설정의 heap 블록에는 주인 표시가 없어 누구 것인지 알 수 없습니다. `CONFIG_MM_BACKTRACE`로 PID를 기록하게 해도 진단용일 뿐, 태스크가 끝날 때 회수하지는 않습니다. RAM이 64 KB인 MCU라면 열 몇 번 만에 바닥납니다. Kernel 빌드는 주소 공간에 붙인 page를 통째로 돌려받으므로 새지 않습니다.

## 잘못된 포인터는 어디까지 망가뜨리는가

세 빌드 모드의 차이는 메모리 경계를 어디에 긋느냐입니다.

![세 빌드 모드의 메모리 경계. Flat은 앱과 커널 사이에 경계가 없고, Protected는 앱 전체와 커널 사이에만 있으며, Kernel은 커널과의 경계에 더해 logger와 probe 사이에도 있다.](/images/blog/rtos/diagrams/part5-06-build-modes.svg)

Flat은 앱과 커널을 image 하나로 링크합니다. Protected는 image를 커널용과 앱 전체용 둘로 나누고, PMP(Physical Memory Protection, RISC-V)나 MPU(Memory Protection Unit, Cortex-M)로 커널 쪽을 막습니다. Kernel은 앱마다 ELF 파일을 따로 만들고 MMU(Memory Management Unit)로 주소 공간을 나눕니다.

`probe poke <주소>`는 그 주소에 999를 씁니다. 두 주소에 써 봅니다. 하나는 `hold`가 출력한 `limit`의 주소이고, 다른 하나는 커널의 ready list `g_readytorun`입니다. ready list는 실행할 수 있는 스레드의 TCB를 우선순위 순서로 이은 목록이라, 여기가 깨지면 스케줄러가 멈춥니다.

| 쓴 곳 | Flat | Protected | Kernel |
| --- | --- | --- | --- |
| 다른 앱의 `limit` 주소 | `hold`가 999를 봅니다 | `hold`가 999를 봅니다 | `hold`는 10 그대로입니다 |
| 커널의 `g_readytorun` | 써진 뒤 커널이 죽습니다 | 쓰는 순간 막고 PANIC | `probe`만 죽습니다 |

첫 줄의 Protected가 자주 놓치는 부분입니다. 앱끼리는 여전히 한 image 안에 있어 서로를 지켜 주지 않습니다. Kernel에서는 `limit`의 주소가 두 앱에서 똑같이 `0xc0101000`이지만 각자의 page로 이어지므로, `probe`는 자기 변수를 바꿀 뿐입니다.

둘째 줄은 세 모드가 모두 다릅니다. Flat의 출력부터 봅니다.

```text
poke: write 999 to 0x80027068
riscv_exception: EXCEPTION: Load access fault. MCAUSE: 00000005, EPC: 80017550, MTVAL: 0000044f
riscv_fault_handler: PANIC!!! Exception = 00000005
```

쓰기 자체는 성공했습니다. fault가 난 곳은 `probe`의 코드가 아니라, 나중에 999를 포인터로 알고 따라간 커널 코드(`EPC: 80017550`)입니다. 여기서는 `probe`가 아직 실행 중이라 이어지는 덤프에 이름이 남지만, 다른 태스크가 먼저 그 값을 읽었다면 엉뚱한 태스크가 범인으로 보입니다. Protected는 쓰는 순간에 잡습니다.

```text
poke: write 999 to 0x80101ed4
riscv_exception: EXCEPTION: Store/AMO access fault. MCAUSE: 00000007, EPC: 8004ae62, MTVAL: 80101ed4
riscv_fault_handler: PANIC!!! Exception = 00000007
```

`EPC`가 앱의 명령을, `MTVAL`이 쓰려던 주소를 가리킵니다. 범인은 바로 찾지만 시스템은 그래도 멈춥니다. 이 보드의 Kernel 빌드는 그 앱만 끝냅니다. 줄 앞에 붙는 시각은 뺐습니다.

```text
poke: write 999 to 0x80607a34
riscv_exception: EXCEPTION: Store/AMO page fault. MCAUSE: 0000000f, EPC: c0000e60, MTVAL: 80607a34
riscv_fault_handler: Segmentation fault in probe (PID 5: probe)
nsh> echo alive
alive
```

Protected와 Kernel이 갈리는 곳은 [`riscv_fault_handler()`](https://github.com/apache/nuttx/blob/nuttx-13.1.0/arch/risc-v/src/common/riscv_exception.c#L103-L147)입니다. 앱만 끝내는 코드는 `CONFIG_ARCH_KERNEL_STACK`으로 감싸여 있고, 이 [옵션](https://github.com/apache/nuttx/blob/nuttx-13.1.0/arch/Kconfig#L999)은 주소 공간을 나눌 수 있는 칩에서만 나타납니다. `rv-virt`의 Protected 구성은 이를 쓰지 않습니다. Cortex-M의 MPU도 결과가 같습니다. QEMU의 Cortex-M7 보드 `mps2-an500`을 Protected로 빌드해 `g_readytorun`에 쓰면 [`arm_memfault.c`](https://github.com/apache/nuttx/blob/nuttx-13.1.0/arch/arm/src/armv7-m/arm_memfault.c#L138)에서 PANIC이 나고 시스템 전체가 멈춥니다.

즉 **Cortex-M과 이 RISC-V 구성에서 Protected는 앱을 살리는 장치가 아니라 커널이 조용히 망가지는 일을 막는 장치입니다.** fault를 낸 앱만 끝낼지는 빌드 모드와 함께 아키텍처의 fault 처리 코드가 정합니다. 소스를 보면 [64비트 Arm](https://github.com/apache/nuttx/blob/nuttx-13.1.0/arch/arm64/src/common/arm64_fatal.c#L640-L671)은 빌드 모드를 가리지 않고 user 태스크만 끝내고, [32비트 Cortex-A](https://github.com/apache/nuttx/blob/nuttx-13.1.0/arch/arm/src/armv7-a/arm_dataabort.c#L174)의 data abort는 Kernel에서도 처리하지 못하면 PANIC입니다. 앱 하나를 포기하고 계속 돌아야 한다면 쓰려는 칩의 이 코드를 먼저 확인합니다.

PANIC이 나면 시스템은 그 자리에 머뭅니다. PANIC 뒤에 재부팅할지 정하는 [`CONFIG_BOARD_RESET_ON_ASSERT`](https://github.com/apache/nuttx/blob/nuttx-13.1.0/boards/Kconfig#L5651-L5660)의 기본값이 0이기 때문입니다. 다시 살아나야 하는 제품이라면 `CONFIG_BOARDCTL_RESET`과 함께 이 값을 2로 켜거나 watchdog을 씁니다. 1이면 인터럽트와 커널 스레드에서 난 PANIC에만 재부팅합니다.

### Kernel 빌드도 막지 못하는 스택 넘침

Linux의 기본 스레드 스택은 8 MB이지만 이 NuttX 설정에서는 2,048 byte입니다. `probe stack`은 스레드 안에 8,192 byte 지역 배열을 두고 채웁니다. Linux에서는 아무 일도 없고, NuttX에서는 세 모드가 모두 PANIC으로 멈춥니다.

Kernel에서도 멈추는 이유는 스택 바닥에 있습니다. NuttX는 스레드의 관리 정보 `struct tls_info_s`를 스택 메모리의 낮은 쪽 끝에 둡니다. 배열이 그 위를 덮은 뒤 스레드가 끝나면, 커널이 [잠근 mutex 목록 `tl_mhead`를 따라가다가](https://github.com/apache/nuttx/blob/nuttx-13.1.0/libs/libc/pthread/pthread_mutex_inconsistent.c#L64-L80) 배열에 쓴 `0x5a5a5a5a`를 주소로 씁니다. 커널이 낸 fault이므로 앱만 끝낼 수 없습니다.

멈추지 않는 경우가 더 까다롭습니다. 배열에 `0x5a` 대신 0을 쓰면 `tl_mhead`가 빈 목록처럼 보입니다. 3,000 byte 배열로 이렇게 해 보니 Kernel 빌드에서는 스택이 넘쳤는데도 오류 없이 끝났습니다. PANIC이 없다고 스택이 충분한 것은 아닙니다.

그래서 옮길 때는 스레드마다 `pthread_attr_setstacksize()`로 크기를 정하고, NSH의 `ps`에서 `USED`와 `FILLED`를 봅니다. 두 열은 `CONFIG_STACK_COLORATION`이 켜져 있어야 나오며, 이 글의 Kernel 구성에서는 꺼져 있습니다. 크기를 재는 방법은 [4-06](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow)에서 다룹니다.

```text
  TID   PID  PPID PRI POLICY   TYPE    NPX STATE    EVENT     SIGMASK            STACK    USED FILLED COMMAND
   19    19     2 100 RR       Task      - Waiting  MQ empty  0000000000000000 0004000 0000988  24.7%  logger /tmp/adc0 /tmp/x.csv 0
   20    19     2 100 RR       pthread   - Waiting  Signal    0000000000000000 0002016 0000684  33.9%  logger 0x8001ca92 0
```

## 같은 open()이 커널까지 가는 길

경계가 생기면 앱은 커널 함수를 직접 부를 수 없습니다. 그런데도 `logger`의 소스는 세 모드에서 같습니다. 무엇이 바뀌는지 gdb로 `open("/tmp/adc0")`이 부르는 커널 함수 `inode_search()`에 멈춰 보면 드러납니다. Flat의 호출 스택은 앱에서 커널까지 한 줄로 이어집니다.

```text
#0  inode_search () at inode/fs_inodesearch.c:391
#1  inode_find () at inode/fs_inodefind.c:61
#2  file_vopen () at vfs/fs_open.c:105
#3  nx_vopen () at vfs/fs_open.c:317
#4  open () at vfs/fs_open.c:476
#5  in_thread () at probe.c:37
```

`open()`이 평범한 함수 호출입니다. Protected에서는 `#4`까지 같고 그 아래가 다릅니다.

```text
#4  open () at vfs/fs_open.c:476
#5  dispatch_syscall () at common/riscv_swint.c:126
#6  exception_common () at common/riscv_exception_common.S:196
```

앱 image에 들어간 `open()`은 이름만 같은 다른 함수입니다. 빌드할 때 [`syscall.csv`](https://github.com/apache/nuttx/blob/nuttx-13.1.0/syscall/syscall.csv#L112)의 한 줄에서 만들어지며, 하는 일은 번호를 레지스터에 넣고 `ecall`을 실행하는 것뿐입니다.

```text
li    a0,87      # number of open() in this build
mv    a1,t4      # path
mv    a2,t3      # flags
mv    a3,t1      # mode
ecall
```

`ecall`이 일으킨 예외를 받은 커널은 [`dispatch_syscall()`](https://github.com/apache/nuttx/blob/nuttx-13.1.0/arch/risc-v/src/common/riscv_swint.c#L83-L126)에서 번호로 표를 찾아 진짜 `open()`을 부릅니다. Cortex-M에서는 `SVC` 명령이 같은 일을 하고, 그 구조는 [4-10](/blog/embedded/rtos/practical-internals/part4-10-syscall)에서 다룹니다.

그 뒤로는 두 모드가 같은 코드를 지납니다. `open()`은 [지금 실행 중인 TCB의 group에서 fd 목록을 꺼내](https://github.com/apache/nuttx/blob/nuttx-13.1.0/fs/vfs/fs_open.c#L464-L476) 거기에 새 fd를 넣습니다. 앞에서 본 "fd는 태스크마다 나뉘고 스레드끼리는 공유"라는 결과가 이 한 줄에서 나옵니다.

모든 함수가 매번 커널로 들어가지는 않습니다. [`sem_wait()`](https://github.com/apache/nuttx/blob/nuttx-13.1.0/libs/libc/semaphore/sem_wait.c#L170-L201)는 우선순위 상속을 쓰지 않는 semaphore라면, count가 남아 있을 때 앱 쪽에서 원자적 연산으로 하나 줄이고 바로 돌아옵니다. 기다려야 할 때만 `nxsem_wait_slow()`로 `ecall`을 합니다. 그래서 Protected로 바꿀 때 느려지는 정도는 POSIX 함수를 몇 번 부르느냐보다 그중 몇 번이 커널까지 가느냐에 달려 있습니다.

## 컴파일은 되는데 다르게 동작하는 함수

지금까지는 메모리의 차이를 봤습니다. 이번에는 함수 하나하나의 동작을 비교합니다. 마지막 줄의 `fork()`만 컴파일에서 멈추고, 나머지는 돌려 봐야 차이가 드러납니다.

| 코드 | Linux | NuttX |
| --- | --- | --- |
| `kill <PID>`(SIGTERM) | 프로그램이 끝납니다 | 기본 설정에서는 무시합니다 |
| 우선순위가 같은 스레드를 busy-wait | CPU 하나에서 수 ms 뒤 진행 | 200 ms 뒤 진행. `CONFIG_RR_INTERVAL=0`이면 계속 멈춤 |
| `mmap(MAP_SHARED)`로 `tmpfs` 파일 쓰기 | 파일에 반영 | Flat은 반영, Protected는 PANIC, Kernel은 앱만 종료 |
| `PTHREAD_PRIO_INHERIT` | 성공 | `CONFIG_PRIORITY_INHERITANCE`가 꺼진 기본 설정에서 `ENOTSUP` |
| `posix_spawnp()` | 성공 | Flat·Kernel은 성공, Protected는 `ENOENT` |
| `/proc/<PID>/status` 파싱 | `VmRSS` 등이 있음 | 파일은 있지만 `VmRSS`가 없고 `Type`·`Group`·`State`·`Priority` 등이 있음 |
| `fork()` | 성공 | 컴파일 오류 |

`fork()`는 오히려 안전한 쪽입니다. 부모의 메모리를 같은 주소에 복제해야 하는데 13.1.0에는 [이를 구현한 아키텍처가 없고](https://github.com/apache/nuttx/blob/nuttx-13.1.0/arch/Kconfig#L496), 헤더가 [선언을 빼 두어](https://github.com/apache/nuttx/blob/nuttx-13.1.0/include/unistd.h#L350-L357) 컴파일에서 바로 드러납니다. `vfork()`는 RISC-V와 Arm 등에 [따로 있습니다](https://github.com/apache/nuttx/blob/nuttx-13.1.0/arch/Kconfig#L488). `fork()` 뒤에 `exec()`를 부르던 코드는 `CONFIG_LIBC_EXECFUNCS`를 켜고 `posix_spawnp()`로 바꿉니다. Protected에서는 커널이 앱 목록을 모르므로, 앱이 먼저 [`boardctl(BOARDIOC_BUILTINS)`](https://github.com/apache/nuttx/blob/nuttx-13.1.0/include/nuttx/lib/builtin.h#L70-L80)로 목록을 넘겨야 성공합니다.

나머지 가운데 세 가지를 자세히 봅니다. `logger`가 실제로 걸리는 것은 첫 번째이고, 뒤의 둘은 다른 Linux 프로그램을 옮길 때 만나는 문제입니다.

### kill을 보내도 끝나지 않습니다

`logger /tmp/adc0 /tmp/x.csv 0 &`로 띄우고 `kill -15`를 보내도 `ps`에 그대로 남습니다. NuttX에서는 [핸들러가 없는 시그널의 기본 동작이 무시](https://github.com/apache/nuttx/blob/nuttx-13.1.0/Documentation/reference/user/07_signals.rst?plain=1#L15-L20)이기 때문입니다. `CONFIG_SIG_DEFAULT`를 켜면 SIGTERM으로 태스크가 끝나지만, Flat과 Protected에서는 그렇게 끝난 태스크의 heap도 돌아오지 않습니다. SIGTERM을 직접 받아 정리하고 끝나는 편이 낫습니다.

### 기다리는 방법이 틀리면 멈춥니다

스레드를 만들고 `while (!flag)`로 기다리는 코드는 Linux에서 티가 나지 않습니다. NuttX의 스케줄러는 우선순위가 가장 높은 스레드를 돌리고, 같은 우선순위로 새로 만든 스레드는 앞 스레드가 양보할 때까지 줄을 섭니다. 이 보드 설정은 200 ms마다 차례를 바꾸는 `SCHED_RR`이라 `probe spin`이 200 ms 뒤에 풀렸습니다. 하지만 [`CONFIG_RR_INTERVAL`의 기본값은 0](https://github.com/apache/nuttx/blob/nuttx-13.1.0/sched/Kconfig#L618)이고, 0이면 `SCHED_FIFO`가 되어 차례가 바뀌지 않습니다. 그 설정으로 다시 빌드하니 `probe`가 정한 제한 시간 3초를 다 쓰고 포기했습니다. 저장소의 보드 구성은 대부분 200을 지정하므로, 설정을 직접 만들 때 갑자기 드러나기 쉽습니다. FreeRTOS에서와 같이 semaphore나 조건 변수로 기다려야 합니다.

`logger`는 큐에서 기다리므로 이 문제가 없습니다. mutex에 우선순위 상속이 필요하다면 `CONFIG_PRIORITY_INHERITANCE`를 켜고 `pthread_mutexattr_setprotocol()`의 반환값을 확인합니다. 상속이 왜 필요한지는 [3-04](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion)에서 다룹니다.

### mmap은 커널 메모리를 가리킵니다

`tmpfs`의 `mmap()`은 새 page를 붙이는 대신 [파일 데이터가 있는 커널 heap의 주소를 그대로](https://github.com/apache/nuttx/blob/nuttx-13.1.0/fs/tmpfs/fs_tmpfs.c#L1975-L2005) 돌려줍니다. Flat에서는 그 주소에 쓰면 파일이 바뀝니다. Protected와 Kernel에서는 `mmap()`이 성공한 뒤 첫 쓰기에서 fault가 납니다. 파일에 쓰는 일은 `write()`로 바꾸는 쪽이 세 모드에서 모두 안전합니다.

## logger를 고칩니다

지금까지 찾은 것 가운데 `logger`에 필요한 수정은 세 가지입니다.

1. 전역 변수를 구조체 하나로 묶어 `main()`의 지역 변수로 옮깁니다. 지난 실행의 값이 남지 않고, 두 개를 띄워도 서로 덮어쓰지 않습니다.
2. 오류로 끝날 때를 포함한 모든 종료 경로에서 버퍼와 큐를 정리합니다.
3. SIGTERM을 받아 끝냅니다.

큐는 시작할 때 `mq_unlink()`로 이름을 지우고 새로 만듭니다. 강제로 끝난 실행이 남긴 메시지를 읽지 않으려는 것입니다. 이름을 지워도 이미 큐를 연 `logger`는 그 큐를 계속 쓰므로, 먼저 띄운 `logger`와도 섞이지 않습니다.

SIGTERM에는 함정이 하나 있습니다. 핸들러가 `stop`만 1로 바꾸고 `mq_receive()`가 `EINTR`로 깨어나기를 기대하면, Linux에서는 끝나는데 NuttX에서는 `main()`이 큐에서 영원히 기다립니다. 프로세스에 보낸 시그널을 어느 스레드가 받을지 POSIX는 정하지 않습니다. Linux는 main 스레드가 받을 수 있으면 main을 먼저 고르고, NuttX는 [group에 맨 나중에 들어온 스레드](https://github.com/apache/nuttx/blob/nuttx-13.1.0/sched/group/group_join.c#L106)부터 살핍니다.

그래서 핸들러를 쓰지 않습니다. SIGTERM을 두 스레드에서 모두 막아 두고, 센서 스레드가 10 ms를 쉬는 자리에서 `sigtimedwait()`로 꺼냅니다. 받으면 순번 0을 큐에 넣어 `main()`에 끝을 알립니다. `CONFIG_SIG_DEFAULT`를 켜지 않아도 되고, 어느 스레드가 받느냐에도 기대지 않습니다.

```diff title="port.patch"
--- logger.c
+++ logger.c
@@ -1,2 +1,3 @@
 /* logger <sensor> <csv> <count>: count 0 means "until killed" */
+#include <errno.h>
 #include <fcntl.h>
@@ -4,2 +5,4 @@
 #include <pthread.h>
+#include <signal.h>
+#include <stdatomic.h>
 #include <stdio.h>
@@ -7,2 +10,3 @@
 #include <string.h>
+#include <time.h>
 #include <unistd.h>
@@ -13,6 +17,9 @@
 
-static unsigned seq;                    /* starts at 0 */
-static const char *sensor;
-static unsigned count;
-static mqd_t queue;
+struct job {                            /* one per run, on main()'s stack */
+    const char *sensor;
+    unsigned count, seq;
+    mqd_t queue;
+    atomic_int stop;
+    sigset_t term;
+};
 
@@ -22,6 +29,7 @@
     size_t used;
-    (void)arg;
-    for (unsigned i = 0; count == 0 || i < count; i++) {
+    struct job *j = arg;
+    const struct timespec period = { 0, 10000000 };
+    for (unsigned i = 0; !j->stop && (j->count == 0 || i < j->count); i++) {
         struct sample s = { 0, -1 };
-        if (read_file_prefix(sensor, text, sizeof text - 1, &used) == 0) {
+        if (read_file_prefix(j->sensor, text, sizeof text - 1, &used) == 0) {
             text[used] = '\0';
@@ -29,6 +37,8 @@
         }
-        s.seq = ++seq;
-        mq_send(queue, (char *)&s, sizeof s, 0);
-        usleep(10000);
+        s.seq = ++j->seq;
+        while (mq_send(j->queue, (char *)&s, sizeof s, 0) < 0 && errno == EINTR) {}
+        if (sigtimedwait(&j->term, NULL, &period) == SIGTERM) break;
     }
+    struct sample end = { 0, 0 };       /* seq 0 tells main to finish */
+    while (mq_send(j->queue, (char *)&end, sizeof end, 0) < 0 && errno == EINTR) {}
     return NULL;
@@ -40,23 +50,36 @@
     pthread_t thread;
+    int result = 1;
     if (argc != 4) return 2;
-    sensor = argv[1];
-    count = (unsigned)atoi(argv[3]);
+    struct job job = { .sensor = argv[1], .count = (unsigned)atoi(argv[3]) };
+    sigemptyset(&job.term);
+    sigaddset(&job.term, SIGTERM);      /* the sampler collects it */
+    pthread_sigmask(SIG_BLOCK, &job.term, NULL);
 
-    char *line = malloc(4096);          /* left for exit() to clean up */
+    char *line = malloc(4096);
     int csv = open(argv[2], O_WRONLY | O_CREAT | O_APPEND, 0644);
-    queue = mq_open("/samples", O_RDWR | O_CREAT, 0600, &attr);
-    if (line == NULL || csv < 0 || queue == (mqd_t)-1) {
+    mq_unlink("/samples");              /* a killed run may have left it */
+    job.queue = mq_open("/samples", O_RDWR | O_CREAT | O_EXCL, 0600, &attr);
+    if (line == NULL || csv < 0 || job.queue == (mqd_t)-1) {
         perror("logger");
-        return 1;
+        goto out;
     }
-    if (pthread_create(&thread, NULL, sampler, NULL) != 0) return 1;
-    for (unsigned i = 0; count == 0 || i < count; i++) {
+    if (pthread_create(&thread, NULL, sampler, &job) != 0) goto out;
+    result = 0;
+    for (;;) {
         struct sample s;
-        mq_receive(queue, (char *)&s, sizeof s, NULL);
+        if (mq_receive(job.queue, (char *)&s, sizeof s, NULL) < 0) {
+            if (errno == EINTR) continue;
+            result = job.stop = 1;
+            break;
+        }
+        if (s.seq == 0) break;
         int n = snprintf(line, 4096, "%u,%d\n", s.seq, s.value);
-        write(csv, line, (size_t)n);
+        if (write(csv, line, (size_t)n) != n) result = job.stop = 1;
     }
     pthread_join(thread, NULL);
-    mq_unlink("/samples");
-    return 0;
+out:
+    if (job.queue != (mqd_t)-1) { mq_close(job.queue); mq_unlink("/samples"); }
+    if (csv >= 0) close(csv);
+    free(line);
+    return result;
 }
```

NuttX용 `#ifdef`는 여전히 없습니다. 고친 `logger`는 Linux에서도 그대로 돌고, 네 환경의 결과가 같아집니다. CSV를 열 수 없는 경로를 주어도 heap이 늘지 않고, 두 개를 동시에 띄워도 값이 섞이지 않습니다.

| | Linux | Flat | Protected | Kernel |
| --- | --- | --- | --- | --- |
| 두 번 실행한 순번 | 1, 2, 3, 1, 2, 3 | 같음 | 같음 | 같음 |
| `kill` 뒤 | 종료 코드 0 | `ps`에서 사라짐 | `ps`에서 사라짐 | `ps`에서 사라짐 |
| 두 번 실행한 뒤 `Umem` 증가 | 해당 없음 | 696 byte | 0 byte | `Page` 0 byte |

Flat에 남은 696 byte는 앱이 놓친 메모리가 아닙니다. Flat은 커널과 앱이 heap 하나를 쓰므로 커널이 잡아 둔 메모리와 `tmpfs`의 CSV 내용도 `Umem`에 들어갑니다. heap이 나뉜 Protected에서는 앱 쪽 `Umem`이 그대로이고, 커널 쪽 `Kmem`이 704 byte 늘었습니다.

## 격리에 드는 flash와 RAM

경계를 강하게 그을수록 크기가 늘어납니다. 같은 앱 두 개를 넣은 image의 `size` 결과입니다.

| | Flat | Protected | Kernel |
| --- | --- | --- | --- |
| flash(`text`+`data`) | 147.6 KB | 178.6 KB(커널 114.4, 앱 64.2) | 512.6 KB(커널 113.6, 앱 파일 399) |
| RAM(`data`+`bss`) | 9.6 KB | 9.8 KB | 27.8 KB |
| NSH만 뜬 상태의 heap 사용량 | 6.9 KB | 8.7 KB(커널 3.5, 앱 5.2) | 커널 9.1 KB, page 592 KB |
| 필요한 하드웨어 | 없음 | PMP나 MPU | MMU |

Protected가 31 KB 더 큰 이유는 앱 image에 C 라이브러리가 한 벌 더 들어가고 system call 연결 코드가 붙기 때문입니다. Kernel의 커널 부분은 Protected의 커널과 크기가 비슷하고, 나머지가 앱 파일입니다. 여기에는 `logger`와 `probe` 말고도 NSH 두 벌(`init`, `sh`)과 `dd`가 있고 디버그 정보도 남아 있습니다. `logger`와 `probe`만 `strip`하면 약 50 KB입니다.

flash보다 큰 차이는 RAM입니다. Kernel은 앱마다 라이브러리를 따로 품고 실행할 때 page 단위로 RAM을 받아서, NSH만 떠 있어도 page를 592 KB 씁니다. RAM이 수백 KB인 MCU에는 맞지 않는 크기이고, MCU에는 대개 MMU도 없습니다. 그래서 Cortex-M에서 고를 수 있는 것은 사실상 Flat과 Protected입니다. 이 숫자는 `rv-virt`에서 모드끼리 비교하기 위한 값이고, 제품의 크기는 [5-05](/blog/embedded/rtos/practical-internals/part5-05-selection-guide)처럼 그 보드의 image로 잽니다.

## PX4는 이 차이를 어떻게 넘기는가

드론용 autopilot인 PX4는 같은 module을 비행 제어 보드의 NuttX와 개발자 PC의 Linux에서 모두 돌립니다. 이 글의 `logger`와 같은 문제를 실제 제품 크기로 푼 예입니다.

[PX4 v1.15 문서](https://docs.px4.io/v1.15/en/concept/architecture)에 따르면 NuttX에서 module은 대개 자기 태스크로 돌며, fd 목록은 각자 갖지만 주소 공간은 하나를 함께 씁니다. 앞의 `probe hold`에서 본 그대로입니다. Linux에서는 module마다 프로세스를 띄우지 않고, 프로세스 하나 안에서 스레드로 돌립니다. 주소 공간 하나를 함께 쓰는 쪽으로 Linux를 NuttX에 맞춘 셈입니다.

두 방식은 `px4_task_spawn_cmd()` 하나로 감춥니다. [NuttX 구현](https://github.com/PX4/PX4-Autopilot/blob/v1.15.4/platforms/nuttx/src/px4/common/tasks.cpp#L58-L87)은 `task_create()`를 부르고, [Linux 구현](https://github.com/PX4/PX4-Autopilot/blob/v1.15.4/platforms/posix/src/px4/common/tasks.cpp#L107-L275)은 `pthread_create()`를 부릅니다. 스택 크기는 두 쪽 모두 호출하는 코드가 넘깁니다. 다만 Linux에서 실시간 우선순위를 쓸 권한이 없으면 PX4는 [기본 속성으로 스레드를 다시 만들므로](https://github.com/PX4/PX4-Autopilot/blob/v1.15.4/platforms/posix/src/px4/common/tasks.cpp#L250-L255) 넘긴 크기가 쓰이지 않습니다. PC에서 통과해도 보드의 스택이 충분한지는 알 수 없습니다.

그래도 하나는 남습니다. fd 목록은 NuttX에서 태스크로 띄운 module마다 나뉘고, Linux에서는 모두가 공유합니다. module A가 연 fd 번호를 module B가 쓰는 코드는 PC 시뮬레이션에서 통과하고 보드에서 실패합니다. PC에서 통과했다고 보드의 fd와 스택, 타이밍까지 확인된 것은 아닙니다.

## 옮기기 전에 확인할 것

| 소스에서 찾을 것 | 할 일 |
| --- | --- |
| 초기값에 기대는 `static`·전역 변수 | `main()` 첫머리에서 직접 초기화하거나 지역 변수로 옮깁니다 |
| 동시에 두 개 띄우는 프로그램 | 전역 변수를 구조체로 묶어 `main()`의 지역 변수로 옮기고, 큐·semaphore·임시 파일의 이름이 겹치지 않게 합니다 |
| 짝이 없는 `malloc()` | 오류로 끝나는 길까지 모든 종료 경로에서 `free()`합니다 |
| `pthread_create(…, NULL, …)` | 스택 크기를 정하고 `ps`로 확인합니다 |
| 큰 지역 배열, 깊은 재귀 | 스택 밖으로 옮깁니다 |
| `kill`·Ctrl-C로 끝내는 방식 | 시그널을 모든 스레드에서 막고 한 스레드가 `sigtimedwait()`로 받습니다 |
| `while (!flag)` | semaphore·조건 변수·큐로 바꿉니다 |
| `fork()`, `mmap()` 쓰기 | `posix_spawnp()`, `write()`로 바꿉니다 |
| `/proc` 파싱 | NuttX의 필드로 다시 씁니다 |
| `socket()` | [`CONFIG_NET`](https://github.com/apache/nuttx/blob/nuttx-13.1.0/net/Kconfig#L40)이 기본으로 꺼져 있으므로 보드 설정에서 켭니다 |

함수가 헤더에 있어도 설정에서 꺼져 있을 수 있습니다. `.config`를 고정해 두고, 그 설정으로 만든 image에서 확인합니다.

## NuttX가 맞는 경우와 아닌 경우

| 상황 | 판단 |
| --- | --- |
| POSIX로 쓴 코드가 많고 파일·shell·소켓이 함께 필요하다 | NuttX가 맞습니다. 표의 항목만 고치면 소스를 함께 씁니다 |
| 같은 소스를 PC에서 시험하고 보드에 올리고 싶다 | 맞습니다. PX4가 이 방식입니다 |
| MMU가 있는 칩에서 앱끼리 격리해야 하지만 Linux는 너무 크다 | Kernel 빌드를 시험해 봅니다 |
| MCU에서 앱 하나가 죽어도 나머지는 살아야 한다 | Cortex-M과 RISC-V의 Protected로는 안 됩니다. 태스크 단위로 영역을 나누는 [FreeRTOS-MPU](/blog/embedded/rtos/practical-internals/part4-10-syscall#freertos-mpu)나 Zephyr의 user mode를 봅니다. 영역을 나누는 것은 다른 태스크의 메모리를 지키는 일이고, fault를 낸 태스크만 끝내는 처리는 따로 확인합니다 |
| 태스크 몇 개와 큐만 필요하다 | FreeRTOS나 ThreadX가 간단합니다. 파일 시스템과 shell을 쓰지 않으면 NuttX의 장점이 남지 않습니다 |
| `fork()`나 Linux의 `/proc` 내용에 깊이 기댄다 | Linux를 그대로 쓰고, 지연이 문제라면 [PREEMPT_RT](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)를 봅니다 |

센서 수집 프로그램이라면 NuttX의 Flat 빌드로 시작하는 것이 자연스럽습니다. 고칠 곳이 세 군데였고, 고친 소스가 Linux에서도 그대로 돌기 때문입니다. 칩에 MPU가 있으면 개발 중에 Protected로도 빌드해 둡니다. 커널을 덮는 포인터를 쓰는 순간에 잡아 주므로 디버깅 시간이 줄어듭니다.

## 전체 코드로 재현하기

Debian 13에서 빌드했고, image는 QEMU 11.2.0으로 돌렸습니다. 빈 폴더에 아래 파일과 앞의 `read-file-prefix.c`, `port.patch`를 두고 필요한 도구와 소스를 받습니다.

```bash
sudo apt install curl gcc make xxd patch python3-kconfiglib kconfig-frontends-nox \
    gcc-riscv64-unknown-elf genromfs gperf bison flex file qemu-system-riscv
for r in nuttx nuttx-apps; do
    curl -L https://github.com/apache/$r/archive/refs/tags/nuttx-13.1.0.tar.gz | tar xz
done
mv nuttx-nuttx-13.1.0 nuttx; mv nuttx-apps-nuttx-13.1.0 apps
```

`nuttx`와 `apps`는 별도 저장소이므로 반드시 같은 태그로 맞춥니다. 폴더 이름도 이대로 나란히 있어야 합니다.

<details>
<summary>logger.c</summary>

```c title="logger.c"
/* logger <sensor> <csv> <count>: count 0 means "until killed" */
#include <fcntl.h>
#include <mqueue.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int read_file_prefix(const char *, unsigned char *, size_t, size_t *);

struct sample { unsigned seq; int value; };

static unsigned seq;                    /* starts at 0 */
static const char *sensor;
static unsigned count;
static mqd_t queue;

static void *sampler(void *arg)
{
    unsigned char text[16];
    size_t used;
    (void)arg;
    for (unsigned i = 0; count == 0 || i < count; i++) {
        struct sample s = { 0, -1 };
        if (read_file_prefix(sensor, text, sizeof text - 1, &used) == 0) {
            text[used] = '\0';
            s.value = atoi((char *)text);
        }
        s.seq = ++seq;
        mq_send(queue, (char *)&s, sizeof s, 0);
        usleep(10000);
    }
    return NULL;
}

int main(int argc, char *argv[])
{
    struct mq_attr attr = { .mq_maxmsg = 4, .mq_msgsize = sizeof(struct sample) };
    pthread_t thread;
    if (argc != 4) return 2;
    sensor = argv[1];
    count = (unsigned)atoi(argv[3]);

    char *line = malloc(4096);          /* left for exit() to clean up */
    int csv = open(argv[2], O_WRONLY | O_CREAT | O_APPEND, 0644);
    queue = mq_open("/samples", O_RDWR | O_CREAT, 0600, &attr);
    if (line == NULL || csv < 0 || queue == (mqd_t)-1) {
        perror("logger");
        return 1;
    }
    if (pthread_create(&thread, NULL, sampler, NULL) != 0) return 1;
    for (unsigned i = 0; count == 0 || i < count; i++) {
        struct sample s;
        mq_receive(queue, (char *)&s, sizeof s, NULL);
        int n = snprintf(line, 4096, "%u,%d\n", s.seq, s.value);
        write(csv, line, (size_t)n);
    }
    pthread_join(thread, NULL);
    mq_unlink("/samples");
    return 0;
}
```

</details>

<details>
<summary>probe.c</summary>

```c title="probe.c"
/* probe thread | hold | change | poke <addr> | stack | spin | map <file>
 *       | inherit | spawn */
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

static volatile int limit = 10;
static volatile int flag;

static void show(const char *who, int fd)
{
    printf("%-12s limit=%d fd %d %s\n", who, limit, fd,
           fcntl(fd, F_GETFD) < 0 ? "closed" : "open");
    fflush(stdout);
}

static void *change(void *arg)
{
    limit = 20;
    close(*(int *)arg);
    return NULL;
}
static int in_thread(void)
{
    pthread_t t;
    limit = 10;
    int fd = open("/tmp/adc0", O_RDONLY);
    show("before", fd);
    pthread_create(&t, NULL, change, &fd);
    pthread_join(t, NULL);
    show("after thread", fd);
    return 0;
}

static int hold(void)                   /* run in the background */
{
    limit = 10;
    int fd = open("/tmp/adc0", O_RDONLY);
    printf("hold: &limit = %p\n", (void *)&limit);
    show("hold", fd);
    sleep(2);
    show("hold", fd);
    return 0;
}

static int poke(const char *addr)       /* a stray pointer, on purpose */
{
    volatile int *p = (volatile int *)strtoul(addr, NULL, 0);
    printf("poke: write 999 to %p\n", (void *)p);
    fflush(stdout);
    usleep(10000);
    *p = 999;
    printf("poke: done\n");
    return 0;
}

static void *deep(void *arg)
{
    volatile char buf[8192];
    (void)arg;
    for (size_t i = 0; i < sizeof buf; i++) buf[i] = 0x5a;
    return NULL;
}
static int stack(void)
{
    pthread_attr_t attr;
    pthread_t t;
    size_t size;
    volatile int *history = malloc(1024);   /* neighbour: prints 512 if untouched */
    for (int i = 0; i < 256; i++) history[i] = 512;
    pthread_attr_init(&attr);
    pthread_attr_getstacksize(&attr, &size);
    printf("thread stack %u, buffer 8192\n", (unsigned)size);
    fflush(stdout);
    pthread_create(&t, NULL, deep, NULL);
    pthread_join(t, NULL);
    printf("history[0] = %d\n", history[0]);
    return 0;
}

static void *raise_flag(void *arg)
{
    (void)arg;
    flag = 1;
    return NULL;
}
static int spin(void)                   /* busy-wait for another thread */
{
    struct timespec a, b;
    pthread_t t;
    long ms = 0;
    flag = 0;
    clock_gettime(CLOCK_MONOTONIC, &a);
    pthread_create(&t, NULL, raise_flag, NULL);
    while (!flag && ms < 3000) {
        clock_gettime(CLOCK_MONOTONIC, &b);
        ms = (b.tv_sec - a.tv_sec) * 1000 + (b.tv_nsec - a.tv_nsec) / 1000000;
    }
    printf("%s after %ld ms\n", flag ? "saw the flag" : "gave up", ms);
    pthread_join(t, NULL);
    return 0;
}

static int map(const char *path)
{
    char back[5] = "";
    int fd = open(path, O_RDWR | O_CREAT | O_TRUNC, 0644);
    write(fd, "old!", 4);
    char *m = mmap(NULL, 4, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (m == MAP_FAILED) {
        printf("mmap: %s\n", strerror(errno));
        return 1;
    }
    memcpy(m, "new", 3);
    munmap(m, 4);
    lseek(fd, 0, SEEK_SET);
    read(fd, back, 4);
    printf("file now holds %s\n", back);
    return 0;
}

static int inherit(void)
{
    pthread_mutexattr_t attr;
    pthread_mutexattr_init(&attr);
    int err = pthread_mutexattr_setprotocol(&attr, PTHREAD_PRIO_INHERIT);
    printf("PTHREAD_PRIO_INHERIT: %s\n", strerror(err));
    return 0;
}

static int spawn(void)                  /* what fork() + exec() becomes */
{
    char *child[] = { "probe", "thread", NULL };
    pid_t pid;
    int err = posix_spawnp(&pid, "probe", NULL, NULL, child, environ);
    printf("posix_spawnp: %s\n", strerror(err));
    fflush(stdout);
    if (err == 0) waitpid(pid, NULL, 0);
    return 0;
}

int main(int argc, char *argv[])
{
    const char *what = argc > 1 ? argv[1] : "";
    int three = 3;
    if (!strcmp(what, "thread")) return in_thread();
    if (!strcmp(what, "hold"))   return hold();
    if (!strcmp(what, "stack"))  return stack();
    if (!strcmp(what, "spin"))   return spin();
    if (!strcmp(what, "inherit")) return inherit();
    if (!strcmp(what, "spawn"))  return spawn();
    if (!strcmp(what, "change")) return show("change", three), change(&three), 0;
    if (argc > 2 && !strcmp(what, "poke")) return poke(argv[2]);
    if (argc > 2 && !strcmp(what, "map"))  return map(argv[2]);
    return 2;
}
```

</details>

<details>
<summary>Kconfig, Make.defs, Makefile: NuttX에 앱을 등록하는 파일</summary>

```text title="Kconfig"
config EXAMPLES_PORTING
	tristate "Linux programs from the porting lab"
	default n
```

```makefile title="Make.defs"
ifneq ($(CONFIG_EXAMPLES_PORTING),)
CONFIGURED_APPS += $(APPDIR)/examples/porting
endif
```

```makefile title="Makefile"
include $(APPDIR)/Make.defs
PROGNAME  = logger probe
MAINSRC   = logger.c probe.c
CSRCS     = read-file-prefix.c
PRIORITY  = SCHED_PRIORITY_DEFAULT
STACKSIZE = 4096
MODULE    = $(CONFIG_EXAMPLES_PORTING)
include $(APPDIR)/Application.mk
```

`PROGNAME`과 `MAINSRC`에 이름을 나란히 적으면 `main()`이 있는 파일마다 NSH 명령이 하나씩 생깁니다.

</details>

<details>
<summary>build.sh, run.sh</summary>

```bash title="build.sh"
#!/bin/bash
# build.sh flat|protected|kernel : copies ./nuttx and ./apps, builds in ./<mode>/
set -e
mode=$1
case $mode in flat) c=nsh;; protected) c=pnsh;; kernel) c=knsh_romfs;; *) exit 2;; esac
rm -rf "$mode"; mkdir "$mode"; cp -a nuttx apps "$mode"/
app=$mode/apps/examples/porting; mkdir "$app"
cp logger.c probe.c read-file-prefix.c Kconfig Make.defs Makefile "$app"/

cd "$mode/nuttx"
./tools/configure.sh -l rv-virt:$c
set_() { kconfig-tweak --file .config "$@"; }
set_ --disable CONFIG_TESTING_OSTEST --disable CONFIG_TESTING_GETPRIME
set_ --disable CONFIG_EXAMPLES_HELLO --enable CONFIG_FS_TMPFS --enable CONFIG_DEBUG_FULLOPT
if [ $mode = kernel ]; then
    set_ --module CONFIG_EXAMPLES_PORTING
else
    set_ --enable CONFIG_EXAMPLES_PORTING --disable CONFIG_DEBUG_ASSERTIONS
    set_ --disable CONFIG_SYSTEM_NXINIT --set-str CONFIG_INIT_ENTRYPOINT nsh_main
    set_ --set-val CONFIG_DEFAULT_TASK_STACKSIZE 2048 --set-val CONFIG_PTHREAD_STACK_DEFAULT 2048
fi
make olddefconfig
make -j4
if [ $mode = kernel ]; then             # programs become ELF files in a ROMFS image
    make export
    cd ../apps
    ./tools/mkimport.sh -z -x ../nuttx/nuttx-export-*.tar.gz
    make -j4 import
    ./tools/mkromfsimg.sh ../nuttx/arch/risc-v/src/board/romfs_boot.c
    cd ../nuttx
    make -j4
fi
riscv64-unknown-elf-size nuttx $(ls nuttx_user 2>/dev/null)
```

```bash title="run.sh"
#!/bin/bash
# run.sh flat|protected|kernel : boots the image in QEMU. Quit with Ctrl-A x.
dir=$1/nuttx
opt=(-M virt,aclint=on -cpu rv32 -nographic -kernel "$dir/nuttx")
[ "$1" != kernel ] && opt+=(-bios none -semihosting)
[ "$1" = protected ] && opt+=(-device "loader,file=$dir/nuttx_user")
exec qemu-system-riscv32 "${opt[@]}"
```

Flat과 Protected는 비교하기 쉽게 스택 크기와 시작 함수를 맞췄습니다. Protected의 기본 시작 프로그램은 `posix_spawnp()`로 shell을 띄우므로 앞에서 본 이유로 실패합니다. 그래서 `nsh_main`을 바로 실행합니다.

</details>

빌드하고 실행합니다. Kernel은 커널을 먼저 만들고 앱을 ELF로 빌드한 뒤, 그 파일들을 커널 image에 넣느라 한 번 더 빌드합니다.

```bash
bash build.sh flat        # or protected, kernel
bash run.sh flat          # Ctrl-A x quits QEMU
```

NSH에서 순서대로 입력합니다.

```text
echo 512 > /tmp/adc0
logger /tmp/adc0 /tmp/log.csv 3
logger /tmp/adc0 /tmp/log.csv 3
cat /tmp/log.csv
free
probe thread
probe hold &
probe change
probe spin
probe inherit
probe spawn
logger /tmp/adc0 /tmp/x.csv 0 &
ps
```

`kill -15`에는 `ps`가 보여 준 `logger`의 `PID`를 줍니다. PANIC이 나는 `probe stack`, `probe map /tmp/m`, `probe poke`는 하나씩 새로 부팅해 돌립니다. `g_readytorun`의 주소는 `grep g_readytorun flat/nuttx/System.map`으로 찾습니다. 주소는 컴파일러와 설정에 따라 달라집니다. `CONFIG_RR_INTERVAL`이 0일 때의 `probe spin`은 `build.sh`의 `make olddefconfig` 바로 앞에 `set_ --set-val CONFIG_RR_INTERVAL 0`을 넣고 다시 빌드하면 볼 수 있습니다.

Linux에서는 다음처럼 빌드해 같은 명령을 돌립니다.

```bash
gcc -std=gnu11 -O2 -Wall -Wextra -pthread -o logger logger.c read-file-prefix.c
gcc -std=gnu11 -O2 -Wall -Wextra -pthread -o probe probe.c
PATH=$PWD:$PATH
taskset -c 0 probe spin   # one CPU, like the board
```

고친 판은 `patch logger.c < port.patch`를 한 뒤 다시 빌드합니다. NuttX를 처음 만져 본다면 `./tools/configure.sh -l sim:nsh`도 좋은 출발점입니다. NuttX를 Linux 프로세스 하나로 돌리는 구성이라 QEMU도 필요 없습니다. 다만 인터럽트 타이밍은 실제 MCU와 다릅니다.

## 정리

- POSIX 함수와 fd 규칙은 그대로 옮겨집니다. 달라지는 것은 프로그램이 시작하고 끝날 때 운영체제가 해 주던 일입니다.
- Flat과 Protected에서는 전역 변수가 다음 실행까지 남고 `malloc()`한 메모리가 회수되지 않습니다. 직접 초기화하고 해제합니다.
- Protected는 커널을 앱에서 지키지만 앱끼리는 지키지 않습니다. 잘못 쓴 뒤 이 보드의 Protected는 시스템을 멈추고 Kernel은 앱 하나만 끝냈습니다. 이 동작은 아키텍처마다 다르므로 자기 칩에서 확인합니다.
- 스레드 스택은 이 설정에서 2 KB입니다. 넘치면 Kernel 빌드에서도 시스템이 멈출 수 있고, 덮어쓴 값에 따라서는 아무 표시 없이 지나갑니다.
- 시그널, busy-wait, `mmap()`, 우선순위 상속은 컴파일이 되어도 설정에 따라 동작이 다르므로 고정한 `.config`에서 돌려 확인합니다.

다음 [5-07](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)에서는 반대 방향으로 갑니다. 프로그램을 RTOS로 옮기는 대신 Linux의 지연을 줄이는 PREEMPT_RT를 봅니다.

## 근거 자료

- NuttX nuttx-13.1.0: [소스](https://github.com/apache/nuttx/tree/nuttx-13.1.0), [nuttx-apps](https://github.com/apache/nuttx-apps/tree/nuttx-13.1.0), [빌드 모드 문서](https://github.com/apache/nuttx/blob/nuttx-13.1.0/Documentation/implementation/memory_configurations.rst), [시그널 문서](https://github.com/apache/nuttx/blob/nuttx-13.1.0/Documentation/reference/user/07_signals.rst), [rv-virt 보드 문서](https://github.com/apache/nuttx/blob/nuttx-13.1.0/Documentation/platforms/risc-v/qemu-rv/boards/rv-virt/index.rst). 빌드 모드 문서는 Protected가 Cortex-M 전용이라고 적지만, 13.1.0에는 RISC-V와 다른 아키텍처의 구성도 있습니다.
- PX4 v1.15: [Architectural Overview](https://docs.px4.io/v1.15/en/concept/architecture), [NuttX용 tasks.cpp](https://github.com/PX4/PX4-Autopilot/blob/v1.15.4/platforms/nuttx/src/px4/common/tasks.cpp), [Linux용 tasks.cpp](https://github.com/PX4/PX4-Autopilot/blob/v1.15.4/platforms/posix/src/px4/common/tasks.cpp)

## 관련 항목

- [4-06: Stack Overflow 탐지](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow) — 스택 크기를 정하고 넘침을 잡는 방법
- [4-10: RTOS System Call](/blog/embedded/rtos/practical-internals/part4-10-syscall) — `SVC`·`ECALL`과 태스크 단위 보호
- [5-02: Zephyr 커널 분석](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source) — devicetree에 적은 장치가 드라이버로 이어지는 과정
- [5-04: RTOS 포팅 가이드](/blog/embedded/rtos/practical-internals/part5-04-porting) — 커널 자체를 새 칩에 옮기는 일
- [5-05: RTOS 선택 가이드](/blog/embedded/rtos/practical-internals/part5-05-selection-guide) — 후보를 줄이는 순서와 크기 비교
- [5-07: PREEMPT_RT Linux](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux) — Linux에 남을 때의 선택
