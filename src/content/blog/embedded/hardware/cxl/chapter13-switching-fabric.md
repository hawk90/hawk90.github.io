---
title: "Ch 13: Switching·Fabric Manager — 2.0 pooling에서 3.x fabric까지"
slug: "embedded/hardware/cxl/chapter13-switching-fabric"
date: 2026-05-16T09:13:00
description: "Fabric Manager가 메모리를 붙이는 명령에 Success를 받아도 host는 아직 그 메모리를 읽지 못합니다. QEMU의 switch와 DCD에 FM 명령을 직접 보내, 언제부터 쓸 수 있고 언제 회수가 끝나는지 확인합니다."
series: "CXL 4.0 Internals"
seriesOrder: 13
tags: [cxl, switch, fabric-manager, mctp, dcd]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **Fabric Manager가 받은 Success는 "제안을 전했다"는 뜻입니다.** host가 그 메모리를 쓸 수 있는 때는 host가 스스로 받아들인 다음입니다. 강제로 거두지 않는 한, 회수가 끝나는 때도 host가 스스로 돌려준 다음입니다. 그래서 FM은 명령의 답이 아니라 장치의 목록을 다시 읽어 확인해야 합니다.

## 어떤 문제를 푸는가

서버 여러 대가 메모리 장치 하나를 나누어 쓰는 랙이 있습니다. 작업을 배치하는 프로그램이 "서버 A에 128 MB를 더 붙여 달라"고 요청하고, 관리 소프트웨어인 FM(Fabric Manager)이 장치에 명령을 보내 `Success`를 받았습니다. 이제 서버 A에서 작업을 시작해도 될까요?

[Ch 4](/blog/embedded/hardware/cxl/chapter04-pooling-gfam)에서 여러 host가 메모리를 나누어 쓰는 구성을 봤습니다. 이 글은 그 구성을 실제로 바꾸는 순간을 다루며 한 질문을 따라갑니다. **FM이 메모리를 붙였다고 답했을 때, host는 언제부터 그 메모리를 쓸 수 있고 언제 정말로 내놓는가?**

답을 눈으로 보려고 QEMU 11.2.0에 switch와 메모리 장치를 만들고, 게스트(Debian 13, 커널 6.12.122) 안에서 FM의 명령과 host의 명령을 따로 보냈습니다. 규격의 내용은 CXL 컨소시엄이 공개한 발표 자료와 해설 논문, QEMU와 Linux의 소스를 근거로 적습니다.

## Fabric Manager

host는 자기에게 배정된 장치만 봅니다. 옆 서버가 메모리를 남기고 있는지 알 수 없고, 알더라도 가져올 권한이 없습니다. 그래서 배정을 정하는 제삼자가 필요하고, 그 역할을 FM이 맡습니다.

FM은 장비 이름이 아니라 역할 이름입니다. host에서 도는 소프트웨어, 서버를 관리하는 칩인 BMC(Baseboard Management Controller)의 펌웨어, switch 안의 펌웨어, 전용 장치 어느 것이든 FM이 될 수 있습니다([해설 논문](https://arxiv.org/abs/2306.11227) 4.2절). switch가 포트를 여러 host에 바꾸어 배정하거나, 한 장치를 여러 host에 쪼개 주는 구성이라면 FM이 반드시 있어야 합니다([FM 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2023/12/20220322_CXL_FM_Webinar_Final.pdf) 9쪽).

FM은 switch나 장치에 있는 CCI(Component Command Interface)라는 창구에 명령을 넣습니다. 창구는 두 종류입니다.

| 창구 | FM이 닿는 길 | 어울리는 FM |
|---|---|---|
| mailbox CCI | PCIe 메모리 공간의 레지스터를 읽고 씀 | host에서 도는 소프트웨어 |
| MCTP CCI | 관리용 메시지 규약인 MCTP(Management Component Transport Protocol). SMBus, PCIe, USB, 직렬 링크 위에서 동작 | BMC |

MCTP로 FM 명령을 실어 나르는 형식은 DMTF의 [DSP0234](https://www.dmtf.org/sites/default/files/standards/documents/DSP0234_1.0.0.pdf)가, MCTP 자체는 [DSP0236](https://www.dmtf.org/sites/default/files/standards/documents/DSP0236_1.3.1.pdf)이 정합니다. 둘 다 운반 규칙일 뿐이어서, 누구에게 메모리를 줄지나 실패했을 때 무엇을 되돌릴지는 FM을 만드는 쪽이 정합니다.

switch에 있는 FM의 창구와 host의 창구는 서로의 상태를 보지 못합니다. 컨소시엄의 [FM 웨비나 Q&A](https://computeexpresslink.org/blog/questions-from-the-introduction-to-the-compute-express-link-cxl-fabric-manager-webinar-1152/)는 switch의 두 CCI가 거의 독립적으로 동작하고, FM과 host가 직접 대화하는 길은 정의하지 않았다고 답합니다. 앞의 질문이 까다로운 까닭이 여기 있습니다. FM이 받은 답만으로는 host가 무엇을 했는지 알 수 없습니다.

## 붙이는 방법은 두 가지입니다

FM이 host에 메모리를 붙이는 방법은 장치를 연결째 옮기는 bind와, 연결은 그대로 두고 용량만 옮기는 DCD(Dynamic Capacity Device)로 나뉩니다.

### 연결째 옮기기: bind와 unbind

switch 하나에 host가 둘 이상 연결되면, switch는 host마다 따로 된 switch가 있는 것처럼 보여 줍니다. 이 가상 switch를 VCS(Virtual CXL Switch)라 부르고, 그 안의 포트를 vPPB(virtual PCI-to-PCI Bridge)라 부릅니다. vPPB는 이름표만 있는 콘센트와 같아서, FM이 실제 포트에 연결해 주기 전에는 비어 있습니다. 아래 그림에서 host 2가 쓰던 장치 D4를 host 1로 옮길 때 바뀌는 것은 주황색 선 하나입니다.

![물리 switch 하나 안에 host 1용 VCS와 host 2용 VCS가 있다. 바꾸기 전에는 장치 D4가 VCS 2의 vPPB에 이어져 있고, unbind한 뒤 bind하면 VCS 2의 vPPB가 비고 VCS 1의 비어 있던 vPPB가 D4에 이어진다. D1과 D2의 연결은 그대로다](/images/blog/cxl/diagrams/ch13-rebind.svg)

순서는 다음과 같습니다([FMS 2023 자료](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf) 39~41쪽, 해설 논문 4.2절).

1. host 2가 D4를 더 쓰지 않는다고 FM에 알립니다. CXL은 이 연락 방법을 정하지 않아, 대개 작업을 배치하는 위쪽 프로그램이 전합니다.
2. FM이 switch에 unbind 명령(`5202h`)을 보냅니다. switch는 host 2에 장치가 빠진다고 알립니다.
3. FM이 switch에 bind 명령(`5201h`)을 보냅니다. switch는 host 1에 장치가 꽂혔다고 알리고, FM에는 연결이 끝났다고 답합니다.
4. host 1이 새 장치를 찾아 설정합니다.

FM이 받는 완료는 3번의 끝이고, host 1이 메모리를 쓰려면 4번이 끝나야 합니다. 4번에는 장치를 열거하고, 빈 주소 범위를 골라, HDM decoder(주소를 장치에 나누어 주는 레지스터, [Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem))를 채우는 일이 들어갑니다. host에게는 PCIe 장치를 뽑고 꽂는 일로 보일 뿐이라, 부팅 때 펌웨어가 만든 CEDT 표([Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position))는 바뀌지 않습니다.

unbind에는 방식이 셋 있습니다. host가 포트를 끌 때까지 기다리거나, 빼겠다고 알리고 host를 기다리거나, 강제로 뺍니다. 마지막 방식은 응답하지 않는 host에서 장치를 거두려고 둔 것이라, host가 그 메모리를 비웠다는 보장이 없습니다.

장치 하나를 여러 host에 나누어 줄 수도 있습니다. MLD(Multi-Logical Device)는 메모리를 최대 16개의 LD(Logical Device)로 쪼갠 장치이고, FM은 bind할 때 포트와 함께 LD 번호를 지정합니다.

### 용량만 옮기기: DCD

bind는 장치나 LD를 통째로 옮기므로 단위가 크고, host는 장치 제거와 추가를 겪습니다. FMS 2023 자료 62쪽은 이렇게 장치를 뽑고 꽂는 hot-plug를 "큰 망치"라고 부릅니다. CXL 3.0에서 들어온 DCD는 host가 장치를 계속 연결해 둔 채 그 안의 용량만 늘리고 줄입니다.

비결은 주소를 미리 다 잡아 두는 것입니다. host는 받을 수 있는 최대 용량만큼 HDM decoder를 한 번 설정하고, 그중 실제로 써도 되는 구간은 장치가 extent 목록으로 알려 줍니다. extent 하나는 시작 주소, 길이, 꼬리표로 이루어집니다. 여기서 주소는 장치 안에서 센 주소인 DPA(Device Physical Address)입니다. 장치는 이 공간을 성질이 다른 구역(region) 8개까지로 나눌 수 있습니다(같은 자료 52~53쪽).

| | bind·unbind | DCD |
|---|---|---|
| 옮기는 단위 | 장치 또는 LD | 구역 안의 블록 묶음(extent) |
| 명령을 받는 곳 | switch | 메모리 장치 |
| host가 겪는 일 | 장치가 빠지고 꽂힘 | 이벤트를 받고 응답 |
| HDM decoder | 새로 설정 | 그대로 |
| 어울리는 때 | 서버를 구성할 때 한 번 배정하고 오래 씀 | 작업마다 용량이 자주 바뀜 |

두 방법 모두 FM이 답을 받은 뒤에 host가 할 일이 남습니다. 그 사이에 무슨 일이 생기는지는 DCD에서 직접 볼 수 있습니다. QEMU의 switch 모델은 bind를 구현하지 않았지만, DCD에 보내는 FM 명령은 처리하기 때문입니다.

## 한 VM에 FM과 host를 함께 둡니다

실제 장비에서는 FM과 host가 다른 기계이지만, 여기서는 게스트 하나가 두 역할을 번갈아 맡습니다. 역할이 섞이지 않도록 창구를 나누었습니다. 아래 그림의 주황색이 FM이 쓰는 길, 파란색이 host가 쓰는 길입니다.

![FM은 switch의 CCI에 5300h 묶음을 넣고, switch는 묶음을 풀어 DCD의 FM 전용 창구로 5604h 제안이나 5605h 반환 요청을 전한다. host는 upstream port를 거쳐 DCD의 host용 mailbox에 4802h 수락과 4803h 반납을 보내고 메모리를 읽고 쓴다. 두 길은 장치 안의 extent 목록에서 만난다](/images/blog/cxl/diagrams/ch13-two-paths.svg)

FM은 장치에 직접 닿지 않고 switch에 부탁합니다. 원래 명령을 Tunnel Management Command(`5300h`) 안에 넣어 보내면 switch가 풀어서 지정한 포트 뒤의 장치에 전합니다. 장치 쪽에서 이 명령을 받는 창구는 FM만 쓰도록 따로 둔 LD에 있고, 이 LD에는 메모리가 배정되지 않습니다.

다음은 [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation)의 실행 스크립트에서 switch와 메모리 장치의 줄 대신 넣을 부분입니다. Ch 12는 QEMU 11.1.3을 썼지만 이 글의 결과는 모두 11.2.0에서 얻었습니다. `cxl-switch-mailbox-cci`가 FM의 창구이고, `volatile-dc-memdev`와 `num-dc-regions`가 메모리 장치를 DCD로 만듭니다. 이 설정에서 처음 용량은 0입니다.

```bash title="qemu-dcd.sh (devices only)"
  -object memory-backend-ram,id=dc0,share=on,size=512M \
  -device cxl-upstream,port=8,bus=rp0,id=us0,addr=0.0,multifunction=on \
  -device cxl-switch-mailbox-cci,bus=rp0,addr=0.1,target=us0 \
  -device cxl-downstream,port=0,bus=us0,id=dp0,chassis=0,slot=4 \
  -device cxl-downstream,port=1,bus=us0,id=dp1,chassis=0,slot=5 \
  -device cxl-type3,bus=dp0,volatile-dc-memdev=dc0,num-dc-regions=1,id=dcd0,sn=0x10 \
```

host 역할은 Linux 드라이버가 아니라 작은 C 프로그램 `dcdlab`이 맡습니다. Linux 7.4의 드라이버도 아직 이 응답을 보내지 않기 때문입니다([뒤에서](#linux가-host라면) 확인합니다). 프로그램에서 FM 쪽의 핵심은 명령을 묶음에 넣는 부분입니다.

```c title="dcdlab.c (excerpt)"
/* FM only: wrap a command in 5300h so the switch passes it to the device behind a port */
static int tunnel(uint8_t port, uint16_t op, const void *in, size_t ilen,
                  void *out, size_t omax)
{
    uint8_t q[1024] = {0}, r[1024] = {0};
    uint16_t size = 12 + ilen;               /* 12-byte CCI message header + payload */
    q[0] = port;
    memcpy(q + 2, &size, 2);
    q[7] = op & 0xff;                        /* command */
    q[8] = op >> 8;                          /* command set */
    q[9] = ilen; q[10] = ilen >> 8;
    memcpy(q + 16, in, ilen);
    int rc = mbox(SWCCI, 0x5300, q, 4 + size, r, sizeof r);
    if (rc) { printf("  tunnel failed: %#x\n", rc); return rc; }
    memcpy(out, r + 16, omax);
    return r[12] | r[13] << 8;               /* return code of the inner command */
}
```

답이 두 겹이라는 점을 눈여겨보면 좋습니다. `rc`는 switch가 묶음을 전달했는지이고, 마지막 줄이 돌려주는 값이 장치의 답입니다. 바깥 답만 확인하면 장치가 거절한 명령을 성공으로 읽게 됩니다.

<details>
<summary>dcdlab.c 전체</summary>

```c title="dcdlab.c"
// dcdlab.c — play the FM and the host inside one VM
// build: gcc -O1 -Wall -o dcdlab dcdlab.c   (run as root)
#include <fcntl.h>
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#define USP   "0000:0d:00.0"   /* switch upstream port */
#define SWCCI "0000:0d:00.1"   /* switch mailbox CCI, used by the FM */
#define DCD   "0000:0f:00.0"   /* Type 3 (DCD) */
#define MB    (1024ull * 1024)

typedef struct {
    uint64_t start_dpa, len;
    uint8_t  tag[16];
    uint16_t shared_seq;
    uint8_t  rsvd[6];
} __attribute__((packed)) extent_t;

static void die(const char *m) { perror(m); exit(1); }

static uint8_t *map(const char *path, off_t off, size_t len)
{
    int fd = open(path, O_RDWR | O_SYNC);
    if (fd < 0) die(path);
    void *p = mmap(NULL, len, PROT_READ | PROT_WRITE, MAP_SHARED, fd, off);
    if (p == MAP_FAILED) die("mmap");
    close(fd);
    return p;
}

/* Find a register block (1: component, 3: device) through the Register Locator DVSEC */
static volatile uint8_t *map_block(const char *bdf, int want)
{
    char path[128];
    uint8_t c[4096];
    snprintf(path, sizeof path, "/sys/bus/pci/devices/%s/config", bdf);
    int fd = open(path, O_RDONLY);
    if (fd < 0 || pread(fd, c, sizeof c, 0) != sizeof c) die(path);
    close(fd);
    for (uint32_t pos = 0x100; pos; ) {
        uint32_t h, d1, d2, size;
        memcpy(&h, c + pos, 4);
        memcpy(&d1, c + pos + 4, 4);
        memcpy(&d2, c + pos + 8, 4);
        if ((h & 0xffff) == 0x23 && (d1 & 0xffff) == 0x1e98 && (d2 & 0xffff) == 8) {
            size = d1 >> 20;
            for (uint32_t o = 0xc; o + 8 <= size; o += 8) {
                uint32_t lo, hi;
                memcpy(&lo, c + pos + o, 4);
                memcpy(&hi, c + pos + o + 4, 4);
                if (((lo >> 8) & 0xff) != (uint32_t)want) continue;
                snprintf(path, sizeof path, "/sys/bus/pci/devices/%s/resource%u",
                         bdf, lo & 7);
                off_t off = ((uint64_t)hi << 32) | (lo & 0xffff0000);
                struct stat st;                  /* sysfs reports the BAR size */
                if (stat(path, &st)) die(path);
                size_t len = st.st_size - off;
                return map(path, off, len < 0x10000 ? len : 0x10000);
            }
        }
        pos = h >> 20;
    }
    fprintf(stderr, "%s: no register block %d\n", bdf, want);
    exit(1);
}

static uint32_t r32(volatile uint8_t *p) { return *(volatile uint32_t *)p; }
static uint64_t r64(volatile uint8_t *p) { return *(volatile uint64_t *)p; }
static void w32(volatile uint8_t *p, uint32_t v) { *(volatile uint32_t *)p = v; }
static void w64(volatile uint8_t *p, uint64_t v) { *(volatile uint64_t *)p = v; }

/* One mailbox command: payload, opcode, doorbell, result */
static int mbox(const char *bdf, uint16_t op, const void *in, size_t ilen,
                void *out, size_t omax)
{
    volatile uint8_t *dev = map_block(bdf, 3), *mb = NULL;
    int n = (r64(dev) >> 32) & 0xffff;
    for (int i = 1; i <= n; i++)
        if ((r32(dev + i * 16) & 0xffff) == 2)
            mb = dev + r32(dev + i * 16 + 4);
    if (!mb) { fprintf(stderr, "no mailbox\n"); exit(1); }

    uint8_t buf[4096] = {0};
    memcpy(buf, in, ilen);
    for (size_t i = 0; i < ilen; i += 4) {
        uint32_t v; memcpy(&v, buf + i, 4); w32(mb + 0x20 + i, v);
    }
    w64(mb + 8, op | ((uint64_t)ilen << 16));
    w32(mb + 4, 1);
    while (r32(mb + 4) & 1) usleep(100);
    int rc = (r64(mb + 0x10) >> 32) & 0xffff;
    size_t olen = (r64(mb + 8) >> 16) & 0x1fffff;
    if (olen > omax) olen = omax;
    for (size_t i = 0; i < olen; i += 4) {
        uint32_t v = r32(mb + 0x20 + i);
        memcpy((uint8_t *)out + i, &v, olen - i < 4 ? olen - i : 4);
    }
    return rc;
}

/* FM only: wrap a command in 5300h so the switch passes it to the device behind a port */
static int tunnel(uint8_t port, uint16_t op, const void *in, size_t ilen,
                  void *out, size_t omax)
{
    uint8_t q[1024] = {0}, r[1024] = {0};
    uint16_t size = 12 + ilen;               /* 12-byte CCI message header + payload */
    q[0] = port;
    memcpy(q + 2, &size, 2);
    q[7] = op & 0xff;                        /* command */
    q[8] = op >> 8;                          /* command set */
    q[9] = ilen; q[10] = ilen >> 8;
    memcpy(q + 16, in, ilen);
    int rc = mbox(SWCCI, 0x5300, q, 4 + size, r, sizeof r);
    if (rc) { printf("  tunnel failed: %#x\n", rc); return rc; }
    memcpy(out, r + 16, omax);
    return r[12] | r[13] << 8;               /* return code of the inner command */
}

static const char *rcs(int rc)
{
    static char b[32];
    switch (rc) {
    case 0x00: return "Success";
    case 0x02: return "Invalid Input";
    case 0x03: return "Unsupported";
    case 0x0f: return "Invalid Physical Address";
    case 0x1e: return "Invalid Extent List";
    }
    snprintf(b, sizeof b, "%#x", rc);
    return b;
}

static uint64_t cfmws_base(void)
{
    uint8_t t[4096];
    int fd = open("/sys/firmware/acpi/tables/CEDT", O_RDONLY);
    int n = read(fd, t, sizeof t);
    for (int o = 36; o + 4 <= n; o += t[o + 2] | t[o + 3] << 8)
        if (t[o] == 1) { uint64_t b; memcpy(&b, t + o + 8, 8); return b; }
    exit(1);
}

/* Program and commit HDM decoder 0: [base, base+size) -> DPA 0 */
static void decoder(const char *bdf, uint64_t base, uint64_t size)
{
    volatile uint8_t *cm = map_block(bdf, 1) + 0x1000, *h = NULL;
    int n = r32(cm) >> 24;
    for (int i = 1; i <= n; i++)
        if ((r32(cm + 4 * i) & 0xffff) == 5) h = cm + (r32(cm + 4 * i) >> 20);
    if (!h) { fprintf(stderr, "no HDM decoder\n"); exit(1); }
    w32(h + 0x04, r32(h + 0x04) | 2);        /* enable HDM decoding */
    w32(h + 0x10, base); w32(h + 0x14, base >> 32);
    w32(h + 0x18, size); w32(h + 0x1c, size >> 32);
    w32(h + 0x24, 0);    w32(h + 0x28, 0);   /* switch: target port 0, device: skip 0 */
    w32(h + 0x20, 1 << 9);                   /* commit */
    usleep(1000);
    printf("  %s decoder0 %#llx +%lluMB committed=%d\n", bdf,
           (unsigned long long)base, (unsigned long long)(size / MB),
           (r32(h + 0x20) >> 10) & 1);
}

static sigjmp_buf jb;
static void bus(int s) { (void)s; siglongjmp(jb, 1); }

static void mem(uint64_t off, const char *text)
{
    volatile uint32_t *p = (void *)map("/dev/mem", cfmws_base() + off, 4096);
    char s[17] = {0};
    signal(SIGBUS, bus);
    if (sigsetjmp(jb, 1)) { printf("  DPA %lluMB: SIGBUS\n", (unsigned long long)(off / MB)); return; }
    if (text) {
        strncpy(s, text, 16);
        for (int i = 0; i < 4; i++) { p[i] = ((uint32_t *)s)[i]; (void)p[i]; }
    }
    for (int i = 0; i < 4; i++) ((uint32_t *)s)[i] = p[i];
    printf("  DPA %lluMB: \"%s\"\n", (unsigned long long)(off / MB), s);
}

static void show(const extent_t *e, uint32_t n)
{
    for (uint32_t i = 0; i < n; i++)
        printf("    [%u] DPA %lluMB +%lluMB\n", i, (unsigned long long)(e[i].start_dpa / MB),
               (unsigned long long)(e[i].len / MB));
}

static void fm(int c, char **v)
{
    uint8_t in[256] = {0}, out[512] = {0};
    if (!strcmp(v[0], "ports")) {
        in[0] = 2; in[1] = 0; in[2] = 1;
        printf("  5101h -> %s\n", rcs(mbox(SWCCI, 0x5101, in, 3, out, sizeof out)));
        for (int i = 0; i < out[0]; i++) {
            uint8_t *p = out + 4 + 16 * i;
            printf("    port %u: device type %u, link x%u\n", p[0], p[4], p[7]);
        }
    } else if (!strcmp(v[0], "bind")) {      /* vcs 0, vppb 0, port 0, LD FFFFh */
        in[4] = in[5] = 0xff;
        printf("  5201h -> %s\n", rcs(mbox(SWCCI, 0x5201, in, 6, out, sizeof out)));
    } else if (!strcmp(v[0], "extents")) {
        in[4] = 8;                           /* host 0, up to 8 extents */
        int rc = tunnel(0, 0x5603, in, 12, out, sizeof out);
        uint32_t n; memcpy(&n, out + 8, 4);
        printf("  5603h -> %s, extents: %u\n", rcs(rc), n);
        show((extent_t *)(out + 24), n);
    } else if (c == 3) {                     /* add|release <start MB> <length MB> */
        extent_t *e = (extent_t *)(in + 32);
        int add = !strcmp(v[0], "add");
        e->start_dpa = strtoull(v[1], 0, 0) * MB;
        e->len = strtoull(v[2], 0, 0) * MB;
        in[2] = add ? 2 : 1;                 /* prescriptive: the FM names the range */
        memcpy(in + 4, &e->len, 8);
        in[28] = 1;                          /* one extent */
        uint16_t op = add ? 0x5604 : 0x5605;
        printf("  %04xh -> %s\n", op, rcs(tunnel(0, op, in, 32 + sizeof *e, out, sizeof out)));
    }
}

static void host(int c, char **v)
{
    uint8_t in[64] = {0}, out[2048] = {0};
    if (!strcmp(v[0], "decode")) {
        uint64_t b = cfmws_base();
        decoder(USP, b, 512 * MB);
        decoder(DCD, b, 512 * MB);
    } else if (!strcmp(v[0], "extents")) {
        in[0] = 8;
        int rc = mbox(DCD, 0x4801, in, 8, out, sizeof out);
        uint32_t n; memcpy(&n, out + 4, 4);  /* accepted extents only */
        printf("  4801h -> %s, extents: %u\n", rcs(rc), n);
        show((extent_t *)(out + 16), n);
    } else if (!strcmp(v[0], "events")) {    /* read, then clear */
        static const char *t[] = { "Add Capacity", "Release Capacity" };
        in[0] = 4;                           /* Dynamic Capacity Event Log */
        int rc = mbox(DCD, 0x0100, in, 1, out, sizeof out);
        int n = out[20] | out[21] << 8;
        printf("  0100h -> %s, events: %d\n", rcs(rc), n);
        for (int i = 0; i < n; i++) {
            uint8_t *r = out + 32 + 128 * i;
            printf("    %s", r[48] < 2 ? t[r[48]] : "?");
            show((extent_t *)(r + 56), 1);
            uint8_t clr[8] = { 4, 0, 1, 0, 0, 0, r[20], r[21] };
            mbox(DCD, 0x0101, clr, 8, in, sizeof in);
        }
    } else if (c >= 1) {                     /* accept|release <start MB> <length MB>, reject */
        uint64_t a = c > 1 ? strtoull(v[1], 0, 0) * MB : 0;
        uint64_t l = c > 2 ? strtoull(v[2], 0, 0) * MB : 0;
        uint16_t op = !strcmp(v[0], "release") ? 0x4803 : 0x4802;
        in[0] = c > 2;                       /* zero extents means reject */
        memcpy(in + 8, &a, 8);
        memcpy(in + 16, &l, 8);
        printf("  %04xh -> %s\n", op, rcs(mbox(DCD, op, in, c > 2 ? 32 : 8, out, sizeof out)));
    }
}

int main(int c, char **v)
{
    if (c > 2 && !strcmp(v[1], "fm")) fm(c - 2, v + 2);
    else if (c > 2 && !strcmp(v[1], "host")) host(c - 2, v + 2);
    else if (c > 2 && !strcmp(v[1], "read")) mem(strtoull(v[2], 0, 0) * MB, NULL);
    else if (c > 3 && !strcmp(v[1], "write")) mem(strtoull(v[2], 0, 0) * MB, v[3]);
    else fprintf(stderr, "usage: dcdlab fm|host|read|write ...\n");
    return 0;
}
```

</details>

PCI 주소 세 개는 이 VM의 것이고, 빌드하려면 게스트에 gcc와 libc 헤더가 있어야 합니다. Ch 12의 스크립트는 `-nic none`으로 네트워크를 끄므로, 이 부분을 `-nic user,model=virtio-net-pci`로 바꿔 부팅해야 게스트에서 `apt install gcc libc6-dev`로 설치할 수 있습니다. 준비 단계에서는 커널의 CXL 드라이버를 내리고, 두 장치의 레지스터 접근을 켜고, switch와 장치의 HDM decoder가 512 MB 전체를 가리키게 합니다.

> ⚠️ `dcdlab`은 `/dev/mem`과 PCI 레지스터에 직접 씁니다. 버려도 되는 VM에서만 실행합니다. 실제 서버에서 HDM decoder를 덮어쓰면 쓰고 있던 메모리의 주소가 바뀝니다.

```bash
gcc -O1 -Wall -o dcdlab dcdlab.c
modprobe -r cxl_mem cxl_pci cxl_acpi cxl_pmem
echo 1 > /sys/bus/pci/devices/0000:0d:00.1/enable
echo 1 > /sys/bus/pci/devices/0000:0f:00.0/enable
./dcdlab host decode
./dcdlab fm ports
./dcdlab fm bind
```

```text
  0000:0d:00.0 decoder0 0x10000000000 +512MB committed=1
  0000:0f:00.0 decoder0 0x10000000000 +512MB committed=1
  5101h -> Success
    port 0: device type 5, link x16
    port 1: device type 0, link x16
  5201h -> Unsupported
```

FM이 본 switch에는 포트 0에 메모리 장치가 있고 포트 1은 비었습니다. 출력의 `device type`은 CXL Type 1·2·3이 아니라 이 명령이 쓰는 분류 번호입니다. 5는 Type 3 MLD, 0은 연결 없음이고, QEMU는 Type 3 장치를 모두 [MLD로 표시합니다](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/cxl-mailbox-utils.c#L643-L645). 빈 포트의 `x16`도 모델이 채운 값입니다. 마지막 줄의 `5201h`는 bind 명령입니다. 이 모델은 구현하지 않아 `Unsupported`로 답하므로, 앞 절의 bind 순서는 실행으로 확인하지 못했습니다. 이어지는 출력은 모두 이 VM에서 한 번에 이어 실행한 것이고, 결과가 겹치는 명령 몇 개는 뺐습니다.

## Success를 받아도 host는 읽지 못합니다

이제 FM이 장치의 처음 128 MB를 host에 주겠다고 합니다. `fm add`는 Initiate Dynamic Capacity Add(`5604h`)를, `fm extents`는 FM이 보는 extent 목록(`5603h`)을 보냅니다. `read 0`은 host가 그 주소를 실제로 읽는 동작입니다.

```text
# ./dcdlab read 0
  DPA 0MB: SIGBUS
# ./dcdlab fm add 0 128
  5604h -> Success
# ./dcdlab fm extents
  5603h -> Success, extents: 0
# ./dcdlab read 0
  DPA 0MB: SIGBUS
```

명령은 성공했는데 목록은 비어 있고, 읽기는 여전히 버스 오류(`SIGBUS`)로 끝납니다. HDM decoder가 주소를 장치까지 보내 주어도, 장치가 "아직 이 구간은 열리지 않았다"며 접근을 거절한 것입니다.

장치는 제안을 대기 목록에 적고 이벤트를 하나 남겼을 뿐입니다. host가 그 이벤트를 읽고 Add Dynamic Capacity Response(`4802h`)로 받아들이면 그때 바뀝니다.

```text
# ./dcdlab host events
  0100h -> Success, events: 1
    Add Capacity    [0] DPA 0MB +128MB
# ./dcdlab host accept 0 128
  4802h -> Success
# ./dcdlab fm extents
  5603h -> Success, extents: 1
    [0] DPA 0MB +128MB
# ./dcdlab write 0 "tenant-A key"
  DPA 0MB: "tenant-A key"
# ./dcdlab read 128
  DPA 128MB: SIGBUS
```

목록에 extent가 생기고 읽기와 쓰기가 됩니다. 제안에 없던 128 MB 지점은 그대로 막혀 있습니다. QEMU의 소스도 같은 말을 합니다. `4802h` 처리 함수의 주석은 extent가 응답이 성공한 뒤에야 목록에 들어가고 쓸 수 있게 된다고 적습니다([`cxl-mailbox-utils.c` 3728행](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/cxl-mailbox-utils.c#L3726-L3730)).

첫 질문의 답이 나왔습니다. host가 메모리를 쓸 수 있는 때는 `5604h`의 Success가 아니라 `4802h`가 성공한 다음입니다.

FM이 그 순간을 아는 길은 둘입니다. 하나는 장치가 남기는 이벤트로, host가 응답했다는 것(`04h`)과 용량이 반납됐다는 것(`05h`)이 [따로 정의돼 있습니다](https://github.com/qemu/qemu/blob/v11.2.0/include/hw/cxl/cxl_events.h#L213-L220). 다른 하나는 `5603h`로 목록을 다시 읽는 것입니다. QEMU 모델은 이 두 이벤트를 만들지 않으므로 이 글에서는 목록을 씁니다.

FMS 2023 자료 63쪽의 예시 흐름에서도 FM은 host가 받아들인 다음에야 위쪽 프로그램에 성공을 돌려줍니다. FM이 장치에서 받는 Success와 FM이 위에 보고할 성공은 다른 것입니다.

## 돌려 달라는 Success도 회수가 아닙니다

작업이 끝나 FM이 128 MB를 거두려 합니다. `fm release`는 Initiate Dynamic Capacity Release(`5605h`)입니다.

```text
# ./dcdlab fm release 0 128
  5605h -> Success
# ./dcdlab fm extents
  5603h -> Success, extents: 1
    [0] DPA 0MB +128MB
# ./dcdlab read 0
  DPA 0MB: "tenant-A key"
# ./dcdlab host events
  0100h -> Success, events: 1
    Release Capacity    [0] DPA 0MB +128MB
# ./dcdlab host release 0 128
  4803h -> Success
# ./dcdlab fm extents
  5603h -> Success, extents: 0
# ./dcdlab read 0
  DPA 0MB: SIGBUS
```

`5605h`가 성공한 뒤에도 host는 데이터를 계속 읽습니다. 도서관이 반납 요청 문자를 보냈다고 책이 서가로 돌아오지 않는 것과 같습니다. 회수가 끝난 때는 host가 Release Dynamic Capacity(`4803h`)를 보내 목록이 0개가 된 때입니다. 네 단계를 시간 순서로 놓으면 다음과 같습니다.

![FM의 제안 5604h와 반환 요청 5605h에는 각각 Success가 돌아오지만, extent 목록이 1개이고 host의 읽기가 성공하는 구간은 host의 수락 4802h부터 반납 4803h까지다](/images/blog/cxl/diagrams/ch13-extent-timeline.svg)

초록 구간의 양 끝은 모두 host의 명령입니다. FM이 `5605h`의 Success만 보고 회수가 끝났다고 기록하면, FM의 장부와 장치의 상태가 어긋납니다. 이 VM에서는 목록에 남아 있는 구간을 다시 제안하면 장치가 `Invalid Extent List`로 거절했습니다. host가 하나뿐인 모델이라, 다른 host에 주려 할 때 실제 장치가 어떻게 답하는지는 확인하지 못했습니다.

host가 반납을 미루는 데에는 이유도 있습니다. 그 메모리를 쓰는 프로그램이 있으면 먼저 페이지를 다른 곳으로 옮겨야 하고, 옮기지 못하면 반납할 수 없습니다.

## 다음 주인은 앞사람의 데이터를 읽습니다

목록이 0개가 되었으니 이제 다른 작업에 줘도 될까요? 같은 구간을 다시 제안하고 받아들인 뒤, 아무것도 쓰지 않고 읽어 봤습니다.

```text
# ./dcdlab fm add 0 128
  5604h -> Success
# ./dcdlab host events
  0100h -> Success, events: 1
    Add Capacity    [0] DPA 0MB +128MB
# ./dcdlab host accept 0 128
  4802h -> Success
# ./dcdlab read 0
  DPA 0MB: "tenant-A key"
```

앞 주인이 쓴 문자열이 그대로 나옵니다. 목록은 누가 접근해도 되는지를 정할 뿐, 내용을 지우지 않습니다.

장치가 반납 때 내용을 지우는 기능을 갖출 수는 있습니다. FM은 구역 설정을 묻는 명령(`5601h`)의 답에서 [구역마다 이 기능이 켜져 있는지](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/cxl-mailbox-utils.c#L4095-L4099) 읽고, 반환을 요청할 때 [지우기 옵션](https://github.com/qemu/qemu/blob/v11.2.0/qapi/cxl.json#L587-L593)을 켤 수도 있습니다. QEMU 모델은 구역 설정을 0으로 두며, 위 실행처럼 내용을 지우지 않습니다.

지우지 않는 장치라면 앞 host가 **반납하기 전에** 0으로 채워야 합니다. 반납한 뒤에는 그 구간에 쓸 수 없습니다. 새로 받는 host가 지우는 것으로는 부족합니다. 지우기 전에 앞 주인의 데이터를 읽을 수 있기 때문입니다. 앞 host를 믿을 수 없거나 응답이 없다면, FM은 내용이 지워졌다고 확인할 때까지 그 구간을 다른 host에 주지 않아야 합니다.

이 VM에서 두 주인은 사실 같은 게스트입니다. 서로 다른 host 사이에서 캐시에 남은 데이터가 늦게 내려오는 문제는 여기 나타나지 않습니다. QEMU는 캐시 일관성을 흉내 내지 않기 때문에, 실제 장비에서는 반납 전에 캐시를 비웠는지도 따로 확인해야 합니다.

## host가 답하지 않으면 FM에는 무엇이 보일까

host가 거절하거나 아예 답하지 않는 경우가 남았습니다. 다음은 다른 구간(128 MB 지점)으로 이어서 실행한 결과입니다. 처음부터 있던 extent 하나는 앞 절에서 받은 0 MB 구간입니다.

> ⚠️ 대기 중인 제안이 하나도 없을 때 `host reject`를 보내면 QEMU 11.2.0 프로세스가 죽어 VM 전체가 꺼집니다. `host events`는 이미 처리한 제안도 보여 줄 수 있어 확인 수단이 되지 못합니다. `fm add`가 Success를 돌려준 뒤 아직 수락도 거절도 하지 않았을 때만 실행합니다.

```text
# ./dcdlab fm add 128 128
  5604h -> Success
# ./dcdlab fm add 128 128
  5604h -> Invalid Extent List
# ./dcdlab fm release 128 128
  5605h -> Invalid Physical Address
# ./dcdlab host events
  0100h -> Success, events: 1
    Add Capacity    [0] DPA 128MB +128MB
# ./dcdlab host reject
  4802h -> Success
# ./dcdlab fm extents
  5603h -> Success, extents: 1
    [0] DPA 0MB +128MB
# ./dcdlab fm add 128 128
  5604h -> Success
```

`host reject`는 받아들일 구간을 0개로 적은 `4802h`입니다. 여기서 두 가지를 볼 수 있습니다. 첫째, 답을 기다리는 제안이 있으면 같은 제안도 반환 요청도 오류가 됩니다. 통신이 끊겨 답을 못 받은 FM이 같은 명령을 다시 보내면, 첫 명령이 이미 들어갔는데도 실패로 읽게 됩니다. 둘째, `5603h`는 받아들여진 것만 보여 주므로 "기다리는 중"과 "거절됨"이 똑같이 보입니다. FM은 스스로 보낸 제안을 기록해 두고 기다릴 시간을 정해야 합니다.

시간이 지났다고 제안이 취소되지는 않습니다. 이 VM에서는 한참 뒤에 보낸 수락도 성공했고, 대기 중인 제안에 강제 표시를 붙인 `5605h`를 보내도 `Invalid Physical Address`로 거절됐습니다. 그러니 답이 없는 구간을 비었다고 보고 다른 곳에 쓰면 안 됩니다.

### Linux가 host라면

답하지 않는 host는 드문 예가 아닙니다. 드라이버를 다시 올려 Linux를 host로 두고 256 MB 지점을 제안한 뒤 20초를 기다렸습니다.

```text
# modprobe cxl_acpi; modprobe cxl_pci; modprobe cxl_mem
# cat /sys/bus/cxl/devices/mem0/ram/size
0x0
# ./dcdlab fm add 256 128; sleep 20; ./dcdlab fm extents; ./dcdlab fm add 256 128
  5604h -> Success
  5603h -> Success, extents: 1
    [0] DPA 0MB +128MB
  5604h -> Invalid Extent List
```

드라이버는 장치를 `mem0`으로 잡았지만 제안에는 답하지 않았습니다. 두 번째 제안이 거절된 것으로 보아 첫 제안은 여전히 대기 중입니다. 6.12의 드라이버에는 DCD 코드가 없습니다. 7.4에는 장치가 DCD인지 알아내고 구성을 읽는 부분이 들어갔지만, 이벤트를 처리하는 코드가 없어 기능을 꺼 둔 상태입니다([`mbox.c` 828~833행](https://github.com/torvalds/linux/blob/v7.4/drivers/cxl/core/mbox.c#L828-L833)).

드라이버가 수락을 지원하게 되더라도 지켜야 할 순서가 있습니다. 아직 병합되지 않은 [DCD 패치](https://lkml.rescloud.iu.edu/2504.1/09005.html)(v9)는 host가 region(CXL 메모리를 커널에 등록하는 단위)을 먼저 만들어 두어야 제안을 받아들이고, region이 없으면 거절합니다. 수락한 다음에는 그 용량으로 DAX(Direct Access) 장치를 만들어야 프로그램이 직접 매핑해 쓸 수 있습니다. 일반 CXL 메모리의 region과 DAX는 [Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem)과 [Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)에서 다룹니다.

## FM이 확인할 것

지금까지의 결과를 FM을 만들거나 장애를 볼 때 쓸 표로 옮기면 다음과 같습니다. 왼쪽을 봤더라도 가운데는 아직 모르는 상태이므로, 오른쪽을 확인한 뒤에 다음 단계로 넘어갑니다.

| FM이 본 것 | 아직 모르는 것 | 다음에 확인할 것 |
|---|---|---|
| bind 완료 | host가 장치를 찾아 설정했는지 | host의 장치 목록과 decoder, region 상태 |
| `5604h` Success | host가 받아들였는지, 거절했는지 | `5603h` 목록에 그 구간이 있는지. 정한 시간이 지나도 없으면 host의 드라이버가 DCD를 지원하는지, region을 만들어 두었는지. 제안은 남아 있을 수 있으므로 그 구간을 다시 쓰지 않음 |
| `5605h` Success | host가 사용을 멈췄는지 | `5603h` 목록에서 그 구간이 사라졌는지 |
| 목록에서 사라짐 | 앞 주인의 데이터가 지워졌는지 | 장치가 반납 때 지우는지. 지우지 않으면 앞 host가 반납 전에 지웠는지 |
| 답이 오지 않음 | 명령이 들어갔는지 | `5603h` 목록에 있으면 host가 이미 받아들인 것. 없으면 전달 실패, 대기 중, 거절됨을 구별할 수 없으므로 "불확실"로 기록하고 그 구간을 다른 곳에 주지 않음 |

이 표의 bind 행은 공개 자료의 순서에서, 가운데 세 행은 위 실행에서 나왔습니다. 마지막 행은 통신을 실제로 끊어 본 것이 아니라 위 결과에서 미루어 적었습니다.

실행한 모델에는 한계가 있습니다. host는 하나뿐이고, FM이 구간을 직접 지정하는 방식만 받으며, 받아들인 구간을 강제로 거두는 동작은 시험하지 않았습니다. 막힌 구간을 읽을 때 `SIGBUS`가 난 것도 QEMU arm64 게스트의 결과라서, 실제 장비가 어떤 오류로 답하는지는 그 장치와 CPU의 문서를 봐야 합니다.

## switch가 여러 층이 되면 FM의 일이 늘어납니다

지금까지는 switch가 하나였습니다. 세대가 올라가며 switch를 여러 층으로 쌓을 수 있게 되었고, 그만큼 FM이 정할 것도 늘었습니다.

| 세대 | switch와 배정에 더해진 것 | FM이 새로 맡는 것 |
|---|---|---|
| CXL 2.0 | 한 층짜리 switch, MLD | 포트와 LD를 host에 배정 |
| CXL 3.0 | 여러 층의 switch, 포트 번호로 길을 찾는 PBR, 여러 host가 함께 쓰는 메모리, DCD | extent 단위의 배정, 메모리 공유 |
| CXL 3.1 | PBR switch를 다루는 FM 명령의 정의 | 포트 번호 배정과 경로표 |

3.0 줄은 [Hot Chips 2022 자료](https://hc34.hotchips.org/assets/program/tutorials/CXL/Hot%20Chips%202022%20CXL3%20Fabric%20Intro%20and%20use%20cases.pdf)와 해설 논문 4.1절(DCD)과 5절, 3.1 줄은 [3.1 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2024/03/CXL_3.1-Webinar-Presentation_Feb_2024.pdf) 13~14쪽과 17쪽에 근거합니다. CXL 4.0에서 더해진 링크와 Bundled Port는 [Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features)에서 다룹니다.

2.0의 switch는 주소를 보고 위아래로만 길을 찾습니다. 이 방식이 HBR(Hierarchy Based Routing)이고, host와 장치 사이의 길이 하나뿐인 나무 모양에서만 동작합니다. H는 host가 아니라 계층(hierarchy)입니다.

PBR(Port Based Routing)은 fabric 가장자리의 포트마다 12비트 번호를 붙이고, 메시지에 받는 쪽의 번호를 싣고, 필요한 경우 보내는 쪽의 번호도 싣습니다. 번호 공간의 크기와 만들 수 있는 모양은 [Ch 4의 PBR 절](/blog/embedded/hardware/cxl/chapter04-pooling-gfam#pbr--port-based-routing)에서 다뤘으므로, 여기서는 FM이 할 일만 봅니다.

대신 번호를 나누어 주고 switch마다 경로표를 채우는 일이 생깁니다. FM 명령을 구현한 공개 라이브러리 libcxlmi의 [헤더](https://github.com/computexpresslink/libcxlmi/blob/60a89cea9796db629983e7bb39b077abce0c1276/src/cxlmi/api-types.h#L2185-L2275)에는 포트 번호를 배정하는 Configure PID Assignment(`5704h`)와 경로표를 쓰는 Set DRT(`5709h`)가 있습니다. 경로표는 switch가 스스로 만들지 않고 FM이 fabric 전체를 보고 정합니다(해설 논문 5.5절). QEMU의 switch 모델은 한 층과 HBR만 다루므로 PBR 쪽은 실행하지 않았습니다.

## 정리

- FM은 배정을 정하는 역할의 이름입니다. FM과 host가 직접 대화하는 길은 정의되어 있지 않아, FM은 장치의 목록과 이벤트로 host의 응답을 확인합니다.
- 메모리를 쓸 수 있는 구간은 host의 수락(`4802h`)에서 시작해 host의 반납(`4803h`)에서 끝납니다. 예외는 강제 회수로, 장치가 [반납을 기다리지 않고 host의 접근을 바로 끊습니다](https://github.com/qemu/qemu/blob/v11.2.0/qapi/cxl.json#L581-L585). FM의 `5604h`와 `5605h`는 각각을 부탁하는 명령입니다.
- bind도 마찬가지로, FM이 완료를 받은 뒤에 host의 열거와 decoder 설정이 남습니다.
- 반납은 접근 권한만 거둡니다. 내용을 지우는 일은 따로 확인합니다.
- "대기 중"과 "거절됨"은 `5603h`에서 똑같이 보이므로 FM이 제안을 기록해 두어야 합니다.

## 다음 편

메모리의 주인이 바뀌는 시스템에서는 장치가 진짜인지, 링크를 누가 엿보지 않는지도 확인해야 합니다. [Ch 14: CXL 3.1 보안](/blog/embedded/hardware/cxl/chapter14-security)에서 인증과 링크 보호, 메모리 잠금 상태를 구별합니다.

## 관련 항목

- [Ch 4: Pooling·GFAM·Fabric](/blog/embedded/hardware/cxl/chapter04-pooling-gfam) — 나누어 쓰기와 함께 쓰기의 차이, PBR이 만들 수 있는 연결 모양
- [Ch 2: System Architecture](/blog/embedded/hardware/cxl/chapter02-system-architecture) — SLD와 MLD의 구분
- [Ch 12: QEMU CXL 에뮬레이션](/blog/embedded/hardware/cxl/chapter12-qemu-emulation) — 실험에 쓴 VM의 전체 구성
- [HBM·GDDR 심화 Ch 12: 메모리 풀링과 데이터센터 토폴로지](/blog/embedded/hardware/hbm/chapter12-cxl-pooling-fabric) — 풀링이 비용을 줄이는 조건
- [Postmortem Debugging Ch 6: CXL Fabric Postmortem](/blog/tools/debugging/postmortem/chapter06-cxl-fabric-postmortem) — 배정이 어긋난 뒤 로그에서 원인을 찾는 순서

## 시리즈 자료 출처 안내

- [An Introduction to the Compute Express Link (CXL) Interconnect](https://arxiv.org/abs/2306.11227) — 4.1~4.3절(VCS, bind와 unbind, host의 설정), 5절(CXL 3.0)
- [FMS 2023 튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf) — 37~45쪽(FM, 재배정), 51~53쪽과 62~63쪽(DCD)
- [Fabric Manager 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2023/12/20220322_CXL_FM_Webinar_Final.pdf)와 [Q&A](https://computeexpresslink.org/blog/questions-from-the-introduction-to-the-compute-express-link-cxl-fabric-manager-webinar-1152/) — CCI의 종류, 명령 묶음, FM 전용 LD
- [QEMU v11.2.0 `cxl-mailbox-utils.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/cxl-mailbox-utils.c)·[`switch-mailbox-cci.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/switch-mailbox-cci.c), [libcxlmi](https://github.com/computexpresslink/libcxlmi) — 명령 번호와 메시지 배치
- [Linux v7.4 `drivers/cxl`](https://github.com/torvalds/linux/tree/v7.4/drivers/cxl) — DCD 지원 상태

시리즈 전체의 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.
