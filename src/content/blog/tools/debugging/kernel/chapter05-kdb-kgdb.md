---
title: "kdb·kgdb 인터랙티브 커널 디버깅 — Source-level Step·Breakpoint"
slug: "tools/debugging/kernel/chapter05-kdb-kgdb"
date: 2026-05-25T09:05:00
description: "커널 함수 한 곳에서 멈추고 인자와 스택을 보는 법을 다룹니다. 직접 빌드한 v6.12에 gdb와 kdb를 붙이고, next가 인터럽트로 빠지는 이유와 대신 쓸 방법을 봅니다."
tags: [kernel, kgdb, kdb, serial, vm-debug]
series: "Kernel Debugging"
seriesOrder: 5
draft: false
topics: ["tools", "tools/debugging"]
---

커널 함수가 이상한 인자를 받는 것 같습니다. `printk`를 넣고 다시 빌드하기를 몇 번 반복했지만, 볼 값이 자꾸 늘어납니다. 그 함수에서 커널을 멈추고 구조체를 직접 볼 수 있다면 빠를 것입니다. 이때 쓰는 것이 kgdb입니다.

이 장은 `do_sys_openat2()`에서 커널을 멈추고 인자를 읽는 과정을 끝까지 따라갑니다. 커널은 직접 빌드한 v6.12이고, QEMU arm64에서 돌렸습니다. 실제 보드에서는 실행하지 않았습니다.

:::tldr
kgdb는 커널 안에서 gdb의 요청을 받아 메모리와 레지스터를 읽어 주는 코드(gdb stub)이고, 시리얼 포트로 붙습니다. 원하는 함수에서 멈춰 스택과 커널 구조체를 보는 데는 잘 맞습니다. 멈추면 시스템 전체가 서므로 운영 장비에는 쓰지 않습니다. arm64에서 `next`는 인터럽트 코드로 빠질 수 있으니, 지금의 breakpoint를 끄고 다음에 볼 줄에 새로 건 뒤 `continue`합니다.
:::

## 정말 멈춰야 하나

kgdb는 준비가 많이 듭니다. 커널을 다시 빌드하고 시리얼도 따로 이어야 합니다. 먼저 다른 방법으로 되는지 봅니다.

| 상황 | 쓸 도구 |
|------|------|
| 어떤 값이 오가는지만 알면 됨 | [Ch 3](/blog/tools/debugging/kernel/chapter03-ftrace-tracepoints)의 kprobe, [Ch 4](/blog/tools/debugging/kernel/chapter04-ebpf-kernel)의 bpftrace. 커널을 세우지 않음 |
| 운영 장비에서 이미 죽음 | [Ch 6](/blog/tools/debugging/kernel/chapter06-crash-drgn)의 vmcore 분석 |
| 재현되고, 커널이 QEMU 안에서 돎 | QEMU의 gdb stub(`-s`). KGDB 설정 없이 붙음 |
| 재현되고, 실제 하드웨어가 필요함 | kgdb |
| gdb를 붙일 수 없고 콘솔만 있음 | kdb |

QEMU로 재현할 수 있다면 `-s`가 더 간단합니다. 커널 문서의 [Debugging kernel and modules via gdb](https://www.kernel.org/doc/html/v6.12/dev-tools/gdb-kernel-debugging.html)가 이 방법을 설명합니다. 이 장은 보드에서도 쓸 수 있는 kgdb를 QEMU로 연습합니다.

kgdb와 kdb는 같은 디버그 코어를 씁니다. **kgdb**는 호스트의 gdb와 대화하고, **kdb**는 시리얼 터미널에서 바로 쓰는 셸입니다.

## kgdb가 되는 커널 만들기

배포판 커널에는 대개 꺼져 있습니다. 설정 파일에서 먼저 확인합니다.

```bash
grep -E 'CONFIG_KGDB|CONFIG_DEBUG_INFO_REDUCED' /boot/config-$(uname -r)
```

이 시리즈의 Debian 13 arm64 커널은 `# CONFIG_KGDB is not set`이었습니다. 그래서 v6.12 소스에서 `make defconfig` 뒤에 다음을 바꿔 빌드했습니다.

```text
CONFIG_KGDB=y
CONFIG_KGDB_SERIAL_CONSOLE=y
CONFIG_KGDB_KDB=y
CONFIG_SERIAL_8250_PCI=y
CONFIG_DEBUG_INFO_DWARF5=y
# CONFIG_DEBUG_INFO_REDUCED is not set
CONFIG_GDB_SCRIPTS=y
CONFIG_FRAME_POINTER=y
# CONFIG_RANDOMIZE_BASE is not set
# CONFIG_ARM64_PTR_AUTH_KERNEL is not set
```

앞의 세 줄이 디버거와 시리얼 연결입니다. `CONFIG_SERIAL_8250_PCI`는 아래 QEMU 구성의 둘째 포트에 필요합니다. `is not set`으로 적은 세 옵션은 끄지 않으면 이런 증상이 납니다.

- **`DEBUG_INFO_REDUCED`**: 구조체 정보가 빠집니다. 커널의 gdb 스크립트가 `Reduced debug information will prevent GDB from having complete types.`를 냅니다. arm64 defconfig는 이 옵션을 켭니다.
- **`RANDOMIZE_BASE`**: 부팅할 때마다 커널 주소를 바꾸는 KASLR(Kernel Address Space Layout Randomization)입니다. gdb가 아는 주소와 어긋납니다. 다시 빌드하지 않고 부팅 인자 `nokaslr`로 꺼도 됩니다.
- **`ARM64_PTR_AUTH_KERNEL`**: 복귀 주소의 위쪽 비트에 서명을 넣습니다. gdb가 이 값을 주소로 읽어 `bt`가 `0x43ac80008047bf34 in ?? ()`에서 끊겼습니다.

[Ch 7](/blog/tools/debugging/kernel/chapter07-panic-oops)의 실험에도 같은 커널을 쓰므로 `CONFIG_KASAN`, `CONFIG_PROVE_LOCKING`, `CONFIG_PREEMPT`도 함께 켰습니다. kgdb만 쓴다면 필요 없습니다.

> ⚠️ 이 커널은 보안 기능을 끈 디버그 전용입니다. 시리얼에 접근한 사람은 누구나 시스템을 멈추고 메모리를 읽고 바꿀 수 있습니다. 운영 장비에 올리지 않습니다.

## 포트를 둘로 나누기

디버거에 들어가면 모든 CPU가 멈춥니다. 네트워크도 서므로 ssh로는 디버거와 대화할 수 없습니다. kgdb는 시리얼 포트를 직접 읽고 쓰는 `kgdboc` 드라이버로 호스트와 통신합니다.

![타깃 커널에서 시리얼 두 개가 나온다. ttyAMA0은 콘솔 로그 전용이고, ttyS0은 kgdboc 전용으로 디버그 호스트의 gdb나 kdb 터미널과 양방향으로 이어진다](/images/blog/kernel-debug/diagrams/ch05-kgdb-serial-link.svg)

위 그림처럼 콘솔과 디버거의 포트를 나누면 로그가 gdb 통신에 섞이지 않습니다. QEMU에서는 콘솔(`ttyAMA0`)은 파일로, 둘째 시리얼(`ttyS0`)은 호스트의 TCP 4460번으로 뺐습니다. 디스크 `vm.qcow2`는 [Ch 1](/blog/tools/debugging/kernel/chapter01-user-kernel-boundary)의 Debian 이미지입니다. 호스트는 Apple Silicon Mac이라 `-accel hvf`를 썼습니다. arm64 Linux라면 `-accel kvm`, x86 PC라면 `-accel tcg -cpu max`로 바꿉니다. 이 두 가지는 실행해 보지 않았습니다.

```bash
qemu-system-aarch64 -M virt,gic-version=3 -accel hvf -cpu host -smp 4 -m 4g \
  -kernel kdbg/Image -append "root=/dev/vda1 rw console=ttyAMA0 kgdboc=ttyS0,115200" \
  -drive if=none,id=d0,file=vm.qcow2,format=qcow2 -device virtio-blk-pci,drive=d0 \
  -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:2252-:22 \
  -chardev socket,id=kg,host=127.0.0.1,port=4460,server=on,wait=off -device pci-serial,chardev=kg \
  -serial file:serial-kdbg.log -display none -monitor none
```

부팅 로그에 `kgdboc`가 등록됐는지 봅니다. 이 줄이 없으면 SysRq `g`를 눌러도 디버거에 들어가지 않습니다.

```text
[    0.412241] 0000:00:03.0: ttyS0 at I/O 0x10a0 (irq = 17, base_baud = 115200) is a 16550A
[    0.415226] KGDB: Registered I/O driver kgdboc
$ cat /sys/module/kgdboc/parameters/kgdboc
ttyS0,115200
```

보드에서는 UART를 USB-시리얼 케이블로 호스트에 잇고, gdb에서 `set serial baud 115200` 다음에 `target remote /dev/ttyUSB0`으로 붙습니다. UART가 하나뿐이면 `console=ttyS0,115200 kgdboc=ttyS0,115200`처럼 함께 쓸 수 있습니다. 이때는 터미널 프로그램을 닫고 나서 gdb를 연결합니다. 같은 포트를 둘이 읽으면 패킷이 깨집니다.

## 들어가고, 붙고, 스택 보기

순서가 중요합니다. 먼저 타깃을 디버거에 넣고, 그다음 gdb를 연결합니다. 반대로 하면 stub이 아직 듣고 있지 않아 `Remote replied unexpectedly to 'vMustReplyEmpty': timeout`이 납니다.

```bash
echo g > /proc/sysrq-trigger
```

이 명령을 치는 순간 시스템 전체가 멈춥니다. 붙을 호스트를 준비해 두고 실행합니다. 호스트에서는 타깃과 같은 빌드의 `vmlinux`를 엽니다. 빌드한 경로가 호스트와 다르면 `substitute-path`로 바꿉니다.

```text
$ aarch64-elf-gdb -q ./vmlinux
(gdb) set substitute-path /root/linux-6.12 /path/to/linux-6.12
(gdb) target remote 127.0.0.1:4460
arch_kgdb_breakpoint () at ./arch/arm64/include/asm/kgdb.h:21
21		asm ("brk %0" : : "I" (KGDB_COMPILED_DBG_BRK_IMM));
(gdb) bt
#0  arch_kgdb_breakpoint () at ./arch/arm64/include/asm/kgdb.h:21
#1  kgdb_breakpoint () at kernel/debug/debug_core.c:1221
#2  0xffff80008048e4a8 in sysrq_handle_dbg (key=<optimized out>) at kernel/debug/debug_core.c:986
#3  0xffff80008197150c in __handle_sysrq (key=103 'g', check_mask=check_mask@entry=false) at drivers/tty/sysrq.c:613
#4  0xffff800081972e10 in write_sysrq_trigger (file=<optimized out>, buf=<optimized out>, count=2, ppos=<optimized out>) at drivers/tty/sysrq.c:1182
#5  0xffff800080b36644 in pde_write (pde=0xffff0000c28e8140, file=0xffff0000c9d28000, buf=0xaaaac82b8c10 <error: Cannot access memory at address 0xaaaac82b8c10>, count=2, ppos=0xffff800089ae7d10) at fs/proc/inode.c:330
...
#7  0xffff8000809a3330 in vfs_write (file=file@entry=0xffff0000c9d28000, buf=buf@entry=0xaaaac82b8c10 <error: Cannot access memory at address 0xaaaac82b8c10>, count=count@entry=2, pos=pos@entry=0xffff800089ae7d10) at fs/read_write.c:681
...
#18 0xffff800080011d3c in el0t_64_sync () at arch/arm64/kernel/entry.S:598
```

`echo g`의 쓰기가 `__handle_sysrq()`를 지나 `kgdb_breakpoint()`에서 멈췄습니다. 여기까지 나오면 연결, 심볼, 스택 해석이 모두 맞은 것입니다.

들어가는 길은 이 밖에도 셋입니다.

- **부팅 중**: 부팅 인자에 `kgdbwait`를 넣습니다. `kgdboc=` 뒤에 써야 하고, 드라이버가 커널에 내장돼 있어야 합니다. 모듈이면 아무 일도 하지 않습니다.
- **코드의 한 지점**: `#include <linux/kgdb.h>` 뒤에 `kgdb_breakpoint();`를 넣습니다. 디버거가 준비되지 않은 커널이 이 줄을 만나면 oops가 나니 확인이 끝나면 지웁니다.
- **키보드나 시리얼 break**: SysRq `g`를 직접 누릅니다. 이 길은 `kernel.sysrq` 설정을 따르며 값이 1이어야 합니다. `/proc/sysrq-trigger`는 이 설정과 무관하게 동작합니다.

### CPU와 태스크가 스레드로 보입니다

`info threads`는 CPU마다 `shadowCPU` 스레드를 하나씩, 그 뒤로 모든 태스크를 보여 줍니다.

```text
(gdb) info threads
  Id   Target Id                      Frame 
  1    Thread 4294967294 (shadowCPU0) cpuidle_idle_call () at kernel/sched/idle.c:186
  2    Thread 4294967293 (shadowCPU1) __daif_local_save_flags () at ./arch/arm64/include/asm/irqflags.h:82
  3    Thread 4294967292 (shadowCPU2) 0xffff8000831eab80 in default_idle_call () at kernel/sched/idle.c:125
  4    Thread 4294967291 (shadowCPU3) arch_kgdb_breakpoint () at ./arch/arm64/include/asm/kgdb.h:21
  5    Thread 1 (systemd)             __switch_to (prev=0xffff0000c0838000, next=0xffff0000c0938000) at arch/arm64/kernel/process.c:608
  6    Thread 2 (kthreadd)            __switch_to (prev=0xffff0000c0839cc0, next=0xffff0000c0938000) at arch/arm64/kernel/process.c:608
...
* 98   Thread 795 (bash)              arch_kgdb_breakpoint () at ./arch/arm64/include/asm/kgdb.h:21
```

멈춘 순간 CPU가 무엇을 하고 있었는지는 앞의 `shadowCPU` 네 줄로 봅니다. 잠든 태스크는 모두 `__switch_to`에 있습니다. 어디서 잠들었는지 알려면 `thread 5`처럼 옮긴 뒤 `bt`를 칩니다. 락을 기다리며 멈춘 태스크를 찾을 때 이 방법을 씁니다.

## 원하는 함수에서 멈추기

이제 `do_sys_openat2()`에 breakpoint를 걸고 다시 돌립니다.

```text
(gdb) break do_sys_openat2
Breakpoint 1 at 0xffff80008099a5d8: file fs/open.c, line 1401.
(gdb) continue
[Switching to thread 5 (Thread 1)]

Thread 5 hit Breakpoint 1, do_sys_openat2 (dfd=dfd@entry=-100, filename=0xffffc4d60338 <error: Cannot access memory at address 0xffffc4d60338>, how=how@entry=0xffff800087757d40) at fs/open.c:1401
1401	{
(gdb) bt 4
#0  do_sys_openat2 (dfd=dfd@entry=-100, filename=0xffffc4d60338 <error: Cannot access memory at address 0xffffc4d60338>, how=how@entry=0xffff800087757d40) at fs/open.c:1401
#1  0xffff80008099ad2c in do_sys_open (dfd=-100, filename=<optimized out>, flags=<optimized out>, mode=<optimized out>) at fs/open.c:1430
#2  __do_sys_openat (dfd=-100, filename=<optimized out>, flags=<optimized out>, mode=<optimized out>) at fs/open.c:1446
#3  __se_sys_openat (dfd=-100, filename=<optimized out>, flags=<optimized out>, mode=<optimized out>) at fs/open.c:1441
(gdb) p *how
$1 = {flags = 655616, mode = 0, resolve = 0}
```

커널 구조체 `*how`가 읽혔습니다. `flags`는 655616, 16진수로 `0xa0100`입니다. arm64에서 이 값은 `O_CLOEXEC`(`0x80000`), `O_LARGEFILE`(`0x20000`), `O_NOCTTY`(`0x100`)를 더한 것이고, 아래 두 비트가 0이니 읽기 전용입니다. 이렇게 인자를 확인하고 `bt`로 부른 쪽까지 볼 수 있습니다.

그런데 멈춘 것은 systemd(PID 1)였습니다. 커널의 breakpoint는 모든 프로세스에 걸립니다. 자주 불리는 함수라면 내가 보려는 호출이 아닌 것에서 계속 멈춥니다. 내 드라이버에서만 부르는 함수에 걸거나, `break do_sys_openat2 if (how->flags & 3) == 1`처럼 조건을 답니다. 쓰기 전용으로 여는 호출에서만 멈추라는 뜻입니다. 64비트 커널의 `openat()`은 `flags`에 `O_LARGEFILE`을 늘 더하므로 `how->flags == 0`이라고 적으면 맞는 일이 없습니다. 

조건은 gdb가 호스트에서 계산합니다. 조건이 거짓이어도 매번 모든 CPU가 멈췄다 가므로 자주 불리는 함수에서는 매우 느립니다. arm64에서는 지나갈 때도 아래 `next`와 같은 문제를 만날 수 있습니다.

`filename`은 읽지 못했습니다. 사용자 공간 주소라서 그렇습니다. 파일 이름이 필요하면 Ch 3의 kprobe(`+0($arg2):ustring`)가 낫습니다.

### `next`가 엉뚱한 곳으로 가는 이유

같은 자리에서 `next`를 치자 다음 줄이 아니라 인터럽트 진입 코드가 나왔습니다.

```text
(gdb) next
el1_interrupt (regs=0xffff800087757b80, handler=0xffff8000800103e8 <gic_handle_irq>) at arch/arm64/kernel/entry-common.c:551
551			__el1_irq(regs, handler);
Warning:
Cannot insert breakpoint 0.
Cannot access memory at address 0xffff8000832e2ba8
```

v6.12 소스를 보면 두 가지가 겹친 결과로 설명됩니다.

1. **밀린 인터럽트가 먼저 들어옵니다.** arm64의 kgdb는 단계 실행을 켤 때 인터럽트를 막지 않습니다. 커널이 멈춰 있는 동안 타이머 같은 인터럽트가 밀려 있으면, 한 명령을 실행하려는 순간 그쪽으로 들어갑니다. 같은 방식으로 한 명령을 실행하는 kprobes는 이때 인터럽트를 막습니다.
2. **돌아올 자리에 breakpoint를 걸 수 없습니다.** gdb는 다른 함수로 들어간 것을 보고 부른 쪽에 임시 breakpoint를 걸려 합니다. `el1_interrupt()`를 부르는 쪽은 `noinstr` 함수입니다. `CONFIG_KGDB_HONOUR_BLOCKLIST=y`이면 kgdb는 이런 함수의 breakpoint를 거부합니다. 디버거가 자기 자신을 다시 부르는 사고를 막기 위해서입니다.

그래서 이 옵션을 끄는 것은 해결책이 아닙니다. 지금 멈춘 breakpoint를 끄고, 다음에 볼 줄에 새로 걸고, `continue`합니다. 단계 실행을 하지 않으므로 인터럽트는 그 사이에 처리되고 원래 코드로 돌아옵니다. 이 순서는 gdb와 커널의 동작에서 정한 것이고, 여기서 실행해 확인하지는 않았습니다.

```text
(gdb) disable 1
(gdb) tbreak fs/open.c:1410
(gdb) continue
```

`disable 1`을 빼면 안 됩니다. breakpoint에 멈춘 자리에서 `continue`하면 gdb는 먼저 한 명령을 단계 실행해 그 자리를 넘습니다. 이때도 밀린 인터럽트로 빠지고, 돌아오면 같은 breakpoint에 다시 걸립니다. arm64에서 `continue`가 같은 breakpoint에 끝없이 걸린다는 [커널 메일링 리스트의 보고](https://lkml.iu.edu/2509.3/00562.html)가 있고, 거기서 말하는 수정은 v6.12에 들어 있지 않습니다. 다시 쓸 때는 `enable 1`로 켭니다.

줄 번호는 지금 보는 함수에서 고릅니다. `tbreak`는 한 번 멈추면 지워지는 breakpoint입니다. 다른 태스크가 그 줄에 먼저 올 수도 있으니, 멈추면 `info threads`의 `*` 표시로 같은 태스크인지 확인합니다.

`Cannot insert breakpoint`가 다른 상황에서 나왔다면 그 주소가 어디인지 `info symbol <주소>`로 봅니다. `noinstr`, 인터럽트 진입, `__kprobes` 코드라면 같은 이유이니, 그 함수를 부르거나 그 함수가 부르는 일반 함수에 겁니다.

### 커널 gdb 스크립트

`make scripts_gdb`를 실행하고 gdb에서 `source vmlinux-gdb.py`를 하면 `lx-` 명령이 생깁니다. `lx-ps`는 태스크 목록을, `lx-version`은 지금 붙은 커널의 버전을 보여 줍니다. `lx-version`과 `vmlinux`의 버전이 다르면 심볼이 틀린 것입니다. `No module named 'linux'`가 나오면 `vmlinux-gdb.py`를 `scripts/gdb/`와 떨어진 곳으로 옮긴 것입니다. 빌드 디렉터리에서 엽니다.

`$lx_current()`는 arm64 kgdb에서 쓰지 못합니다. 이 함수는 현재 태스크를 `SP_EL0` 레지스터에서 읽는데, kgdb가 gdb에 넘기는 레지스터 목록에는 그것이 없습니다. 현재 태스크는 `info threads`의 `*` 줄로 봅니다.

## oops가 나면 스스로 멈춥니다

kgdb가 켜진 커널은 oops가 나도 디버거에 들어갑니다. Ch 7의 실험 도중 실제로 그렇게 멈췄습니다.

```text
[  217.231696] kernel BUG at mm/vmalloc.c:3097!
[  217.231981] Internal error: Oops - BUG: 00000000f2000800 [#1] PREEMPT SMP
[  217.232371] KGDB: waiting... or $3#33 for KDB
```

이때 gdb를 붙이면 죽은 순간의 스택이 그대로 있습니다.

```text
(gdb) bt 12
#0  __get_vm_area_node (size=size@entry=32768, align=align@entry=65536, shift=shift@entry=12, flags=34, ...) at mm/vmalloc.c:3097
#1  0xffff800080889254 in __vmalloc_node_range_noprof (...) at mm/vmalloc.c:3788
#2  0xffff800080165d88 in alloc_thread_stack_node (tsk=<optimized out>, node=<optimized out>) at kernel/fork.c:315
#3  dup_task_struct (orig=0xffff0000ceb49cc0, node=-1) at kernel/fork.c:1116
#4  copy_process (pid=pid@entry=0x0, trace=trace@entry=0, node=node@entry=-1, args=args@entry=0xffff800089dc7c70) at kernel/fork.c:2204
#5  0xffff800080168f10 in kernel_clone (args=args@entry=0xffff800089dc7c70) at kernel/fork.c:2786
...
```

3097행은 `BUG_ON(in_interrupt());`입니다. bash가 fork하면서 새 스레드의 스택을 할당하던 중이었습니다. 왜 인터럽트 문맥으로 판정됐는지는 [Ch 7](/blog/tools/debugging/kernel/chapter07-panic-oops)에서 봅니다.

이 동작에는 대가가 있습니다. 아무도 붙어 있지 않으면 장비가 그 자리에서 계속 기다립니다. 원격 장비라면 고장으로 보입니다. 자동으로 재부팅해야 하는 시험 장비에는 부팅 인자 `panic=10`을 넣습니다. 이 값이 0이 아니면 커널은 oops와 panic에서 디버거에 들어가지 않습니다. SysRq `g`와 breakpoint는 그대로 동작합니다. 다만 oops만으로는 재부팅하지 않으므로 `oops=panic`도 함께 넣습니다.

## gdb가 없을 때 — kdb

kdb는 gdb와 `vmlinux` 없이 씁니다. `kgdboc` 포트에 터미널로 붙은 채 SysRq `g`를 쓰면 프롬프트가 나옵니다.

```text
Entering kdb (current=0xffff0000c670d640, pid 390) on processor 0 due to Keyboard Entry
[0]kdb> bt
Stack traceback for pid 390
0xffff0000c670d640      390      389  1    0   R  0xffff0000c670eb70 *bash
CPU: 0 UID: 0 PID: 390 Comm: bash Tainted: G           O       6.12.0-kdbg #2
Tainted: [O]=OOT_MODULE
Hardware name: linux,dummy-virt (DT)
Call trace:
 dump_backtrace.part.0+0xd8/0xf0
 ...
 kgdb_breakpoint+0x3c/0xc0
 sysrq_handle_dbg+0x38/0x78
 __handle_sysrq+0x1fc/0x420
 write_sysrq_trigger+0x100/0x178
 ...
[0]kdb> ps
3 idle processes (state -) and 
74 sleeping system daemon (state [ims]) processes suppressed,
use 'ps A' to see all.
Task Addr               Pid   Parent [*] cpu State Thread             Command
0xffff0000c670d640      390      389  1    0   R  0xffff0000c670eb70 *bash
0xffff0000c0968000        1        0  0    0   S  0xffff0000c0969530  systemd
...
[0]kdb> lsmod
Module                  Size  modstruct     Used by
kdbg_demo               4096/    4096/       0/    8192  0xffff80007f6f28c0    0  (Live) ...
[0]kdb> md4c4 jiffies
0xffff8000850df200 fffeeeb3 00000000 00000000 00000000   ................
[0]kdb> dmesg 3
<4>[    5.232859] **********************************************************
<6>[    5.261902] kdbg_demo: loaded
<6>[   20.173979] sysrq: DEBUG
[0]kdb> go
```

`bt`는 멈춘 CPU의 스택, `ps`는 태스크 목록, `md4c4 jiffies`는 `jiffies` 주소부터 4바이트씩 4개입니다. 심볼 이름을 주소 대신 쓸 수 있습니다. `go`를 치면 시스템이 다시 돕니다. 소스 줄과 지역 변수는 보여 주지 못합니다.

처음에는 이 정도면 됩니다. 나머지는 `help`로 봅니다.

| 알고 싶은 것 | kdb 명령 |
|----------|------|
| 모든 CPU가 지금 하는 일 | `btc` |
| 특정 태스크가 잠든 곳 | `btp <pid>` |
| 멈추기 직전의 로그 | `dmesg 50` |
| 메모리를 심볼과 함께 보기 | `mds <주소>` |
| 함수에서 멈추기 | `bp <함수>`. 목록은 `bl`, 지우기는 `bc <번호>` |
| 켜 둔 ftrace의 기록 | `ftdump` |
| gdb로 넘어가기 | `kgdb`, 또는 프롬프트에서 gdb를 바로 연결 |

`mm`은 커널 메모리를 고치고 `reboot`는 디스크를 정리하지 않고 바로 재부팅합니다. 보기만 할 때는 치지 않습니다.

gdb에서 kdb로 돌아올 때는 gdb에 `maintenance packet 3`을 치고 gdb를 강제로 종료한 뒤 터미널로 붙습니다.

## 안 될 때와 끝낼 때

| 증상 | 확인할 것 |
|------|------|
| `echo g`를 해도 멈추지 않음 | 부팅 로그의 `KGDB: Registered I/O driver kgdboc`. 없으면 `CONFIG_KGDB_SERIAL_CONSOLE`과 `kgdboc=`의 tty 이름 |
| gdb 연결이 timeout | 타깃을 디버거에 먼저 넣었는지, 다른 터미널이 포트를 잡고 있는지 |
| 함수 이름과 줄이 엉뚱함 | `vmlinux`가 같은 빌드인지, `nokaslr`인지 |
| `bt`가 `?? ()`에서 끊김 | arm64라면 `CONFIG_ARM64_PTR_AUTH_KERNEL` |
| `next` 뒤 `Cannot insert breakpoint 0.` | 지금의 breakpoint를 `disable`, 다음 줄에 `tbreak`, 그리고 `continue` |
| `continue`해도 같은 자리에 다시 멈춤 | 다른 태스크가 부른 것인지 `info threads`로 확인. 같은 태스크라면 그 breakpoint를 `disable` |
| 사용자 포인터가 `Cannot access memory` | kprobe나 bpftrace로 문자열을 읽음 |
| 장비가 말없이 멈춤 | oops로 디버거에 들어가 기다리는지. 시리얼의 `waiting... or $3#33 for KDB` |

조사가 끝나면 gdb에서 `detach`를 칩니다. 커널이 걸어 둔 breakpoint를 모두 지우고 다시 돕니다. gdb 프로세스만 강제로 끄면 타깃은 멈춘 채 남습니다. 이때는 다시 `target remote`로 붙어 `detach`합니다. 오래 멈춰 있던 시스템은 네트워크 연결이 끊기고 시계가 어긋날 수 있으니, 시간에 민감한 시험은 재부팅하고 다시 시작합니다.

## 정리

- 값만 보려면 커널을 세우지 않는 kprobe나 bpftrace를 씁니다. 재현되는 버그에서 여러 구조체를 따라가야 할 때 kgdb를 씁니다.
- 포트를 나누고, 타깃을 먼저 멈춘 뒤 gdb를 붙입니다.
- `break`로 멈추고, 넘어갈 때는 그 breakpoint를 끈 뒤 `continue`합니다. arm64에서 `next`는 밀린 인터럽트로 빠지고, 그 코드에는 breakpoint를 걸 수 없습니다.
- kgdb가 켜진 커널은 oops에서 사람을 기다립니다. 무인 장비라면 `panic=`과 `oops=panic`을 정합니다.

다음 [Ch 6](/blog/tools/debugging/kernel/chapter06-crash-drgn)은 멈춘 시스템이 아니라 저장된 메모리 덤프를 분석합니다.

## 참고 자료

- [Using kgdb, kdb and the kernel debugger internals (v6.12)](https://www.kernel.org/doc/html/v6.12/dev-tools/kgdb.html) — 부팅 인자, kdb와 gdb 전환
- [Linux Magic System Request Key Hacks (v6.12)](https://www.kernel.org/doc/html/v6.12/admin-guide/sysrq.html) — `g` 키와 `kernel.sysrq`
- Linux v6.12 소스: `kernel/debug/debug_core.c`, `kernel/debug/gdbstub.c`, `kernel/kprobes.c`, `arch/arm64/kernel/kgdb.c`, `scripts/gdb/linux/cpus.py`
- [GDB and LLDB Ch 8: 원격 디버깅](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging) — gdb와 stub이 주고받는 패킷
