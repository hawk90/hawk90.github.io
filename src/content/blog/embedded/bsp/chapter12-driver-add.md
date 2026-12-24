---
title: "BSP 드라이버 추가 — 보드별 Peripheral 통합 흐름"
slug: "embedded/bsp/chapter12-driver-add"
date: 2026-05-18T09:12:00
description: "회로도에 칩이 하나 늘었을 때 드라이버를 새로 써야 하는지 판단하고, 안 붙으면 노드에서 probe까지 어디서 끊겼는지 찾습니다. Linux 6.12.119를 i.MX 8M Plus EVK 모델에서 부팅해 끊기는 자리를 하나씩 만들어 봅니다."
series: "BSP Development"
seriesOrder: 12
tags: [embedded, bsp, driver, peripheral]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

**칩이 하나 늘었을 때 할 일은 대개 드라이버 작성이 아니라 디바이스 트리 노드 하나입니다.** 그 노드가 동작하지 않으면 노드, 버스, 장치, 드라이버, 전원과 핀, probe 순서로 처음 끊긴 자리를 찾습니다.

## 회로도에 칩 하나가 새로 생겼다

MyBoard의 새 회로도에 온도 센서 TMP105와 EEPROM 24C02가 추가됐습니다. 둘 다 I2C3에 달렸고 주소는 0x48과 0x50, 전원은 3.3 V 레일 `VEXT_3V3`입니다. 노드를 쓰고 부팅했는데 온도 파일이 보이지 않습니다. **드라이버를 새로 써야 할까요, 아니면 드라이버는 있는데 안 붙은 것일까요? 안 붙었다면 어디서 끊겼을까요?**

이 글은 이 질문을 센서 하나로 끝까지 따라갑니다. 먼저 드라이버가 필요한지 판단하고, 정상으로 붙은 모습을 본 다음, 같은 보드를 한 군데씩 고장 내며 증거가 어디에 남는지 확인합니다. [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)의 디바이스 트리(DT)와 [Ch 8](/blog/embedded/bsp/chapter08-kernel-config)의 커널 설정을 읽었다고 보고 설명합니다.

![장치가 노드, 버스, 장치, 드라이버, 전원·클록·핀, probe, 사용자 공간의 일곱 단계를 차례로 지나고, 단계마다 끊기는 이유와 증거가 남는 곳이 옆에 적힌 그림](/images/blog/bsp/diagrams/ch12-driver-path.svg)

그림은 위에서 아래로 읽습니다. 앞 단계가 끝나야 다음 단계가 시작되므로, 오른쪽 열의 증거를 위에서부터 확인해 처음 어긋난 줄을 찾으면 됩니다.

실험에는 Linux 6.12.119와 QEMU 10.0의 `imx8mp-evk` 모델을 썼습니다. MyBoard가 바탕으로 삼은 i.MX 8M Plus EVK를 흉내 낸 모델이고, 여기에 TMP105와 EEPROM 모델을 붙였습니다. 드라이버와 커널 로그는 실물과 같은 코드가 만들지만 배선과 전압은 모델에 없습니다. 실물에서 다르게 보이는 곳은 그 자리에 적습니다.

## 드라이버를 새로 써야 하나

칩 이름으로 커널 소스부터 찾습니다. 드라이버와 binding을 따로 찾아야 합니다. **binding**은 그 칩의 노드에 어떤 속성을 써야 하는지 정한 YAML 문서입니다.

```text
$ cd ~/lab/linux-6.12.119
$ grep -rn '"ti,tmp105"' drivers/
drivers/hwmon/lm75.c:841:		.compatible = "ti,tmp105",
$ grep -rn 'ti,tmp105' Documentation/devicetree/bindings/
Documentation/devicetree/bindings/hwmon/lm75.yaml:38:      - ti,tmp105
$ grep -n 'lm75.o' drivers/hwmon/Makefile
117:obj-$(CONFIG_SENSORS_LM75)	+= lm75.o
```

파일 이름은 `lm75.c`이지만 TMP105도 처리합니다. 드라이버 파일은 처음 지원한 칩의 이름을 따는 일이 많으므로 파일 이름이 아니라 내용을 검색합니다. 마지막 줄은 켜야 할 설정이 `CONFIG_SENSORS_LM75`라고 알려 줍니다.

검색 결과에 따라 할 일이 넷으로 갈립니다. 위에서부터 읽고 처음 맞는 줄에서 멈춥니다.

| 확인한 것 | 할 일 | 예 |
|---|---|---|
| `compatible`이 드라이버와 binding에 있다 | DT 노드와 `CONFIG`만 추가 | `ti,tmp105` → `lm75.c` |
| 내 칩은 없지만, 이미 있는 칩과 레지스터와 동작이 같다 | binding에 이름을 더하고 `compatible`에 둘을 차례로 적음 | `"renesas,r1ex24002", "atmel,24c02"` |
| 같은 계열이지만 비트 수나 변환 시간 같은 값이 다르다 | 기존 드라이버의 표에 한 항목 추가 | `nxp,p3t1755` → `lm75.c` |
| 레지스터 구조가 맞는 드라이버가 없다 | 새 드라이버와 새 binding | 회사가 만든 FPGA 블록 |

둘째 줄과 셋째 줄은 데이터시트의 레지스터 표로 가릅니다. 둘째 줄처럼 적었을 때 한 드라이버가 두 이름을 모두 알면 앞의 이름이 이깁니다. 앞의 이름을 아는 드라이버가 없으면 뒤의 이름을 아는 드라이버가 붙습니다. 그래서 뒤의 이름은 그 드라이버가 그대로 다뤄도 결과가 맞을 때만 적습니다. 비슷하다는 이유로 적으면 어떻게 되는지는 [뒤에서](#붙었는데-틀린-경우) 봅니다.

`compatible`이 검색되지 않는데 칩 이름만 나오는 드라이버도 있습니다. 온도 센서 EMC1413이 그렇습니다. `emc1403.c`에는 I2C 이름 표만 있고 DT용 표가 없습니다. 이 경우의 증상은 [4단계](#4단계-드라이버가-노드를-알아보나)에서 확인합니다.

TMP105는 첫 줄입니다. 쓸 것은 노드뿐입니다.

```dts title="myboard.dts"
// SPDX-License-Identifier: GPL-2.0
/* The new page of the schematic, on top of the reference board */
#include "imx8mp-evk.dts"

&i2c1 {
	pmic@25 {
		regulators {
			/* the label is ours, the node comes from the reference board */
			reg_vdd_3v3: BUCK4 {
			};
		};
	};
};

&i2c3 {
	sensor: temperature-sensor@48 {
		compatible = "ti,tmp105";
		reg = <0x48>;
		vs-supply = <&reg_vext_3v3>;
	};

	eeprom@50 {
		compatible = "atmel,24c02";
		reg = <0x50>;
		pagesize = <8>;
		vcc-supply = <&reg_vext_3v3>;
	};
};
```

`compatible`과 `reg`는 데이터시트와 회로도에서 옵니다. TMP105는 주소 핀 A0가 GND면 0x48, 전원이면 0x49입니다. 전원 속성의 이름은 회로도의 레일 이름이 아니라 binding이 정합니다. `lm75.yaml`은 `vs-supply`, `at24.yaml`은 `vcc-supply`입니다. EEPROM의 `pagesize`는 한 번에 쓸 수 있는 바이트 수로, binding이 틀린 값은 데이터를 잃게 할 수 있다고 경고하는 속성입니다. 이것도 데이터시트에서 확인합니다.

`&i2c1` 부분은 PMIC의 3.3 V 출력에 `reg_vdd_3v3`이라는 이름을 붙일 뿐입니다. 전원을 잘못 연결하는 실험에서 씁니다.

이 파일은 실험을 짧게 하려고 EVK 파일을 그대로 include했습니다. `reg_vext_3v3`과 `&i2c3`의 `status = "okay"`, `clock-frequency`, 핀 설정이 모두 그 파일에 있습니다. [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)처럼 `imx8mp.dtsi`에서 시작하는 보드라면 이것들도 보드 파일에 직접 적습니다.

## 붙은 모습부터 본다

고장을 찾으려면 정상이 어떻게 생겼는지 알아야 합니다. 이 글에서 `$`는 개발 PC, `#`은 보드의 프롬프트입니다. 보드 명령은 `run.sh`가 부팅한 모델 안에서 실행하며, 방법은 [글 끝](#전체-코드로-재현하기)에 있습니다.

```text
# dmesg | grep -E '2-0048|2-0050'
[    0.740191] at24 2-0050: 256 byte 24c02 EEPROM, writable, 8 bytes/write
[    1.343742] lm75 2-0048: hwmon0: sensor 'tmp105'
# cat /sys/bus/i2c/devices/2-0048/hwmon/hwmon0/temp1_input
25437
# cat /sys/bus/i2c/devices/2-0048/modalias
of:Ntemperature-sensorT(null)Cti,tmp105
# grep tmp105 /lib/modules/*/modules.alias
alias i2c:tmp105 lm75
alias of:N*T*Cti,tmp105C* lm75
alias of:N*T*Cti,tmp105 lm75
```

`2-0048`은 Linux의 2번 I2C 버스에 있는 0x48 주소라는 뜻입니다. 버스 번호는 DT의 `aliases`가 정합니다. 이 보드에서는 `i2c0`이 `&i2c1`을 가리키므로 회로도의 I2C3이 2번입니다. 온도 단위는 1/1000 °C라서 25437은 25.437 °C입니다. 모델에 넣은 값은 25.438 °C이고, TMP105의 12비트 눈금 0.0625 °C에 맞춰 내려간 값이 보입니다.

`modalias`와 `modules.alias`는 모듈이 저절로 올라오는 원리입니다. 커널은 장치마다 `modalias` 문자열을 만들고, 새 장치 알림을 받는 사용자 공간 프로그램 udev는 그 문자열로 `modprobe`를 부르고, `modprobe`는 `modules.alias`에서 맞는 줄을 찾아 `lm75`를 올립니다. 두 파일을 나란히 보면 저절로 올라올 수 있는 장치인지 알 수 있습니다.

## 한 군데씩 끊어 본다

이제 같은 보드를 단계마다 하나씩 고장 냅니다. 온도 파일이 없다는 증상은 모두 같습니다. 달라지는 것은 증거입니다.

### 1단계: 노드가 실행 중인 DT에 있나

소스의 DTS가 아니라 **커널이 받은 DT**를 봅니다. DTB를 새로 빌드하고 보드에 옮기지 않았거나 부트로더가 다른 파일을 읽으면 소스와 다릅니다.

```text
# ls /sys/firmware/devicetree/base/soc@0/bus@30800000/i2c@30a40000
#address-cells         eeprom@50              pinctrl-names
#size-cells            gpio@20                reg
clock-frequency        interrupts             status
clocks                 name                   temperature-sensor@48
codec@1a               phandle
compatible             pinctrl-0
```

노드가 있으면 `status`를 봅니다. SoC 파일의 컨트롤러는 대부분 `"disabled"`로 시작하므로 보드 파일에서 `"okay"`로 바꿔야 합니다. 노드 자신뿐 아니라 위쪽 노드도 모두 켜져 있어야 합니다. 꺼진 노드는 장치가 되지 않고 커널 로그에도 아무것도 남지 않습니다.

반대로 켜기 전에 꺼진 이유도 읽습니다. EVK의 `&i2c5`에는 `/* can1 pins conflict with i2c5 */`라는 주석이 붙어 있습니다.

### 2단계: 위쪽 버스가 돌고 있나

I2C 장치는 컨트롤러 드라이버가 붙은 다음에 만들어집니다. `i2c-imx` 모듈을 빼고 부팅하면 센서 이름은 커널 로그에 한 번도 나오지 않습니다. 컨트롤러에 드라이버가 붙었는지는 `ls -l /sys/bus/platform/devices/30a40000.i2c/driver`로 봅니다. 링크가 없으면 센서가 아니라 컨트롤러 노드로 같은 질문을 처음부터 다시 합니다. 아래는 [뒤에서 만들 스크립트](#순서를-스크립트로-옮긴다)가 그렇게 물은 결과입니다.

```text
ok      node    ti,tmp105 
        asking about /soc@0/bus@30800000/i2c@30a40000
        | ok      node    fsl,imx8mp-i2c fsl,imx21-i2c 
        | ok      device  platform 30a40000.i2c
        | STOP 4  no driver here takes it: wrong compatible, or CONFIG is off
STOP 2  the bus above this node is not running
```

### 3단계: 버스가 장치를 만들었나

오디오 코덱의 주소를 0x48로 잘못 적었다고 합시다. 한 버스에 같은 주소가 둘이면 먼저 만들어진 쪽만 남습니다.

```text
# dmesg | grep 0x48
[    0.746531] i2c i2c-2: Failed to register i2c client tmp105 at 0x48 (-16)
# cat /sys/bus/i2c/devices/2-0048/name
wm8960
```

-16은 `EBUSY`입니다. `2-0048`은 있지만 센서가 아니라 코덱입니다. 장치 이름만 확인하면 지나치기 쉬우므로 `name`이나 `of_node`까지 봅니다.

### 4단계: 드라이버가 노드를 알아보나

드라이버가 붙은 장치에는 `driver` 링크가 있습니다. `ls -l /sys/bus/i2c/devices/2-0048/driver`가 실패하고 커널 로그가 조용하면 먼저 이 단계를 봅니다. 다음 네 경우의 겉모습이 같습니다. 넷 다 아니면 드라이버가 칩을 조용히 거절한 것일 수 있으므로 [6단계](#6단계-probe가-왜-실패했나)로 갑니다.

| 원인 | 가르는 방법 |
|---|---|
| `compatible` 오타 (`ti,tmp150`) | `modalias`의 이름을 소스에서 검색하면 없음 |
| `CONFIG_SENSORS_LM75`가 꺼짐 | 소스에는 있고 `modules.alias`에는 없음 |
| 모듈이 있으나 올라오지 않음 | `modules.alias`에 있고 `/sys/module/lm75`가 없음 |
| 드라이버에 DT용 표가 없음 | `modules.alias`에 `i2c:` 줄만 있고 `of:` 줄이 없음 |

드라이버가 커널에 빌트인이면 `modules.alias`에 나오지 않습니다. 이때는 `zcat /proc/config.gz`(`CONFIG_IKCONFIG_PROC`)나 빌드한 `.config`에서 설정을 확인합니다.

마지막 줄이 EMC1413의 경우입니다. 같은 자리에 `microchip,emc1413`을 적으면 자동으로는 올라오지 않지만, 손으로 올리면 붙습니다.

```text
# grep emc1413 /lib/modules/*/modules.alias
alias i2c:emc1413 emc1403
# cat /sys/bus/i2c/devices/2-0048/modalias
of:Ntemperature-sensorT(null)Cmicrochip,emc1413
# modprobe emc1403
# cat /sys/bus/i2c/devices/2-0048/hwmon/hwmon0/name
emc1413
```

DT로 만든 I2C 장치의 `modalias`는 `of:`로 시작하는데 모듈이 아는 이름은 `i2c:`뿐입니다. 붙일 때는 I2C core가 제조사 이름을 떼고 비교하기 때문에 성공합니다. 그래서 개발자의 보드에서는 되고 새로 설치한 보드에서는 안 되는 일이 생깁니다. 드라이버를 빌트인으로 만들거나 `/etc/modules-load.d/`에 이름을 적으면 됩니다. 근본 해결은 드라이버에 DT용 표를 더하는 패치입니다.

### 5단계: 전원, 클록, 핀이 준비됐나

드라이버가 맞아도 필요한 자원이 아직 없으면 커널은 probe를 미룹니다. 이것이 **deferred probe**이고, 드라이버가 `-EPROBE_DEFER`를 돌려주거나 driver core가 공급자를 기다릴 때 일어납니다. 기다리는 장치는 debugfs에 모입니다. 센서 전원을 드라이버가 붙지 않은 PMIC의 출력으로 바꾼 결과입니다.

```text
# grep 2-0048 /sys/kernel/debug/devices_deferred
2-0048	i2c: wait for supplier /soc@0/bus@30800000/i2c@30a20000/pmic@25/regulators/BUCK4
# cat /sys/bus/i2c/devices/2-0048/waiting_for_supplier
1
```

센서를 고칠 일이 아니라 PMIC가 왜 안 붙었는지 물어야 한다는 뜻입니다. 이 모델에는 PMIC가 없으니 답은 6단계에 있습니다.

이유가 항상 적히지는 않습니다. `VEXT_3V3` 노드를 `disabled`로 만들면 이유 칸이 비어 있고 `waiting_for_supplier`는 0입니다. 드라이버가 regulator를 얻지 못했는데 메시지를 남기지 않은 경우입니다. 이때는 노드의 `*-supply`, `clocks`, `*-gpios`가 가리키는 노드를 하나씩 확인합니다.

`devices_deferred`를 볼 수 없는 제품 이미지라면 커널 로그를 봅니다. 모듈을 켠 커널은 새로 등록되는 드라이버가 10초 동안 없으면 기다리는 장치를 출력합니다.

```text
# dmesg | grep '2-0048: deferred'
[   11.521014] i2c 2-0048: deferred probe pending: (reason unknown)
```

꺼진 노드를 가리킬 때의 결과는 자원마다 다릅니다. 6.12.119의 regulator는 끝없이 기다리고, 클록은 `-ENOENT`(-2)로 바로 실패합니다. 클록 쪽 동작은 6.12.26에서 바뀌었고 그전에는 클록도 기다렸습니다. 그래서 꺼진 클록을 가리키는 장치는 `devices_deferred`가 아니라 6단계에서 찾게 됩니다. 클록이 켜져 있는데 드라이버가 없으면 5단계입니다.

핀 충돌은 기다리지 않고 바로 실패합니다. 센서가 LED의 핀을 함께 요청하면 다음과 같습니다.

```text
# dmesg | grep 'already requested'
[    1.249701] imx8mp-pinctrl 30330000.pinctrl: pin MX8MP_IOMUXC_NAND_READY_B already requested by gpio-leds; cannot claim for 2-0048
# grep '^pin 72 ' /sys/kernel/debug/pinctrl/30330000.pinctrl/pinmux-pins
pin 72 (MX8MP_IOMUXC_NAND_READY_B): gpio-leds 30220000.gpio:80 function pinctrl group gpioledgrp
```

둘째 명령은 핀마다 지금 누가 쓰는지 보여 줍니다. 핀 설정을 읽고 쓰는 방법은 [Ch 4](/blog/embedded/bsp/chapter04-pinmux-clock)에 있습니다.

### 6단계: probe가 왜 실패했나

드라이버가 붙으려다 실패하면 대개 오류 번호가 남습니다. 회로도의 A0가 GND가 아니라 전원에 연결돼 센서가 실제로는 0x49에 있는 경우입니다. `i2cdetect`는 버스에서 대답하는 주소를 보여 줍니다. `UU`는 드라이버가 쓰고 있는 주소입니다.

```text
# dmesg | grep 2-0048
[    1.353592] lm75 2-0048: probe with driver lm75 failed with error -110
# i2cdetect -y -r 2 0x48 0x51
     0  1  2  3  4  5  6  7  8  9  a  b  c  d  e  f
00:                                                 
10:                                                 
20:                                                 
30:                                                 
40:                         -- 49 -- -- 4c -- -- -- 
50: UU --                                           
60:                                                 
70:                                                 
```

DT가 말한 0x48에는 아무도 없고 0x49에 칩이 있습니다. 0x4c는 모델에 함께 붙여 둔 EMC1413입니다. `i2cdetect`는 실제로 버스에 접근하므로 읽기만 해도 상태가 바뀌는 칩이 있는 버스에서는 범위를 좁혀 씁니다.

실물에서는 이 고장이 더 조용합니다. 칩이 ACK을 보내지 않으면 `i2c-imx` 드라이버는 `-ENXIO`를 돌려주는데, driver core는 `-ENXIO`와 `-ENODEV`를 "내 장치가 아니다"로 보고 디버그 메시지로만 남깁니다. 이 번호는 컨트롤러마다 다릅니다. `i2c-omap`과 DesignWare 컨트롤러는 `-EREMOTEIO`(-121)를 돌려주고, 드라이버가 이 값을 그대로 넘기면 로그에 오류가 남습니다. QEMU의 컨트롤러 모델은 이때 인터럽트를 올리지 않아 시간 초과(-110)로 바뀝니다. 조용한 실패는 `CONFIG_DYNAMIC_DEBUG`를 켠 커널에서 볼 수 있습니다. EEPROM을 빈 주소 0x51로 옮기고 다시 붙인 결과입니다. at24는 읽기에 실패하면 `-ENODEV`를 돌려줍니다.

```text
# echo 'func call_driver_probe +p' > /proc/dynamic_debug/control
# echo 2-0051 > /sys/bus/i2c/drivers/at24/bind
sh: write error: No such device
# dmesg | tail -1
[    1.909615] at24 2-0051: probe with driver at24 rejects match -19
```

오류 번호별로 먼저 볼 곳은 다음과 같습니다. 실물 보드 기준입니다. 위에서 -110으로 나온 틀린 주소는 이 보드의 실물이라면 -6이 되고, 디버그 메시지를 켜야 로그에 보입니다.

| 번호 | 이름 | 먼저 볼 곳 |
|---|---|---|
| -2 | `ENOENT` | 필요한 속성이나 클록이 없거나 꺼져 있음 |
| -6 | `ENXIO` | 칩이 대답하지 않음, `interrupts`가 없음 |
| -16 | `EBUSY` | 주소나 메모리 영역을 다른 장치가 씀 |
| -19 | `ENODEV` | ID가 다르거나 드라이버가 칩을 찾지 못함 |
| -110 | `ETIMEDOUT` | 전원, 버스 배선, 컨트롤러의 클록과 인터럽트 |
| -121 | `EREMOTEIO` | 일부 컨트롤러에서 칩이 대답하지 않음 |

`probe()` 안의 어느 호출이 실패했는지 좁히는 방법은 [Platform 드라이버 작성](/blog/embedded/modern-recipes/part7-08-platform-driver)에서 다룹니다.

## 순서를 스크립트로 옮긴다

여기까지의 순서는 기계적으로 따라갈 수 있습니다. `whynot.sh`는 노드 경로 하나를 받아 처음 끊긴 단계에서 멈추고, 원인이 다른 장치에 있으면 그 장치로 옮겨 같은 질문을 합니다. BusyBox 셸이나 Debian의 `/bin/sh`(dash)만 있으면 돌아갑니다. PMIC를 기다리는 센서에 물은 결과입니다.

```text
# sh /whynot.sh /soc@0/bus@30800000/i2c@30a40000/temperature-sensor@48
ok      node    ti,tmp105 
ok      device  i2c 2-0048
        reason: i2c: wait for supplier /soc@0/bus@30800000/i2c@30a20000/pmic@25/regulators/BUCK4
        asking about /soc@0/bus@30800000/i2c@30a20000/pmic@25
        | ok      node    nxp,pca9450c 
        | ok      device  i2c 0-0025
        |         [    1.828053] nxp-pca9450 0-0025: Read device id error
        |         [    1.828232] nxp-pca9450 0-0025: probe with driver nxp-pca9450 failed with error -110
        | STOP 6  driver nxp-pca9450 gave up: Connection timed out
STOP 5  2-0048 waits for a supplier
```

센서에서 시작했지만 고칠 곳은 대답하지 않는 PMIC라는 데까지 갑니다. 종료 코드는 끊긴 단계의 번호입니다.

스크립트가 맞는지는 일부러 망가뜨린 DTB로 확인했습니다. 아래 표의 "부팅 전 검사"는 같은 DTB를 `dtc`와 `dt-validate`에 넣었을 때 새 경고가 나왔는지입니다.

| 망가뜨린 것 | 멈춘 단계 | 부팅 전 검사 |
|---|---|---|
| 노드가 없는 예전 DTB | 1 | 못 잡음 |
| 센서나 버스가 `disabled` | 1 | 못 잡음 |
| 컨트롤러 모듈이 없음 | 2 | 못 잡음 |
| 코덱과 주소가 겹침 | 3 | 잡음 |
| `compatible` 오타 | 4 | 잡음 |
| `CONFIG`가 꺼짐, 모듈 미적재 | 4 | 못 잡음 |
| DT용 표도 binding도 없는 이름 | 4 | 잡음 |
| 전원이 꺼진 노드나 죽은 PMIC를 가리킴 | 5 | 못 잡음 |
| LED와 핀이 겹침 | 5 | 못 잡음 |
| 센서의 주소 핀이 다르게 연결됨 | 6 | 못 잡음 |
| 전원 속성 이름이 틀림 | 붙음 | 잡음 |
| 비슷한 다른 칩의 이름을 씀 | 붙음 | 못 잡음 |

부팅 전 검사와 부팅 후 추적은 서로 다른 고장을 잡습니다. 둘 다 돌립니다. 새 DTB는 다음처럼 검사합니다. `static.sh`는 EVK 파일이 원래 내는 경고를 빼고 보여 줍니다.

```text
$ bash static.sh log/typo.dtb log/same-address.dtb
== typo
/soc@0/bus@30800000/i2c@30a40000/temperature-sensor@48: failed to match any schema with compatible: ['ti,tmp150']
== same-address
Warning (i2c_bus_reg): /soc@0/bus@30800000/i2c@30a40000/codec@1a: I2C bus unit address format error, expected "48"
```

<details>
<summary>진단 스크립트 전체: whynot.sh</summary>

root로 실행하고, debugfs와 `/lib/modules`의 `modules.alias`가 필요합니다. 붙지 않은 장치에는 맞는 드라이버로 probe를 한 번 더 시도합니다. 원인을 따라 옮겨 간 버스 컨트롤러나 PMIC에도 똑같이 하므로, 다시 초기화하면 위험한 장치가 그 길에 있으면 쓰지 않습니다. 클록이나 인터럽트 컨트롤러처럼 커널이 장치를 만들기 전에 가져가는 노드는 판정하지 않고 9로 끝냅니다.

```bash title="whynot.sh"
#!/bin/sh
# usage: whynot.sh NODE    NODE is a device tree path, for example /soc@0/bus@30800000/i2c@30a40000
# Follow NODE until a driver is bound and say where the chain stops. It tries to bind once more.
# exit 0: bound   1: node   2: bus   3: device   4: driver   5: supplier or pin   6: probe   9: bad call or cannot tell
base=/sys/firmware/devicetree/base
node=/${1#/}; node=${node%/}; depth=${2:-0}
ok()   { echo "ok      $*"; }
stop() { n=$1; shift; echo "STOP $n  $*"; exit "$n"; }
note() { echo "        $*"; }
ask()  {                                             # the same questions about node $1
	note "asking about $1"
	[ "$depth" -ge 5 ] || sh "$0" "$1" $((depth + 1)) | sed 's/^/        | /'
}
text() { tr '\0' '\n' < "$1"; }                      # a string property, one string per line
dev_of() {                                           # the device made from node $1
	for l in /sys/bus/*/devices/*/of_node; do
		[ -e "${l%of_node}modalias" ] && [ "$(readlink -f "$l")" = "$base$1" ] &&
			{ readlink -f "${l%/of_node}"; return; }
	done
}
takers() {                                           # modules with an alias for $1, those that name this bus first
	while read -r _ a m; do case $1 in $a) echo "$m" ;; esac; done < "$mod/modules.alias" | sort -u |
		while read -r m; do
			grep -q "^alias $bus:.* $m\$" "$mod/modules.alias" && echo "0 $m" || echo "1 $m"
		done | sort | cut -d' ' -f2
}
phandle_of() { find "$base" -name phandle | while read -r p; do cmp -s "$p" "$1" && dirname "$p"; done; }

[ -d "$base" ] && [ -n "$node" ] && [ -f /sys/kernel/debug/devices_deferred ] ||
	{ echo "usage: whynot.sh NODE (needs a device tree and debugfs)" >&2; exit 9; }
mod=/lib/modules/$(uname -r)
[ -f "$mod/modules.alias" ] || { echo "no $mod/modules.alias" >&2; exit 9; }

# 1. the node is in the running tree, and nothing on the way is switched off
[ -d "$base$node" ] || stop 1 "the running tree has no $node"
p=$node
while [ -n "$p" ]; do
	if [ -f "$base$p/status" ]; then
		s=$(text "$base$p/status")
		case $s in okay|ok) ;; *) stop 1 "$p has status \"$s\"" ;; esac
	fi
	p=${p%/*}
done
[ -f "$base$node/compatible" ] || stop 1 "$node has no compatible"
ok "node    $(text "$base$node/compatible" | tr '\n' ' ')"

# 2 and 3. the controller above is running, and it made a device
dev=$(dev_of "$node")
if [ -z "$dev" ]; then
	up=${node%/*}; updev=$(dev_of "$up")
	# the root and a simple-bus need no driver. What they skip was taken by early code, before devices exist
	if [ -z "$up" ] || text "$base$up/compatible" 2>/dev/null | grep -qx simple-bus; then
		echo "cannot tell: early kernel code takes $node without a device" >&2; exit 9
	fi
	if [ -z "$updev" ] || [ ! -e "$updev/driver" ]; then
		ask "$up"
		stop 2 "the bus above this node is not running"
	fi
	dmesg | grep -F "$node" | tail -1
	for r in "$base$up"/*/reg; do
		[ "$r" != "$base$node/reg" ] && cmp -s "$r" "$base$node/reg" && note "same reg: ${r#"$base"}"
	done
	stop 3 "$(basename "$updev") is running but made no device for this node"
fi
name=$(basename "$dev"); bus=$(basename "$(readlink -f "$dev/subsystem")")
ok "device  $bus $name"

bound() {
	ok "driver  $(basename "$(readlink -f "$dev/driver")")"
	for p in "$base$node"/*-supply; do
		[ -e "$p" ] && [ ! -d "$dev/regulator" ] || continue     # a regulator is listed in another way
		s=$(basename "$p" -supply)
		grep -q " $name-$s " /sys/kernel/debug/regulator/regulator_summary ||
			note "the driver never took $s-supply; is the name right?"
	done
	for c in "$dev"/[!:]*/*/device; do
		[ "$(readlink -f "$c")" = "$dev" ] && c=${c%/device} && ok "class   ${c#"$dev/"}"
	done
	exit 0
}
waits() {
	why=$(sed -n "s/^$name	//p" /sys/kernel/debug/devices_deferred)
	note "reason: ${why:-(the driver gave none)}"
	case $why in *"wait for supplier /"*)
		p=/${why#*supplier /}
		while [ -n "$p" ] && [ ! -e "$base$p/compatible" ]; do p=${p%/*}; done
		ask "$p" ;;
	esac
	for l in "$dev"/supplier:*; do
		[ -e "$l" ] || continue
		s=$(readlink -f "$l/supplier")
		[ -e "$s/driver" ] || [ ! -e "$s/of_node" ] ||
			{ p=$(readlink -f "$s/of_node"); ask "${p#"$base"}"; }
	done
	for p in "$base$node"/*-supply; do
		[ -e "$p" ] || continue
		s=$(phandle_of "$p")
		[ -f "$s/status" ] && [ "$(text "$s/status")" != okay ] &&
			note "$(basename "$p") points at ${s#"$base"}, status \"$(text "$s/status")\""
	done
	stop 5 "$name waits for a supplier"
}
[ -e "$dev/driver" ] && bound
grep -q "^$name	" /sys/kernel/debug/devices_deferred && waits

# a refusal with ENODEV or ENXIO is only a debug message, so switch that message on
quiet=/proc/dynamic_debug/control
[ -w "$quiet" ] && echo 'func call_driver_probe +p' > "$quiet"

# hand the device to driver $1 once more and read the answer
again() {
	last=$(dmesg | tail -1)
	err=$( { LC_ALL=C env echo "$name" > "$1/bind"; } 2>&1 ); err=${err##*: }    # dash's own echo hides the reason
	[ -e "$dev/driver" ] && { note "bound on this try, not before"; bound; }
	new=$(dmesg | last=$last awk '{ l[NR] = $0 } $0 == ENVIRON["last"] { s = NR } END { while (++s <= NR) print l[s] }')
	# ENODEV is also what "this driver is not for you" looks like. Only the debug message tells them apart
	case $err:$new in
	*"rejects match"*) ;;
	"No such device:"*) if [ "$2" = maybe ] || [ -w "$quiet" ]; then return; fi ;;
	esac
	grep -q "^$name	" /sys/kernel/debug/devices_deferred && waits
	[ -z "$new" ] || echo "$new" | sed 's/^/        /'
	case $new in *"already requested by"*) stop 5 "$name wants a pin that is taken" ;; esac
	stop 6 "driver $(basename "$(readlink -f "$1")") gave up: $err"
}

# 4. the name the device asks for, then the names it could be known by. 5 and 6: ask the loaded modules again
own=$(cat "$dev/modalias")
names=$(echo "$own"; text "$base$node/compatible" | sed 's/^/of:N*T*C/'; echo "$bus:$(cat "$dev/name" 2>/dev/null)")
while IFS= read -r alias; do
	for m in $(takers "$alias"); do
		for d in /sys/module/"$m"/drivers/"$bus":*; do [ -e "$d/bind" ] && again "$d"; done
	done
done <<END
$names
END
while IFS= read -r alias; do
	for m in $(takers "$alias"); do
		[ -d "/sys/module/$m" ] && continue
		[ "$alias" = "$own" ] && stop 4 "module $m lists it but is not loaded"
		stop 4 "module $m knows only the name $alias, so nothing loads it by itself"
	done
done <<END
$names
END
ko=$(find "$mod" -name '*.ko' | while read -r k; do
	text "$k" | grep -qxF "$(echo "$names" | sed 's/^/alias=/')" && { echo "${k##*/}"; break; }
done)
[ -z "$ko" ] || stop 4 "$ko takes it but modules.alias does not list it: run depmod"
# built-in drivers are in no list, so offer the device to each of them
for d in /sys/bus/"$bus"/drivers/*; do [ -e "$d/bind" ] && again "$d" maybe; done
[ -w "$quiet" ] || note "or a built-in driver said ENODEV; CONFIG_DYNAMIC_DEBUG=y would show it"
stop 4 "no driver here takes it: wrong compatible, or CONFIG is off"
```

</details>

## 붙었는데 틀린 경우

그림의 7단계, 드라이버가 붙은 뒤의 이야기입니다. 앞 절의 고장 표에서 마지막 두 줄은 `driver` 링크도 있고 온도도 읽힙니다. 그래서 가장 늦게 발견됩니다.

**전원 이름이 틀린 경우.** `vs-supply`를 `vdd-supply`로 적으면 드라이버는 `vs`를 찾지 못합니다. regulator core는 전원이 늘 켜져 있다고 보고 가짜 regulator를 내줍니다.

```text
# dmesg | grep 2-0048
[    1.311384] lm75 2-0048: supply vs not found, using dummy regulator
[    1.318972] lm75 2-0048: hwmon0: sensor 'tmp105'
```

센서는 동작합니다. 하지만 커널은 센서가 `VEXT_3V3`을 쓴다는 사실을 모릅니다. 이 보드의 `VEXT_3V3`은 끄는 핀이 없어 문제가 드러나지 않습니다. GPIO나 PMIC로 끌 수 있는 레일이라면, 다른 사용자가 없어질 때 센서가 쓰는 중에도 전원이 꺼집니다. 정상일 때 `regulator_summary`에는 레일 아래에 사용자가 보입니다.

```text
# grep -A2 VEXT_3V3 /sys/kernel/debug/regulator/regulator_summary
 VEXT_3V3                         2    2      0 unknown  3300mV     0mA  3300mV  3300mV 
    2-0048-vs                     1                                 0mA     0mV     0mV
    2-0050-vcc                    0                                 0mA     0mV     0mV
```

첫 숫자가 켜 둔 횟수입니다. 레일이 2인 것은 센서가 켠 1에, 커널이 끌 수 없는 전원에 처음부터 더해 두는 1이 합쳐진 값입니다. EEPROM이 0인 것은 정상입니다. at24는 읽고 쓸 때만 전원을 켭니다. 이름이 틀린 DTB는 `dt-validate`가 `'vdd-supply' was unexpected`로 잡습니다.

**비슷한 칩의 이름을 쓴 경우.** `ti,tmp105` 대신 `national,lm75`를 적어도 붙습니다. 같은 25.438 °C에서 읽은 값이 다릅니다.

| `compatible` | `temp1_input` | 드라이버가 아는 분해능 |
|---|---:|---|
| `ti,tmp105` | 25437 | 12비트, 0.0625 °C |
| `national,lm75` | 25000 | 9비트, 0.5 °C |

`national,lm75`로 붙으면 드라이버가 TMP105를 12비트로 바꾸지 않습니다. 그래서 칩도 전원을 켠 직후의 9비트로 잽니다.

`dt-validate`도 `whynot.sh`도 이것을 잡지 못합니다. 두 이름 모두 올바른 이름이기 때문입니다. 알고 있는 온도와 비교하는 확인을 bring-up 목록에 넣어야 합니다.

## 표에 한 줄 더하기

판단표의 셋째 줄을 실제로 해 봅니다. NXP P3T1755는 `lm75` 계열 온도 센서이고 6.12에는 없습니다. 메인라인은 6.14에서 이 칩을 추가했습니다. 드라이버의 새 함수는 없고, 칩의 값을 적은 표 항목과 이름 둘, binding 한 줄이 전부입니다.

```diff title="p3t1755.patch"
Two changes of v6.14 on top of 6.12.119: the binding and the driver of NXP P3T1755.
The changes to Documentation/hwmon/lm75.rst are left out.
---
diff --git a/Documentation/devicetree/bindings/hwmon/lm75.yaml b/Documentation/devicetree/bindings/hwmon/lm75.yaml
--- a/Documentation/devicetree/bindings/hwmon/lm75.yaml
+++ b/Documentation/devicetree/bindings/hwmon/lm75.yaml
@@ -28,6 +28,7 @@ properties:
       - maxim,max31725
       - maxim,max31726
       - maxim,mcp980x
+      - nxp,p3t1755
       - nxp,pct2075
       - st,stds75
       - st,stlm75
diff --git a/drivers/hwmon/lm75.c b/drivers/hwmon/lm75.c
--- a/drivers/hwmon/lm75.c
+++ b/drivers/hwmon/lm75.c
@@ -38,6 +38,7 @@ enum lm75_type {		/* keep sorted in alphabetical order */
 	max6626,
 	max31725,
 	mcp980x,
+	p3t1755,
 	pct2075,
 	stds75,
 	stlm75,
@@ -222,6 +223,13 @@ static const struct lm75_params device_params[] = {
 		.default_resolution = 9,
 		.default_sample_time = MSEC_PER_SEC / 18,
 	},
+	[p3t1755] = {
+		.clr_mask = 1 << 1 | 1 << 7,	/* disable SMBAlert and one-shot */
+		.default_resolution = 12,
+		.default_sample_time = 55,
+		.num_sample_times = 4,
+		.sample_times = (unsigned int []){ 28, 55, 110, 220 },
+	},
 	[pct2075] = {
 		.default_resolution = 11,
 		.default_sample_time = MSEC_PER_SEC / 10,
@@ -734,6 +742,7 @@ static const struct i2c_device_id lm75_ids[] = {
 	{ "max31725", max31725, },
 	{ "max31726", max31725, },
 	{ "mcp980x", mcp980x, },
+	{ "p3t1755", p3t1755, },
 	{ "pct2075", pct2075, },
 	{ "stds75", stds75, },
 	{ "stlm75", stlm75, },
@@ -813,6 +822,10 @@ static const struct of_device_id __maybe_unused lm75_of_match[] = {
 		.compatible = "maxim,mcp980x",
 		.data = (void *)mcp980x
 	},
+	{
+		.compatible = "nxp,p3t1755",
+		.data = (void *)p3t1755
+	},
 	{
 		.compatible = "nxp,pct2075",
 		.data = (void *)pct2075
```

`default_resolution`은 온도의 비트 수, `sample_times`는 고를 수 있는 변환 주기(ms)입니다. 둘 다 데이터시트의 값입니다. `lm75_ids`는 I2C 이름 표, `lm75_of_match`는 DT용 표입니다. EMC1413에서 본 문제를 피하려면 둘 다 채워야 합니다.

패치 전후를 같은 DTB로 비교합니다. `$D`는 DTB가 있는 폴더로, [글 끝](#전체-코드로-재현하기)에서 정합니다.

```bash
N=/soc@0/bus@30800000/i2c@30a40000/temperature-sensor@48
cp $D/myboard.dtb p3t1755.dtb
fdtput -t s p3t1755.dtb $N compatible nxp,p3t1755
bash run.sh p3t1755.dtb; bash static.sh p3t1755.dtb
patch -d linux-6.12.119 -p1 < p3t1755.patch
bash build.sh
bash run.sh p3t1755.dtb; bash static.sh p3t1755.dtb
```

```text
ok      node    nxp,p3t1755 
ok      device  i2c 2-0048
STOP 4  no driver here takes it: wrong compatible, or CONFIG is off
== p3t1755
/soc@0/bus@30800000/i2c@30a40000/temperature-sensor@48: failed to match any schema with compatible: ['nxp,p3t1755']
patching file Documentation/devicetree/bindings/hwmon/lm75.yaml
patching file drivers/hwmon/lm75.c
ok      node    nxp,p3t1755 
ok      device  i2c 2-0048
ok      driver  lm75
ok      class   hwmon/hwmon0
== p3t1755
```

QEMU에는 P3T1755 모델이 없어 TMP105 모델이 자리를 대신했습니다. 이 결과가 보여 주는 것은 드라이버가 이름을 알아보고 붙는다는 것까지입니다. 온도와 변환 주기가 맞는지는 실제 칩에서 확인합니다.

패치를 쓰기 전에 더 새로운 메인라인에 같은 변경이 있는지부터 찾습니다. 있으면 그대로 가져오는 편이 낫고, 들고 다니는 방법은 [Ch 21](/blog/embedded/bsp/chapter21-maintenance)에 있습니다.

## 맞는 드라이버가 없을 때

회사가 만든 FPGA 블록처럼 레지스터 구조가 새로우면 드라이버를 씁니다. 순서는 binding으로 필요한 자원 정하기, 드라이버 작성, `Kconfig`와 `Makefile` 등록, DT 노드 추가, 앞의 단계로 확인, 업스트림 제안입니다. 그래도 바닥부터 쓰지는 않습니다. 온도면 hwmon(hardware monitoring), ADC(Analog-to-Digital Converter)면 IIO(Industrial I/O), LED면 leds처럼 커널에 이미 있는 **서브시스템**에 등록하면 사용자 공간 인터페이스를 새로 만들지 않아도 됩니다.

다음은 레지스터, 인터럽트, 클록을 얻는 데까지만 쓴 뼈대입니다. 다음 장에서 여기에 전력 관리를 붙입니다.

```c title="mychip/mychip.c"
// SPDX-License-Identifier: GPL-2.0
/* The smallest platform driver that takes registers, an interrupt and a clock */
#include <linux/clk.h>
#include <linux/io.h>
#include <linux/mod_devicetable.h>
#include <linux/module.h>
#include <linux/platform_device.h>

struct mychip_data {
	void __iomem *base;
	struct clk *clk;
	int irq;
};

static int mychip_probe(struct platform_device *pdev)
{
	struct mychip_data *priv;

	priv = devm_kzalloc(&pdev->dev, sizeof(*priv), GFP_KERNEL);
	if (!priv)
		return -ENOMEM;

	priv->base = devm_platform_ioremap_resource(pdev, 0);
	if (IS_ERR(priv->base))
		return PTR_ERR(priv->base);

	priv->irq = platform_get_irq(pdev, 0);
	if (priv->irq < 0)
		return priv->irq;

	priv->clk = devm_clk_get_enabled(&pdev->dev, NULL);
	if (IS_ERR(priv->clk))
		return dev_err_probe(&pdev->dev, PTR_ERR(priv->clk), "no clock\n");

	platform_set_drvdata(pdev, priv);
	dev_info(&pdev->dev, "clock %lu Hz\n", clk_get_rate(priv->clk));
	return 0;
}

static const struct of_device_id mychip_of_match[] = {
	{ .compatible = "myvendor,mychip-v1" },
	{ }
};
MODULE_DEVICE_TABLE(of, mychip_of_match);

static struct platform_driver mychip_driver = {
	.driver = {
		.name = "mychip",
		.of_match_table = mychip_of_match,
	},
	.probe = mychip_probe,
};
module_platform_driver(mychip_driver);

MODULE_DESCRIPTION("MyVendor MyChip example");
MODULE_LICENSE("GPL");
```

- `devm_`으로 시작하는 함수로 얻은 자원은 probe가 실패하거나 장치가 떨어질 때 커널이 되돌립니다. `devm_clk_get_enabled()`는 클록을 끄는 일까지 맡으므로 이 드라이버에는 `remove`가 없습니다.
- `dev_err_probe()`는 `-EPROBE_DEFER`면 오류를 찍지 않고 이유를 `devices_deferred`에 남깁니다. 5단계에서 이유 칸이 비지 않게 하는 함수입니다.
- `MODULE_DEVICE_TABLE`이 `modules.alias`의 `of:` 줄을 만듭니다. 빠지면 모듈이 저절로 올라오지 않습니다.

`platform_get_irq()`는 번호만 얻습니다. 처리 함수는 클록을 켜고 장치의 인터럽트를 끈 다음에 `devm_request_irq()`로 등록합니다.

`remove`가 필요하면 반환형은 `void`입니다. `int`를 돌려주는 예전 예제는 6.12.119에서 `incompatible pointer type` 오류로 컴파일되지 않습니다.

메인라인에 넣을 드라이버는 `drivers/<subsystem>/`에 두고 `Kconfig`와 `Makefile`에 등록합니다. match, 해제 순서, 실패 판정을 포함한 작성법은 [Platform 드라이버 작성](/blog/embedded/modern-recipes/part7-08-platform-driver)에 있습니다.

### binding을 쓰고 검사하기

새 `compatible`에는 binding이 따라옵니다. 코드보다 먼저 쓰면 어떤 자원이 필요한지 정리됩니다.

```yaml title="myvendor,mychip.yaml"
# SPDX-License-Identifier: GPL-2.0-only OR BSD-2-Clause
%YAML 1.2
---
$id: http://devicetree.org/schemas/misc/myvendor,mychip.yaml#
$schema: http://devicetree.org/meta-schemas/core.yaml#

title: MyVendor MyChip controller

maintainers:
  - BSP Developer <bsp@example.com>

properties:
  compatible:
    const: myvendor,mychip-v1

  reg:
    maxItems: 1

  interrupts:
    maxItems: 1

  clocks:
    maxItems: 1

required:
  - compatible
  - reg
  - interrupts
  - clocks

additionalProperties: false

examples:
  - |
    #include <dt-bindings/interrupt-controller/arm-gic.h>

    mychip@2f000000 {
        compatible = "myvendor,mychip-v1";
        reg = <0x2f000000 0x1000>;
        interrupts = <GIC_SPI 42 IRQ_TYPE_LEVEL_HIGH>;
        clocks = <&clks 23>;
    };
```

커널 트리에 넣고 문서 자체와 예제를 검사합니다.

```text
$ export PATH=$HOME/lab/venv/bin:$PATH
$ cp myvendor,mychip.yaml linux-6.12.119/Documentation/devicetree/bindings/misc/
$ make -s -C linux-6.12.119 O=$PWD/out dt_binding_check DT_SCHEMA_FILES=myvendor,mychip.yaml
warning: python package 'yamllint' not installed, skipping
```

오류가 없으면 통과입니다. 예제에서 `clocks` 줄을 지우고 다시 돌리면 검사가 동작한다는 것을 볼 수 있습니다.

```text
mychip@2f000000: 'clocks' is a required property
```

이제 보드의 DTB도 이 binding으로 검사됩니다. `interrupts`를 빠뜨린 노드는 부팅하면 probe가 -6으로 실패하지만, binding이 있으면 부팅 전에 `'interrupts' is a required property`로 걸립니다. 커널 트리 안에서 보드 전체를 볼 때는 `make dtbs_check`를 씁니다.

업스트림에 보낼 때 binding은 드라이버와 다른 패치로 나눕니다. `myvendor`처럼 `vendor-prefixes.yaml`에 없는 회사 이름은 등록하는 패치도 필요합니다.

## 다른 버스에서도 같은 순서

I2C가 아니어도 단계는 같습니다. 달라지는 것은 장치를 만드는 쪽과 마지막에 볼 파일입니다. 자동 적재에 쓰는 이름도 다릅니다. SPI 장치는 DT로 만들어도 `modalias`가 `spi:`로 시작합니다. 그래서 I2C와 반대로, DT용 표만 있고 `spi_device_id` 표가 없는 드라이버는 저절로 올라오지 않습니다.

| 장치 | 3단계의 이름 | 7단계에서 볼 것 |
|---|---|---|
| I2C EEPROM | `2-0050` | `/sys/bus/i2c/devices/2-0050/eeprom` |
| I2C ADC | `2-0049` | `/sys/bus/iio/devices/iio:deviceN/in_voltage0_raw` |
| SPI flash | `spi0.0` | `/proc/mtd` |
| SD 슬롯 | `30b50000.mmc` | `/sys/bus/mmc/devices`의 `mmc1:…` |
| SoC 안의 블록 | `2f000000.mychip` | 드라이버가 등록한 서브시스템 |

**EEPROM.** at24는 칩을 **NVMEM**에 등록합니다. NVMEM은 MAC 주소나 일련번호처럼 작은 비휘발성 데이터를 다루는 서브시스템이고, 전체 내용은 `eeprom` 파일로 읽습니다. `r1ex24002`처럼 DT용 표에 없는 이름은 뒤에 적은 `atmel,24c02`로 붙습니다.

**ADC.** ADC는 센서와 변환기를 다루는 **IIO**에 등록됩니다. ADS1015는 채널을 자식 노드로 적습니다. `reg`는 핀 번호가 아니라 측정 조합의 번호입니다. 0은 AIN0과 AIN1의 차이, 4는 AIN0과 GND의 차이입니다. 회로도만 보고 AIN0을 `channel@0`으로 적으면 다른 전압을 읽습니다.

```dts title="adc.dts"
// SPDX-License-Identifier: GPL-2.0
/* MyBoard with an ADC on the same bus */
#include "myboard.dts"

&i2c3 {
	adc@49 {
		compatible = "ti,ads1015";
		reg = <0x49>;
		#address-cells = <1>;
		#size-cells = <0>;

		channel@4 {
			reg = <4>;		/* AIN0 to GND */
			ti,gain = <2>;		/* full scale is 2.048 V */
			ti,datarate = <4>;	/* 1600 samples per second */
		};
	};
};
```

이 노드는 `dt-validate`까지만 통과시켰습니다. QEMU에 ADS1015 모델이 없습니다. 실물에서는 `in_voltage0_raw`에 `in_voltage0_scale`을 곱하면 mV가 됩니다.

**PMIC.** 출력마다 `regulators` 아래에 노드가 있고, 소비자는 그 노드의 이름표를 `*-supply`로 가리킵니다. PCA9450은 `nxp,pca9450a`, `nxp,pca9450b`, `nxp,pca9450c`로 나뉘고, 같은 드라이버가 `nxp,pca9451a`도 다룹니다. EVK는 `c`입니다. 전압 범위와 `regulator-always-on`은 회로도의 모든 소비자를 확인하고 정합니다. 범위를 넓게 적으면 칩이 견디지 못하는 전압까지 커널이 허용합니다. 출력별 노드의 모양은 `imx8mp-evk.dts`의 `pmic@25`에 있습니다.

**LED와 GPIO.** 핀을 GPIO로 바꾸는 `pinctrl` 설정과 `gpios` 속성이 둘 다 필요합니다. i.MX는 핀을 `fsl,pins`로 적고, `pinctrl-single,pins`를 쓰는 SoC도 있습니다. EVK의 LED가 `gpio-leds`와 `gpioledgrp`로 이 모양을 보여 줍니다.

### SPI flash와 파티션

SPI NOR flash의 노드는 다음과 같습니다. 거의 모든 칩이 `jedec,spi-nor` 하나로 붙습니다. 드라이버가 칩의 JEDEC ID를 읽고, 표에 없는 칩이면 칩 안의 SFDP(Serial Flash Discoverable Parameters) 표에서 크기를 알아내기 때문입니다.

```dts
flash@0 {
	compatible = "jedec,spi-nor";
	reg = <0>;
	spi-max-frequency = <50000000>;

	partitions {
		compatible = "fixed-partitions";
		#address-cells = <1>;
		#size-cells = <1>;

		partition@0 {
			label = "u-boot-env";
			reg = <0x0 0x40000>;
		};

		partition@40000 {
			label = "config";
			reg = <0x40000 0x1c0000>;
		};
	};
};
```

`reg = <0>`은 주소가 아니라 칩 선택(CS) 번호입니다. CS가 GPIO에 연결됐으면 컨트롤러 노드에 `cs-gpios`를 적습니다. 파티션의 `reg`는 시작 위치와 크기입니다.

`imx8mp-evk` 모델 대신, SPI flash가 달린 `xlnx-zcu102` 모델에서 부팅했습니다. 이 모델의 flash는 1 MB입니다.

```text
$ bash flash.sh
[    0.203456] 2 fixed-partitions partitions found on MTD device spi0.0
[    0.203522] Creating 2 MTD partitions on "spi0.0":
[    0.205070] mtd: partition "config" extends beyond the end of device "spi0.0" -- size truncated to 0xc0000
dev:    size   erasesize  name
mtd0: 00040000 00010000 "u-boot-env"
mtd1: 000c0000 00010000 "config"
```

두 파티션의 합은 2 MB라서 뒤쪽이 잘렸습니다. 커널은 경고만 남기고 계속하므로 `/proc/mtd`의 크기를 설계와 비교합니다. `CONFIG_MTD_OF_PARTS`가 꺼진 커널에서는 경고도 없이 `mtd0` 하나가 flash 전체로 나옵니다.

### SD 슬롯

EVK의 SD 슬롯은 사용자가 카드를 꽂는 자리라 속성이 더 있습니다.

```dts
&usdhc2 {
	/* pinctrl and clock properties left out */
	cd-gpios = <&gpio2 12 GPIO_ACTIVE_LOW>;
	vmmc-supply = <&reg_usdhc2_vmmc>;
	bus-width = <4>;
	status = "okay";
};
```

`cd-gpios`는 카드 감지 핀, `vmmc-supply`는 카드 전원, `bus-width`는 연결된 데이터 선의 수입니다. SD 카드만 꽂는 슬롯이면 `no-mmc`와 `no-sdio`로 다른 종류를 찾는 과정을 생략할 수 있습니다. 카드를 꽂은 모델에서는 `mmc1: new high speed SD card`가 나오고 `regulator_summary`에 `30b50000.mmc-vmmc`가 생깁니다. 컨트롤러는 붙었는데 이 줄이 없으면 카드 감지와 전원부터 봅니다.

## 자주 하는 실수

- **드라이버 순서를 initcall로 맞추기.** `subsys_initcall()`이나 `late_initcall()`은 빌트인 드라이버의 초기화 순서만 바꿉니다. 모듈로 빌드하면 모두 `module_init()`과 같습니다. 장치 사이의 의존성은 DT의 phandle로 적고 deferred probe에 맡깁니다.
- **부트로더가 켜 둔 전원과 클록에 기대기.** 처음에는 동작하다가 커널이 쓰는 이가 없는 클록(`clk_disable_unused()`)과 regulator(`regulator_late_cleanup()`)를 끄는 순간 멈춥니다. binding에 있는 `clocks`와 `*-supply`를 빠짐없이 적습니다.
- **고친 드라이버를 트리 밖에 쌓아 두기.** 커널을 올릴 때마다 다시 맞춰야 합니다. 메인라인 드라이버를 먼저 쓰고, 고친 것은 업스트림에 보냅니다.

## 전체 코드로 재현하기

Debian 13(arm64) 가상 머신에 빈 디스크 5 GB, 메모리 3 GB가 있으면 됩니다. 커널에서 받는 양은 약 140 MB입니다. 패키지는 root로 설치합니다.

```bash
apt-get install --no-install-recommends curl ca-certificates xz-utils gcc libc6-dev \
  make bc bison flex perl cpio kmod patch device-tree-compiler busybox-static \
  qemu-system-arm python3-venv python3-libfdt python3-ruamel.yaml python3-rfc3987
```

일반 사용자로 작업 폴더를 만들고, 본문과 아래 펼침 상자에서 제목이 붙은 파일을 모두 그 이름으로 저장합니다. 그다음 준비와 빌드를 합니다.

```bash
mkdir -p ~/lab/mychip
cd ~/lab
bash setup.sh
bash build.sh
D=out/arch/arm64/boot/dts/freescale
```

`run.sh`에 명령을 주면 모델 안에서 실행하고, 주지 않으면 센서에 `whynot.sh`를 돌립니다. `faults.sh`는 정상과 고장을 합친 26가지를 차례로 부팅해 답을 확인하고, 망가뜨린 DTB를 `log/`에 남깁니다. 4코어 가상 머신에서 1분쯤 걸렸고 모든 줄이 `ok`로 시작했습니다.

```bash
bash run.sh $D/myboard.dtb "dmesg | grep 2-0048"
bash faults.sh
bash run.sh log/pin-taken.dtb "dmesg | grep 'already requested'"
ADDR=0x49 bash run.sh $D/myboard.dtb "i2cdetect -y -r 2 0x48 0x51"
truncate -s 64M sd.img
SD=$PWD/sd.img bash run.sh $D/myboard.dtb "dmesg | grep mmc1"
bash static.sh log/*.dtb $D/adc.dtb
```

시간과 카드 주소는 실행마다 달라집니다. `ADDR=`은 센서의 주소 핀을 바꾸고, `DROP=lm75`는 모듈을 빼고, `APPEND=nocoldplug`는 모듈 자동 적재를 끕니다.

<details>
<summary>준비, 빌드, 부팅: setup.sh, build.sh, run.sh, init, test.config</summary>

dtschema는 2024.11로 고정했습니다. Debian 13 backports의 `dt-schema` 패키지(2025.08-1.2~bpo13+1)는 6.12.119의 binding을 처리하다가 `KeyError`로 멈춥니다. Debian이 고쳐 넣은 부분의 문제이고, PyPI의 2025.8은 끝까지 처리합니다.

```bash title="setup.sh"
#!/bin/bash
# usage: bash setup.sh    fetch the kernel source and the device tree checker
set -e
cd "$(dirname "$0")"
v=linux-6.12.119
curl -fsSO https://cdn.kernel.org/pub/linux/kernel/v6.x/$v.tar.xz
echo "143b287965acb9e270095b95894e59e2eba306d7e1f6b260d4ba74fca70c0333  $v.tar.xz" | sha256sum -c
tar xf $v.tar.xz
python3 -m venv --system-site-packages venv
venv/bin/pip install -q "jsonschema<4.18"
venv/bin/pip install -q --no-deps dtschema==2024.11
```

```bash title="build.sh"
#!/bin/bash
# usage: bash build.sh    build the kernel, the modules, the device trees and the binding schemas
set -e
cd "$(dirname "$0")"; lab=$PWD; out=$lab/out; PATH=$lab/venv/bin:$PATH
cp myboard.dts mychip.dts adc.dts linux-6.12.119/arch/arm64/boot/dts/freescale/
cd linux-6.12.119; mkdir -p "$out"
make -s O="$out" KCONFIG_ALLCONFIG="$lab/test.config" allnoconfig
while read -r l; do      # a line with an unmet dependency is dropped without a word
	grep -qxF "$l" "$out/.config" || { echo "not in .config: $l"; exit 1; }
done < "$lab/test.config"
make -s -j"$(nproc)" O="$out" Image modules
make -s O="$out" DTC_FLAGS=-@ freescale/myboard.dtb freescale/mychip.dtb freescale/adc.dtb 2> "$out/dtc.log"
make -s O="$out" M="$lab/mychip" modules
make -s O="$out" dt_binding_schemas
```

```bash title="run.sh"
#!/bin/bash
# usage: run.sh DTB [COMMAND]    boot DTB on the i.MX 8M Plus EVK model and run COMMAND there
# DROP=lm75 leaves a module out, ADDR=0x49 straps the sensor to another address,
# APPEND= adds boot arguments, SD=FILE puts a card in the SD slot
set -e
dtb=$(realpath "$1"); cd "$(dirname "$0")"; out=$PWD/out; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
mkdir -p "$t/r/bin"; cp /bin/busybox "$t/r/bin/"; install -m 755 init "$t/r/init"; cp whynot.sh "$t/r/"
echo "${2:-sh /whynot.sh /soc@0/bus@30800000/i2c@30a40000/temperature-sensor@48}" > "$t/r/cmd.sh"
make -s -C "$out" INSTALL_MOD_PATH="$t/r" modules_install
make -s -C "$out" M="$PWD/mychip" INSTALL_MOD_PATH="$t/r" modules_install
rm -f "$t"/r/lib/modules/*/build
if [ -n "$DROP" ]; then
	find "$t/r" -name "$DROP.ko" -delete
	/sbin/depmod -b "$t/r" "$(ls "$t/r/lib/modules")"
fi
(cd "$t/r"; find . | cpio -o -H newc --quiet | gzip -1) > "$t/initrd"
echo "qom-set sensor temperature 25438" | timeout 60 qemu-system-aarch64 -M imx8mp-evk -m 512 \
  -display none -nic none -no-reboot -monitor stdio -serial null -serial "file:$t/log" \
  -device "tmp105,id=sensor,bus=i2c-bus.2,address=${ADDR:-0x48}" \
  -device emc1413,bus=i2c-bus.2,address=0x4c \
  -device at24c-eeprom,bus=i2c-bus.2,address=0x50,rom-size=256 \
  ${SD:+-drive "file=$SD,if=sd,bus=1,format=raw"} \
  -kernel "$out/arch/arm64/boot/Image" -dtb "$dtb" -initrd "$t/initrd" \
  -append "console=ttymxc1,115200 loglevel=1 $APPEND" > "$t/monitor" 2>&1 || cat "$t/monitor"
tr -d '\r' < "$t/log" | grep -v 'reboot: Power down'
```

```bash title="init"
#!/bin/busybox sh
# runs as PID 1: load what the device tree asks for, then look at the sensor
/bin/busybox mkdir -p /proc /sys /dev /tmp /usr/bin /usr/sbin /sbin
/bin/busybox --install -s
mount -t proc proc /proc; mount -t sysfs sysfs /sys; mount -t devtmpfs dev /dev
mount -t debugfs debugfs /sys/kernel/debug
coldplug() { find /sys/devices -name modalias | xargs cat | sort -u | xargs modprobe -a -q; }
grep -q nocoldplug /proc/cmdline || { coldplug 2>/dev/null; sleep 0.3; coldplug 2>/dev/null; sleep 0.3; }
. /cmd.sh
poweroff -f
```

```text title="test.config"
CONFIG_64BIT=y
CONFIG_ARCH_NXP=y
CONFIG_ARCH_MXC=y
CONFIG_ARCH_ZYNQMP=y
CONFIG_PRINTK=y
CONFIG_PRINTK_TIME=y
CONFIG_BLK_DEV_INITRD=y
CONFIG_RD_GZIP=y
CONFIG_BINFMT_ELF=y
CONFIG_BINFMT_SCRIPT=y
CONFIG_MULTIUSER=y
CONFIG_FUTEX=y
CONFIG_POSIX_TIMERS=y
CONFIG_PROC_FS=y
CONFIG_SYSFS=y
CONFIG_DEVTMPFS=y
CONFIG_DEBUG_FS=y
CONFIG_DYNAMIC_DEBUG=y
CONFIG_IKCONFIG=y
CONFIG_IKCONFIG_PROC=y
CONFIG_MODULES=y
CONFIG_TTY=y
CONFIG_SERIAL_IMX=y
CONFIG_SERIAL_IMX_CONSOLE=y
CONFIG_SERIAL_XILINX_PS_UART=y
CONFIG_SERIAL_XILINX_PS_UART_CONSOLE=y
CONFIG_SOC_IMX8M=y
CONFIG_PINCTRL=y
CONFIG_PINCTRL_IMX8MP=y
CONFIG_COMMON_CLK=y
CONFIG_CLK_IMX8MP=y
CONFIG_GPIOLIB=y
CONFIG_GPIO_MXC=y
CONFIG_NEW_LEDS=y
CONFIG_LEDS_CLASS=y
CONFIG_LEDS_GPIO=y
CONFIG_REGULATOR=y
CONFIG_REGULATOR_FIXED_VOLTAGE=y
CONFIG_REGULATOR_PCA9450=y
CONFIG_I2C=y
CONFIG_I2C_CHARDEV=y
CONFIG_I2C_IMX=m
CONFIG_NVMEM=y
CONFIG_EEPROM_AT24=y
CONFIG_HWMON=y
CONFIG_SENSORS_LM75=m
CONFIG_SENSORS_EMC1403=m
CONFIG_SPI=y
CONFIG_SPI_CADENCE=y
CONFIG_MTD=y
CONFIG_MTD_OF_PARTS=y
CONFIG_MTD_SPI_NOR=y
CONFIG_BLOCK=y
CONFIG_MMC=y
CONFIG_MMC_SDHCI=y
CONFIG_MMC_SDHCI_PLTFM=y
CONFIG_MMC_SDHCI_ESDHC_IMX=y
CONFIG_LOCALVERSION="-myboard"
```

</details>

<details>
<summary>고장 만들기와 검사: faults.sh, static.sh, mychip.dts, mychip/Kbuild</summary>

```bash title="faults.sh"
#!/bin/bash
# usage: faults.sh [NAME]    break the board one way at a time and check the answer of whynot.sh
cd "$(dirname "$0")"
dts=$PWD/out/arch/arm64/boot/dts/freescale
i2c=/soc@0/bus@30800000/i2c@30a40000; n=$i2c/temperature-sensor@48; vext=/regulator-vext-3v3
pmic=/soc@0/bus@30800000/i2c@30a20000/pmic@25/regulators/BUCK4
pmic_dev=/soc@0/bus@30800000/i2c@30a20000/pmic@25
led=/soc@0/bus@30000000/pinctrl@30330000/gpioledgrp
b=$(mktemp --suffix=.dtb); bad=0; trap 'rm -f "$b"' EXIT
str() { fdtput -t s "$b" "$@"; }
ref() { fdtput -t x "$b" "$1" "$2" "$(fdtget -t x "$b" "$3" phandle)"; }   # node property target
# try NAME WANTED-EXIT WANTED-TEXT COMMAND...
try() {
	name=$1; want=$2; text=$3; shift 3
	[ -z "$only" ] || [ "$only" = "$name" ] || return 0
	cp "$dts/${DTB:-myboard}.dtb" "$b"; "$@"
	cp "$b" "log/$name.dtb"
	out=$(bash run.sh "$b" "$PRE sh /whynot.sh ${NODE:-$n}; echo exit=\$?")
	echo "$out" > "log/$name"
	got=$(echo "$out" | sed -n 's/^exit=//p')
	line=$(echo "$out" | grep -m1 -E '^(STOP|ok      driver)')
	if [ "$got" = "$want" ] && grep -qF -- "$text" "log/$name"; then r=ok; else r=WRONG; bad=1; fi
	printf '%-6s%-14s%s\n' "$r" "$name" "$line"
}
mkdir -p log; only=$1
try good          0 "hwmon/hwmon0"       true
try old-dtb       1 "has no $n"          fdtput -r "$b" $n
try node-off      1 'status "disabled"'  str $n status disabled
try bus-off       1 "$i2c has status"    str $i2c status disabled
DROP=i2c-imx try bus-driver 2 "| STOP 4  no driver here" true
try same-address  3 "codec@1a/reg"       fdtput -t x "$b" $i2c/codec@1a reg 48
try typo          4 "no driver here"     str $n compatible ti,tmp150
try space         4 "no driver here"     str $n compatible "ti,tmp105 "
DROP=lm75 try no-driver 4 "no driver here" true
APPEND=nocoldplug try none-loaded 2 "| STOP 4  module i2c_imx lists it" true
APPEND=nocoldplug PRE="modprobe i2c-imx;" try not-loaded 4 "module lm75 lists it" true
try name-only     4 "knows only"         str $n compatible microchip,emc1413
try supply-off    5 'status "disabled"'  str $vext status disabled
try supply-pmic   5 "| STOP 6"           ref $n vs-supply $pmic
try pin-taken     5 "already requested"  eval "str $n pinctrl-names default; ref $n pinctrl-0 $led"
ADDR=0x49 try wrong-strap 6 "Connection timed out" true
# bound, but not right
rename() { v=$(fdtget -t x "$b" $n vs-supply); fdtput -d "$b" $n vs-supply; fdtput -t x "$b" $n vdd-supply "$v"; }
try wrong-supply  0 "never took vdd-supply" rename
try wrong-kin     0 "driver  lm75"       str $n compatible national,lm75
# other buses and other nodes, the same script
NODE=$i2c/eeprom@50 try no-eeprom 6 "at24 rejects match -19" fdtput -t x "$b" $i2c/eeprom@50 reg 51
NODE=$pmic_dev try no-chip 6 "nxp-pca9450 gave up" true
NODE=/regulator-per-12v try expander 5 "| STOP 4  no driver here" true
export DTB=mychip NODE=/soc@0/mychip@2f000000
NODE=/clock-mychip try early-clock 9 "cannot tell" true
try new-ip        0 "driver  mychip"     true
try clock-off     6 "No such file or directory" str /clock-mychip status disabled
try clock-driver  5 "clock-mychip"       str /clock-mychip compatible fixed-clokc
try no-irq        6 "No such device or address" fdtput -d "$b" $NODE interrupts
exit $bad
```

```bash title="static.sh"
#!/bin/bash
# usage: static.sh DTB...    what dtc and dt-validate say, without the lines a clean MyBoard gives too
lab=$(cd "$(dirname "$0")"; pwd)
look() {
	{ dtc -I dtb -O dtb -o /dev/null "$1"
	  "$lab/venv/bin/dt-validate" -m -s "$lab/out/Documentation/devicetree/bindings/processed-schema.json" "$1"
	} 2>&1 | sed 's/^[^ :]*: //' | sort -u
}
clean=$(mktemp); trap 'rm -f "$clean"' EXIT
look "$lab/out/arch/arm64/boot/dts/freescale/myboard.dtb" > "$clean"
for f in "$@"; do
	echo "== $(basename "$f" .dtb)"
	look "$f" | comm -13 "$clean" -
done
```

```dts title="mychip.dts"
// SPDX-License-Identifier: GPL-2.0
/* MyBoard with a block that no driver in the kernel knows */
#include "myboard.dts"

/ {
	mychip_clk: clock-mychip {
		compatible = "fixed-clock";
		#clock-cells = <0>;
		clock-frequency = <24000000>;
	};
};

&soc {
	mychip@2f000000 {
		compatible = "myvendor,mychip-v1";
		reg = <0x2f000000 0x1000>;
		interrupts = <GIC_SPI 42 IRQ_TYPE_LEVEL_HIGH>;
		clocks = <&mychip_clk>;
	};
};
```

```makefile title="mychip/Kbuild"
obj-m += mychip.o
```

</details>

<details>
<summary>SPI flash 실험: flash.sh, flash.dts</summary>

```bash title="flash.sh"
#!/bin/bash
# usage: flash.sh    boot the xlnx-zcu102 model, which has a SPI flash, and list its partitions
set -e
cd "$(dirname "$0")"; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
dtc -I dts -O dtb -o "$t/flash.dtb" flash.dts
mkdir -p "$t/r/bin"; cp /bin/busybox "$t/r/bin/"; install -m 755 init "$t/r/init"
echo 'dmesg | grep -iE "spi0|mtd:"; cat /proc/mtd' > "$t/r/cmd.sh"
(cd "$t/r"; find . | cpio -o -H newc --quiet | gzip -1) > "$t/initrd"
timeout 60 qemu-system-aarch64 -M xlnx-zcu102 -m 256 -nographic -nic none -audio none -no-reboot \
  -kernel out/arch/arm64/boot/Image -dtb "$t/flash.dtb" -initrd "$t/initrd" \
  -append "console=ttyPS0 loglevel=1" < /dev/null 2> /dev/null | tr -d '\r' | grep -v 'Power down'
```

```dts title="flash.dts"
/dts-v1/;
/* Only what the SPI flash of QEMU's xlnx-zcu102 needs. Not the full board. */
/ {
	#address-cells = <2>;
	#size-cells = <2>;
	compatible = "xlnx,zynqmp";
	model = "zcu102, SPI flash only";
	interrupt-parent = <&gic>;

	cpus {
		#address-cells = <1>;
		#size-cells = <0>;

		cpu@0 {
			device_type = "cpu";
			compatible = "arm,cortex-a53";
			reg = <0>;
		};
	};

	memory@0 {
		device_type = "memory";
		reg = <0 0 0 0x10000000>;
	};

	timer {
		compatible = "arm,armv8-timer";
		interrupts = <1 13 0xf08>, <1 14 0xf08>, <1 11 0xf08>, <1 10 0xf08>;
	};

	clk: clock {
		compatible = "fixed-clock";
		#clock-cells = <0>;
		clock-frequency = <100000000>;
	};

	gic: interrupt-controller@f9010000 {
		compatible = "arm,gic-400";
		#interrupt-cells = <3>;
		interrupt-controller;
		reg = <0 0xf9010000 0 0x10000>, <0 0xf9020000 0 0x20000>;
	};

	serial@ff000000 {
		compatible = "xlnx,zynqmp-uart", "cdns,uart-r1p12";
		reg = <0 0xff000000 0 0x1000>;
		interrupts = <0 21 4>;
		clocks = <&clk>, <&clk>;
		clock-names = "uart_clk", "pclk";
	};

	spi@ff040000 {
		compatible = "cdns,spi-r1p6";
		reg = <0 0xff040000 0 0x1000>;
		interrupts = <0 19 4>;
		clocks = <&clk>, <&clk>;
		clock-names = "ref_clk", "pclk";
		#address-cells = <1>;
		#size-cells = <0>;

		flash@0 {
			compatible = "jedec,spi-nor";
			reg = <0>;
			spi-max-frequency = <50000000>;

			partitions {
				compatible = "fixed-partitions";
				#address-cells = <1>;
				#size-cells = <1>;

				partition@0 {
					label = "u-boot-env";
					reg = <0x0 0x40000>;
				};

				partition@40000 {
					label = "config";
					reg = <0x40000 0x1c0000>;
				};
			};
		};
	};
};
```

</details>

## 정리

- 드라이버와 binding에서 `compatible`을 먼저 찾습니다. 있으면 노드만, 완전히 호환되면 binding에 이름만, 값이 다르면 표에 한 항목, 구조가 다르면 새 드라이버입니다.
- 안 붙으면 노드, 버스, 장치, 드라이버, 전원과 핀, probe 순서로 처음 끊긴 자리를 찾습니다. 원인이 다른 장치에 있으면 그 장치에서 처음부터 다시 묻습니다.
- 커널 로그가 조용한 것도 증거입니다. 노드가 꺼졌거나, 드라이버가 없거나, `-ENODEV`와 `-ENXIO`로 거절된 경우입니다.
- `dt-validate`는 이름의 실수를, 부팅 후 추적은 빠진 부품을 찾습니다. 비슷한 칩의 이름을 쓴 실수는 읽은 값을 비교해야 드러납니다.

## 다음 편

[Ch 13: Power Management](/blog/embedded/bsp/chapter13-power-management)에서는 이 장의 `mychip` 뼈대에 suspend/resume과 runtime PM을 붙입니다.

## 근거 자료

- Linux 6.12.119 드라이버: [`lm75.c`](https://github.com/gregkh/linux/blob/v6.12.119/drivers/hwmon/lm75.c#L841), [`emc1403.c`](https://github.com/gregkh/linux/blob/v6.12.119/drivers/hwmon/emc1403.c#L665)(I2C 이름 표만 있음), [`at24.c`](https://github.com/gregkh/linux/blob/v6.12.119/drivers/misc/eeprom/at24.c), [`i2c-imx.c`](https://github.com/gregkh/linux/blob/v6.12.119/drivers/i2c/busses/i2c-imx.c#L560)(ACK이 없을 때 `-ENXIO`), [`i2c-omap.c`](https://github.com/gregkh/linux/blob/v6.12.119/drivers/i2c/busses/i2c-omap.c#L782)(`-EREMOTEIO`)
- Linux 6.12.119 driver core: [`dd.c`](https://github.com/gregkh/linux/blob/v6.12.119/drivers/base/dd.c#L644)(probe 결과별 메시지), [`i2c-core-base.c`](https://github.com/gregkh/linux/blob/v6.12.119/drivers/i2c/i2c-core-base.c#L162)(I2C 장치의 `modalias`), [`spi.c`](https://github.com/gregkh/linux/blob/v6.12.119/drivers/spi/spi.c#L398)(SPI 장치의 `modalias`), [`module.h`](https://github.com/gregkh/linux/blob/v6.12.119/include/linux/module.h#L112)(모듈에서의 initcall)
- 자원을 얻지 못할 때: [regulator의 대기](https://github.com/gregkh/linux/blob/v6.12.119/drivers/regulator/of_regulator.c#L672)와 [dummy regulator](https://github.com/gregkh/linux/blob/v6.12.119/drivers/regulator/core.c#L2219), [클록의 `-ENOENT`](https://github.com/gregkh/linux/blob/v6.12.119/drivers/clk/clk.c#L5275), [핀 충돌](https://github.com/gregkh/linux/blob/v6.12.119/drivers/pinctrl/pinmux.c#L133)
- 커널 문서: [`waiting_for_supplier`](https://github.com/gregkh/linux/blob/v6.12.119/Documentation/ABI/testing/sysfs-devices-waiting_for_supplier), [`deferred_probe_timeout`](https://github.com/gregkh/linux/blob/v6.12.119/Documentation/admin-guide/kernel-parameters.txt), [binding 패치 보내기](https://github.com/gregkh/linux/blob/v6.12.119/Documentation/devicetree/bindings/submitting-patches.rst)
- binding: [`lm75.yaml`](https://github.com/gregkh/linux/blob/v6.12.119/Documentation/devicetree/bindings/hwmon/lm75.yaml), [`at24.yaml`](https://github.com/gregkh/linux/blob/v6.12.119/Documentation/devicetree/bindings/eeprom/at24.yaml#L152), [`ti,ads1015.yaml`](https://github.com/gregkh/linux/blob/v6.12.119/Documentation/devicetree/bindings/iio/adc/ti%2Cads1015.yaml#L48), [`nxp,pca9450-regulator.yaml`](https://github.com/gregkh/linux/blob/v6.12.119/Documentation/devicetree/bindings/regulator/nxp%2Cpca9450-regulator.yaml), [`fixed-partitions.yaml`](https://github.com/gregkh/linux/blob/v6.12.119/Documentation/devicetree/bindings/mtd/partitions/fixed-partitions.yaml)
- 보드 파일: [`imx8mp-evk.dts`](https://github.com/gregkh/linux/blob/v6.12.119/arch/arm64/boot/dts/freescale/imx8mp-evk.dts#L627)
- P3T1755 지원: [드라이버](https://github.com/torvalds/linux/commit/d3506653d01c0df1f1c86cd49fe70c98f00f1aef), [binding](https://github.com/torvalds/linux/commit/844029c59d44c590871b93fdc9720245a71f63c4)
- QEMU 10.0: [i.MX I2C 모델](https://github.com/qemu/qemu/blob/v10.0.0/hw/i2c/imx_i2c.c#L236)
- TI [TMP105 데이터시트](https://www.ti.com/lit/ds/symlink/tmp105.pdf): 주소 핀과 분해능

## 관련 항목

- [Ch 3: 디바이스 트리 설계](/blog/embedded/bsp/chapter03-device-tree-design) — 노드와 `compatible`을 처음 쓸 때
- [Ch 8: Linux 커널 설정](/blog/embedded/bsp/chapter08-kernel-config) — 드라이버를 빌트인으로 할지 모듈로 할지 정할 때
- [Ch 11: Boot Log 디버깅](/blog/embedded/bsp/chapter11-bootlog-debugging) — 장치 하나가 아니라 부팅 전체가 멈췄을 때
- [Platform 드라이버 작성](/blog/embedded/modern-recipes/part7-08-platform-driver) — 새 드라이버의 probe와 해제 순서를 설계할 때
- [커널 모듈 기초](/blog/embedded/modern-recipes/part7-06-kernel-module) — 모듈 빌드와 자동 적재를 더 볼 때
