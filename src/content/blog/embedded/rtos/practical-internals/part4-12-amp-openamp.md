---
title: "AMP와 OpenAMP — Heterogeneous SoC·RPMsg·remoteproc"
slug: "embedded/rtos/practical-internals/part4-12-amp-openamp"
date: 2026-05-07T09:44:00
description: "Cortex-M의 센서 값을 Linux로 보낼 때 전송은 성공했는데 상대가 받지 못하는 이유를 따라갑니다. open-amp 코드를 PC에서 실행해 메시지 하나의 경로를 확인하고, buffer 개수 정하기와 remoteproc 시작 순서, 증상별 확인 순서를 정리합니다."
series: "Practical RTOS Internals"
seriesOrder: 44
tags: [amp, openamp, heterogeneous, rpmsg, remoteproc]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **RPMsg의 전송 성공은 공유 메모리의 buffer에 넣었다는 뜻이고, 상대가 받았다는 뜻이 아닙니다.** 메시지가 사라지면 buffer, 알림, 주소를 차례로 확인합니다.

## 어떤 문제를 푸는가

한 칩에서 Linux는 Cortex-A core에, 센서를 읽는 RTOS는 Cortex-M core에 두는 구성이 있습니다. 화면과 네트워크는 Linux에 맡기고, 정해진 시각에 해야 하는 일은 M core가 따로 맡습니다. 이렇게 core마다 다른 OS를 돌리는 방식을 AMP(Asymmetric Multi-Processing)라고 합니다. OS 하나가 모든 core를 관리하는 SMP([4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos))와 달리, 두 OS는 ready list도 lock도 함께 쓰지 않습니다.

함께 쓰는 것이 없으니 센서 값을 넘기려면 메시지를 보내야 합니다. OpenAMP 프로젝트의 open-amp 라이브러리는 이때 쓰는 메시지 규약인 RPMsg를 구현합니다. 함께 쓰는 libmetal은 sleep, 메모리 접근, 인터럽트처럼 OS와 칩마다 다른 부분을 감싸, open-amp가 FreeRTOS에서도 OS 없는 보드에서도 같은 코드로 돌게 합니다. M core에서 `rpmsg_trysend()`를 불렀더니 보낸 길이 20이 돌아왔습니다. 그런데 Linux에는 아무것도 오지 않습니다. **성공했다는 메시지는 어디로 갔을까요.**

이 글은 5 ms마다 표본 하나를 보내는 센서를 예로 메시지 하나를 끝까지 따라갑니다. open-amp와 libmetal v2024.10.0, Linux v6.12 소스를 기준으로 하고, FreeRTOS의 task와 인터럽트를 써 봤으면 읽을 수 있습니다.

## 메시지 하나가 지나는 길

두 core는 메모리의 일부를 함께 봅니다. 그 안에 메시지를 담는 고정 크기 buffer 여러 개와, buffer 번호를 주고받는 **vring**이 있습니다. vring은 가상 머신용 장치 규격인 virtio에서 가져온 구조로, 방향마다 하나씩 둡니다.

![M core가 available ring에서 빈 buffer를 꺼내 표본을 쓰고 used ring에 넣은 뒤 mailbox를 울리면, Linux가 used ring을 읽고 callback을 부른 다음 buffer를 available ring에 돌려주는 순환](/images/blog/rtos/diagrams/part4-12-openamp-topology.svg)

번호순으로 읽으면 M core의 표본이 Linux로 가는 길입니다. 눈여겨볼 곳은 1번과 6번입니다. M core는 자기 buffer를 만들지 않고 **Linux가 미리 내준 빈 buffer를 채워 돌려줍니다.** virtio에서는 buffer를 내주는 쪽을 driver, 받아 쓰는 쪽을 device라고 부릅니다. available ring에는 driver만, used ring에는 device만 씁니다. Linux와 연결할 때는 Linux가 driver이고 M core가 device입니다. 메시지가 어느 방향으로 가도 이 역할은 바뀌지 않습니다. 그래서 Linux가 6번을 하지 않으면 M core는 곧 보낼 buffer가 없어집니다.

3번의 mailbox는 다른 core에 인터럽트를 보내는 하드웨어입니다. 내용은 모두 공유 메모리에 있고 mailbox는 "볼 것이 있다"고만 알립니다. **ring을 먼저 고치고 나서 울려야** 합니다. 반대로 하면 상대가 빈 ring을 보고 돌아갑니다. open-amp는 ring을 고친 뒤 port의 `notify` 함수를 부르므로 순서를 지킵니다. mailbox 레지스터를 직접 다루는 법은 [Modern Recipes 11-06](/blog/embedded/modern-recipes/part11-06-mailbox)에 있습니다.

5번에서 받는 쪽은 메시지의 목적지 번호를 보고 callback을 고릅니다. 이 번호와 callback을 묶은 것이 **endpoint**입니다. 한 core에 endpoint를 여러 개 두면 센서 값과 명령을 나눠 받을 수 있습니다. 양쪽 endpoint의 주소를 이름 하나로 묶은 연결은 **channel**이라고 합니다. M core가 이름을 붙여 endpoint를 만들면 open-amp가 이름과 주소를 Linux에 알리고, Linux는 그 이름으로 channel을 만듭니다.

## 표본을 바이트로 정한다

구조체를 그대로 보내면 두 컴파일러가 빈칸을 다르게 넣을 수 있습니다. 두 OS는 따로 빌드되므로 바이트 배치를 직접 정하는 편이 안전합니다. 표본 하나를 순서 번호 4바이트, 시각 4바이트, 16비트 값 여섯 개로 정하면 20바이트입니다.

```c title="sample.h"
#pragma once
#include <openamp/rpmsg.h>

struct sample { uint32_t seq, time_ms; int16_t axis[6]; };
enum { SAMPLE_BYTES = 20 };

static inline void put_le(unsigned char *p, uint32_t v, int bytes)
{
    for (int i = 0; i < bytes; i++) p[i] = (unsigned char)(v >> (8 * i));
}
static inline uint32_t get_le32(const unsigned char *p)
{
    return p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

/* 0 if queued, else a negative error. Count the failures, do not retry here. */
static inline int send_sample(struct rpmsg_endpoint *ept, const struct sample *s)
{
    unsigned char wire[SAMPLE_BYTES];
    put_le(wire, s->seq, 4);
    put_le(wire + 4, s->time_ms, 4);
    for (int i = 0; i < 6; i++) put_le(wire + 8 + 2 * i, (uint16_t)s->axis[i], 2);

    int sent = rpmsg_trysend(ept, wire, SAMPLE_BYTES);
    if (sent < 0) return sent;
    return sent == SAMPLE_BYTES ? 0 : RPMSG_ERR_BUFF_SIZE;
}
```

`rpmsg_trysend()`는 buffer가 없으면 기다리지 않고 음수를 돌려줍니다. 보내는 쪽은 실패한 횟수를 세고 다음 표본으로 넘어갑니다. **버린 표본에도 순서 번호를 매겨야** 받는 쪽이 번호가 건너뛴 만큼 잃었다는 것을 압니다.

## 실제 코드로 확인하기

open-amp에는 보드 없이도 도는 부분이 많습니다. ring과 buffer를 다루는 소스를 그대로 PC에서 컴파일하고, 한 프로그램 안에 보내는 쪽 `sensor`와 받는 쪽 `hub`를 만들었습니다. 방향마다 buffer는 4개입니다. macOS의 Apple clang 21.0.0에서 얻은 결과입니다.

```text
1 no peer yet    result -2003
2 normal         result 0, received 0 -> 1
3 hub is late    result 0 0 0 0 -2002 -2002, doorbells 4, received 4
  next sample    lost 2
4 wrong address  sent 20, received 0
5 600 bytes      sent 496, received 1, length 496
```

- **1. 상대 주소를 모릅니다.** `-2003`은 `RPMSG_ERR_PARAM`입니다. 목적지를 정하지 않고 만든 endpoint는 상대가 보낸 메시지나, 상대가 같은 이름의 endpoint를 만들며 보낸 알림에서 주소를 배웁니다. M core가 먼저 이름을 알린 channel에는 Linux가 알림을 되돌려 주지 않으므로, Linux 쪽에서 메시지를 한 번 먼저 보내야 합니다. `is_rpmsg_ept_ready()`로 확인합니다.
- **2. 넣은 것과 받은 것은 다릅니다.** 전송이 성공한 순간 받은 수는 0입니다. `hub`가 ring을 읽은 뒤에야 1이 됩니다.
- **3. buffer가 모두 나갔습니다.** `hub`가 늦는 동안 네 개를 채우고 다섯 번째부터 `-2002`, 즉 `RPMSG_ERR_NO_BUFF`입니다. 다음 표본이 도착하자 순서 번호로 두 개를 잃은 것을 알았습니다.
- **4. 받을 endpoint가 없습니다.** 1025번 주소로 보냈더니 **성공이 돌아왔고 메시지는 사라졌습니다.** open-amp의 받는 쪽은 주소에 맞는 endpoint가 없으면 아무 말 없이 buffer를 돌려줍니다. 처음 질문처럼 Linux가 받는다면 메시지는 똑같이 사라지지만 `dmesg`에 흔적이 남습니다. 이 차이는 아래에서 비교합니다.
- **5. 너무 깁니다.** buffer 512바이트에서 헤더 16바이트를 뺀 496바이트만 갔습니다. 헤더에는 보낸 주소와 받을 주소가 4바이트씩, 예약 4바이트, 길이와 flags가 2바이트씩 차례로 들어 있습니다. 반환값을 보낸 길이와 비교하지 않으면 잘린 것을 모릅니다.

3번에는 하나가 더 있습니다. mailbox는 네 번 울렸지만 `hub`는 **한 번 깨어나 네 개를 모두 읽었습니다.** 인터럽트 하나에 메시지 하나를 읽는 코드를 쓰면, 알림이 합쳐졌을 때 나머지가 ring에 남습니다. ring이 빌 때까지 읽어야 합니다.

이 실험에는 진짜 mailbox, 두 core의 cache, Linux가 없습니다. ring과 주소의 규칙은 확인할 수 있지만 전송 시간은 알 수 없습니다. 실제 두 core 사이의 전송은 실행하지 않았습니다.

<details>
<summary>실험 전체 코드와 빌드 방법</summary>

`sample.h`와 같은 폴더에 둡니다. 앞부분의 `port`가 보드마다 직접 채우는 함수들입니다.

```c title="two-cores.c"
/* Both ends of one RPMsg link in one process: a sensor core sends, a hub receives. */
#include <openamp/open_amp.h>
#include <stdio.h>
#include "sample.h"

#define BUFS 4                                  /* buffers per direction */
#define RING_BYTES 4096

struct end {
    struct virtio_device vdev;
    struct virtio_vring_info rings[2];
    struct rpmsg_virtio_device link;
};
static struct end hub, sensor;
static _Alignas(4096) unsigned char shm[2 * RING_BYTES + 2 * BUFS * RPMSG_BUFFER_SIZE];
static struct metal_io_region shm_io;
static struct rpmsg_virtio_shm_pool pool;
static uint8_t link_status;                     /* the hub sets it when it is ready */
static unsigned doorbells, received, lost, last_len;

/* The parts a board port supplies: status word, feature word, mailbox. */
static uint8_t get_status(struct virtio_device *v) { (void)v; return link_status; }
static void set_status(struct virtio_device *v, uint8_t s) { (void)v; link_status = s; }
static uint32_t get_features(struct virtio_device *v) { (void)v; return 1u << VIRTIO_RPMSG_F_NS; }
static void ring_bell(struct virtqueue *vq) { if (vq->vq_dev == &sensor.vdev) doorbells++; }
static const struct virtio_dispatch port = {
    .get_status = get_status, .set_status = set_status,
    .get_features = get_features, .notify = ring_bell,
};

static int start(struct end *e, unsigned int role)
{
    e->vdev.role = role;
    e->vdev.func = &port;
    e->vdev.vrings_num = 2;
    e->vdev.vrings_info = e->rings;
    for (int i = 0; i < 2; i++) {
        e->rings[i].info.vaddr = shm + i * RING_BYTES;
        e->rings[i].info.align = 64;
        e->rings[i].info.num_descs = BUFS;
        e->rings[i].io = &shm_io;
        e->rings[i].vq = virtqueue_allocate(BUFS);
    }
    return rpmsg_init_vdev(&e->link, &e->vdev, NULL, &shm_io, &pool);
}

/* What a mailbox handler or its worker does: read until the ring is empty. */
static void poll_end(struct end *e) { virtqueue_notification(e->link.rvq); }

static int on_message(struct rpmsg_endpoint *ept, void *data, size_t len,
                      uint32_t src, void *priv)
{
    static uint32_t next = 1;
    (void)ept; (void)src; (void)priv;
    received++;
    last_len = (unsigned)len;
    if (len == SAMPLE_BYTES) {
        uint32_t seq = get_le32(data);
        lost += seq - next;                     /* a gap means dropped samples */
        next = seq + 1;
    }
    return RPMSG_SUCCESS;
}
static int next_sample(struct rpmsg_endpoint *ept)
{
    static struct sample s;
    s.seq++;                                    /* counts even if it is dropped */
    s.time_ms += 5;
    return send_sample(ept, &s);
}

int main(void)
{
    static const metal_phys_addr_t base = 0;
    static struct rpmsg_endpoint rx, tx;
    static unsigned char big[600];

    metal_io_init(&shm_io, shm, &base, sizeof shm, -1U, 0, NULL);
    rpmsg_virtio_init_shm_pool(&pool, shm + 2 * RING_BYTES, 2 * BUFS * RPMSG_BUFFER_SIZE);
    if (start(&hub, RPMSG_HOST) || start(&sensor, RPMSG_REMOTE)) return 1;
    if (rpmsg_create_ept(&tx, &sensor.link.rdev, "imu", 1030, RPMSG_ADDR_ANY, on_message, NULL)) return 1;
    printf("1 no peer yet    result %d\n", next_sample(&tx));

    /* The hub opens its end and says hello, so the sensor learns its address. */
    if (rpmsg_create_ept(&rx, &hub.link.rdev, "imu", 1024, 1030, on_message, NULL)) return 1;
    rpmsg_trysend(&rx, "hi", 2);
    poll_end(&sensor);
    poll_end(&hub);

    received = lost = 0;
    printf("2 normal         result %d, received %u", next_sample(&tx), received);
    poll_end(&hub);
    printf(" -> %u\n", received);

    received = lost = doorbells = 0;
    printf("3 hub is late    result");
    for (int i = 0; i < 6; i++) printf(" %d", next_sample(&tx));
    poll_end(&hub);                             /* one wake-up for all of them */
    printf(", doorbells %u, received %u\n", doorbells, received);
    next_sample(&tx);
    poll_end(&hub);
    printf("  next sample    lost %u\n", lost);

    received = 0;
    printf("4 wrong address  sent %d", rpmsg_trysendto(&tx, big, 20, 1025));
    poll_end(&hub);
    printf(", received %u\n", received);

    received = 0;
    printf("5 600 bytes      sent %d", rpmsg_trysend(&tx, big, sizeof big));
    poll_end(&hub);
    printf(", received %u, length %u\n", received, last_len);
    return 0;
}
```

libmetal이 보드 쪽에 요구하는 두 가지를 채웁니다.

```c title="port.c"
/* Two things libmetal expects from the board's system layer. */
#include <metal/io.h>
#include <metal/sys.h>
struct metal_state _metal;
void metal_sys_io_mem_map(struct metal_io_region *io) { (void)io; }
```

원래는 CMake가 헤더의 빈칸을 채웁니다. 여기서는 필요한 파일만 직접 컴파일합니다.

```bash title="build.sh"
#!/bin/bash
# usage: ./build.sh <libmetal directory> <open-amp directory>
M=$1; A=$2
mkdir -p inc/metal && cp -R "$M/lib/." inc/metal/
# do by hand what libmetal's CMake configure step does to its headers
find inc/metal -name '*.h' -exec perl -pi -e '
  s/\@PROJECT_SYSTEM\@/generic/; s/\@PROJECT_PROCESSOR\@/generic/;
  s/\@PROJECT_MACHINE\@/template/; s/\@PROJECT_VERSION\w*\@/1/;
  s/\@PROJECT_(\w+)_UPPER\@/$1/;
  s/#cmakedefine HAVE_STDATOMIC_H/#define HAVE_STDATOMIC_H/; s/^#cmakedefine.*//;' {} +
cc -std=gnu11 -O1 -DMETAL_INTERNAL -DVQ_RX_EMPTY_NOTIFY=0 -DVIRTIO_DRIVER_SUPPORT=1 -DVIRTIO_DEVICE_SUPPORT=1 \
   -Iinc -I"$A/lib/include" -I"$A/lib/rpmsg" two-cores.c port.c inc/metal/io.c inc/metal/log.c \
   "$A"/lib/rpmsg/*.c "$A"/lib/virtio/*.c "$A"/lib/utils/*.c -o two-cores && ./two-cores
```

두 저장소를 받아 실행합니다.

```bash
git clone --depth 1 -b v2024.10.0 https://github.com/OpenAMP/libmetal.git
git clone --depth 1 -b v2024.10.0 https://github.com/OpenAMP/open-amp.git
chmod +x build.sh && ./build.sh libmetal open-amp
```

</details>

## Linux는 같은 실패를 다르게 다룬다

상대가 Linux라고 해서 양쪽이 open-amp를 쓰는 것은 아닙니다. Linux 커널에는 자체 RPMsg 구현이 있고, 두 구현은 공유 메모리의 형식만 맞춥니다. 실패를 알리는 방법은 다릅니다.

| 상황 | open-amp v2024.10.0 | Linux v6.12 |
|---|---|---|
| 받을 endpoint가 없음 | 조용히 버립니다. | `msg received with no recipient`를 커널 로그에 남기고 버립니다. |
| 메시지가 buffer보다 큼 | 잘라 보내고 짧은 길이를 돌려줍니다. | 보내지 않고 `-EMSGSIZE`를 돌려줍니다. |
| `trysend`에서 buffer가 없음 | `RPMSG_ERR_NO_BUFF` | `-ENOMEM` |
| 성공했을 때의 반환값 | 보낸 바이트 수 | 0 |

M core가 보낸 메시지가 사라졌다면 `dmesg`부터 봅니다. 받는 쪽이 Linux이므로 주소가 틀렸을 때 흔적이 남습니다. 반대 방향에서는 M core 쪽에 아무 기록도 없으니, 받는 callback에 횟수를 세는 변수를 둡니다.

## 기다리는 send를 어디에서 부를까

`rpmsg_send()`는 buffer가 없으면 생길 때까지 기다립니다. 헤더의 설명은 최대 15초이지만, 기본 동작은 1 ms를 쉬는 함수를 15,000번 부르는 것이라 실제 시간은 그 함수에 달려 있습니다. libmetal의 FreeRTOS용 구현은 `vTaskDelay()`를 적어도 1 tick 부릅니다. tick이 1000 Hz면 약 15초, 100 Hz면 한 번에 10 ms를 쉬므로 **약 150초**로 계산됩니다. OS 없이 쓰는 generic 구현은 쉬지 않고 바로 돌아와 거의 기다리지 않습니다. port가 `notify_wait_cb`를 등록했다면 이 횟수를 세지 않습니다. 그 함수가 성공만 돌려주면 **시간 제한 없이** 기다리므로, 포기할 때가 되면 오류를 돌려주도록 만들어야 합니다.

이 때문에 기다리는 `rpmsg_send()`를 **받는 callback 안에서 부르지 않습니다.** callback이 멈추면 뒤에 온 메시지를 읽지 못하고, buffer도 돌려주지 못합니다. 양쪽이 모두 이렇게 기다리면 서로의 buffer를 기다리다 함께 멈춥니다. callback이 mailbox ISR에서 바로 불리는 port라면 `vTaskDelay()`를 부르는 것부터 잘못입니다. callback에서는 값을 복사해 queue에 넣고, 답장은 task에서 보냅니다. 받은 `data`는 callback이 끝나면 다시 쓰이는 buffer이므로 주소만 보관해서도 안 됩니다.

받은 내용을 그대로 돌려주는 echo를 이 방식으로 쓰면 다음과 같습니다. FreeRTOS V11.2.0과 open-amp 헤더로 컴파일만 확인했습니다.

```c title="reply.c"
#include <string.h>
#include <openamp/rpmsg.h>
#include "FreeRTOS.h"
#include "queue.h"

struct request { uint32_t from; uint16_t len; unsigned char data[32]; };

QueueHandle_t requests;                         /* created before the endpoint */
volatile unsigned rx_dropped, tx_dropped;

/* For a port that calls back from a task; from an ISR use xQueueSendFromISR(). */
int on_request(struct rpmsg_endpoint *ept, void *data, size_t len,
               uint32_t src, void *priv)
{
    struct request r = { .from = src, .len = (uint16_t)len };
    (void)ept; (void)priv;
    if (len > sizeof r.data) { rx_dropped++; return RPMSG_SUCCESS; }
    memcpy(r.data, data, len);
    if (xQueueSend(requests, &r, 0) != pdTRUE) rx_dropped++;
    return RPMSG_SUCCESS;
}

void reply_task(void *arg)                      /* arg: the endpoint */
{
    struct rpmsg_endpoint *ept = arg;
    struct request r;
    for (;;) {
        xQueueReceive(requests, &r, portMAX_DELAY);
        if (rpmsg_trysendto(ept, r.data, r.len, r.from) != r.len) tx_dropped++;
    }
}
```

callback은 복사만 하고, 답장은 `reply_task()`가 맡습니다. 답장도 `rpmsg_trysendto()`로 보내 막히지 않게 하고, 버린 수를 받을 때와 보낼 때로 나눠 셉니다. `rx_dropped`가 늘면 queue가 짧거나 답장이 느린 것이고, `tx_dropped`가 늘면 상대가 buffer를 돌려주지 않는 것입니다.

## buffer는 몇 개가 필요할까

buffer 개수는 받는 쪽이 얼마나 오래 늦어도 되는지로 정합니다. 필요한 수는 초당 메시지 수에 받는 쪽이 가장 오래 멈추는 시간을 곱한 값보다 커야 합니다. 5 ms마다 보내면 초당 200개이므로 다음과 같이 계산됩니다.

| 한 방향의 buffer | 견디는 시간 | 512바이트 buffer의 메모리 |
|---|---|---|
| 16개 | 80 ms | 8 KB |
| 64개 | 320 ms | 32 KB |
| 256개 | 1,280 ms | 128 KB |

Linux v6.12는 vring 크기만큼, 한 방향에 최대 256개까지 만듭니다. vring 크기는 보통 M core 펌웨어 안의 resource table이 알려 줍니다. 더 견뎌야 하면 buffer를 늘리기 전에 묶어 보내는 방법을 봅니다. 20바이트 표본은 496바이트에 24개가 들어갑니다. 24개를 모으면 가장 오래된 표본이 115 ms 늦게 도착하므로, 이 지연을 받아들일 수 있을 때만 묶습니다.

Linux 응용 프로그램이 느린 것은 조금 다릅니다. `/dev/rpmsgN`은 이름이 `rpmsg-raw`인 channel이 생기거나, 응용 프로그램이 `/dev/rpmsg_ctrlN`에 `RPMSG_CREATE_EPT_IOCTL`로 요청할 때 만들어집니다. 이 장치로 받으면 커널이 메시지를 따로 복사해 두고 buffer는 바로 돌려줍니다. M core에는 실패가 보이지 않는 대신, Linux 쪽에 오래된 표본이 쌓입니다. 이 대기열에는 개수 제한이 없으므로 응용 프로그램은 순서 번호와 시각으로 얼마나 밀렸는지 확인합니다. `N`은 만들고 지우는 순서에 따라 바뀌므로 고정된 이름으로 열지 않습니다.

## M core는 누가 시작하나

메시지를 보내기 전에 M core가 돌고 있어야 합니다. Linux의 **remoteproc**는 다른 core의 펌웨어를 메모리에 올리고 시작과 정지를 맡습니다. 반대로 bootloader가 M core를 먼저 시작하고 Linux가 나중에 연결하는 구성도 있습니다. 부팅 직후부터 센서를 읽어야 하면 이쪽이 맞습니다. 어느 쪽을 지원하는지는 칩의 remoteproc driver에 달려 있습니다.

Linux가 시작하는 구성이라면 이름과 상태를 먼저 보고, `offline`일 때 펌웨어를 정해 시작합니다. root 권한이 필요하고, 번호와 파일 이름은 보드마다 다릅니다. 이 명령은 실행하지 않았습니다.

```bash
cd /sys/class/remoteproc/remoteproc0
cat name state                      # check that this is the right core
echo m4_firmware.elf > firmware     # only sets the name
echo start > state                  # loads the file and starts the core
cat state                           # expect: running
```

`running`은 core를 시작했다는 뜻이고 RPMsg가 준비됐다는 뜻은 아닙니다. Linux에 channel이 생기고 M core가 Linux 쪽 주소를 배워야 보낼 수 있습니다. 펌웨어가 trace buffer를 두었다면 debugfs의 `remoteproc/remoteproc0/trace0`에서 M core의 로그를 읽습니다. RPMsg가 되지 않을 때도 볼 수 있어 처음 확인할 때 유용합니다.

> ⚠️ 동작 중인 M core를 `stop`으로 멈추면 하던 일도 그 자리에서 끊길 수 있습니다. 모터나 밸브를 제어하고 있다면 먼저 안전한 상태로 보내라는 메시지를 보내고, 끝났다는 답을 받은 뒤 멈춥니다.

## 공유 메모리에서 확인할 것

**cache.** 두 core 사이에 cache가 자동으로 맞춰지지 않는 칩에서는 한쪽이 쓴 값이 메모리에 아직 없거나, 다른 쪽이 옛 값을 읽을 수 있습니다. 공유 영역을 cache하지 않게 설정하거나, 쓰기 뒤에 clean, 읽기 전에 invalidate를 해야 합니다. open-amp는 `WITH_DCACHE` 옵션을 켰을 때만 이 일을 하고 기본값은 꺼짐입니다. 공유 영역을 cache하는 보드라면 이 옵션부터 확인합니다.

**주소.** 같은 메모리라도 Linux의 물리 주소와 M core가 보는 주소가 다를 수 있습니다. 펌웨어 영역, vring, buffer의 주소를 두 core 기준으로 나란히 적고 겹치는 곳이 없는지 봅니다. device tree의 reserved-memory는 Linux가 그 영역을 일반 메모리로 쓰지 않게 할 뿐입니다.

**격리.** core가 나뉘어도 메모리 버스와 DMA는 함께 씁니다. Linux 쪽 DMA가 M core의 메모리를 덮는 것을 RPMsg가 막아 주지 않습니다. 안전을 이유로 core를 나눴다면 칩의 메모리 보호 장치가 실제로 막는지 따로 확인합니다.

core가 여러 종류 들었다고 모두 함께 도는 것도 아닙니다. RP2350에는 Cortex-M33 두 개와 RISC-V core인 Hazard3 두 개가 있지만, 자리가 둘이라 한 번에 두 개만 돕니다. 자리마다 어느 쪽을 쓸지 reset 때 정합니다. AMP를 설계하기 전에 동시에 도는 core 수를 datasheet에서 확인합니다.

## 메시지가 오지 않을 때

보낸 쪽의 반환값에서 시작해 길을 따라갑니다.

| 증상 | 막힌 곳 | 확인할 것 |
|---|---|---|
| `RPMSG_ERR_PARAM` | 보내기 전 | 상대 주소를 배웠는지 `is_rpmsg_ept_ready()`로 봅니다. |
| `RPMSG_ERR_NO_BUFF`가 처음부터 나옴 | 1번 | 연결 준비가 끝났는지, 상대가 buffer를 내줬는지, 공유 메모리 주소가 맞는지 봅니다. |
| `RPMSG_ERR_NO_BUFF`가 가끔 나옴 | 6번 | 받는 쪽이 멈춘 시간을 재고 buffer 수를 다시 계산합니다. |
| 성공했는데 상대 인터럽트가 없음 | 3번 | port의 `notify`가 mailbox를 울리는지, 상대가 그 인터럽트를 켰는지 봅니다. |
| 인터럽트는 왔는데 callback이 없고 Linux 로그도 없음 | 2번 또는 5번 | ring을 고치기 전에 울렸는지, cache 때문에 옛 ring을 읽었는지 봅니다. Linux는 새로 채운 buffer가 없으면 로그 없이 넘어갑니다. |
| Linux에 `is not a head!`나 `out of range`에 이어 `uhm, incoming signal, but no used buffer ?` | 2번 | used ring의 내용이 깨졌습니다. vring 주소와 크기가 양쪽에서 같은지, 다른 코드가 덮지 않는지 봅니다. Linux는 이 vring을 고장으로 표시하고 더 읽지 않습니다. |
| Linux에 `msg received with no recipient` | 5번 | 목적지 주소와 Linux 쪽 endpoint가 맞는지 봅니다. |
| 가끔 마지막 메시지만 늦게 옴 | 5번 | 한 번 깨어나 ring을 끝까지 읽는지 봅니다. |
| 순서 번호가 건너뜀 | 보낸 쪽 | 보낸 쪽의 실패 횟수와 비교합니다. 다르면 받는 쪽에서 잃었습니다. |

걸린 시간을 재려면 한쪽에서 보내고 답을 받아 **왕복 시간**을 잽니다. 두 core의 시계가 같은 clock에서 나오지 않으면 한쪽 시각에서 다른 쪽 시각을 뺀 값은 전달 시간이 아닙니다.

## 정리

- RPMsg의 전송 성공은 buffer에 넣었다는 뜻입니다. 받았는지는 순서 번호나 답장으로 확인합니다.
- M core는 Linux가 내준 buffer를 채웁니다. Linux가 돌려주지 않으면 보낼 수 없습니다.
- open-amp는 주소가 틀린 메시지를 조용히 버리고 긴 메시지를 자릅니다. 반환값을 길이와 비교합니다.
- buffer 수는 초당 메시지 수와 받는 쪽이 멈추는 시간으로 계산합니다.
- callback에서는 기다리지 않고, 한 번 깨어나면 ring을 끝까지 읽습니다.

다음 [4-13](/blog/embedded/rtos/practical-internals/part4-13-cpp-in-rtos)에서는 task를 가진 C++ 객체를 언제 지워도 되는지 확인합니다.

## 근거 자료

- open-amp v2024.10.0: [rpmsg_virtio.c](https://github.com/OpenAMP/open-amp/blob/v2024.10.0/lib/rpmsg/rpmsg_virtio.c)(buffer, 대기, 받는 callback), [rpmsg.c](https://github.com/OpenAMP/open-amp/blob/v2024.10.0/lib/rpmsg/rpmsg.c)와 [rpmsg.h](https://github.com/OpenAMP/open-amp/blob/v2024.10.0/lib/include/openamp/rpmsg.h)(endpoint와 오류 번호), [options.cmake](https://github.com/OpenAMP/open-amp/blob/v2024.10.0/cmake/options.cmake#L95-L99)(`WITH_DCACHE`)
- libmetal v2024.10.0: [FreeRTOS sleep.h](https://github.com/OpenAMP/libmetal/blob/v2024.10.0/lib/system/freertos/sleep.h), [generic sleep.h](https://github.com/OpenAMP/libmetal/blob/v2024.10.0/lib/system/generic/sleep.h)
- Linux v6.12: [virtio_ring.c](https://github.com/torvalds/linux/blob/v6.12/drivers/virtio/virtio_ring.c#L2570-L2586)(할 일 없는 인터럽트, L57~62와 L854~861은 깨진 ring), [virtio_rpmsg_bus.c](https://github.com/torvalds/linux/blob/v6.12/drivers/rpmsg/virtio_rpmsg_bus.c)(buffer 수와 로그), [rpmsg_char.c](https://github.com/torvalds/linux/blob/v6.12/drivers/rpmsg/rpmsg_char.c#L101-L122)와 [rpmsg_ctrl.c](https://github.com/torvalds/linux/blob/v6.12/drivers/rpmsg/rpmsg_ctrl.c#L94-L96)(`/dev/rpmsgN`), [remoteproc 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/staging/remoteproc.rst), [sysfs 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-class-remoteproc), [remoteproc_debugfs.c](https://github.com/torvalds/linux/blob/v6.12/drivers/remoteproc/remoteproc_debugfs.c)
- [Virtio 1.2](https://docs.oasis-open.org/virtio/virtio/v1.2/virtio-v1.2.html) 2.7.6(available ring), 2.7.8(used ring), 2.7.7과 2.7.10(알림 줄이기)
- [RP2350 datasheet](https://datasheets.raspberrypi.com/rp2350/rp2350-datasheet.pdf) 3.9(Arm과 RISC-V 선택)

## 관련 항목

- [4-07: SMP RTOS](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos) — OS 하나가 모든 core를 관리하는 방식
- [4-11: TrustZone과 TF-M](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm) — core 하나 안에서 나누는 격리
- [Modern Recipes 11-06: Mailbox](/blog/embedded/modern-recipes/part11-06-mailbox) — mailbox 레지스터와 순서 번호를 직접 다루는 예제
- [5-04: RTOS 포팅 가이드](/blog/embedded/rtos/practical-internals/part5-04-porting) — 새 보드에서 RTOS를 먼저 띄우는 방법
