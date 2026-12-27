---
title: "Ethernet MAC+PHY 통합 — RMII·MDIO·lwIP Raw API"
slug: "embedded/modern-recipes/part5-12-ethernet-mac-phy"
date: 2026-04-14T10:00:00
description: "STM32F407 보드에 케이블을 꽂았는데 ping이 안 될 때 어디가 끊겼는지 찾습니다. REF_CLK, MDIO, 링크, 속도, 수신 카운터, lwIP를 순서대로 확인하고 UDP echo까지 올립니다."
series: "Modern Embedded Recipes"
seriesOrder: 60
tags: [recipes, peripheral, ethernet]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"ping은 마지막에 합니다."** Ethernet은 여섯 군데가 모두 맞아야 첫 응답이 옵니다. 클록부터 한 곳씩 확인하면 ping이 안 되는 이유가 한 군데로 좁혀집니다.

## 어떤 상황에서 쓰나

STM32F407에 Ethernet 칩을 붙인 첫 보드가 왔습니다. 펌웨어를 올리고 케이블을 꽂고 PC에서 `ping 192.168.1.100`을 칩니다. 응답이 없습니다. 핀을 잘못 이었을까요, 칩이 죽었을까요, IP 주소가 틀렸을까요?

ping의 결과는 "된다"와 "안 된다"뿐이라 어디가 문제인지 알려 주지 않습니다. 이 글은 케이블에서 프로그램까지의 길을 여섯 지점으로 나누고, 지점마다 정상인지 알려 주는 값을 읽습니다. 앞 지점이 정상일 때만 다음으로 갑니다.

바깥 칩은 Microchip의 LAN8742, 네트워크 프로그램은 lwIP 2.2.0입니다. IP 주소는 고정해서 씁니다. 주소를 자동으로 받는 DHCP는 다루지 않습니다.

## 핵심 개념

### 데이터가 가는 길

Ethernet 기능은 두 칩에 나뉘어 있습니다. MAC(Media Access Control)은 STM32 안에서 프레임을 만들고 검사합니다. PHY(물리 계층 칩)는 바깥에서 그 비트를 케이블의 신호로 바꿉니다. 번호는 이 글에서 확인하는 순서입니다.

![STM32F407에서 PC까지의 Ethernet 경로. 확인 순서는 1 50 MHz 클록, 2 MDC·MDIO 관리 선, 3 PHY와 케이블의 링크, 4 RMII 데이터 선, 5 MAC과 RAM 사이의 DMA, 6 lwIP](/images/blog/modern-recipes/diagrams/part5-12-eth-path.svg)

두 칩 사이에는 두 가지 선이 있습니다.

- **RMII(Reduced Media-Independent Interface)**: 프레임이 오가는 선입니다. 양방향 모두 한 번에 2비트씩, 50 MHz 클록 REF_CLK에 맞춰 보냅니다.
- **MDIO(Management Data Input/Output)**: PHY의 설정과 상태를 읽고 쓰는 느린 선입니다. 클록은 MDC입니다.

둘은 따로 동작합니다. MDIO로 PHY를 읽을 수 있어도 RMII 배선이 틀렸을 수 있습니다.

### 핀

모두 AF11이고, 데이터 쪽이 7개, 관리 쪽이 2개입니다.

| 신호 | 방향(STM32 기준) | 핀 |
|---|---|---|
| REF_CLK | 입력 | PA1 |
| CRS_DV | 입력 | PA7 |
| RXD0, RXD1 | 입력 | PC4, PC5 |
| TX_EN | 출력 | PB11 또는 PG11 |
| TXD0 | 출력 | PB12 또는 PG13 |
| TXD1 | 출력 | PB13 또는 PG14 |
| MDC | 출력 | PC1 |
| MDIO | 양방향 | PA2 |

**REF_CLK는 STM32의 입력입니다.** 누군가 50 MHz를 만들어 넣어야 합니다. LAN8742는 25 MHz 크리스털로 50 MHz를 만들어 내보낼 수도 있고, 외부 발진기의 50 MHz를 STM32와 함께 받을 수도 있습니다. 어느 쪽인지는 전원이 켜질 때 `nINTSEL` 핀의 전압으로 정해집니다. 내보내게 하려면 이 핀을 GND로 당깁니다.

## 코드 예제

지점마다 필요한 코드를 순서대로 만듭니다. 프레임을 주고받는 DMA 부분은 직접 쓰지 않고 ST가 공개한 파일을 고쳐 씁니다.

### 1. ST의 연결 파일에서 바꿀 곳

`ethernetif.c`는 HAL과 lwIP를 잇는 파일입니다. STM32CubeF4 v1.28.0의 [STM324xG_EVAL용 `ethernetif.c`](https://github.com/STMicroelectronics/STM32CubeF4/blob/v1.28.0/Projects/STM324xG_EVAL/Applications/LwIP/LwIP_UDP_Echo_Server/Src/ethernetif.c)는 다른 PHY(DP83848)와 MII 방식을 쓰는 보드용이므로 다음을 바꿉니다.

| 자리 | 원래 | 바꿀 것 |
|---|---|---|
| `low_level_init()`의 `MediaInterface` | `HAL_ETH_MII_MODE` | `HAL_ETH_RMII_MODE` |
| `low_level_init()`의 마지막 세 호출 | `DP83848_…`, `ethernet_link_check_state()` | 지움. 아래 `net.c`가 합니다 |
| 파일 위쪽의 선언과 `ethernet_link_check_state()` 함수 | `dp83848.h`, `DP83848`, `DP83848_IOCtx` | 지움. 남기면 DP83848 드라이버가 없어 빌드되지 않습니다 |
| `ETH_MAC_ADDR0`~`5` | 상수 | 보드마다 다른 값 |
| `HAL_ETH_MspInit()` | MII 핀 | 위 표의 아홉 핀 |

lwIP의 설정 파일 `lwipopts.h`도 같은 예제의 [`Inc/lwipopts.h`](https://github.com/STMicroelectronics/STM32CubeF4/blob/v1.28.0/Projects/STM324xG_EVAL/Applications/LwIP/LwIP_UDP_Echo_Server/Inc/lwipopts.h)에서 시작합니다. 이 `ethernetif.c`는 보내는 프레임의 검사 합(checksum)을 MAC이 채우게 합니다. 그래서 lwIP는 계산하지 않아야 하고, 예제 파일은 `CHECKSUM_GEN_ICMP`를 비롯한 값을 0으로 둡니다. 새로 만든 파일에서 이 줄을 빠뜨리면 lwIP의 기본값 1이 쓰입니다. ping 응답의 검사 합 자리는 0이어야 MAC이 옳게 채우므로, 이때는 `nc -u`는 되는데 ping만 안 될 수 있습니다.

HAL은 시간을 `HAL_GetTick()`으로 셉니다. [4-06](/blog/embedded/modern-recipes/part4-06-systick-timer)처럼 `SysTick_Handler()`를 직접 만들었다면 그 안에서 `HAL_IncTick()`도 부릅니다. 빠지면 HAL의 시간 제한이 끝나지 않아, 클록이 없는 보드에서 오류 대신 멈춤을 보게 됩니다.

### 2. PHY와 대화하기

`MACMIIAR`에 PHY 주소, 레지스터 번호, 시작 비트(`MB`)를 쓰면 MAC이 MDIO로 한 번 주고받고 `MB`를 0으로 돌립니다. 아래 코드는 그 위에 PHY 찾기, 다시 시작하기, 링크 읽기를 올립니다.

```c
/* phy.h */
#ifndef PHY_H
#define PHY_H
#include <stdint.h>

struct phy_link { int up, mbps, full; };

int phy_find(void);                              /* PHY address, or -1 */
int phy_restart(int addr);                       /* 0, or -1 */
int phy_poll(int addr, struct phy_link *now);    /* 1: changed, 0: same, -1: no answer */
#endif
```

```c
/* phy.c: talk to a LAN8742 over MDIO. Call HAL_ETH_Init() first: it resets MACMIIAR. */
#include "stm32f4xx.h"
#include "phy.h"

uint32_t millis(void);                           /* 4-06 */

#define REG_BCR   0u
#define REG_BSR   1u
#define REG_ID1   2u
#define REG_ID2   3u
#define REG_SCSR  31u

/* One MDIO transfer. Returns the 16-bit value, or -1 when the MAC stays busy. */
static int mdio(uint32_t addr, uint32_t reg, uint32_t mw) {
    uint32_t t0 = millis();
    ETH->MACMIIAR = (addr << ETH_MACMIIAR_PA_Pos) | (reg << ETH_MACMIIAR_MR_Pos)
                  | ETH_MACMIIAR_CR_Div102 | mw | ETH_MACMIIAR_MB;   /* HCLK 150..168 MHz */
    while (ETH->MACMIIAR & ETH_MACMIIAR_MB) {
        if (millis() - t0 > 5u) return -1;
    }
    return (int)(ETH->MACMIIDR & 0xFFFFu);
}

static int mdio_read(int addr, uint32_t reg) { return mdio((uint32_t)addr, reg, 0); }

static int mdio_write(int addr, uint32_t reg, uint16_t value) {
    ETH->MACMIIDR = value;
    return mdio((uint32_t)addr, reg, ETH_MACMIIAR_MW) < 0 ? -1 : 0;
}

int phy_find(void) {
    for (int addr = 0; addr < 32; addr++) {
        int id1 = mdio_read(addr, REG_ID1);
        int id2 = mdio_read(addr, REG_ID2);
        if (id1 == 0x0007 && (id2 & 0xFFF0) == 0xC130) return addr;
    }
    return -1;
}

int phy_restart(int addr) {
    uint32_t t0 = millis();
    if (mdio_write(addr, REG_BCR, 0x8000u) != 0) return -1;          /* soft reset */
    while (mdio_read(addr, REG_BCR) & 0x8000) {                      /* -1 also stays here */
        if (millis() - t0 > 500u) return -1;
    }
    return mdio_write(addr, REG_BCR, 0x1200u);                       /* negotiate again */
}

int phy_poll(int addr, struct phy_link *now) {
    int since_last = mdio_read(addr, REG_BSR);   /* 0 if the link dropped even once */
    int current    = mdio_read(addr, REG_BSR);
    int scsr       = mdio_read(addr, REG_SCSR);
    if (since_last < 0 || current < 0 || scsr < 0 || current == 0xFFFF) return -1;

    struct phy_link next = { 0, 0, 0 };
    if ((current & 0x0004) && (scsr & 0x1000)) { /* link up and negotiation done */
        next.up   = 1;
        next.mbps = (scsr & 0x0008) ? 100 : 10;
        next.full = (scsr & 0x0010) != 0;
    }
    int changed = next.up != now->up || (next.up && !(since_last & 0x0004))
               || next.mbps != now->mbps || next.full != now->full;
    *now = next;
    return changed;
}
```

주소 하나를 정해 두지 않고 0부터 31까지 찾는 이유는 주소가 배선으로 정해지기 때문입니다. LAN8742는 `RXER/PHYAD0` 핀에 따라 0이나 1입니다. 레지스터 2와 3에는 제조사와 모델 번호가 있어 `0x0007`과 `0xC13x`를 읽으면 배선과 전원, 주소가 모두 맞습니다.

코드가 쓰는 비트는 다음과 같습니다. 레지스터 0~3은 IEEE 802.3이 정한 것이라 다른 PHY에서도 같고, 31번은 LAN8742 고유의 것이라 PHY를 바꾸면 함께 바꿉니다.

| 레지스터 | 비트 | 뜻 |
|---|---|---|
| 0 | `0x8000` | 리셋. 끝나면 0으로 돌아옴 |
| 0 | `0x1000`, `0x0200` | 자동 협상 켜기, 다시 협상 |
| 1 | `0x0004` | 링크가 이어짐 |
| 31 | `0x1000` | 협상이 끝남 |
| 31 | `0x0008`, `0x0010` | 100 Mbit/s, 전이중 |

`phy_poll()`이 레지스터 1을 두 번 읽는 데에도 이유가 있습니다. 링크 비트는 **한 번 끊기면 읽을 때까지 0에 머뭅니다**. 첫 번째 값은 "지난번에 읽은 뒤로 끊긴 적이 있는가", 두 번째 값은 "지금 이어져 있는가"입니다. LAN8742는 끊긴 뒤 협상을 다시 시작하는 데만 약 1.25초가 걸려, 0.5초마다 확인하면 두 번째 값만으로도 보입니다. 첫 번째 값은 메인 루프가 다른 일로 몇 초 막혔을 때 필요합니다. 그 사이 끊겼다가 이어진 링크는 상대나 속도가 바뀌었을 수 있습니다.

### 3. 링크가 바뀔 때마다 MAC을 맞추기

PHY는 상대와 협상해 10이나 100 Mbit/s, 반이중이나 전이중을 정합니다. **MAC은 이 결과를 모릅니다.** HAL의 처음 설정은 100 Mbit/s 전이중이라, 그대로 두면 스위치에 꽂았을 때는 되고 오래된 10 Mbit/s 장비에 꽂으면 안 됩니다. 링크가 바뀔 때마다 PHY에서 읽은 값을 MAC에 씁니다.

```c
/* net.c: main-loop side of the Ethernet port (STM32F4 HAL v1.8.3, lwIP 2.2.0) */
#include "stm32f4xx_hal.h"
#include "lwip/init.h"
#include "lwip/netif.h"
#include "lwip/timeouts.h"
#include "netif/ethernet.h"
#include "phy.h"

extern ETH_HandleTypeDef EthHandle;           /* these three live in ethernetif.c */
err_t ethernetif_init(struct netif *netif);
void  ethernetif_input(struct netif *netif);
int   udp_echo_init(u16_t port);
uint32_t millis(void);

static struct netif nif;
static struct phy_link line;
static int phy = -1;

static void link_changed(void) {
    netif_set_link_down(&nif);
    HAL_ETH_Stop(&EthHandle);                 /* SetMACConfig is refused while running */
    if (!line.up) return;

    ETH_MACConfigTypeDef mac;
    HAL_ETH_GetMACConfig(&EthHandle, &mac);
    mac.Speed      = line.mbps == 100 ? ETH_SPEED_100M : ETH_SPEED_10M;
    mac.DuplexMode = line.full ? ETH_FULLDUPLEX_MODE : ETH_HALFDUPLEX_MODE;
    HAL_ETH_SetMACConfig(&EthHandle, &mac);
    HAL_ETH_Start(&EthHandle);
    netif_set_link_up(&nif);
}

int net_init(void) {
    ip4_addr_t ip, mask, gw;
    IP4_ADDR(&ip, 192, 168, 1, 100);
    IP4_ADDR(&mask, 255, 255, 255, 0);
    IP4_ADDR(&gw, 192, 168, 1, 1);

    lwip_init();
    netif_add(&nif, &ip, &mask, &gw, NULL, ethernetif_init, ethernet_input);
    if (EthHandle.gState != HAL_ETH_STATE_READY) return -1;   /* step 1: REF_CLK */
    phy = phy_find();
    if (phy < 0 || phy_restart(phy) != 0) return -2;          /* step 2: MDIO */
    netif_set_default(&nif);
    netif_set_up(&nif);
    return udp_echo_init(5000) == 0 ? 0 : -3;
}

void net_poll(void) {                         /* call on every turn of the main loop */
    static uint32_t last;
    if (millis() - last >= 500u) {
        last = millis();
        if (phy_poll(phy, &line) == 1) link_changed();
    }
    ethernetif_input(&nif);
    sys_check_timeouts();
}
```

`HAL_ETH_SetMACConfig()`는 동작 중에는 `HAL_ERROR`를 돌려주므로 먼저 멈춥니다. `net_init()`의 음수 값은 어느 지점에서 멈췄는지를 나타냅니다. 첫 보드에서는 이 값을 꼭 출력합니다. 부르는 순서는 다음과 같습니다. 0이 아니면 `net_poll()`을 부르지 않습니다.

```c
/* main.c */
#include <stdio.h>
#include "stm32f4xx_hal.h"

void clock_init_168mhz(void);            /* 4-04 */
void systick_init_1ms(uint32_t cpu_hz);  /* 4-06; its SysTick_Handler() also calls HAL_IncTick() */
int  net_init(void);
void net_poll(void);

int main(void) {
    HAL_Init();
    clock_init_168mhz();
    SystemCoreClockUpdate();
    systick_init_1ms(168000000u);
    int rc = net_init();
    printf("net_init: %d\n", rc);
    while (rc == 0) net_poll();
    for (;;) { }
}
```

### 4. UDP echo

lwIP를 RTOS 없이 쓰면 패킷이 왔을 때 부를 함수를 등록합니다. 이 방식을 raw API라고 합니다. `udp_pcb`는 포트 하나를 맡은 자리이고, `pbuf`는 패킷이 담긴 버퍼입니다.

```c
/* udp_echo.c */
#include "lwip/udp.h"

static void on_packet(void *arg, struct udp_pcb *pcb, struct pbuf *p,
                      const ip_addr_t *from, u16_t port) {
    (void)arg;
    udp_sendto(pcb, p, from, port);    /* same payload, back to the sender */
    pbuf_free(p);                      /* the callback owns p */
}

int udp_echo_init(u16_t port) {
    struct udp_pcb *pcb = udp_new();
    if (pcb == NULL) return -1;
    if (udp_bind(pcb, IP_ADDR_ANY, port) != ERR_OK) { udp_remove(pcb); return -1; }
    udp_recv(pcb, on_packet, NULL);
    return 0;
}
```

받은 `pbuf`는 함수가 돌려줘야 합니다. `pbuf_free()`를 빠뜨리면 처음 몇 번은 잘 되다가 버퍼가 떨어져 수신이 멈춥니다.

## 측정 / 동작 확인

### 여섯 지점을 차례로 봅니다

| | 확인할 것 | 정상 | 아니면 |
|---|---|---|---|
| 1 | `net_init()` | -1이 아님 | PA1에 50 MHz가 오는지 스코프로 봅니다. 안 오면 `nINTSEL`, 크리스털, PHY의 리셋 핀. 오면 `MediaInterface`가 RMII인지, PA1이 AF11인지 |
| 2 | `net_init()` | 0 | -2면 PC1·PA2의 배선, PHY의 전원. 디버거로 레지스터 2와 3을 읽어 `0xFFFF`면 아무도 답하지 않은 것입니다. `0x0007`과 `0xC0Fx`면 배선은 맞고 칩이 LAN8720A입니다. `phy_find()`의 번호를 그 칩에 맞춥니다 |
| 3 | `line.up` | 1 | 케이블, RJ45의 LED, 상대 장비의 전원 |
| 4 | `line.mbps`, `MACCR`의 `FES`(1이면 100 Mbit/s)와 `DM`(1이면 전이중) | 서로 같음 | `link_changed()`가 불렸는지 |
| 5 | MAC의 카운터 | 아래 표 | 아래 표 |
| 6 | `ping`, `nc -u` | 응답 | IP 주소와 넷마스크, PC의 방화벽 |

1번이 `net_init()`에서 드러나는 이유는 MAC의 리셋 방식에 있습니다. `HAL_ETH_Init()`은 `DMABMR`의 `SR`을 켜고 0이 되기를 기다립니다. 이 비트는 MAC 안의 모든 클록 영역이 리셋을 마쳐야 0이 되는데, RMII의 송수신 클록은 REF_CLK에서 나옵니다. 클록이 없으면 끝나지 않고 HAL이 시간 초과를 냅니다. MAC이 MII로 설정됐거나 PA1이 AF11이 아니어도 클록이 MAC에 닿지 않아 결과가 같습니다. **그래서 -1이면 핀에 클록이 있는지부터 재고, 있으면 설정을 봅니다.**

### 카운터로 방향을 찾습니다

4번까지 맞는데 ping이 안 되면 프레임이 어느 방향에서 사라지는지 봅니다. MAC에는 프레임을 세는 레지스터가 있어 디버거로 바로 읽습니다.

| 카운터 | 세는 것 |
|---|---|
| `ETH->MMCTGFCR` | 보낸 프레임 |
| `ETH->MMCRGUFCR` | 나에게 온 정상 프레임(브로드캐스트 제외) |
| `ETH->MMCRFCECR` | CRC가 틀린 프레임 |

정상인 보드라면 ping 한 번에 얼마가 늘어야 할까요? lwIP를 PC에서 빌드해 프레임을 직접 넣어 봤습니다. `send_frame()`과 `receive()`가 MAC 대신 같은 방법으로 셉니다.

<details>
<summary><code>ping_host.c</code>와 빌드 방법</summary>

```c
/* ping_host.c: what a healthy board does with the frames of "ping" and "nc -u" */
#include <stdio.h>
#include <string.h>
#include "lwip/etharp.h"
#include "lwip/inet_chksum.h"
#include "lwip/init.h"
#include "lwip/netif.h"
#include "netif/ethernet.h"

int udp_echo_init(u16_t port);
u32_t sys_now(void) { return 0; }

static const u8_t pc[6] = { 0x02, 0, 0, 0, 0, 0x10 }, board[6] = { 0x02, 0, 0, 0, 0, 0x64 };
static const u8_t all[6] = { 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF };
static struct netif nif;
static unsigned rx_unicast, tx_good;      /* same meaning as MMCRGUFCR and MMCTGFCR */

static const char *kind(const u8_t *f) {
    if (f[12] == 8 && f[13] == 6) return f[21] == 1 ? "ARP request" : "ARP reply";
    return f[23] == 1 ? (f[34] == 8 ? "ping request" : "ping reply") : "UDP";
}

static err_t send_frame(struct netif *n, struct pbuf *p) {
    (void)n;
    u8_t f[128];
    pbuf_copy_partial(p, f, sizeof f, 0);
    tx_good++;
    printf("   board sends %s\n", kind(f));
    return ERR_OK;
}

static void receive(const u8_t *f, u16_t len) {
    if (f[0] != 0xFF) rx_unicast++;       /* the broadcast ARP request is not counted */
    printf("PC sends %s\n", kind(f));
    struct pbuf *p = pbuf_alloc(PBUF_RAW, len, PBUF_POOL);
    pbuf_take(p, f, len);
    if (nif.input(p, &nif) != ERR_OK) pbuf_free(p);
    printf("   counters: rx unicast %u, tx %u\n", rx_unicast, tx_good);
}

static err_t nif_init(struct netif *n) {
    memcpy(n->hwaddr, board, 6);
    n->hwaddr_len = 6;
    n->mtu = 1500;
    n->flags = NETIF_FLAG_BROADCAST | NETIF_FLAG_ETHARP;
    n->output = etharp_output;
    n->linkoutput = send_frame;
    return ERR_OK;
}

static u16_t ip_frame(u8_t *f, u8_t proto, const u8_t *body, u16_t n) {
    u8_t ip[20] = { 0x45, 0, 0, (u8_t)(20 + n), 0, 1, 0, 0, 64, proto, 0, 0,
                    192, 168, 1, 10, 192, 168, 1, 100 };
    u16_t sum = inet_chksum(ip, 20);
    memcpy(ip + 10, &sum, 2);
    memcpy(f, board, 6); memcpy(f + 6, pc, 6); f[12] = 8; f[13] = 0;
    memcpy(f + 14, ip, 20); memcpy(f + 34, body, n);
    return (u16_t)(34 + n);
}

int main(void) {
    ip4_addr_t ip, mask, gw;
    IP4_ADDR(&ip, 192, 168, 1, 100); IP4_ADDR(&mask, 255, 255, 255, 0); IP4_ADDR(&gw, 0, 0, 0, 0);
    lwip_init();
    netif_add(&nif, &ip, &mask, &gw, NULL, nif_init, netif_input);
    netif_set_default(&nif);
    netif_set_up(&nif);
    netif_set_link_up(&nif);
    udp_echo_init(5000);

    u8_t f[128] = { 0 };
    static const u8_t arp[28] = { 0, 1, 8, 0, 6, 4, 0, 1, 0x02, 0, 0, 0, 0, 0x10, 192, 168, 1, 10,
                                  0, 0, 0, 0, 0, 0, 192, 168, 1, 100 };
    tx_good = 0;                          /* forget the announcement of netif_set_link_up() */
    memcpy(f, all, 6); memcpy(f + 6, pc, 6); f[12] = 8; f[13] = 6; memcpy(f + 14, arp, 28);
    receive(f, 42);

    u8_t echo[8] = { 8, 0, 0, 0, 0, 1, 0, 1 };
    u16_t sum = inet_chksum(echo, 8);
    memcpy(echo + 2, &sum, 2);
    receive(f, ip_frame(f, 1, echo, 8));

    static const u8_t udp[13] = { 0x9C, 0x40, 0x13, 0x88, 0, 13, 0, 0, 'h', 'e', 'l', 'l', 'o' };
    receive(f, ip_frame(f, 17, udp, 13));
    return 0;
}
```

```c
/* lwipopts.h: no RTOS, IPv4 with ARP, ICMP and UDP only */
#define NO_SYS                1
#define SYS_LIGHTWEIGHT_PROT  0
#define LWIP_NETCONN          0
#define LWIP_SOCKET           0
#define LWIP_TCP              0
#define MEM_ALIGNMENT         4
#define MEM_SIZE              8192
```

```c
/* arch/cc.h */
#include <stdio.h>
#include <stdlib.h>
#define LWIP_DONT_PROVIDE_BYTEORDER_FUNCTIONS   /* the PC's libc has htons() */
#define LWIP_PLATFORM_DIAG(x)   do { printf x; } while (0)
#define LWIP_PLATFORM_ASSERT(x) do { printf("assert: %s\n", x); abort(); } while (0)
```

```bash
git clone --depth 1 --branch STABLE-2_2_0_RELEASE https://github.com/lwip-tcpip/lwip.git
L=lwip/src
clang -O2 -Wall -Wextra -I. -I$L/include -o ping_host \
  ping_host.c udp_echo.c $L/core/*.c $L/core/ipv4/*.c $L/netif/ethernet.c
./ping_host
```

</details>

```text
   board sends ARP request
PC sends ARP request
   board sends ARP reply
   counters: rx unicast 0, tx 1
PC sends ping request
   board sends ping reply
   counters: rx unicast 1, tx 2
PC sends UDP
   board sends UDP
   counters: rx unicast 2, tx 3
```

PC는 ping보다 먼저 "192.168.1.100은 누구인가"를 모두에게 묻습니다. 이것이 ARP(Address Resolution Protocol)이고, 보드가 답해야 ping이 나옵니다. 첫 줄은 링크가 올라왔을 때 보드가 스스로 보내는 알림입니다. 시험에서는 그 뒤로 송신 수를 0에서 다시 셌으므로, 실제 보드에서는 이 하나가 더해집니다.

ARP 요청은 모두에게 보내는 브로드캐스트라 `MMCRGUFCR`에 잡히지 않습니다. 그래서 이 값이 그대로라고 해서 아무것도 안 들어왔다고 볼 수는 없습니다.

이 순서를 알면 카운터를 읽을 수 있습니다. ping을 치기 전과 후의 차이를 봅니다.

| 보냄 | 받음 | CRC 오류 | 끊긴 곳 |
|---|---|---|---|
| 그대로 | 그대로 | 그대로 | ARP 요청이 안 왔거나, 왔는데 lwIP가 답하지 않음. 아래 순서대로 |
| 그대로 | 그대로 | 늘어남 | 들어오지만 깨짐. 속도 설정, REF_CLK와 `RXD`의 신호 품질 |
| 늘어남 | 그대로 | 그대로 | ARP에 답했는데 PC가 못 받음. `TX_EN`·`TXD` 배선 |
| 그대로 | 늘어남 | 그대로 | PC가 전에 받은 ARP 답을 기억해 ping을 바로 보냈고, 보드가 답하지 않음. 메인 루프가 멈췄는지, 보드의 IP, 빠진 `pbuf_free()`, CCM에 둔 디스크립터 |
| 늘어남 | 늘어남 | 그대로 | 답이 나감. PC의 Wireshark로 그 답을 봅니다 |

**셋 다 그대로일 때**는 원인이 PC부터 배선까지 퍼져 있습니다. 확인하기 쉬운 것부터 봅니다.

1. PC의 주소가 `192.168.1.x`인지 봅니다. 다른 대역이면 PC는 이 보드를 찾는 ARP 요청을 보내지 않습니다. 보드의 IP와 `net_poll()`이 불리는지도 함께 봅니다.
2. `ETH->DMAMFBOCR`의 아래 16비트를 읽습니다. 늘어나면 프레임은 왔는데 받을 버퍼가 없었습니다. 메인 루프가 멈췄거나 `pbuf_free()`가 빠졌습니다. 이 값은 읽으면 0으로 돌아갑니다.
3. `ETH->DMASR`의 `FBES`(비트 13)가 1이면 DMA가 버스 오류로 멈춘 것입니다. 디스크립터와 버퍼가 CCM처럼 DMA가 닿지 않는 메모리에 있는지 봅니다.
4. 모두 정상이면 `CRS_DV`와 `RXD` 배선을 봅니다. `RXD0`과 `RXD1`이 바뀐 경우도 여기서 찾습니다.

**보냄만 늘 때**는 PC에서도 확인할 수 있습니다. `arp -a`에 보드의 MAC 주소가 없으면 답이 도착하지 않은 것입니다.

**둘 다 늘 때**는 PC의 Wireshark에서 `icmp`로 거르고 ping 응답을 엽니다. 응답이 아예 없으면 `TX_EN`·`TXD` 쪽을 다시 봅니다. `Checksum` 줄이 `incorrect`면 앞에서 말한 `CHECKSUM_GEN_ICMP`를 0으로 고칩니다. `correct`인데 ping이 안 된다고 하면 PC의 방화벽입니다.

ping이 되면 `nc -u 192.168.1.100 5000`으로 글자를 보내 되돌아오는지 봅니다.

### PHY 드라이버를 케이블 없이 시험하기

케이블을 뺐다 꽂는 경우는 코드로 흉내 낼 수 있습니다. 아래 결과는 MDIO와 LAN8742의 레지스터를 흉내 낸 모형에 `phy.c`를 그대로 연결해 얻었습니다.

<details>
<summary><code>phy_host.c</code>와 빌드 방법</summary>

```c
/* phy_host.c: run phy.c against a model of the MDIO bus and a LAN8742 */
#include <stdio.h>
#include "stm32f4xx.h"
#undef ETH
static ETH_TypeDef eth;
#define ETH (&eth)
#include "phy.c"

static struct { int present, addr, link, latched_low, scsr, stuck; } phy;
static uint32_t now_ms;

/* The driver polls the time while it waits, so the model finishes the transfer here. */
uint32_t millis(void) {
    uint32_t a = eth.MACMIIAR;
    if (!(a & ETH_MACMIIAR_MB)) return now_ms;
    if (phy.stuck) return ++now_ms;
    int addr = a >> 11 & 31, reg = a >> 6 & 31;
    if (!(a & ETH_MACMIIAR_MW)) {
        uint32_t v = 0xFFFF;                     /* pull-up: nobody drives MDIO */
        if (phy.present && addr == phy.addr) {
            v = 0;
            if (reg == REG_ID1)  v = 0x0007;
            if (reg == REG_ID2)  v = 0xC131;
            if (reg == REG_SCSR) v = (uint32_t)phy.scsr;
            if (reg == REG_BSR) {
                v = 0x7809u | (phy.link && !phy.latched_low ? 4u : 0u);
                phy.latched_low = 0;             /* cleared by reading */
            }
        }
        eth.MACMIIDR = v;
    }
    eth.MACMIIAR = a & ~ETH_MACMIIAR_MB;
    return now_ms;
}

static void poll(const char *what, struct phy_link *l) {
    int rc = phy_poll(phy.addr, l);
    printf("%-26s rc=%2d up=%d %d Mbit/s %s\n", what, rc, l->up, l->mbps, l->full ? "full" : "half");
}

int main(void) {
    struct phy_link l = { 0, 0, 0 };
    phy.stuck = 1;   printf("no answer from the MAC:  phy_find() = %d\n", phy_find());
    phy.stuck = 0;   printf("no PHY on the bus:       phy_find() = %d\n", phy_find());
    phy.present = 1; phy.addr = 1;
    printf("PHY strapped to 1:       phy_find() = %d, restart = %d\n\n", phy_find(), phy_restart(1));

    phy.latched_low = 1;             poll("cable out", &l);
    phy.link = 1; phy.scsr = 0x1018; poll("plugged into a switch", &l);
                                     poll("one second later", &l);
    phy.latched_low = 1; phy.scsr = 0x1004;
                                     poll("moved to a 10 Mbit/s hub", &l);
    phy.latched_low = 1;             poll("cable wiggled", &l);
    phy.link = 0;                    poll("cable out", &l);
    return 0;
}
```

`hostinc/core_cm4.h`에는 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup#pc에서-실패-경로-돌려-보기)에서 쓴 네 줄을 넣습니다.

```bash
clang -O2 -Wall -DSTM32F407xx -Ihostinc -Icmsis-device-f4/Include -I. -o phy_host phy_host.c
./phy_host
```

</details>

```text
no answer from the MAC:  phy_find() = -1
no PHY on the bus:       phy_find() = -1
PHY strapped to 1:       phy_find() = 1, restart = 0

cable out                  rc= 0 up=0 0 Mbit/s half
plugged into a switch      rc= 1 up=1 100 Mbit/s full
one second later           rc= 0 up=1 100 Mbit/s full
moved to a 10 Mbit/s hub   rc= 1 up=1 10 Mbit/s half
cable wiggled              rc= 1 up=1 10 Mbit/s half
cable out                  rc= 1 up=0 0 Mbit/s half
```

`rc`가 1인 줄에서 MAC을 다시 설정합니다. `cable wiggled`는 앞줄과 링크도 속도도 같습니다. 확인과 확인 사이에 끊겼다 이어진 경우이고, 첫 번째 값이 그것을 알려 줬습니다.

이 글의 코드 가운데 보드와 LAN8742로 돌려 본 것은 없습니다. `net.c`는 HAL v1.8.3과 lwIP 2.2.0 헤더로 컴파일만 했으므로, 첫 보드에서는 위의 여섯 지점을 반드시 차례로 확인합니다.

## 자주 보는 함정

> ⚠️ MDC를 너무 빠르게 만듦

`MACMIIAR`의 `CR`은 HCLK를 몇으로 나눠 MDC를 만들지 정합니다. 리셋 값은 42분주라, 168 MHz에서 그대로 두면 4 MHz입니다. STM32와 LAN8742가 모두 정한 한계는 2.5 MHz입니다. 이 글은 102분주로 1.65 MHz를 씁니다. HAL의 PHY 함수를 쓴다면 `HAL_ETH_Init()` **뒤에** `HAL_ETH_SetMDIOClockRange()`를 불러야 합니다. `HAL_ETH_Init()`은 이 함수를 부르지 않고, 앞서 설정한 값은 리셋으로 지웁니다.

> ⚠️ 디스크립터나 버퍼를 CCM에 둠

F407의 0x10000000에 있는 64 KB CCM RAM은 CPU만 읽습니다. Ethernet DMA는 접근하지 못합니다. 링커 스크립트가 `.bss`를 CCM에 두었다면 `DMARxDscrTab`과 `RX_POOL`을 일반 SRAM으로 옮깁니다. DMA와 메모리의 관계는 [4-10](/blog/embedded/modern-recipes/part4-10-dma-basics)에 있습니다.

> ⚠️ 모든 보드가 같은 MAC 주소를 씀

예제의 상수를 그대로 두면 한 대일 때는 되고 두 대를 꽂으면 번갈아 끊깁니다. 스위치는 MAC 주소가 마지막으로 보인 포트로 프레임을 보내기 때문입니다. 시험용이면 칩마다 다른 96비트 고유 번호로 만들 수 있습니다.

```c
void mac_from_uid(uint8_t mac[6]) {
    const uint8_t *uid = (const uint8_t *)UID_BASE;    /* 12 bytes, factory-programmed */
    uint32_t h = 2166136261u;                          /* FNV-1a hash */
    for (int i = 0; i < 12; i++) h = (h ^ uid[i]) * 16777619u;
    mac[0] = 0x02;                                     /* locally administered, unicast */
    mac[1] = 0x00;
    for (int i = 0; i < 4; i++) mac[2 + i] = (uint8_t)(h >> (8 * i));
}
```

`0x02`로 시작하는 주소는 스스로 정한 주소라는 표시입니다. 32비트로 줄였으므로 겹칠 가능성이 0은 아닙니다. 파는 제품에는 할당받은 주소를 써서 보드마다 기록합니다.

> ⚠️ 케이블을 꽂은 채로만 시험함

`net_init()`에서 링크를 기다리면 케이블 없이 켠 장비가 그 자리에서 멈춥니다. 이 글의 코드는 링크를 메인 루프에서만 봅니다. 케이블을 뺀 채 켜고 나중에 꽂는 시험을 꼭 합니다.

## 정리

- 확인은 클록 → MDIO → 링크 → 속도 → 카운터 → ping 순서로 합니다. 앞이 틀리면 뒤는 의미가 없습니다.
- `HAL_ETH_Init()`의 시간 초과는 먼저 REF_CLK를 의심합니다.
- 링크 비트는 끊김을 기억하므로 두 번 읽고, 바뀔 때마다 MAC의 속도와 반이중·전이중을 맞춥니다.
- ping이 안 될 때 송신과 수신 카운터의 차이로 볼 곳을 좁힙니다. 둘 다 늘면 Wireshark로 응답의 검사 합을 봅니다.

다음 편은 [5-13: SD 카드 SPI 모드 + FatFs](/blog/embedded/modern-recipes/part5-13-sd-card-fatfs)입니다. 네트워크로 받은 데이터를 파일로 남길 자리를 만듭니다.

## 참고 자료

- [RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f407-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23 — 33.4.1절은 MDIO, 33.4.3절은 RMII와 REF_CLK, 33.5절은 검사 합, 33.8절은 `MACMIIAR`·`DMABMR`·`DMASR`·`DMAMFBOCR`·MMC 카운터, 39.1절은 고유 번호
- [LAN8742A 데이터시트](https://ww1.microchip.com/downloads/en/DeviceDoc/8742a.pdf) DS00001989A — 3.5절은 MDC 주기, 3.7.1절은 주소, 3.7.4절은 REF_CLK 방향, 4.2절은 레지스터
- [stm32f4xx-hal-driver v1.8.3](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Src/stm32f4xx_hal_eth.c) — `HAL_ETH_Init()`의 리셋 대기와 처음 설정
- [LAN8720A 데이터시트](https://ww1.microchip.com/downloads/en/DeviceDoc/00002165B.pdf) DS00002165B — 레지스터 2·3의 칩 번호
- [lwIP STABLE-2_2_0_RELEASE](https://github.com/lwip-tcpip/lwip/tree/STABLE-2_2_0_RELEASE) — `contrib/examples/ethernetif/ethernetif.c`는 다른 MAC에 붙일 때의 빈 틀

## 관련 항목

- [4-10: DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) — MAC이 프레임을 RAM에 옮기는 방법의 바탕
- [4-04: 클록 설정](/blog/embedded/modern-recipes/part4-04-clock-setup) — MDC 분주의 기준이 되는 HCLK
- [12-13: Matter·Thread](/blog/embedded/modern-recipes/part12-13-matter-thread) — 같은 IP 위에서 도는 스마트홈 규격
