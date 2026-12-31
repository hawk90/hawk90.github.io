---
title: "USB 케이블 하나로 보드를 네트워크 카드와 시리얼 포트로 — configfs 가젯"
slug: "embedded/modern-recipes/part7-24-usb-gadget"
date: 2026-12-31T17:00:00
description: "Linux 보드를 PC에 USB로 꽂으면 네트워크 카드와 시리얼 포트로 보이게 합니다. configfs로 조립해 UDC에 붙이는 스크립트를 만들고, 'Device or resource busy'의 진짜 원인을 찾는 법과 멈추지 않고 정리하는 순서를 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 173
tags: [recipes, linux, usb, gadget, configfs]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **조립을 모두 끝낸 뒤 마지막에 UDC 이름을 쓰고, 지울 때는 UDC를 가장 먼저 비웁니다.** `UDC`에 쓰는 것이 "케이블을 꽂는다"에 해당합니다. 여기서 `Device or resource busy`가 나오면 먼저 `dmesg`를 봅니다. 컨트롤러가 바쁘지 않아도 같은 오류가 나옵니다.

## 어떤 상황에서 쓰나

현장에 나간 Linux 보드에 이더넷 단자가 없습니다. USB-C 단자는 하나 있습니다. PC에 꽂으면 네트워크 카드로 보여서 `ssh`로 들어가고, 네트워크 설정이 망가졌을 때는 시리얼 콘솔로도 들어가고 싶습니다.

USB에서는 한쪽이 host이고 다른 쪽이 device입니다. PC가 host이므로 보드는 device가 되어야 합니다. Linux에서는 device 역할을 하는 보드를 **가젯**(gadget)이라 부릅니다. 필요한 것은 세 가지입니다.

| 이름 | 하는 일 |
|---|---|
| UDC(USB Device Controller) | 보드의 USB 컨트롤러 가운데 device로 동작하는 쪽. `/sys/class/udc/`에 보임 |
| function | PC에 보여 줄 기능 하나. 네트워크는 `ncm`, 시리얼은 `acm` |
| 가젯 | function을 묶고 제품 이름과 번호를 붙인 것 |

MCU에서 같은 일을 하면 디스크립터를 C 배열로 적습니다([5-11](/blog/embedded/modern-recipes/part5-11-usb-device)). Linux에서는 configfs에 디렉터리를 만들면 커널이 디스크립터를 만들어 줍니다. configfs가 무엇인지와 시리얼 하나짜리 예제는 [7-12](/blog/embedded/modern-recipes/part7-12-sysfs)에 있습니다. 이 글은 기능 두 개를 묶고, 안 될 때와 지울 때를 다룹니다.

### 실습 환경

QEMU 11.2.0의 arm64 VM, Debian 13, 커널 `6.12.123+deb13-arm64`에서 돌렸습니다. USB 단자는 `dummy_hcd` 모듈로 흉내 냈습니다. 이 모듈은 가짜 UDC와 가짜 host를 만들어 서로 연결하므로, **한 VM이 보드이면서 PC입니다.** 그래서 디렉터리 순서, 오류, 디스크립터는 확인할 수 있지만 케이블, 전원, 실제 컨트롤러 드라이버, 전송 속도, Windows와 macOS에서의 인식은 확인하지 못했습니다. 소스 링크는 v6.12입니다.

## 조립하고 꽂기

아래 `gadget.sh`가 이 글의 전부입니다.

```sh title="gadget.sh"
#!/bin/sh
# gadget.sh start|stop - one USB cable, a network card and a serial port
G=/sys/kernel/config/usb_gadget/board
SERIAL=$(cut -c1-12 /etc/machine-id)          # use the SoC or eMMC serial on a board
MAC=$(echo "$SERIAL" | sed 's/^..\(..\)\(..\)\(..\)\(..\)\(..\).*/\1:\2:\3:\4:\5/')

start() {
    modprobe libcomposite || return 1
    [ -d $G ] && { echo "already configured, run stop first"; return 1; }
    UDC=$(ls /sys/class/udc | head -n 1)
    [ -n "$UDC" ] || { echo "no UDC: driver missing or port is in host mode"; return 1; }

    mkdir $G && cd $G || return 1
    echo 0x1d6b > idVendor                    # Linux Foundation, for tests only
    echo 0x0104 > idProduct
    echo 0x0100 > bcdDevice
    mkdir strings/0x409
    echo "$SERIAL"      > strings/0x409/serialnumber
    echo "Example"      > strings/0x409/manufacturer
    echo "Sensor board" > strings/0x409/product

    mkdir functions/ncm.usb0 functions/acm.usb0
    echo "02:$MAC" > functions/ncm.usb0/host_addr    # the PC's side
    echo "06:$MAC" > functions/ncm.usb0/dev_addr     # the board's side

    mkdir -p configs/c.1/strings/0x409
    echo "NCM + ACM" > configs/c.1/strings/0x409/configuration
    echo 250 > configs/c.1/MaxPower                  # mA
    ln -s functions/ncm.usb0 configs/c.1/
    ln -s functions/acm.usb0 configs/c.1/

    echo "$UDC" > UDC || return 1                    # last step: plug in
}

stop() {
    cd $G 2>/dev/null || return 0
    [ -z "$(cat UDC)" ] || echo "" > UDC             # first step: unplug
    rm -f configs/c.1/ncm.usb0 configs/c.1/acm.usb0
    rmdir configs/c.1/strings/0x409 configs/c.1
    rmdir functions/ncm.usb0 functions/acm.usb0
    rmdir strings/0x409
    cd / && rmdir $G
}

case "$1" in
start) start ;;
stop)  stop ;;
*)     echo "usage: $0 start|stop"; exit 2 ;;
esac
```

눈여겨볼 곳은 네 군데입니다.

- **링크가 있어야 기능이 들어갑니다.** `functions/` 아래에 만든 것은 부품일 뿐이고, `configs/c.1/`에 심볼릭 링크를 걸어야 PC에 보입니다.
- **MAC 주소를 정해 줍니다.** 비워 두면 [무작위로 정해집니다](https://github.com/torvalds/linux/blob/v6.12/Documentation/usb/gadget-testing.rst). VM에서 가젯을 두 번 만들어 보니 `host_addr`이 `26:09:df:e3:8f:fc`와 `06:9b:52:12:f3:03`으로 달랐습니다. PC가 보기에는 부팅할 때마다 새 네트워크 카드가 꽂히는 셈이고, 어제 정한 IP 설정이 따라오지 않습니다. 이 스크립트는 `machine-id`에서 만듭니다. 이미지를 복사해 같은 `machine-id`가 여러 보드에 있다면 MAC도 겹치므로 칩의 고유 번호를 씁니다. 이때 `SERIAL`은 16진수 열두 자리여야 합니다.
- **`0x1d6b`는 시험용입니다.** Linux Foundation의 번호이므로 제품에는 자기 회사의 VID를 씁니다.
- **`UDC`는 마지막입니다.** 이 줄이 실행되는 순간 PC가 디스크립터를 읽어 갑니다.

### 돌려 보기

```bash
sudo modprobe dummy_hcd        # VM only; a board has its own UDC driver
sudo ./gadget.sh start
sudo dmesg | tail; lsusb -t
```

```text
usb 1-1: new high-speed USB device number 3 using dummy_hcd
usb 1-1: New USB device found, idVendor=1d6b, idProduct=0104, bcdDevice= 1.00
usb 1-1: Product: Sensor board
usb 1-1: SerialNumber: 343cf1d2ac14
cdc_ncm 1-1:1.0 usb1: register 'cdc_ncm' at usb-dummy_hcd.0-1, CDC NCM (NO ZLP), 02:3c:f1:d2:ac:14
cdc_ncm 1-1:1.0 enx023cf1d2ac14: renamed from usb1
cdc_acm 1-1:1.2: ttyACM0: USB ACM device

    |__ Port 001: Dev 003, If 0, Class=Communications, Driver=cdc_ncm, 480M
    |__ Port 001: Dev 003, If 1, Class=CDC Data, Driver=cdc_ncm, 480M
    |__ Port 001: Dev 003, If 2, Class=Communications, Driver=cdc_acm, 480M
    |__ Port 001: Dev 003, If 3, Class=CDC Data, Driver=cdc_acm, 480M
```

시각과 몇 줄은 줄였습니다. 여기 나온 것은 모두 PC 쪽의 기록입니다. 보드 쪽과 PC 쪽의 이름은 이렇게 짝이 됩니다.

| 기능 | 보드에서 | PC에서 |
|---|---|---|
| 네트워크 | `usb0` | `enx023cf1d2ac14` |
| 시리얼 | `/dev/ttyGS0` | `/dev/ttyACM0` |

IP 주소는 USB가 정해 주지 않습니다. 양쪽에 직접 주거나 보드에서 DHCP 서버를 돌립니다. VM에서는 PC 쪽 장치를 다른 네트워크 네임스페이스로 옮겨서, 두 주소가 정말로 USB를 거치게 했습니다.

```bash
P=enx023cf1d2ac14
ip netns add pc; ip link set $P netns pc
ip addr add 192.168.7.2/24 dev usb0; ip link set usb0 up
ip -n pc addr add 192.168.7.1/24 dev $P; ip -n pc link set $P up
ip netns exec pc ping -c 3 192.168.7.2
```

```text
3 packets transmitted, 3 received, 0% packet loss, time 2006ms
```

시리얼은 `/dev/ttyACM0`에 쓴 `hello board`가 `/dev/ttyGS0`에서, 반대로 쓴 `hello pc`가 PC 쪽에서 읽혔습니다. 로그인 콘솔로 쓰려면 보드에서 `systemctl enable --now serial-getty@ttyGS0.service`를 실행합니다. 이 명령은 돌려 보지 않았습니다.

## PC에 아무것도 나타나지 않을 때

일부러 function을 만들기만 하고 링크를 걸지 않았습니다.

```bash
G=/sys/kernel/config/usb_gadget/wrong
mkdir $G; echo 0x1d6b > $G/idVendor; echo 0x0104 > $G/idProduct
mkdir $G/functions/ncm.usb0 $G/configs/c.1
echo dummy_udc.0 > $G/UDC
```

```text
bash: line 1: echo: write error: Device or resource busy
```

바쁜 것은 없습니다. 이 오류만 보면 다른 가젯을 찾아 헤매게 됩니다. 진짜 이유는 `dmesg`의 **첫 줄**에 있습니다.

```text
Config c/1 of wrong needs at least one function.
udc dummy_udc.0: failed to start wrong: -22
configfs-gadget.wrong gadget.0: probe with driver configfs-gadget.wrong failed with error -22
UDC core: wrong: couldn't find an available UDC or it's busy
```

가젯을 붙이다 실패하면 커널은 이유와 상관없이 "빈 UDC를 찾지 못했다"로 끝내고 `-EBUSY`를 돌려줍니다([`core.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/usb/gadget/udc/core.c#L1707-L1712)). UDC 이름을 `dummy.udc.0`으로 잘못 썼을 때도, 다른 가젯이 이미 그 UDC를 쓸 때도 같은 오류였습니다. 이 둘은 `dmesg`에 마지막 줄만 나옵니다.

| 증상 | 원인 | 확인 |
|---|---|---|
| `/sys/class/udc/`가 비어 있음 | UDC 드라이버가 없거나 단자가 host 모드 | 커널 설정, Device Tree의 `dr_mode` |
| `UDC` 쓰기가 busy, `dmesg`에 `needs at least one function` | 링크를 걸지 않음 | `ls configs/c.1/` |
| `UDC` 쓰기가 busy, `dmesg`에는 `couldn't find`만 | 이름이 틀렸거나 다른 가젯이 사용 중 | `ls /sys/class/udc`, `cat /sys/kernel/config/usb_gadget/*/UDC` |
| 링크를 걸 때 `Invalid argument` | 이미 꽂힌 가젯에 기능을 더함 | `UDC`를 비우고 다시 |
| 쓰기는 성공, PC가 조용함 | 케이블, 단자, VBUS 감지 | `cat /sys/class/udc/*/state` |

첫 줄의 `dr_mode`는 `host`, `peripheral`, `otg` 가운데 하나이고 [기본값은 `otg`](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/usb/usb-drd.yaml#L23-L30)입니다. 단자가 device로만 쓰인다면 `peripheral`이 가장 분명합니다.

마지막 줄은 이 VM에서 만들 수 없는 경우라 돌려 보지 못했습니다. `state`가 `not attached`에 머물면 PC와 이야기를 시작하지도 못한 것이므로 충전 전용 케이블이 아닌지, 다른 단자에 꽂지 않았는지부터 봅니다. 반대로 `configured`를 "지금 연결되어 있다"로 읽으면 안 됩니다. VM에서는 가젯을 지운 뒤에도 `configured`가 그대로 남아 있었습니다. 이 값은 UDC 드라이버가 바꿔 주어야 바뀝니다.

## 지울 때

`rm -rf`로는 지워지지 않습니다. configfs의 파일은 커널의 설정값이라 지울 수 없습니다.

```text
rm: cannot remove '/sys/kernel/config/usb_gadget/wrong/webusb/use': Operation not permitted
```

그런데 그 와중에 심볼릭 링크는 지워집니다. 꽂힌 가젯에서 링크를 지우면 커널이 [그 자리에서 UDC를 떼어 냅니다](https://github.com/torvalds/linux/blob/v6.12/drivers/usb/gadget/configfs.c#L489-L503). 오류만 잔뜩 나오고 연결은 끊긴, 반만 지워진 가젯이 남습니다. `gadget.sh stop`처럼 만든 순서를 거꾸로 밟습니다.

1. `UDC`를 비웁니다. PC에서 장치가 사라집니다.
2. `configs/c.1/`의 링크를 지웁니다.
3. `configs`의 문자열, `configs/c.1`, `functions/*`, `strings/0x409` 순서로 `rmdir`합니다.
4. 가젯 디렉터리를 `rmdir`합니다.

### `stop`이 끝나지 않을 때

`/dev/ttyGS0`을 누가 열어 둔 채 `stop`을 실행했더니 5초를 기다려도 끝나지 않았고, `board` 디렉터리가 남았습니다.

```bash
sleep 100 < /dev/ttyGS0 &
timeout 5 ./gadget.sh stop; echo $?     # 124: killed by timeout
```

시리얼 function을 지우는 코드는 [포트가 닫힐 때까지 기다립니다](https://github.com/torvalds/linux/blob/v6.12/drivers/usb/gadget/function/u_serial.c#L1219-L1227). 시간 제한이 없습니다. 콘솔을 띄워 두었다면 `gadget.sh stop` 전에 `systemctl stop serial-getty@ttyGS0.service`를 먼저 합니다. `ttyGS0`을 연 프로세스는 `fuser /dev/ttyGS0`으로 찾습니다. 기능 구성을 바꾸지 않고 잠시 뽑은 것처럼만 하려면 `UDC`만 비웠다가 다시 쓰면 됩니다.

## 어떤 기능을 고를까

| 하려는 일 | function | 알아 둘 것 |
|---|---|---|
| `ssh`, 파일 복사 | `ncm` | PC의 OS가 드라이버를 갖고 있어야 함 |
| 로그인 콘솔 | `acm` | 부트로더와 초기 커널 로그는 나오지 않음 |
| 둘 다 | 두 개를 한 config에 | 이 글의 스크립트 |
| 파일을 USB 메모리처럼 | `mass_storage` | 보드와 PC가 같은 파일 시스템을 동시에 쓰면 깨짐 |
| 내 프로토콜 | FunctionFS | 사용자 공간 프로그램이 디스크립터와 데이터를 직접 다룸 |

아래 두 줄은 돌려 보지 않았습니다. `ncm`이 PC에서 잡히지 않는다면 PC에 `ecm`이나 `rndis`용 드라이버가 있는지 확인합니다. 만드는 방법은 같고 디렉터리 이름만 다릅니다.

USB 콘솔은 가젯이 뜬 뒤에야 동작합니다. 부팅이 중간에 멈추면 아무것도 보이지 않으므로 기판의 UART 핀은 남겨 둡니다. 케이블을 꽂은 누구에게나 네트워크와 로그인 창을 여는 것이기도 합니다. 출고할 제품이라면 켤 조건을 먼저 정합니다.

## 정리

- function을 만들고, config에 링크하고, 마지막에 `UDC`를 씁니다.
- `UDC` 쓰기의 `Device or resource busy`는 여러 원인이 같이 쓰는 오류입니다. `dmesg`의 첫 줄을 봅니다.
- `host_addr`와 `dev_addr`를 정해 두어야 PC가 같은 네트워크 카드로 알아봅니다.
- 지울 때는 `ttyGS0`을 쓰는 프로그램을 멈추고, `UDC`를 비우고, 만든 역순으로 지웁니다.

## 다음 편

다음은 7-25, 드라이버의 값을 사용자 공간에 내보내는 네 가지 길입니다.

## 관련 항목

- [7-12: sysfs·configfs 활용](/blog/embedded/modern-recipes/part7-12-sysfs) — configfs의 기본과 시리얼 가젯
- [5-11: USB Device 기초](/blog/embedded/modern-recipes/part5-11-usb-device) — 디스크립터를 직접 적는 MCU 쪽
- [커널 문서: Linux USB gadget configured through configfs](https://github.com/torvalds/linux/blob/v6.12/Documentation/usb/gadget_configfs.rst)
