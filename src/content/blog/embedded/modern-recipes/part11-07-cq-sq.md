---
title: "Submission Queue·Completion Queue — NVMe·XDMA 비교"
slug: "embedded/modern-recipes/part11-07-cq-sq"
date: 2026-04-20T09:06:00
description: "장치에 명령을 여러 개 걸어 두는 SQ와 CQ를 C로 만듭니다. 동시에 걸 수 있는 명령 수를 정하는 법, doorbell을 묶을 때 생기는 멈춤, phase bit를 빠뜨렸을 때의 증상을 실행해 보고, Linux NVMe 드라이버와 io_uring, XDMA가 같은 문제를 어떻게 푸는지 비교합니다."
series: "Modern Embedded Recipes"
seriesOrder: 129
tags: [recipes, cq, sq, nvme, xdma, io_uring]
topics: ["embedded"]
---

## 한 줄 요약

> **SQ와 CQ는 명령을 쌓는 링과 결과를 쌓는 링입니다. 걸어 둘 명령의 수는 링의 빈칸이 아니라 명령 번호로 셉니다.** 장치가 명령을 꺼내 가는 순간 SQ의 칸은 비지만, 그 명령은 아직 끝나지 않았기 때문입니다. 번호를 링의 칸 수보다 하나 적게 두면 두 링 모두 넘치지 않습니다.

## 어떤 상황에서 쓰나

FPGA에 연산 엔진을 여러 개 넣고 드라이버를 만든다고 합시다. [앞 편의 mailbox](/blog/embedded/modern-recipes/part11-06-mailbox)는 명령 하나를 보내고 응답을 기다립니다. 엔진이 네 개여도 하나만 일합니다.

그래서 명령을 여러 개 쌓아 두고 싶습니다. 식당으로 치면 주문서를 꽂는 레일과, 완성된 음식을 올려 두는 선반을 따로 두는 것입니다. 레일이 SQ(Submission Queue), 선반이 CQ(Completion Queue)입니다. NVMe SSD와 Linux의 io_uring이 이 구조를 씁니다.

만들다 보면 이런 질문이 생깁니다. **몇 개까지 걸어도 되는가? 끝난 결과가 어느 명령의 것인지는 어떻게 아는가? 가끔 마지막 몇 개가 끝나지 않는데 왜인가?** 이 글은 작은 큐 한 쌍을 C로 만들어 PC에서 돌리고, 한 줄씩 망가뜨려 증상을 확인합니다. 그다음 실제 드라이버로 옮길 때 바꿀 곳을 봅니다.

### 이 글의 실행 환경

- 큐 프로그램: macOS의 Apple clang 21.0.0. 장치는 스레드로 흉내 냅니다.
- NVMe와 io_uring: QEMU 11.1.3의 `-device nvme`, Debian 13 arm64 게스트, 커널 `6.12.116+deb13-arm64`, fio 3.39, liburing 2.9. doorbell 횟수는 QEMU의 trace event `pci_nvme_mmio_doorbell_sq`와 `_cq`로 셌습니다.
- 흉내 낸 장치이므로 속도는 비교하지 않습니다. 횟수와 순서만 봅니다.

## 핵심 개념

![SQ와 CQ의 동작 순서. host가 SQ에 명령을 쓰고 SQ doorbell로 새 tail을 알리면 장치가 명령을 꺼내 간다. 장치가 CQ에 결과를 쓰고 인터럽트를 보내면 host가 결과를 거두고 CQ doorbell로 새 head를 알린다](/images/blog/modern-recipes/diagrams/part5-02-cq-sq-flow.svg)

| 낱말 | 뜻 |
|---|---|
| tail | 쓰는 쪽이 다음에 쓸 칸. SQ는 host가, CQ는 장치가 움직임 |
| head | 읽는 쪽이 다음에 읽을 칸. SQ는 장치가, CQ는 host가 움직임 |
| doorbell | "여기까지 썼다" 또는 "여기까지 읽었다"를 장치에 알리는 레지스터 쓰기 |
| 명령 번호 | 명령에 붙여 보내고 결과에 그대로 돌려받는 번호. NVMe의 이름은 CID(Command Identifier) |
| phase bit | CQ의 칸이 이번 바퀴에 새로 쓰였는지 알려 주는 비트 |

두 링은 보통 host 메모리에 있고, 장치가 DMA로 읽고 씁니다. 레지스터는 doorbell뿐입니다. 결과가 왔는지 보려고 느린 레지스터 읽기를 할 필요가 없습니다.

### 명령 하나가 자리를 차지하는 시간

세 가지 자원이 서로 다른 때에 비워집니다. 이 그림이 뒤에 나오는 버그 대부분을 설명합니다.

![명령 하나가 자원을 잡고 있는 기간. SQ 칸은 장치가 꺼내 갈 때 금방 비고, 명령 번호는 host가 결과를 거둘 때까지 가장 오래 쓰이며, CQ 칸은 장치가 결과를 쓸 때부터 CQ doorbell까지 쓰인다](/images/blog/modern-recipes/diagrams/part11-07-command-life.svg)

SQ의 칸은 금방 빕니다. 그래서 "SQ에 빈칸이 있으면 더 넣는다"고만 하면 장치 안에 명령이 얼마든지 쌓입니다. 그 결과가 한꺼번에 끝나면 CQ가 모자랍니다. 이것을 막으려면 **명령 번호를 정해진 개수만 만들고, 번호가 없으면 넣지 않습니다.**

번호의 개수는 링의 칸 수보다 하나 적게 합니다. 링은 head와 tail이 같으면 비었다고 보므로, 칸을 다 채우면 빈 것과 구분되지 않습니다. 번호가 칸보다 하나 적으면 SQ도 CQ도 가득 찰 수 없어 검사가 하나로 끝납니다.

## 큐 한 쌍 만들기

host가 쓰는 코드 전부입니다. 칸은 8개, 번호는 7개입니다.

```c title="qpair.h"
/* qpair.h - host side of one submission/completion queue pair */
#include <stdatomic.h>
#include <stdint.h>

#define DEPTH 8                          /* slots in each ring */
#define NTAGS (DEPTH - 1)                /* commands in flight, at most */

struct sqe { uint16_t cid; uint32_t arg; };
struct cqe { uint32_t result; uint16_t cid; _Atomic uint16_t status; };   /* bit 0: phase */

struct qpair {
    struct sqe sq[DEPTH];                /* host writes, device reads */
    struct cqe cq[DEPTH];                /* device writes, host reads */
    _Atomic uint32_t sq_db, cq_db;       /* doorbell registers in the device */
    unsigned sq_tail, cq_head, phase;    /* the rest is known to the host only */
    unsigned free_tags;                  /* one bit per command number */
    void *ctx[NTAGS];                    /* who asked for this command */
};

static void qp_init(struct qpair *q)
{
    *q = (struct qpair){ .phase = 1, .free_tags = (1u << NTAGS) - 1 };
}

/* Returns -1 when all numbers are in use: call qp_poll() first. */
static int qp_submit(struct qpair *q, uint32_t arg, void *ctx)
{
    if (!q->free_tags)
        return -1;
    unsigned tag = (unsigned)__builtin_ctz(q->free_tags);
    q->free_tags &= ~(1u << tag);
    q->ctx[tag] = ctx;
    q->sq[q->sq_tail] = (struct sqe){ (uint16_t)tag, arg };
    q->sq_tail = (q->sq_tail + 1) % DEPTH;
    return 0;
}

static void qp_kick(struct qpair *q)
{
    atomic_store_explicit(&q->sq_db, q->sq_tail, memory_order_release);
}

/* Returns the number of completions, or -1 if the device named an idle command. */
static int qp_poll(struct qpair *q, void (*done)(void *ctx, uint32_t result))
{
    int n = 0;
    for (;; n++) {
        struct cqe *e = &q->cq[q->cq_head];
        if ((atomic_load_explicit(&e->status, memory_order_acquire) & 1) != q->phase)
            break;                       /* the device has not written this slot yet */
        unsigned tag = e->cid;
        uint32_t result = e->result;
        if (tag >= NTAGS || (q->free_tags >> tag & 1))
            return -1;
        q->free_tags |= 1u << tag;
        if (++q->cq_head == DEPTH) {
            q->cq_head = 0;
            q->phase ^= 1;
        }
        done(q->ctx[tag], result);
    }
    if (n)
        atomic_store_explicit(&q->cq_db, q->cq_head, memory_order_release);
    return n;
}
```

읽을 때 네 곳을 봅니다.

1. **`qp_submit()`은 doorbell을 치지 않습니다.** 여러 개를 쓴 뒤 `qp_kick()`을 한 번 부릅니다. doorbell에는 명령의 개수가 아니라 새 tail을 씁니다.
2. **빈 번호 목록 `free_tags`가 유일한 문지기입니다.** SQ가 찼는지 따로 보지 않습니다. 꺼내 가지 않은 명령도 번호를 하나씩 쥐고 있어서, SQ에 8개가 쌓일 수 없습니다.
3. **`qp_poll()`은 번호부터 의심합니다.** 걸어 두지 않은 번호가 돌아오면 -1을 돌려줍니다. 큐가 어긋난 것이므로 계속 쓰지 않고 장치를 초기화해야 합니다.
4. **결과를 다 읽은 뒤에 CQ doorbell을 칩니다.** 그 전에 치면 읽는 도중에 장치가 칸을 덮을 수 있습니다.

phase bit는 이렇게 동작합니다. 장치는 첫 바퀴의 모든 칸에 1을, 다음 바퀴에는 0을 씁니다. host도 링의 끝을 지날 때마다 기대하는 값을 뒤집습니다. 값이 다르면 지난 바퀴에 쓴 칸입니다. 덕분에 host는 읽은 칸을 지울 필요가 없습니다. 대신 **처음에는 CQ를 0으로 지워 두어야 합니다.** 큐를 다시 만들 때 예전 내용이 남아 있으면 그것을 새 결과로 읽습니다.

### 장치를 스레드로 흉내 내서 돌립니다

시험용 장치는 명령을 16개까지 품고 아무 순서로나 끝냅니다. 링의 칸보다 많이 품게 한 것은 일부러입니다. SQ의 빈칸만 세는 코드라면 이런 장치에 칸 수보다 많은 명령이 걸립니다. 번호 7개로 막은 이 코드는 7개를 넘기지 않습니다. host는 요청마다 인자의 두 배가 돌아왔는지 확인합니다.

<details>
<summary>demo.c 전체</summary>

```c title="demo.c"
/* demo.c - a device in a thread, and a host that checks every answer */
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include "qpair.h"

#define UNITS 16                         /* commands the device works on at once */

static struct qpair q;
static atomic_int stop;
static unsigned total, burst, finished, wrong, doorbells;
static uint32_t *asked;                  /* asked[i] is the argument of request i */

static void *device(void *unused)
{
    struct sqe busy[UNITS];
    unsigned n = 0, head = 0, tail = 0, phase = 1, seed = 1;
    while (!atomic_load(&stop)) {
        if (n < UNITS && head != atomic_load_explicit(&q.sq_db, memory_order_acquire)) {
            busy[n++] = q.sq[head];      /* the slot is free from here on */
            head = (head + 1) % DEPTH;
            continue;
        }
        if (!n || (tail + 1) % DEPTH == atomic_load_explicit(&q.cq_db, memory_order_acquire))
            continue;                    /* nothing to do, or CQ full */
        seed = seed * 1103515245u + 12345u;
        unsigned pick = (seed >> 16) % n;          /* finish in any order */
        q.cq[tail].result = busy[pick].arg * 2;
        q.cq[tail].cid = busy[pick].cid;
        atomic_store_explicit(&q.cq[tail].status, phase, memory_order_release);
        busy[pick] = busy[--n];
        if (++tail == DEPTH) { tail = 0; phase ^= 1; }
    }
    return unused;
}

static void done(void *ctx, uint32_t result)
{
    wrong += result != *(uint32_t *)ctx * 2;
    finished++;
}

int main(int argc, char **argv)
{
    total = argc > 1 ? (unsigned)atoi(argv[1]) : 1000;
    burst = argc > 2 ? (unsigned)atoi(argv[2]) : 1;
    asked = malloc(total * sizeof *asked);
    pthread_t t;
    qp_init(&q);
    if (!asked || pthread_create(&t, NULL, device, NULL))
        return 2;

    unsigned sent = 0, waiting = 0, idle = 0;
    int got = 0;
    while (finished < total && got >= 0 && idle < 100000000) {
        while (sent < total && waiting < burst) {
            asked[sent] = sent + 1;
            if (qp_submit(&q, asked[sent], &asked[sent]))
                break;
            sent++;
            waiting++;
        }
        if (waiting == burst || (waiting && sent == total)) {
            qp_kick(&q);
            doorbells++;
            waiting = 0;
        }
        got = qp_poll(&q, done);
        idle = got ? 0 : idle + 1;
    }
    atomic_store(&stop, 1);
    pthread_join(t, NULL);
    printf("sent %u finished %u wrong %u SQ doorbells %u%s\n", sent, finished, wrong, doorbells,
           got < 0 ? "  idle command completed" : finished < total ? "  STUCK" : "");
    free(asked);
    return finished != total || wrong;
}
```

</details>

첫 인자는 명령의 수, 둘째 인자는 doorbell 한 번에 묶을 명령의 수입니다.

```bash
cc -std=c11 -O2 -Wall -Wextra -o demo demo.c -lpthread
./demo 1000000 1
./demo 1000000 4
```

```text
sent 1000000 finished 1000000 wrong 0 SQ doorbells 1000000
sent 1000000 finished 1000000 wrong 0 SQ doorbells 250000
```

백만 개가 모두 제 짝을 찾았고, 넷씩 묶자 doorbell이 4분의 1이 됐습니다. 같은 코드를 `-fsanitize=thread`로 빌드해 20만 개를 돌렸을 때도 경고가 없었습니다. 이 검사는 두 스레드가 순서 약속 없이 같은 메모리를 건드리는지 찾아 줍니다.

## 한 줄씩 망가뜨려 봅니다

드라이버에서 이 구조가 틀리면 대개 "멈췄다"로만 보입니다. 어느 줄이 빠졌을 때 어떻게 멈추는지 미리 봐 두면 찾기 쉽습니다. 아래 스크립트는 `sed`로 한 줄을 바꾼 사본을 만들어 1,002개를 돌립니다.

```bash title="faults.sh"
try() {   # name, sed script for qpair.h, sed script for demo.c, burst
    mkdir -p bug
    sed "$2" qpair.h > bug/qpair.h
    sed "$3" demo.c > bug/demo.c
    cc -std=c11 -O2 -o bug/demo bug/demo.c -lpthread && printf '%-15s' "$1" && ./bug/demo 1002 "$4"
}
try "correct"        ''                                          ''                                  4
try "no phase flip"  '/phase ^= 1/d'                             ''                                  4
try "number in turn" 's/unsigned tag = (unsigned).*/static unsigned next; unsigned tag = next++ % NTAGS;/' '' 4
try "no CQ doorbell" '/if (n)/d; /&q->cq_db, q->cq_head/d'       ''                                  4
try "no last kick"   ''                                          's/ || (waiting && sent == total)//' 4
try "burst 8"        ''                                          ''                                  8
```

```text
correct        sent 1002 finished 1002 wrong 0 SQ doorbells 251
no phase flip  sent 11 finished 9 wrong 1 SQ doorbells 2  idle command completed
number in turn sent 40 finished 16 wrong 6 SQ doorbells 10  idle command completed
no CQ doorbell sent 14 finished 7 wrong 0 SQ doorbells 3  STUCK
no last kick   sent 1002 finished 1000 wrong 0 SQ doorbells 250  STUCK
burst 8        sent 7 finished 0 wrong 0 SQ doorbells 0  STUCK
```

`STUCK`은 host가 오래 기다려도 결과가 오지 않았다는 뜻입니다. 스레드의 순서에 따라 둘째와 셋째 줄은 실행할 때마다 다릅니다. 둘째 줄은 8개가 끝난 뒤 `STUCK`으로 끝나기도 합니다. 셋째 줄은 백 번 돌렸을 때 아홉 번은 아무 문제 없이 1,002개를 끝냈습니다. 한 번 성공했다고 맞는 코드는 아닙니다.

| 바꾼 것 | 무슨 일이 생겼나 | 드라이버에서 보이는 모습 |
|---|---|---|
| phase를 뒤집지 않음 | 둘째 바퀴에서 지난 결과를 새것으로 읽음. 장치가 그 칸을 먼저 새로 썼다면 거꾸로 새 결과를 지난 것으로 봄 | 링을 한 바퀴 돈 직후부터 엉뚱한 결과. 또는 칸 수와 같은 8개가 끝난 뒤 멈춤 |
| 번호 7개를 차례로 돌려 쓰고, 비었는지 보지 않음 | 아직 끝나지 않은 명령과 같은 번호가 나감. 둘이 번호 하나를 쓰므로 `free_tags`가 덜 줄어 7개보다 많이 걸리기도 함 | 결과가 다른 요청에 붙음. 먼저 낸 명령이 늦게 끝날 때만 |
| CQ doorbell을 빼먹음 | 장치는 CQ가 찼다고 보고 기다림 | 정확히 칸 수 - 1개, 여기서는 7개가 끝난 뒤 멈춤 |
| 남은 명령에 doorbell을 안 침 | 넷이 모이기를 기다리다 끝남 | 마지막 몇 개만 끝나지 않음 |
| 번호보다 크게 묶음 | 번호 7개를 다 쓰고 8번째를 기다림 | 하나도 시작하지 않음 |

SQ의 칸 번호를 그대로 명령 번호로 쓰는 것도 `number in turn`과 같은 실수입니다. 칸은 링이 한 바퀴 돌면 다시 쓰이지만, 그 칸에 있던 명령은 아직 끝나지 않았을 수 있습니다.

멈출 때까지 끝난 개수가 단서입니다. **칸 수보다 하나 적으면 CQ doorbell부터, 칸 수와 같으면 phase부터 봅니다.** 여기서는 7개와 8개입니다. 마지막 두 줄은 doorbell을 묶는 순간 따라오는 문제입니다. 묶음을 채우지 못했을 때 언제 칠지를 함께 정해야 합니다. 더 넣을 것이 없거나 번호가 떨어지면 바로 치는 것이 안전합니다.

`idle command completed`가 모든 어긋남을 잡지는 못합니다. 지난 결과의 번호가 마침 다시 쓰이고 있으면 검사를 통과해 `wrong`이 됩니다. Linux NVMe 드라이버는 그래서 16비트 CID의 위쪽 4비트에 재사용 횟수를 넣고, 다르면 `genctr mismatch`를 로그에 남깁니다([`nvme.h`](https://github.com/torvalds/linux/blob/v6.12/drivers/nvme/host/nvme.h#L575-L608)). 4비트이므로 이것도 16번마다 같은 값이 돌아옵니다.

## 실제 드라이버로 옮깁니다

위 코드의 규칙은 그대로이고, 스레드 사이의 약속을 장치와의 약속으로 바꿉니다.

| 이 글의 코드 | Linux 드라이버 |
|---|---|
| `struct qpair` 안의 배열 | `dma_alloc_coherent()`로 받은 메모리. 큐를 만들 때 이 메모리의 DMA 주소와 칸 수를 장치에 알려 줌 |
| `struct sqe`, `struct cqe` | 장치가 정한 형식. 이 글의 구조체는 설명용이고, NVMe는 명령 한 칸이 64바이트, 결과 한 칸이 16바이트([`core.c:5028`](https://github.com/torvalds/linux/blob/v6.12/drivers/nvme/host/core.c#L5028), [`nvme.h:2018`](https://github.com/torvalds/linux/blob/v6.12/include/linux/nvme.h#L2018)) |
| doorbell에 release로 쓰기 | `writel()`. 앞서 쓴 명령이 장치에 먼저 보이도록 기다려 줌 |
| status를 acquire로 읽기 | `READ_ONCE()`로 읽고 `dma_rmb()`. 그 뒤에 나머지를 읽음 |
| `uint16_t`, `uint32_t` | `__le16`, `__le32`. 장치의 바이트 순서에 맞춤 |
| 한 스레드가 씀 | 여러 CPU가 같은 SQ에 넣으면 lock |

`writel_relaxed()`에는 기다려 주는 보장이 없습니다. 이것으로 doorbell을 친다면 앞에 `wmb()`를 둡니다(커널 문서 [`memory-barriers.txt`](https://github.com/torvalds/linux/blob/v6.12/Documentation/memory-barriers.txt#L2559-L2600)). `dma_rmb()`를 빼면 어떤 일이 생기는지는 [다음 편의 실험](/blog/embedded/modern-recipes/part11-08-dma-completion#phase를-본-뒤-payload를-읽을-때-barrier가-필요한-이유)에 있습니다.

장치가 답하지 않을 때도 정해야 합니다. 시간이 지났다고 번호를 바로 되돌려 쓰면 안 됩니다. 장치가 그 명령을 아직 쥐고 있다가 늦게 끝내면, 이미 다른 용도로 쓰는 버퍼에 DMA가 들어옵니다. 명령을 취소했다는 확인을 받거나 장치를 초기화한 뒤에 번호와 버퍼를 돌려받습니다. Linux NVMe 드라이버도 첫 시간 초과에는 취소 명령(abort)을 보내고 타이머를 다시 걸 뿐, 번호를 돌려받지 않습니다. 그래도 끝나지 않으면 컨트롤러를 끄고 초기화합니다([`pci.c:1316-1443`](https://github.com/torvalds/linux/blob/v6.12/drivers/nvme/host/pci.c#L1316-L1443)).

### Linux NVMe 드라이버는 같은 일을 이렇게 합니다

v6.12의 드라이버에도 SQ가 찼는지 보는 코드가 없습니다. 큐를 등록할 때 번호의 개수를 칸 수 - 1 이하로 정하기 때문입니다([`pci.c:2598`](https://github.com/torvalds/linux/blob/v6.12/drivers/nvme/host/pci.c#L2598), [`core.c:4612`](https://github.com/torvalds/linux/blob/v6.12/drivers/nvme/host/core.c#L4612)). 번호를 나눠 주는 일은 블록 계층이 합니다. 이 글의 `free_tags`와 같은 역할입니다.

doorbell을 묶는 규칙은 다음 함수에 있습니다([`pci.c:471-486`](https://github.com/torvalds/linux/blob/v6.12/drivers/nvme/host/pci.c#L471-L486)).

```c
static inline void nvme_write_sq_db(struct nvme_queue *nvmeq, bool write_sq)
{
	if (!write_sq) {
		u16 next_tail = nvmeq->sq_tail + 1;

		if (next_tail == nvmeq->q_depth)
			next_tail = 0;
		if (next_tail != nvmeq->last_sq_tail)
			return;
	}

	if (nvme_dbbuf_update_and_check_event(nvmeq->sq_tail,
			nvmeq->dbbuf_sq_db, nvmeq->dbbuf_sq_ei))
		writel(nvmeq->sq_tail, nvmeq->q_db);
	nvmeq->last_sq_tail = nvmeq->sq_tail;
}
```

`write_sq`는 "이번 묶음의 마지막인가"입니다. 마지막이 아니면 그냥 돌아가되, 다음 칸이 지난번 doorbell의 위치라면 링이 다 찬 것이므로 칩니다. 앞에서 `burst 8`이 멈춘 문제를 이렇게 피합니다. 묶음이 중간에 끊기면 블록 계층이 `nvme_commit_rqs()`를 불러 남은 것을 알립니다. `no last kick`에 대한 답입니다. `dbbuf`가 붙은 함수는 주로 가상 NVMe 장치에서 doorbell을 더 줄이는 기능(shadow doorbell)이고, 지원하지 않는 장치에서는 늘 참을 돌려줍니다. 다음 절의 숫자를 읽을 때 이 함수가 중요합니다.

## NVMe에서 doorbell은 몇 번 치는가

QEMU의 NVMe에서 셌습니다. 4 KB 읽기 4,096개를 CPU 0에서 냈습니다. 아래 명령은 장치를 읽기만 합니다. `--rw`를 쓰기로 바꾸면 디스크의 내용이 지워지므로 바꾸지 않습니다. 표의 숫자는 장치에 실제로 도착한 doorbell 쓰기입니다.

```bash
fio --name=qd1 --filename=/dev/nvme0n1 --direct=1 --rw=randread --bs=4k \
    --ioengine=io_uring --number_ios=4096 --cpus_allowed=0 --size=128m \
    --norandommap --randrepeat=1 --iodepth=1
# qd32: --iodepth=32
# qd32b: --iodepth=32 --iodepth_batch_submit=32 --iodepth_batch_complete_min=32
```

| fio 설정 | SQ doorbell | CQ doorbell | 명령 수 ÷ SQ doorbell |
|---|---:|---:|---:|
| iodepth=1 | 4,096 | 4,096 | 1 |
| iodepth=32 | 153 | 140 | 약 27 |
| iodepth=32, 32개씩 제출 | 128 | 133 | 32 |

둘째 줄을 "깊이를 늘리니 27개씩 묶였다"고 읽기 쉽습니다. 그렇지 않습니다. fio는 깊이가 32여도 한 번에 하나씩 제출합니다. `iodepth_batch_submit`의 기본값이 1이기 때문입니다([`options.c`](https://github.com/axboe/fio/blob/fio-3.39/options.c#L2285-L2297)). 드라이버에게는 명령마다 "이번 묶음의 마지막"이므로 매번 doorbell을 치려 합니다.

줄인 것은 **shadow doorbell**입니다. 드라이버는 새 tail을 host 메모리에도 적어 두고, 장치가 아직 앞의 명령을 처리하고 있으면 `writel()`을 건너뜁니다([`pci.c:352-381`](https://github.com/torvalds/linux/blob/v6.12/drivers/nvme/host/pci.c#L352-L381)). QEMU는 명령을 하나 처리할 때마다 메모리의 tail을 다시 읽으므로, doorbell이 없어도 새 명령을 찾습니다([`ctrl.c`](https://github.com/qemu/qemu/blob/v11.1.3/hw/nvme/ctrl.c#L7983-L7986)). 깊이가 1이면 장치가 늘 쉬고 있어서 매번 쳐야 합니다. 이 게스트에서 기능이 켜져 있던 것은 QEMU의 trace event `pci_nvme_update_sq_eventidx`로 확인했습니다. 다만 이 원인은 소스를 읽고 얻은 것입니다. 기능을 끄고 다시 세어 보지는 않았습니다. 둘째 줄의 값은 반복하면 조금씩 달라집니다.

정말로 묶은 것은 셋째 줄뿐입니다. 32개를 한 번에 제출하니 4,096 ÷ 32 = 128번입니다. CQ doorbell은 조금 다릅니다. 드라이버는 와 있는 결과를 모두 거둔 뒤 한 번만 치므로, 깊이를 늘리면 shadow doorbell이 없어도 줄어들 수 있습니다.

**shadow doorbell이 없는 장치에서 SQ doorbell을 줄이려면 깊이가 아니라 한 번에 제출하는 수를 늘립니다.** 직접 만드는 FPGA도 이 기능을 넣지 않으면 그런 장치입니다. 장치가 지원하는지는 `nvme id-ctrl -H /dev/nvme0`의 `oacs` 아래 Doorbell Buffer Config 줄로 봅니다.

## 깊이는 얼마로 할까

필요한 깊이는 초당 명령 수에 명령 하나의 시간을 곱한 값입니다. 명령 하나가 40 µs 걸리는 장치에서 초당 20만 개를 처리하려면 평균 200,000 × 0.00004 = 8개가 늘 걸려 있어야 합니다. 칸이 8개면 번호가 7개라 모자랍니다. 다음 크기인 16으로 잡습니다.

장치가 받아 주는 한계도 있습니다. NVMe 장치는 큐의 최대 칸 수를 레지스터(`CAP.MQES`, 최대 칸 수 - 1)로 알려 줍니다. Linux는 이 최대와 모듈 인자 `io_queue_depth`(기본 1024) 가운데 작은 쪽을 씁니다([`pci.c:2563`](https://github.com/torvalds/linux/blob/v6.12/drivers/nvme/host/pci.c#L2563-L2564)). 더 깊은 값을 원해도 장치가 허락하는 만큼만 됩니다.

장치가 동시에 처리하는 수보다 훨씬 깊게 하면 처리량은 늘지 않고 SQ에서 기다리는 시간만 늘어납니다. 두 배씩 늘려 재 보고, 처리량이 멈추는 곳에서 그만둡니다.

여러 CPU가 명령을 낸다면 깊이보다 큐의 수를 먼저 늘립니다. NVMe는 큐 쌍을 여러 개 둘 수 있습니다. 위 게스트에서 Linux는 CPU 4개에 I/O 큐를 하나씩 만들었고 인터럽트도 따로였습니다. 한 CPU가 자기 큐에만 넣으면 lock을 두고 다툴 일이 거의 없습니다. 큐의 lock 자체는 남아 있습니다.

## io_uring — 커널이 장치 역할을 합니다

io_uring은 같은 구조를 프로그램과 커널 사이에 둡니다. SQ에 요청을 쓰고 `io_uring_submit()`으로 알립니다. doorbell 자리에 시스템 콜이 있는 셈입니다. 아래 프로그램은 4 KB 읽기 8개를 한 번에 제출합니다. 흐름을 보이려고 오류 검사를 줄인 것이므로 서비스에 그대로 쓰지 않습니다.

```c title="uring_read.c"
#define _GNU_SOURCE
#include <fcntl.h>
#include <liburing.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

#define N 8

int main(void)
{
	struct io_uring ring;
	int fd = open("/dev/nvme0n1", O_RDONLY | O_DIRECT);
	if (fd < 0) { perror("open"); return 1; }
	if (io_uring_queue_init(64, &ring, 0) < 0) { perror("queue_init"); return 1; }
	printf("sq entries=%u cq entries=%u\n", ring.sq.ring_entries, ring.cq.ring_entries);

	void *buf[N];
	for (int i = 0; i < N; i++) {
		if (posix_memalign(&buf[i], 4096, 4096)) return 1;
		struct io_uring_sqe *sqe = io_uring_get_sqe(&ring);
		io_uring_prep_read(sqe, fd, buf[i], 4096, (off_t)i * 65536);   /* 64 KB apart: not adjacent */
		io_uring_sqe_set_data64(sqe, i);
	}
	printf("submitted %d in one io_uring_submit()\n", io_uring_submit(&ring));

	for (int i = 0; i < N; i++) {
		struct io_uring_cqe *cqe;
		io_uring_wait_cqe(&ring, &cqe);
		printf("cqe user_data=%llu res=%d\n",
		       (unsigned long long)io_uring_cqe_get_data64(cqe), cqe->res);
		io_uring_cqe_seen(&ring, cqe);
	}
	io_uring_queue_exit(&ring);
	return 0;
}
```

`gcc -O2 -Wall -o uring_read uring_read.c -luring`로 빌드해 `taskset -c 0`으로 돌린 결과와, 그동안 QEMU가 기록한 NVMe doorbell입니다.

```text
sq entries=64 cq entries=128
submitted 8 in one io_uring_submit()
cqe user_data=0 res=4096
cqe user_data=1 res=4096
cqe user_data=2 res=4096
cqe user_data=3 res=4096
cqe user_data=4 res=4096
cqe user_data=6 res=4096
cqe user_data=5 res=4096
cqe user_data=7 res=4096
# QEMU trace
pci_nvme_mmio_doorbell_sq sqid 1 new_tail 86
pci_nvme_mmio_doorbell_cq cqid 1 new_head 84
pci_nvme_mmio_doorbell_cq cqid 1 new_head 86
```

- 8개를 냈는데 SQ doorbell은 한 번입니다. io_uring이 묶어 내려보냈고 NVMe 드라이버가 마지막에만 쳤습니다.
- 6번이 5번보다 먼저 끝났습니다. `user_data`가 이 글의 명령 번호 역할을 합니다.
- CQ가 128개로 SQ의 두 배입니다([`io_uring.c:3552`](https://github.com/torvalds/linux/blob/v6.12/io_uring/io_uring.c#L3552)). io_uring은 SQ의 칸 수로 걸어 둔 요청의 수를 막지 않습니다. 커널이 요청을 가져가면 SQ가 비어 더 넣을 수 있으므로, 거두지 않은 요청의 수는 프로그램이 세어야 합니다. 앞의 그림과 같은 문제입니다. CQ가 넘쳤을 때는 다릅니다. 커널이 넘친 결과를 따로 보관했다가 자리가 나면 CQ에 넣습니다(`IORING_FEAT_NODROP`). 보관할 메모리마저 없을 때만 버리고, 링의 `overflow` 값은 이렇게 버린 수만 셉니다([`io_uring.c:725-763`](https://github.com/torvalds/linux/blob/v6.12/io_uring/io_uring.c#L725-L763)). 이 값이 0이라고 CQ가 넘친 적이 없는 것은 아닙니다.

읽는 위치를 연속으로 바꾸면 NVMe SQ의 tail은 1만 움직였습니다. 블록 계층이 이웃한 읽기 8개를 32 KB 명령 하나로 합쳤기 때문입니다. 장치가 받은 명령의 수를 셀 때는 프로그램이 낸 수와 다를 수 있다는 점을 기억합니다.

## Xilinx XDMA는 무엇이 다른가

XDMA는 PCIe와 FPGA 사이에서 DMA를 해 주는 Xilinx의 IP입니다. 여기에도 host 메모리에 만든 작업 목록이 있지만 링이 아니라 **연결 리스트**입니다. 다음 작업의 위치가 칸 번호가 아니라 주소로 적혀 있습니다. Xilinx의 [`dma_ip_drivers`](https://github.com/Xilinx/dma_ip_drivers) 저장소(커밋 `a918c51`)에 있는 [`libxdma.h`](https://github.com/Xilinx/dma_ip_drivers/blob/a918c51/XDMA/linux-kernel/xdma/libxdma.h)의 구조체입니다.

```c
struct xdma_desc {
	u32 control;
	u32 bytes;		/* transfer length in bytes */
	u32 src_addr_lo;	/* source address (low 32-bit) */
	u32 src_addr_hi;	/* source address (high 32-bit) */
	u32 dst_addr_lo;	/* destination address (low 32-bit) */
	u32 dst_addr_hi;	/* destination address (high 32-bit) */
	/*
	 * next descriptor in the single-linked list of descriptors;
	 * this is the PCIe (bus) address of the next descriptor in the
	 * root complex memory
	 */
	u32 next_lo;		/* next desc address (low 32-bit) */
	u32 next_hi;		/* next desc address (high 32-bit) */
} __packed;
```

| | SQ·CQ | XDMA 드라이버 |
|---|---|---|
| 다음 작업 | 다음 칸 | `next_lo`, `next_hi`의 주소 |
| 시작 | doorbell에 새 tail | 첫 descriptor의 주소를 레지스터에 쓰고 control의 RUN 비트를 켬 |
| 완료 | CQ에 번호와 결과 | 끝난 descriptor의 개수. 레지스터에서 읽거나(인터럽트) 메모리로 받음(폴링) |
| 어울리는 일 | 짧은 명령이 끝없이 들어옴 | 큰 데이터를 조각 여러 개로 나눠 한 번에 옮김 |

그래서 XDMA에 "tail을 doorbell에 쓴다"는 코드는 맞지 않습니다. 완료가 개수로 오므로 끝나는 순서도 목록의 순서와 같습니다. 짧은 명령을 여러 엔진에 뿌리고 끝난 순서대로 받고 싶다면, XDMA로는 데이터만 옮기고 SQ와 CQ는 FPGA 안에 직접 만드는 구성을 생각해 볼 수 있습니다.

## 자주 보는 함정

> SQ에 빈칸이 있으니 더 넣어도 된다

SQ의 칸은 장치가 꺼내 가면 빕니다. 걸어 둔 명령의 수는 번호로 셉니다. NVMe 장치라면 CQ가 찼을 때 기다리지만, 직접 만든 FPGA 로직이 그 검사를 빠뜨렸다면 읽지 않은 결과를 덮습니다.

> 제출이 끝났는데 doorbell을 치지 않았다

평소에는 다음 명령이 밀어 주므로 드러나지 않고, 일이 끊기는 마지막에만 멈춥니다. 시험할 때 묶음의 크기로 나누어떨어지지 않는 수를 씁니다. 1,000개를 넷씩 묶으면 이 버그는 보이지 않습니다.

> 큐를 다시 만들면서 CQ를 지우지 않았다

host가 기대하는 첫 phase는 1인데, 예전 내용에 1이 남아 있으면 새 결과로 읽습니다. Linux NVMe 드라이버도 큐를 초기화할 때 CQ를 0으로 채웁니다.

> 여러 스레드가 lock 없이 같은 SQ에 넣는다

`free_tags`와 `sq_tail`을 동시에 고치면 같은 번호나 같은 칸을 둘이 씁니다. 큐를 나누거나 제출 전체를 lock으로 감쌉니다. 거두는 쪽도 `free_tags`를 고치므로 같은 lock 안에 있어야 합니다.

## 정리

- 명령 번호의 개수를 링의 칸 수 - 1로 두고, 번호가 없으면 넣지 않습니다. SQ와 CQ가 모두 넘치지 않습니다.
- 번호는 결과를 거둔 뒤에 돌려받습니다. 비었는지 보지 않고 차례로 돌려 쓰지 않습니다. SQ의 칸 번호도 마찬가지입니다.
- doorbell을 묶는다면 더 넣을 것이 없거나 번호가 떨어졌을 때 바로 칩니다. 깊이만 늘려서는 SQ doorbell이 줄지 않습니다. 이 글의 QEMU에서 줄어든 것은 shadow doorbell 덕분입니다.
- 멈췄다면 끝난 개수를 봅니다. 0개면 SQ doorbell, 칸 수 - 1개면 CQ doorbell, 칸 수와 같으면 phase, 마지막 몇 개만 남았다면 남은 묶음입니다.
- XDMA는 링이 아니라 연결 리스트이고, 시작과 완료를 알리는 방법이 다릅니다.

다음 편은 [11-08: DMA Completion](/blog/embedded/modern-recipes/part11-08-dma-completion)입니다. 여기서는 CQ를 계속 들여다봤지만, 다음 편은 인터럽트로 받을 때와 들여다볼 때의 비용을 비교합니다.

## 관련 항목

- [11-06: Mailbox Protocol](/blog/embedded/modern-recipes/part11-06-mailbox) — 명령이 하나씩이면 충분할 때의 더 단순한 구조
- [11-09: PCIe Streaming](/blog/embedded/modern-recipes/part11-09-pcie-streaming) — doorbell을 묶고 큐를 나눴을 때 처리량이 얼마나 달라지는지 계산
- [9-01: Lock-free Ring](/blog/embedded/modern-recipes/part9-01-lock-free-ring) — 링 하나의 head와 tail을 두 스레드가 안전하게 쓰는 법
- [7-11: UIO·VFIO](/blog/embedded/modern-recipes/part7-11-uio-vfio) — 커널 드라이버 없이 doorbell 레지스터에 접근하는 법
