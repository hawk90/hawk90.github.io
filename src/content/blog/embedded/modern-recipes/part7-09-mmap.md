---
title: "mmap 4가지 모드 — Anonymous·File·Shared·Huge Page"
slug: "embedded/modern-recipes/part7-09-mmap"
date: 2026-04-16T09:08:00
description: "센서 데몬이 쓴 값을 웹 서버가 읽도록 파일 하나를 mmap으로 나눠 씁니다. 값이 안 바뀜, SIGBUS, 섞인 값을 차례로 고치며 네 모드를 고르는 기준을 정하고, read보다 빨라지는 조건과 mlock·huge page가 필요한 때를 측정값으로 봅니다."
series: "Modern Embedded Recipes"
seriesOrder: 83
tags: [recipes, mmap, madvise, huge-page, mlock]
topics: ["embedded"]
---

## 한 줄 요약

> **"mmap의 플래그는 내가 쓴 값이 어디로 가는지를 정합니다."** 파일이 있는지, 다른 프로세스가 봐야 하는지 두 가지를 정하면 모드가 나옵니다.

## 어떤 상황에서 쓰나

리눅스 보드에서 프로그램 두 개가 돕니다. `sensord`는 모터의 회전수와 전력을 1초에 1,000번 갱신하고, `webd`는 화면에 보여 주려고 가끔 읽습니다. 읽는 쪽이 몇이 될지 모르고, 늦게 읽더라도 최신 값 하나면 됩니다.

소켓으로 보내면 1초에 1,000번의 메시지를 읽는 쪽마다 처리해야 합니다. 파일에 매번 `write()`하면 갱신할 때마다 시스템 콜이 듭니다. `mmap()`은 같은 메모리를 두 프로그램의 주소 공간에 붙여 줍니다. 쓰는 쪽은 변수에 대입하고 읽는 쪽은 변수를 읽습니다.

대신 커널이 대신해 주던 일이 사라집니다. 파일이 아직 비어 있는지, 읽는 도중에 값이 바뀌었는지를 프로그램이 직접 확인해야 합니다. 이 글은 이 두 프로그램을 끝까지 고쳐 보고, 그다음 `mmap()`이 빨라지는 조건을 측정값으로 봅니다.

## 핵심 개념: 쓴 값이 어디로 가나

커널은 파일을 읽으면 내용을 메모리에 남겨 둡니다. 이것이 페이지 캐시(page cache)입니다. `read()`는 페이지 캐시에서 내 버퍼로 복사하고, `mmap()`은 페이지 캐시의 페이지를 내 주소에 그대로 붙입니다. 페이지는 메모리를 나누는 단위로, 흔히 4 KB입니다.

![MAP_SHARED에서는 쓴 값이 페이지 캐시의 페이지로 가서 읽는 프로세스에 바로 보이고 파일에는 나중에 내려간다. MAP_PRIVATE에서는 처음 쓸 때 페이지를 복사해 내 복사본에만 쓰므로 읽는 프로세스는 옛 값을 본다](/images/blog/modern-recipes/diagrams/part7-09-where-writes-go.svg)

두 가지를 정하면 네 모드 중 하나가 됩니다. 파일 없이 메모리만 받는 것을 익명(anonymous) 매핑이라고 합니다.

| | `MAP_PRIVATE`: 나만 봄 | `MAP_SHARED`: 함께 봄 |
|---|---|---|
| **익명** (`MAP_ANONYMOUS`) | 큰 메모리 할당. `malloc()`도 큰 요청에 씀 | `fork()`한 부모와 자식의 공유 메모리 |
| **파일** | 실행 파일과 라이브러리. 고쳐도 파일은 그대로 | 서로 다른 프로그램의 공유, 파일 갱신 |

huge page는 다섯째 모드가 아니라 페이지의 크기를 바꾸는 옵션입니다. 뒤에서 따로 봅니다.

네 칸을 한 프로그램에서 차례로 써 본 결과입니다. Debian 13 arm64 VM(커널 6.12, 페이지 4 KB)에서 실행했습니다.

```text
1) anon private: 0xffff9a800000, page-aligned=1
2) after child wrote 42: shared=42 private=0
3) file private: mapping=0x11111111 file=0x00000000
4) file shared: mapping=0x22222222 file=0x22222222
5000-byte mapping: wrote byte 8191 fine (page size 4096)
```

자식이 쓴 42는 shared에서만 부모에게 보였습니다. 파일 private에 쓴 값은 파일에 가지 않았습니다. 마지막 줄은 길이가 페이지 단위로 올림된다는 뜻입니다. 5,000바이트를 요청해도 8,191번째까지 써지므로, **조금 넘쳐 써도 아무도 알려 주지 않습니다.**

<details>
<summary><code>modes.c</code> — 네 모드를 확인하는 프로그램 (오류 검사는 생략)</summary>

```c title="modes.c"
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#define SZ (16u * 1024 * 1024)

int main(void)
{
	/* 1) anonymous private */
	char *a = mmap(NULL, SZ, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	printf("1) anon private: %p, page-aligned=%d\n", a, ((uintptr_t)a % sysconf(_SC_PAGESIZE)) == 0);

	/* 2) anonymous shared vs private across fork */
	int *sh = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
	int *pr = (int *)a;
	sh[0] = 0; pr[0] = 0;
	if (fork() == 0) { sh[0] = 42; pr[0] = 42; _exit(0); }
	wait(NULL);
	printf("2) after child wrote 42: shared=%d private=%d\n", sh[0], pr[0]);

	/* 3) file-backed private: writes are COW, file unchanged */
	int fd = open("data.bin", O_RDWR | O_CREAT | O_TRUNC, 0644);
	ftruncate(fd, 4096);
	uint32_t *fp = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0);
	fp[0] = 0x11111111;
	uint32_t onfile; pread(fd, &onfile, 4, 0);
	printf("3) file private: mapping=0x%08x file=0x%08x\n", fp[0], onfile);

	/* 4) file-backed shared: writes reach the file */
	uint32_t *fs = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
	fs[0] = 0x22222222;
	msync(fs, 4096, MS_SYNC);
	pread(fd, &onfile, 4, 0);
	printf("4) file shared: mapping=0x%08x file=0x%08x\n", fs[0], onfile);

	/* length rounding */
	char *odd = mmap(NULL, 5000, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	odd[8191] = 1;   /* inside the rounded-up second page */
	printf("5000-byte mapping: wrote byte 8191 fine (page size %ld)\n", sysconf(_SC_PAGESIZE));
	return 0;
}
```

</details>

## 두 프로그램이 상태를 나눠 씁니다

서로 다른 프로그램이고 읽는 쪽이 봐야 하므로 파일 + `MAP_SHARED`입니다. 파일은 `/run/sensord/state`에 둡니다. `/run`은 보통 메모리에만 있는 파일 시스템(tmpfs)이라 저장 장치를 닳게 하지 않고, 재부팅하면 사라집니다. 최신 값만 필요하니 사라져도 됩니다. 디렉터리는 직접 만들어야 합니다. systemd 서비스라면 `RuntimeDirectory=sensord`를 적고, 재시작할 때 파일이 지워지지 않게 `RuntimeDirectoryPreserve=restart`도 함께 적습니다.

```c title="state.h"
#pragma once
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>

struct state {                     /* the layout of the shared file */
    _Atomic uint32_t seq;          /* odd while the writer is inside */
    _Atomic uint32_t rpm, power;
};

struct state *state_open_writer(const char *path);
const struct state *state_open_reader(const char *path);    /* NULL: not ready */
void state_put(struct state *s, uint32_t rpm, uint32_t power);
bool state_get(const struct state *s, uint32_t *rpm, uint32_t *power);
```

`seq`를 뺀 필드에 보낼 값이 들어갑니다. 여는 함수와 읽고 쓰는 함수는 이렇습니다.

```c title="state.c"
#include "state.h"
#include <errno.h>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#ifndef WRITER_FLAGS
#define WRITER_FLAGS MAP_SHARED
#endif

struct state *state_open_writer(const char *path)
{
    int fd = open(path, O_RDWR | O_CREAT, 0644);            /* no O_TRUNC: readers may be here */
    if (fd < 0) return NULL;
    void *p = MAP_FAILED;
    if (ftruncate(fd, sizeof(struct state)) == 0)
        p = mmap(NULL, sizeof(struct state), PROT_READ | PROT_WRITE, WRITER_FLAGS, fd, 0);
    close(fd);                                              /* the mapping stays */
    return p == MAP_FAILED ? NULL : p;
}

const struct state *state_open_reader(const char *path)
{
    struct stat st;
    void *p = MAP_FAILED;
    int fd = open(path, O_RDONLY);
    if (fd < 0) return NULL;
#ifndef NO_SIZE_CHECK
    if (fstat(fd, &st) != 0 || st.st_size < (off_t)sizeof(struct state)) {
        close(fd);
        errno = EAGAIN;                                     /* the writer is not ready */
        return NULL;
    }
#endif
    (void)st;
    p = mmap(NULL, sizeof(struct state), PROT_READ, MAP_SHARED, fd, 0);
    close(fd);
    return p == MAP_FAILED ? NULL : p;
}

void state_put(struct state *s, uint32_t rpm, uint32_t power)
{
    uint32_t q = atomic_load_explicit(&s->seq, memory_order_relaxed) | 1;   /* odd stays odd */
    atomic_store_explicit(&s->seq, q, memory_order_relaxed);
    atomic_thread_fence(memory_order_release);
    atomic_store_explicit(&s->rpm, rpm, memory_order_relaxed);
    atomic_store_explicit(&s->power, power, memory_order_relaxed);
    atomic_store_explicit(&s->seq, q + 1, memory_order_release);
}

bool state_get(const struct state *s, uint32_t *rpm, uint32_t *power)
{
    for (int i = 0; i < 1000; i++) {
        uint32_t q = atomic_load_explicit(&s->seq, memory_order_acquire);
        *rpm   = atomic_load_explicit(&s->rpm, memory_order_relaxed);
        *power = atomic_load_explicit(&s->power, memory_order_relaxed);
        atomic_thread_fence(memory_order_acquire);
#ifndef NO_SEQ
        if ((q & 1) || q != atomic_load_explicit(&s->seq, memory_order_relaxed)) continue;
#endif
        (void)q;
        return true;
    }
    return false;                                           /* the writer stopped inside */
}
```

시험용 프로그램은 3초 동안 쓰거나 읽습니다. 쓰는 쪽은 `power`에 늘 `rpm`의 두 배를 넣습니다. 읽는 쪽은 이 관계가 깨진 횟수를 셉니다.

```c title="demo.c"
#include "state.h"
#include <stdio.h>
#include <string.h>
#include <time.h>

int main(int argc, char **argv)
{
    if (argc != 3) return 2;
    uint32_t rpm = 0, power = 0, last = 0, reads = 0, mixed = 0, changed = 0, failed = 0;
    time_t end = time(NULL) + 3;

    if (strcmp(argv[1], "write") == 0) {
        struct state *s = state_open_writer(argv[2]);
        if (!s) { perror("writer"); return 1; }
        for (uint32_t i = 1; time(NULL) < end; i++) state_put(s, i, 2 * i);   /* power is 2 x rpm */
        return 0;
    }
    const struct state *s = state_open_reader(argv[2]);
    if (!s) { perror("reader"); return 1; }
    while (time(NULL) < end) {
        if (!state_get(s, &rpm, &power)) { failed++; continue; }
        reads++;
        mixed += power != 2 * rpm;
        changed += rpm != last;
        last = rpm;
    }
    printf("%s, %u of %u pairs mixed, gave up %u times\n",
           changed ? "value moves" : "value never moves", mixed, reads, failed);
    return 0;
}
```

```bash
cc -O2 -Wall -Wextra -std=gnu11 state.c demo.c -o demo
rm -f s; ./demo write s & sleep 1; ./demo read s; wait
```

```text
value moves, 0 of 84614982 pairs mixed, gave up 187 times
```

아래의 실패도 모두 같은 코드에서 한 곳만 바꿔 실행한 것입니다. 출력은 macOS에서 얻었고, 횟수는 실행할 때마다 다릅니다. Debian 13(커널 6.12)에서도 다섯 경우가 모두 같게 나왔습니다.

### 값이 전혀 바뀌지 않으면

쓰는 쪽의 플래그를 `MAP_PRIVATE`로 바꾸면(`-DWRITER_FLAGS=MAP_PRIVATE`) 이렇게 됩니다.

```text
value never moves, 0 of 121505282 pairs mixed, gave up 0 times
```

오류는 하나도 없습니다. 쓰는 쪽은 자기 복사본을 열심히 고치고 있고, 자기가 다시 읽으면 값도 맞습니다. 이 증상에서는 읽는 쪽이 아니라 **쓰는 쪽의 플래그**를 봅니다.

플래그가 맞는데도 값이 멈춰 있으면 두 프로그램이 다른 파일을 보고 있을 수 있습니다. 쓰는 쪽이 재시작하면서 파일을 지우고 새로 만들면, 이름은 같아도 다른 파일입니다. 읽는 쪽에는 지워진 옛 파일이 계속 붙어 있습니다. 리눅스에서는 `/proc/<pid>/maps`의 그 줄 끝에 `(deleted)`가 보입니다. 이때는 읽는 쪽이 `munmap()`한 뒤 파일을 다시 열어야 합니다. 쓰는 쪽은 재시작해도 파일을 지우지 않고 있던 것을 그대로 엽니다.

### `SIGBUS`로 죽으면

`webd`가 먼저 떠서 빈 파일을 만났다고 합시다. `mmap()`은 파일보다 긴 길이도 받아 줍니다. 그래서 여는 순간이 아니라 **읽는 순간에** 죽습니다. 크기 검사를 뺀 것(`-DNO_SIZE_CHECK`)과 있는 것의 차이입니다.

```text
$ : > s; ./nosize read s
Bus error: 10
$ : > s; ./demo read s
reader: Resource temporarily unavailable
```

검사가 있으면 `webd`는 잠시 뒤 다시 열면 됩니다. `SIGBUS`는 메모리 접근 오류인 `SIGSEGV`와 다릅니다. 매핑은 맞는데 그 자리에 해당하는 파일이 없다는 뜻이므로, 먼저 파일의 크기를 봅니다. 크기만 맞고 아직 한 번도 쓰지 않은 파일은 0으로 읽힙니다. 0이 진짜 값일 수 있다면 구조체에 '값이 있음'을 나타내는 필드를 둡니다.

여는 때의 검사로 막지 못하는 경우도 있습니다. 읽는 도중에 누군가 파일을 비우면 똑같이 죽습니다. 실행 중에 `: > s`를 하자 읽던 쪽과 쓰던 쪽이 함께 `SIGBUS`로 끝났습니다. 그래서 쓰는 쪽은 `O_TRUNC`로 열지 않고, 파일은 쓰는 쪽만 고칠 수 있는 권한으로 만듭니다.

### 두 값이 서로 다른 순간의 것이면

`rpm`과 `power`를 그냥 읽으면 그 사이에 쓰는 쪽이 끼어들 수 있습니다. 순서 번호 검사를 뺀 결과(`-DNO_SEQ`)입니다.

```text
value moves, 14930 of 103133585 pairs mixed, gave up 0 times
```

약 7,000번에 한 번꼴로 새 `rpm`과 옛 `power`가 섞였습니다. 쉬지 않고 쓰는 시험이라 자주 나왔고, 1초에 1,000번 쓰는 실제 프로그램에서는 훨씬 드뭅니다. 드물어서 더 찾기 어렵습니다.

`state_put()`은 쓰기 전에 `seq`를 홀수로, 다 쓴 뒤 짝수로 만듭니다. `state_get()`은 읽기 전후의 `seq`가 같은 짝수일 때만 값을 믿고, 아니면 다시 읽습니다. 이 방법을 seqlock이라고 하고, 다른 잠금과의 비교는 [Performance Engineering 4-06](/blog/embedded/performance-engineering/part4-06-rw-lock)에 있습니다. 읽는 쪽에는 쓰기 권한이 없어도 되고 쓰는 쪽을 기다리게 하지도 않습니다. 쓰는 프로그램은 하나여야 합니다.

`sensord`가 쓰는 도중에 죽으면 `seq`는 홀수로 남습니다. 파일의 첫 바이트를 홀수로 바꿔 흉내 냈습니다.

```text
value never moves, 0 of 0 pairs mixed, gave up 4026845 times
```

읽는 쪽이 1,000번만 시도하고 `false`를 돌려주므로 멈추지 않습니다. `webd`는 이때 "값 없음"을 보여 줍니다. `sensord`가 다시 떠서 한 번 쓰면 짝수로 돌아옵니다. 짝수인 채로 죽으면 마지막 값이 계속 읽히므로, 실제 구조체에는 갱신한 시각도 넣어 오래된 값을 가려냅니다.

### 전원이 꺼져도 남아야 하면

`MAP_SHARED`로 쓴 값은 다른 프로세스에 바로 보이지만, 저장 장치에는 나중에 내려갑니다. v6.12의 기본값에서 커널은 5초마다 깨어나 바뀐 지 30초가 넘은 페이지를 씁니다(`mm/page-writeback.c`). 그 전에 전원이 꺼지면 사라집니다. `msync(p, len, MS_SYNC)`는 다 써질 때까지 기다립니다.

그래도 이 파일을 저장 장치로 옮겨 `msync()`만 부르는 것은 권하지 않습니다. 쓰는 도중에 꺼지면 어느 필드까지 새 값인지 알 수 없습니다. 설정처럼 남아야 하는 값은 새 파일에 `write()`하고 `fsync()`한 뒤 `rename()`으로 바꿉니다. 이 방법은 파일이 새것으로 바뀌므로 앞에서 본 대로 `mmap()`으로 붙여 둔 쪽에는 새 값이 보이지 않습니다. **나눠 쓰는 최신 상태는 `/run`에, 남길 값은 따로** 둡니다.

## `read()`보다 언제 빠른가

이번에는 큰 파일을 읽기만 하는 경우입니다. 1 GB 파일을 페이지 캐시에 올려 둔 뒤 64바이트 간격으로 훑었습니다.

아래 표의 minor fault는 내용이 이미 메모리에 있는데 내 주소에만 아직 붙지 않은 페이지를 처음 건드린 횟수입니다. 커널이 잠깐 끼어들어 붙여 줍니다. 저장 장치에서 읽어 와야 하면 major fault이고 훨씬 오래 걸립니다.

| 방식 (3회) | 시간 | minor fault |
| --- | --- | ---: |
| `read(fd, buf, 4096)` 반복 | 0.173~0.207 s | — |
| `mmap()` 뒤 직접 읽기 | 0.063~0.077 s | 16,384 |
| `mmap()` + `MADV_SEQUENTIAL` | 0.062~0.076 s | 16,384 |
| `mmap(MAP_POPULATE)` 호출 + 읽기 | 0.027~0.032 s + 0.026~0.032 s | 0 |

앞의 Debian VM에서 다른 작업이 함께 돌 때 잰 값이므로 비율만 봅니다. `mmap()`이 빨랐던 것은 4 KB마다 하던 시스템 콜과 복사가 없어졌기 때문입니다. 조건이 두 가지 있었습니다. 파일이 이미 페이지 캐시에 있었고, 전체를 다 읽었습니다.

- 1 GB는 262,144페이지인데 fault는 16,384번입니다. 커널이 파일 매핑에서 fault 한 번에 주변까지 64 KB(16페이지)를 붙이기 때문입니다(`fault_around_bytes`의 기본값, v6.12 `mm/memory.c`).
- `MAP_POPULATE`는 fault를 없애지 않고 `mmap()` 호출 안으로 옮깁니다. 합계는 비슷합니다.
- `MADV_SEQUENTIAL`은 앞으로 차례로 읽겠다고 알려 미리 더 읽게 하는 힌트입니다. 이미 메모리에 있는 파일에서는 차이가 없었습니다. 저장 장치에서 처음 읽는 경우는 재지 않았습니다.

작은 파일을 한 번 읽고 끝낸다면 `read()`를 씁니다. 오류가 `SIGBUS`가 아니라 돌려받는 값으로 오므로 처리하기 쉽습니다. SQLite도 `mmap()`을 쓰는 읽기를 [기본으로 꺼 두고](https://www.sqlite.org/mmap.html), 그 이유 가운데 하나로 I/O 오류가 시그널로 온다는 점을 듭니다. `mmap()`은 큰 파일의 여기저기를 반복해서 읽거나 여러 프로세스가 같은 내용을 볼 때 고릅니다.

## 제어 루프에서 fault를 없앱니다

`sensord`의 루프가 1 ms마다 돈다면 처음 건드리는 페이지의 fault가 주기를 늘립니다. 시작할 때 미리 다 붙여 둡니다. 64 MB를 `MAP_LOCKED`로 받은 결과입니다.

```text
MAP_LOCKED 64 MiB: 32 minor faults in mmap, 0 while touching
```

fault가 `mmap()` 안에서 끝났고 쓰는 동안에는 0번이었습니다. 다만 `MAP_LOCKED`는 **다 붙이지 못해도 성공을 돌려줍니다.** `mmap(2)` 매뉴얼은 나중의 major fault를 받아들일 수 없으면 `mmap()` 뒤에 `mlock()`을 부르라고 적습니다. `mlock()`은 실패를 알려 줍니다.

```c
void *p = mmap(NULL, len, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
if (p == MAP_FAILED || mlock(p, len) != 0) {
    perror("rt buffer");                      /* do not start the loop */
    exit(1);
}
```

권한이 없는 프로세스는 `RLIMIT_MEMLOCK`까지만 잠글 수 있습니다. root로 시험할 때는 되다가 서비스로 띄우면 실패하는 원인이 이것입니다. systemd라면 서비스 파일의 `LimitMEMLOCK=`을 늘립니다. 프로세스 전체를 잠그는 `mlockall()`과 스택은 [RTOS Internals 5-07](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)에서 다룹니다.

`fork()`도 조심합니다. private 매핑은 `fork()` 뒤에 처음 쓰는 페이지마다 복사가 일어납니다(copy-on-write). 512 MB를 채우고 자식이 페이지마다 1바이트씩 쓴 시간입니다.

```text
MAP_PRIVATE 512 MiB: child wrote every page in 0.191 s
MAP_SHARED  512 MiB: child wrote every page in 0.059 s
```

느리다고 `MAP_SHARED`로 바꾸면 자식이 쓴 값이 부모에게 보입니다. 부모도 `fork()` 뒤 처음 쓸 때 같은 비용을 낼 수 있으므로, 제어 루프가 있는 프로세스는 루프를 시작하기 전에 `fork()`를 끝냅니다.

## Huge page는 언제 필요한가

CPU는 주소를 번역한 결과를 TLB라는 작은 표에 담아 둡니다. 4 KB 페이지로 큰 메모리를 여기저기 읽으면 표가 모자라 번역을 다시 합니다. 2 MB 페이지를 쓰면 한 칸이 512배 넓은 범위를 맡습니다. 수십 MB 이상을 불규칙하게 읽고, `perf stat -e dTLB-load-misses`로 잰 TLB miss가 많을 때 시도합니다. 이 글에서는 TLB miss를 재지 않았습니다.

`MAP_HUGETLB`는 미리 예약한 페이지에서만 받습니다. 예약 없이 부르면 이렇게 실패합니다.

```text
MAP_HUGETLB 32 MiB: Cannot allocate memory
```

```bash
grep -E 'HugePages_(Total|Free)|Hugepagesize' /proc/meminfo
echo 32 | sudo tee /proc/sys/vm/nr_hugepages      # 32 x 2 MB, gone after reboot
```

예약한 뒤에는 같은 프로그램이 성공했습니다. 메모리가 조각난 뒤에는 요청한 수보다 적게 예약될 수 있으므로 `HugePages_Total`을 다시 읽어 확인합니다. 부팅 명령줄의 `hugepages=32`로 예약하면 이 문제가 적습니다. 예약한 메모리는 다른 용도로 쓰이지 않습니다. 메모리가 256 MB인 보드에서 64 MB를 묶는 것이 맞는지 먼저 따집니다. 페이지의 크기는 `Hugepagesize`에 나오고, arm64에서는 기본 페이지가 4 KB일 때 2 MB입니다. 기본 페이지가 64 KB인 커널에서는 512 MB라 작은 보드에 맞지 않습니다.

예약하지 않아도 커널이 알아서 2 MB 페이지를 붙이는 기능이 THP(Transparent Huge Page)입니다. 앞의 `MAP_LOCKED` 시험에서 64 MB에 fault가 32번뿐이었던 것이 THP가 붙인 결과입니다. 4 KB씩이었다면 16,384번입니다. 연속한 2 MB가 없으면 4 KB로 돌아가므로 늘 32번이 나오지는 않습니다. 켜져 있는지는 `/sys/kernel/mm/transparent_hugepage/enabled`로 봅니다.

## 증상에서 원인으로

앞에서 본 것을 증상에서 시작하도록 다시 모았습니다.

| 증상 | 먼저 볼 것 |
|---|---|
| 오류 없이 읽는 쪽의 값이 그대로 | 쓰는 쪽이 `MAP_PRIVATE`인지, `maps`에 `(deleted)`가 있는지 |
| `SIGBUS` | 파일의 크기. 빈 파일, 누군가 줄인 파일, 저장 장치의 읽기 오류 |
| `SIGSEGV` | `PROT_READ`로 받은 곳에 썼는지, `munmap()` 뒤에 썼는지 |
| 가끔 앞뒤가 안 맞는 값 | 순서 번호나 잠금 없이 여러 필드를 읽는지 |
| `EINVAL` | `offset`이 페이지 크기의 배수인지, 길이가 0인지 |
| `EACCES` | `MAP_SHARED` + `PROT_WRITE`인데 파일을 `O_RDONLY`로 열었는지 |
| `EAGAIN` (`MAP_LOCKED`) | `ulimit -l`, `LimitMEMLOCK=` |
| 오래 돈 뒤 `ENOMEM` | `munmap()`을 빠뜨렸는지. `wc -l /proc/<pid>/maps`가 계속 느는지 |

마지막 줄의 상한은 `vm.max_map_count`입니다. 커널의 기본값은 65,530이고 배포판이 바꿀 수 있습니다. 앞의 Debian 13 VM에서는 1,048,576이었습니다.

`mmap()`의 실패는 `NULL`이 아니라 `MAP_FAILED`입니다. `if (!p)`로 검사하면 실패를 지나칩니다. 장치의 레지스터를 붙이는 `/dev/uioX`의 `mmap()`은 `offset`의 뜻이 다르므로 [7-11](/blog/embedded/modern-recipes/part7-11-uio-vfio)을 봅니다.

## 측정한 프로그램

`read()`와의 비교, `fork()`, huge page, `MAP_LOCKED`의 결과는 아래 프로그램 하나에서 나왔습니다. huge page는 예약 전과 뒤에 한 번씩 실행했습니다.

```bash
dd if=/dev/urandom of=big.bin bs=1M count=1024
cat big.bin > /dev/null                 # into the page cache
gcc -O2 -Wall -o bench bench.c && ./bench big.bin
```

<details>
<summary><code>bench.c</code></summary>

```c title="bench.c"
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static double now(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return ts.tv_sec + ts.tv_nsec / 1e9;
}

static long minflt(void)
{
	struct rusage ru;
	getrusage(RUSAGE_SELF, &ru);
	return ru.ru_minflt;
}

int main(int argc, char **argv)
{
	const char *file = argc > 1 ? argv[1] : "big.bin";
	int fd = open(file, O_RDONLY);
	struct stat st; fstat(fd, &st);
	size_t n = st.st_size;
	static char buf[1 << 16];
	uint64_t sum;

	for (int rep = 0; rep < 3; rep++) {
		double t0 = now(); sum = 0;
		lseek(fd, 0, SEEK_SET);
		ssize_t r;
		while ((r = read(fd, buf, 4096)) > 0)
			for (ssize_t i = 0; i < r; i += 64) sum += buf[i];
		double t1 = now();

		const char *m = mmap(NULL, n, PROT_READ, MAP_PRIVATE, fd, 0);
		long f0 = minflt(); double t2 = now(); uint64_t s2 = 0;
		for (size_t i = 0; i < n; i += 64) s2 += m[i];
		double t3 = now(); long f1 = minflt();
		munmap((void *)m, n);

		m = mmap(NULL, n, PROT_READ, MAP_PRIVATE, fd, 0);
		madvise((void *)m, n, MADV_SEQUENTIAL);
		long f2 = minflt(); double t4 = now(); uint64_t s3 = 0;
		for (size_t i = 0; i < n; i += 64) s3 += m[i];
		double t5 = now(); long f3 = minflt();
		munmap((void *)m, n);

		double tp = now();
		m = mmap(NULL, n, PROT_READ, MAP_PRIVATE | MAP_POPULATE, fd, 0);
		double tp1 = now();
		long f4 = minflt(); double t6 = now(); uint64_t s4 = 0;
		for (size_t i = 0; i < n; i += 64) s4 += m[i];
		double t7 = now(); long f5 = minflt();
		munmap((void *)m, n);

		printf("rep %d: read(4K) %.3f s | mmap %.3f s (%ld minflt) | mmap+SEQUENTIAL %.3f s (%ld) | mmap(POPULATE) call %.3f s + touch %.3f s (%ld) | sums equal %d\n",
		       rep, t1 - t0, t3 - t2, f1 - f0, t5 - t4, f3 - f2, tp1 - tp, t7 - t6, f5 - f4,
		       sum == s2 && s2 == s3 && s3 == s4);
	}

	/* COW after fork: child writes every page of a 512 MiB private mapping */
	size_t big = 512u << 20;
	char *p = mmap(NULL, big, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	memset(p, 1, big);
	for (int shared = 0; shared < 2; shared++) {
		char *q = p;
		if (shared) {
			q = mmap(NULL, big, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
			memset(q, 1, big);
		}
		fflush(stdout);
		pid_t pid = fork();
		if (pid == 0) {
			double c0 = now();
			for (size_t i = 0; i < big; i += 4096) q[i] = 2;
			printf("%s 512 MiB: child wrote every page in %.3f s\n",
			       shared ? "MAP_SHARED " : "MAP_PRIVATE", now() - c0);
			fflush(stdout);
			_exit(0);
		}
		waitpid(pid, NULL, 0);
	}

	/* hugetlb */
	void *h = mmap(NULL, 32u << 20, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_HUGETLB, -1, 0);
	printf("MAP_HUGETLB 32 MiB: %s\n", h == MAP_FAILED ? strerror(errno) : "ok");
	if (h != MAP_FAILED) { memset(h, 0, 32u << 20); }

	/* MAP_LOCKED / mlock: faults happen at mmap time */
	long g0 = minflt();
	char *l = mmap(NULL, 64u << 20, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_LOCKED, -1, 0);
	long g1 = minflt();
	for (size_t i = 0; i < (64u << 20); i += 4096) l[i] = 1;
	long g2 = minflt();
	printf("MAP_LOCKED 64 MiB: %ld minor faults in mmap, %ld while touching\n", g1 - g0, g2 - g1);
	return 0;
}
```

</details>

## 정리

- 파일이 필요한가, 남이 봐야 하는가. 두 질문의 답이 `MAP_ANONYMOUS`와 `MAP_SHARED`를 정합니다.
- 파일을 나눠 쓸 때는 읽기 전에 크기를 확인하고, 여러 필드는 순서 번호로 묶고, 쓰는 쪽은 파일을 비우거나 바꿔치기하지 않습니다.
- 이미 메모리에 있는 큰 파일을 다 읽을 때는 `mmap()`이 `read()`보다 빨랐습니다. 작은 파일을 한 번 읽는다면 `read()`가 다루기 쉽습니다.
- 제어 루프의 메모리는 시작할 때 `mlock()`으로 붙이고 돌려받은 값을 확인합니다.

다음 편은 [7-10: epoll](/blog/embedded/modern-recipes/part7-10-epoll)입니다. 지금은 `webd`가 값이 바뀌었는지 알려면 계속 읽어 봐야 합니다. 바뀌었다는 알림을 기다리는 방법을 다룹니다.

## 참고 자료

- [`mmap(2)`](https://man7.org/linux/man-pages/man2/mmap.2.html), [`mlock(2)`](https://man7.org/linux/man-pages/man2/mlock.2.html), [`msync(2)`](https://man7.org/linux/man-pages/man2/msync.2.html) — man-pages 6.9.1에서 확인
- Linux v6.12 [`mm/memory.c`](https://github.com/torvalds/linux/blob/v6.12/mm/memory.c), [`mm/page-writeback.c`](https://github.com/torvalds/linux/blob/v6.12/mm/page-writeback.c), [`Documentation/arch/arm64/hugetlbpage.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/arch/arm64/hugetlbpage.rst), [`Documentation/admin-guide/mm/transhuge.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/transhuge.rst)

## 관련 항목

- [7-08: Platform driver](/blog/embedded/modern-recipes/part7-08-platform-driver) — 장치를 커널 드라이버로 다루는 쪽
- [7-11: UIO·VFIO](/blog/embedded/modern-recipes/part7-11-uio-vfio) — `mmap()`으로 레지스터를 직접 만질 때
- [12-10: 카메라 zero-copy](/blog/embedded/modern-recipes/part12-10-zero-copy-camera) — 파일이 아니라 장치의 버퍼를 나눠 쓸 때
- [glibc 메모리 도구](/blog/tools/debugging/memory/chapter04-glibc-tools) — `malloc()`이 언제 `mmap()`을 쓰는지
