---
title: "BSP Thermal과 Watchdog — Trip Point·Cooling Device·Hardware Reset"
slug: "embedded/bsp/chapter14-thermal-watchdog"
date: 2026-05-18T09:14:00
description: "멈췄다 돌아온 보드와 꺼진 채 남은 보드의 원인을 흔적으로 가리고, i.MX 8M Plus에서 온도 보호와 watchdog이 정말 이어져 있는지 부팅 단계별로 확인합니다."
series: "BSP Development"
seriesOrder: 14
tags: [embedded, bsp, thermal, watchdog, safety]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **과열되면 보드는 꺼진 채로 남고, 멈추면 reset되어 돌아옵니다. 다만 둘 다 설정이 끝까지 이어졌을 때의 이야기입니다.** 온도 보호는 드라이버가 올라와야 시작합니다. watchdog은 systemd가 넘겨받기 전까지 커널이 멈춘 경우만 잡습니다.

## 어떤 문제를 푸는가

현장에 둔 보드가 밤사이 응답이 없었습니다. 한 대는 아침에 보니 저절로 돌아와 있고, 한 대는 전원 버튼을 눌러야 켜졌고, 한 대는 전원 LED가 켜진 채 앱만 멈춰 있습니다. DT에는 thermal zone도 watchdog도 적어 두었습니다.

이 글은 두 가지에 답합니다. **세 보드에 각각 무슨 일이 있었는지 무엇을 보고 아는가**, 그리고 **세 번째 보드는 watchdog이 있는데 왜 돌아오지 않았는가**입니다.

예로 드는 보드는 이 시리즈의 i.MX 8M Plus EVK이고, 동작은 Linux v6.12, U-Boot v2024.04, TF-A v2.15.0의 소스와 PMIC 데이터시트로 따라갑니다. EVK에서 직접 실행한 결과는 없습니다. 실행 결과가 실린 곳은 QEMU의 가상 watchdog을 쓴 [magic close 실험](#프로그램이-죽으면-켜진-채로-남깁니다)뿐입니다.

## Thermal — 뜨거우면 커널이 끕니다

온도 보호는 네 가지를 잇는 일입니다. 온도를 재는 센서, 그 값을 정해진 주기로 확인하는 thermal zone, 행동을 시작할 온도인 trip point, 열을 줄이는 cooling device입니다. i.MX 8M Plus의 CPU zone은 DT에 이렇게 적혀 있습니다([`imx8mp.dtsi` 282~311행](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/boot/dts/freescale/imx8mp.dtsi#L282-L311)). 칩의 다른 곳을 재는 `soc-thermal`도 같은 모양으로 하나 더 있습니다.

```c
thermal-zones {
	cpu-thermal {
		polling-delay-passive = <250>;	/* ms, while a passive trip is active */
		polling-delay = <2000>;		/* ms, otherwise */
		thermal-sensors = <&tmu 0>;
		trips {
			cpu_alert0: trip0 {
				temperature = <85000>;	/* millidegree Celsius */
				hysteresis = <2000>;
				type = "passive";
			};
			cpu_crit0: trip1 {
				temperature = <95000>;
				hysteresis = <2000>;
				type = "critical";
			};
		};
		cooling-maps {
			map0 {
				trip = <&cpu_alert0>;
				cooling-device = <&A53_0 THERMAL_NO_LIMIT THERMAL_NO_LIMIT>, ...;
			};
		};
	};
};
```

`passive` trip에 닿으면 CPU 클록을 낮추고, 온도가 trip보다 2 °C(`hysteresis`) 넘게 내려가면 풉니다. 클록을 낮추려면 [Ch 13](/blog/embedded/bsp/chapter13-power-management)의 OPP table이 있어야 합니다. `critical`에 닿으면 시스템을 끕니다. 나머지 두 종류인 `active`는 fan을 돌릴 때 쓰고, `hot`은 드라이버가 콜백을 등록했을 때만 그 콜백을 부릅니다. 클록을 낮춰도 온도가 계속 오를 수 있는 까닭은 [Recipe 12-08](/blog/embedded/modern-recipes/part12-08-thermal)에서 다룹니다. 여기서는 DT에 적은 이 보호가 실제로 켜지는지를 봅니다.

### 드라이버가 올라와야 시작합니다

zone을 만드는 것은 DT가 아니라 센서 드라이버입니다. i.MX 8M Plus의 온도 센서(TMU)는 `imx8mm_thermal` 드라이버가 맡는데, arm64 `defconfig`에는 `CONFIG_IMX8MM_THERMAL=m`, 즉 모듈로 들어 있습니다. rootfs에 커널 모듈을 넣지 않았다면 DT가 완벽해도 zone이 생기지 않고, 95 °C를 넘어도 커널은 모릅니다. 제품이라면 `=y`로 넣는 편이 빠질 염려가 없습니다.

### trip 값은 U-Boot가 다시 씁니다

DT 소스의 95 °C가 보드에서도 95 °C라는 보장은 없습니다. i.MX 8M용 U-Boot는 커널에 DT를 넘기기 직전에 칩의 fuse에서 온도 등급을 읽어 두 zone의 trip을 고칩니다([`soc.c` 1280~1320행](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/soc.c#L1280-L1320)). `critical`은 등급의 최고 온도, `passive`는 그보다 10 °C 아래입니다.

| fuse의 등급 | passive | critical |
|---|---:|---:|
| Commercial | 85 °C | 95 °C |
| Extended Commercial, Industrial | 95 °C | 105 °C |
| Automotive | 115 °C | 125 °C |

그래서 산업용 칩을 단 보드에서 dts의 trip을 90 °C로 낮춰도 U-Boot를 거치면 105 °C로 돌아갑니다. 케이스나 다른 부품 때문에 더 낮은 온도에서 꺼야 한다면 U-Boot의 이 함수도 함께 고칩니다. i.MX6/7은 비슷한 일을 커널의 [`imx_thermal.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/thermal/imx_thermal.c#L421-L450)가 하고, critical을 최고 온도보다 5 °C 낮게 잡습니다. 어느 쪽이든 확인할 곳은 dts가 아니라 부팅한 보드입니다.

```bash
cd /sys/class/thermal/thermal_zone0
grep . type temp trip_point_*_type trip_point_*_temp
```

### critical 뒤에는 꺼진 채로 남습니다

`critical`에 닿으면 커널은 `critical temperature reached`를 찍고 `/sbin/poweroff`를 실행합니다. systemd가 서비스를 정리하고 나면 마지막에 TF-A가 [전원 끄기 비트](https://github.com/ARM-software/arm-trusted-firmware/blob/v2.15.0/plat/imx/imx8m/imx8m_psci_common.c#L231-L241)를 씁니다. 다시 켜는 단계는 어디에도 없습니다. 전원 버튼을 눌러야 켜진 두 번째 보드가 이 경우와 맞습니다.

여기에는 정할 것이 두 가지 있습니다.

**정상 종료가 끝나지 않을 때 언제 강제로 끌지 정합니다.** `CONFIG_THERMAL_EMERGENCY_POWEROFF_DELAY_MS`의 기본값은 0이고, 0이면 강제로 끄지 않습니다([`Kconfig` 52~66행](https://github.com/torvalds/linux/blob/v6.12/drivers/thermal/Kconfig#L52-L66)). 서비스 하나가 종료를 붙잡으면 보드는 그동안 계속 뜨겁습니다. watchdog도 이때는 도와주지 않습니다. 서비스를 정리하는 동안에도 systemd나 커널은 살아서 신호를 계속 보내기 때문입니다. 보드에서 `poweroff`에 걸리는 시간을 재고 그보다 긴 값을 넣습니다.

**꺼질지 다시 켜질지 정합니다.** v6.12의 thermal zone에는 `critical-action = "reboot"`를 적을 수 있습니다. 사람이 갈 수 없는 곳이라면 솔깃하지만, [binding 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/thermal/thermal-zones.yaml#L81-L97)는 뜨거운 채로 재부팅을 되풀이하면 하드웨어가 상할 수 있으니 기본은 `shutdown`으로 두고, `reboot`를 고르면 부트로더가 온도를 맡게 하라고 적습니다. U-Boot의 [`imx_tmu` 드라이버](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/thermal/imx_tmu.c#L230-L254)가 그 일을 합니다. 온도를 읽을 때 passive 온도 이상이면 식을 때까지 기다립니다. `imx8mp_evk_defconfig`에는 이 드라이버가 꺼져 있으므로, `reboot`를 쓰려면 `CONFIG_DM_THERMAL`과 `CONFIG_IMX_TMU`부터 켭니다.

## Watchdog — 자기 reset 메커니즘

watchdog은 정해진 시간(timeout) 안에 신호를 받지 못하면 보드를 reset하는 타이머입니다. 신호를 보내는 쪽이 멈추면 신호도 끊깁니다. 그러므로 watchdog이 무엇을 지키는지는 **지금 누가 신호를 보내고 있는가**로 정해집니다. EVK에서는 부팅하는 동안 그 주인이 바뀝니다.

![watchdog에 신호를 보내는 쪽이 SPL과 U-Boot, 커널, systemd 순서로 바뀌는 그림. systemd가 열지 않으면 커널이 끝없이 대신 보내므로 앱이 멈춰도 reset되지 않는다. 서비스는 WatchdogSec으로 systemd에 신호를 보내고, 끊기면 재시작된다](/images/blog/bsp/diagrams/ch14-who-feeds.svg)

`imx8mp_evk_defconfig`로 만든 설정에는 `CONFIG_SPL_WDT`, `CONFIG_WDT`, `CONFIG_WATCHDOG_AUTOSTART`가 켜져 있고 timeout은 60초입니다. SPL부터 watchdog을 켜고 신호를 보낸다는 뜻입니다. 다만 SPL은 [DRAM을 켠 다음에](https://github.com/u-boot/u-boot/blob/v2024.04/common/spl/spl.c) watchdog을 켭니다. DRAM 초기화에서 멈춘 보드는 watchdog이 되살리지 못합니다. 커널로 넘어간 뒤에도 타이머는 멈추지 않으므로, 커널의 watchdog 드라이버가 60초 안에 넘겨받아야 합니다. 그 드라이버를 넣는 설정이 `CONFIG_IMX2_WDT=y`입니다. `CONFIG_WATCHDOG=y`만으로는 공통 코드만 들어가고 `/dev/watchdog`이 생기지 않습니다.

### 커널은 끝없이 대신 보냅니다

세 번째 보드의 답이 여기 있습니다. `imx2_wdt` 드라이버는 올라올 때 [watchdog이 이미 돌고 있는지](https://github.com/torvalds/linux/blob/v6.12/drivers/watchdog/imx2_wdt.c#L355-L358) 봅니다. 돌고 있으면 커널이 신호를 이어서 보냅니다. 부팅이 느린 rootfs가 도중에 reset되지 않게 하려는 배려인데, 기본 설정에는 끝이 없습니다. `CONFIG_WATCHDOG_OPEN_TIMEOUT`의 기본값 0은 누군가 `/dev/watchdog`을 열 때까지 [무한히](https://github.com/torvalds/linux/blob/v6.12/drivers/watchdog/Kconfig#L61-L68) 대신 보낸다는 뜻입니다.

그 누군가는 보통 systemd인데, systemd의 `RuntimeWatchdogSec=` 기본값도 0, 즉 열지 않음입니다. Debian 13 guest에서 `systemctl show`로 읽은 값도 `RuntimeWatchdogUSec=0`이었습니다. 두 기본값이 만나면 커널 자체가 멈추지 않는 한 신호가 끊기지 않습니다. 앱이 죽든 systemd가 멈추든 보드는 그대로 있습니다.

`/sys/class/watchdog/watchdog0/state`도 헷갈리기 쉽습니다. 이 파일은 하드웨어가 도는지가 아니라 [사용자 공간이 열었는지](https://github.com/torvalds/linux/blob/v6.12/drivers/watchdog/watchdog_dev.c#L578-L587)를 보여 줍니다. 커널이 대신 신호를 보내는 동안에도 `inactive`입니다. EVK에서 `inactive`가 보이면 "꺼져 있다"가 아니라 "사용자 공간은 감시받지 않는다"로 읽습니다.

### systemd가 넘겨받게 합니다

먼저 systemd가 watchdog을 열게 합니다. 이제 커널이나 systemd가 멈추면 30초 안에 reset됩니다.

```ini
# /etc/systemd/system.conf.d/watchdog.conf
[Manager]
RuntimeWatchdogSec=30s
```

그래도 앱이 멈춘 것은 systemd가 살아 있는 한 드러나지 않습니다. 앱은 systemd에 따로 신호를 보내게 하고, 끊기면 재시작하게 합니다. 재시작으로도 낫지 않으면 보드를 재부팅합니다.

```ini
# /etc/systemd/system/camera.service
[Unit]
StartLimitIntervalSec=5min
StartLimitBurst=4
StartLimitAction=reboot

[Service]
Type=notify
ExecStart=/usr/bin/camera
WatchdogSec=10s
Restart=on-failure
```

[`systemd.service(5)`](https://github.com/systemd/systemd/blob/v257/man/systemd.service.xml#L762-L792)에 따르면 `WatchdogSec` 안에 신호가 오지 않은 서비스는 실패로 처리되어 `SIGABRT`로 종료되고, `Restart=on-failure`이면 다시 시작합니다. 5분 안에 네 번 시작하고도 또 시작해야 하면 `StartLimitAction`에 따라 재부팅합니다.

신호는 **일을 한 번 끝낼 때마다** 보냅니다. 신호만 보내는 스레드를 따로 두면 본래 일이 멈춰도 신호는 계속 나갑니다.

```c
#include <systemd/sd-daemon.h>

int main(void)
{
	sd_notify(0, "READY=1");
	for (;;) {
		if (process_one_frame() == 0)	/* must finish well within WatchdogSec */
			sd_notify(0, "WATCHDOG=1");
	}
}
```

마지막으로 남는 틈은 systemd가 시작조차 못 하는 경우입니다. rootfs를 기다리며 멈춰 있으면 커널은 살아 있으니 계속 신호를 보냅니다. 커널 명령줄에 `watchdog.open_timeout=120`을 주면 커널은 드라이버가 올라온 뒤 120초까지만 버텨 주고, 그때까지 아무도 열지 않으면 reset되게 둡니다. 하드웨어의 60초가 그 뒤에 더해지지는 않습니다. 커널이 [마지막 신호를 그만큼 앞당겨](https://github.com/torvalds/linux/blob/v6.12/drivers/watchdog/watchdog_dev.c#L99-L128) 보내기 때문입니다. `/dev/watchdog`을 한 번 열고 나면 이 제한은 사라집니다.

> ⚠️ `open_timeout`은 `RuntimeWatchdogSec`를 켠 뒤에만 넣습니다. systemd가 watchdog을 열지 않는 이미지에 넣으면 멀쩡한 보드가 2분마다 재부팅합니다.

### 프로그램이 죽으면 켜진 채로 남깁니다

systemd 대신 직접 만든 프로그램이 watchdog을 맡을 수도 있습니다. 이때는 프로그램이 죽은 것과 정상으로 끝난 것을 구분해야 합니다. 그 규칙이 magic close입니다. 닫기 전에 문자 `'V'`를 쓰면 정상 종료이고, 쓰지 않고 닫히면 죽은 것으로 보아 watchdog을 켠 채로 둡니다([커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/watchdog/watchdog-api.rst)). 드라이버에 `nowayout`을 켰다면 `'V'`를 써도 멈추지 않습니다.

QEMU에 `-device i6300esb -action watchdog=poweroff`를 주고 Debian 13 guest에서 시험했습니다. 이 가상 watchdog은 만료되면 reset 대신 전원을 끄게 해서 결과가 분명합니다. 시험 프로그램 `wdt`는 인자 셋을 받습니다. 차례로 timeout(초), 신호를 보낼 횟수 `n`, `'V'`를 쓸지(`1`이면 씀)입니다. 아래는 핵심 부분이고, 인자를 읽는 줄과 결과를 찍는 줄은 뺐습니다.

```c
int fd = open("/dev/watchdog", O_WRONLY);
ioctl(fd, WDIOC_SETTIMEOUT, &timeout);
ioctl(fd, WDIOC_GETTIMEOUT, &timeout);
for (int i = 0; i < n; i++) {
	sleep(timeout / 2);
	ioctl(fd, WDIOC_KEEPALIVE, 0);
}
if (magic)
	write(fd, "V", 1);
close(fd);
```

`'V'`를 쓰고 닫으면 `state`가 `inactive`로 돌아가고 아무 일도 없었습니다.

```text
$ ./wdt 10 2 1
timeout now 10 s
1794816122 keepalive 1
1794816127 keepalive 2
1794816127 closed (magic=1)
$ cat /sys/class/watchdog/watchdog0/state
inactive
```

쓰지 않고 닫은 결과는 다음과 같습니다.

```text
$ ./wdt 10 1 0
timeout now 10 s
1794816142 keepalive 1
1794816142 closed (magic=0)
$ cat /sys/class/watchdog/watchdog0/state
active
[  134.523166] watchdog: watchdog0: watchdog did not stop!
```

guest에서 2초마다 찍던 시각은 1794816152에서 끊겼고 그때 QEMU가 종료됐습니다. 마지막 신호에서 10초, 설정한 timeout과 같습니다.

i.MX에서는 `'V'`의 뜻이 하나 다릅니다. `imx2_wdt`에는 타이머를 끄는 함수가 없습니다. `'V'`를 쓰고 닫으면 멈추는 것이 아니라 커널이 다시 대신 신호를 보냅니다. 앞에서 본 "앱이 멈춰도 그대로인 보드"로 돌아가는 셈이므로, 감시 프로그램을 업데이트한 뒤에는 새 프로그램이 watchdog을 다시 열었는지 확인합니다.

### reset이 PMIC까지 닿게 합니다

SoC만 reset하면 DRAM이나 SD 카드는 멈추기 직전의 상태로 남을 수 있습니다. EVK는 watchdog의 출력 핀 `WDOG_B`를 PMIC(Power Management IC)에 연결하고, DT에 그 핀을 쓰라고 적습니다.

```c
&wdog1 {
	pinctrl-names = "default";
	pinctrl-0 = <&pinctrl_wdog>;	/* GPIO1_IO02 as WDOG1_WDOG_B */
	fsl,ext-reset-output;
	status = "okay";
};
```

`fsl,ext-reset-output`은 **U-Boot의 DT에도 있어야 합니다.** timeout이 났을 때 `WDOG_B`를 내보낼지 정하는 비트는 watchdog을 처음 켜는 쪽이 씁니다. EVK에서는 U-Boot입니다. 이미 도는 watchdog을 넘겨받은 커널은 timeout 값만 고칩니다. `timeout-sec`을 적으면 커널이 쓰는 timeout도 바꿀 수 있고, 없으면 60초입니다.

신호를 받은 PMIC(PCA9450C)는 LDO1·LDO2 두 출력을 뺀 모든 전원을 껐다 켭니다. U-Boot와 커널의 PMIC 드라이버가 모두 [그렇게 설정합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/regulator/pca9450-regulator.c#L994-L1001).

## 흔적으로 원인 가리기

돌아온 보드에서 가장 먼저 떠오르는 곳은 `/sys/class/watchdog/watchdog0/bootstatus`입니다. `imx2_wdt`는 SoC 안의 기록에 timeout 표시가 있으면 여기에 32(`WDIOF_CARDRESET`)를 넣습니다. 그런데 방금 본 것처럼 EVK의 PMIC는 SoC의 전원까지 껐다 켭니다. 이 값이 0이라고 watchdog이 아니었다고 말할 수는 없습니다.

기록은 전원이 끊기지 않은 PMIC 쪽에 남습니다. [PCA9450 데이터시트](https://www.nxp.com/docs/en/data-sheet/PCA9450.pdf)(Rev. 2.3) 8.2.6절의 `PWRON_STAT`(0x05)는 보드가 왜 켜졌는지를 적는 레지스터입니다. 0x40은 `WDOG_B`로 다시 켜졌다는 뜻이고, 0x80은 전원을 새로 켰다는 뜻입니다. 읽어야 지워지므로 부팅할 때마다 한 번 읽어 로그에 남깁니다. 읽지 않고 두면 지난번에 선 비트가 남아 0xC0처럼 두 비트가 함께 섭니다. 그래서 값 전체를 0x40과 비교하지 않고 그 비트가 1인지 봅니다.

```bash
i2cget -f -y 0 0x25 0x05          # PMIC power-on source, cleared by reading
journalctl -b -1 -n 30 --no-pager # how the previous boot ended
```

**PMIC의 기록만으로는 부족합니다.** 평범한 `reboot`도 TF-A에서 `WDOG_B`를 씁니다([Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)). 멈춰서 reset된 보드와 누가 재부팅한 보드에 모두 0x40 비트가 섭니다. 둘을 가르는 것은 직전 부팅의 로그가 어떻게 끝났는가입니다. 로그를 디스크에 남기려면 `/var/log/journal`이 있어야 합니다.

| 돌아온 방식 | `PWRON_STAT` | 직전 로그의 끝 | 원인 |
|---|---|---|---|
| 저절로 | 0x40 | 갑자기 끊김 | watchdog reset. `panic=N`에 따른 재부팅과 `reboot -f`도 같은 모양 |
| 저절로 | 0x40 | 서비스를 차례로 멈춤 | `reboot`. `StartLimitAction`이 부른 것인지 로그에서 확인 |
| 전원 버튼을 누름 | 0x80 | `critical temperature reached` 뒤에 종료 | 과열 |
| 전원이 들어오자 | 0x80 | 갑자기 끊김 | 정전이나 전원 불량 |
| 돌아오지 않음, LED는 켜짐 | — | — | 누군가 계속 신호를 보내는 중. `state`가 `inactive`인지 확인 |

첫 줄의 셋은 디스크의 로그로 갈리지 않습니다. 커널 명령줄에 `panic=`이 있는지 보고, 시리얼에 `Kernel panic`과 `Rebooting in`이 남았는지 확인합니다. 로그의 마지막 몇 초는 디스크에 닿지 못했을 수 있습니다. 표는 어디부터 볼지를 정하는 용도이고, 마지막 메시지까지 보려면 시리얼 콘솔을 따로 기록합니다.

## 보드에서 시험하기

설정을 읽는 것만으로는 부족합니다. 일부러 고장을 내서 각 단계가 잡는지 봅니다. EVK에서 실행한 결과가 아니라 소스에서 따라간 예상이므로, 다르게 나오면 그 단계가 이어지지 않은 것입니다.

| 낼 고장 | 명령 | 나와야 하는 결과 |
|---|---|---|
| 뜨거워짐 | 아래 블록의 첫째 `echo` | cooling device의 `cur_state`가 1 이상 |
| 너무 뜨거워짐 | 아래 블록의 둘째 `echo` | 정상 종료 뒤 꺼진 채로 남음 |
| 커널이 멈춤 | `echo c > /proc/sysrq-trigger` | panic 뒤 timeout 안에 reset, `PWRON_STAT`은 0x40 |
| 앱이 멈춤 | `camera`에 무한 대기를 넣음 | 10초 뒤 재시작, 되풀이하면 재부팅 |
| systemd가 시작 못 함 | 커널 명령줄에 `init=/bin/sh` | `open_timeout` 뒤 reset |

`emul_temp`는 zone 디렉터리에 있는 파일로, 센서 대신 읽힐 온도를 적습니다. 단위는 1/1000 °C입니다. trip 값을 변수에 담고 화면에 찍어 본 뒤에 씁니다. 변수가 비어 있으면 1 °C가 들어가 아무 일도 일어나지 않고, 시험이 통과한 것처럼 보입니다.

```bash
cd /sys/class/thermal/thermal_zone0
passive=$(cat trip_point_0_temp); critical=$(cat trip_point_1_temp)
cat trip_point_0_type trip_point_1_type     # must print passive, then critical
echo "$passive $critical"                   # for example 85000 95000
echo $((passive + 1000)) > emul_temp        # test 1
grep . /sys/class/thermal/cooling_device*/cur_state
echo 0 > emul_temp                          # back to the real sensor
echo $((critical + 1000)) > emul_temp       # test 2: powers the board off
```

`cur_state`가 0에 머물면 DT의 `cooling-maps`부터 봅니다. trip과 cooling device를 잇는 이 줄이 없으면 온도는 읽히지만 할 일이 없습니다.

가짜 온도는 커널의 반응만 시험합니다. 방열판이 충분한지는 진짜 열로 봅니다. 제품 케이스를 닫고 가장 더운 사용 온도에서 부하를 건 채, 온도와 클록이 더 변하지 않을 때까지 기록합니다. 온도 센서가 없는 QEMU에서는 할 수 없는 시험이라 결과는 싣지 않습니다.

```bash
stress-ng --cpu "$(nproc)" --timeout 30m &
while sleep 5; do
  echo "$(date +%s) $(cat /sys/class/thermal/thermal_zone0/temp) $(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq)"
done | tee heat.log
```

passive trip 근처에서 클록이 내려가고 온도가 멈추면 보호가 일한 것입니다. 클록이 가장 낮은데도 온도가 critical로 오르면 소프트웨어가 아니라 방열을 고칩니다.

`emul_temp`는 arm64 `defconfig`에는 켜져 있지만 양산 이미지에서는 `CONFIG_THERMAL_EMULATION`을 끕니다. 낮은 온도를 계속 써서 보호를 막을 수 있다고 [`Kconfig`](https://github.com/torvalds/linux/blob/v6.12/drivers/thermal/Kconfig#L223-L233)가 경고합니다.

> ⚠️ 두 번째 시험은 보드를 정말로 끄고, 커널 panic은 저장하지 않은 데이터를 잃습니다. 전원 버튼을 누를 수 있는 자리에서 합니다.

## 더 알아둘 규칙

<details>
<summary>케이스 온도 센서와 fan을 더하는 DT</summary>

칩 안의 센서만으로 모자라면 외부 센서와 fan으로 zone을 하나 더 만듭니다. 아래는 I2C 온도 센서가 60 °C에 닿으면 fan을 단계별로 돌리는 예입니다. `cooling-levels`에는 단계마다의 PWM 값을 0~255로 적고, `cooling-device`의 두 숫자는 쓸 수 있는 가장 낮은 단계와 높은 단계입니다.

```c
/ {
	fan0: pwm-fan {
		compatible = "pwm-fan";
		pwms = <&pwm1 0 40000 0>;		/* 40 us period, 25 kHz */
		cooling-levels = <0 102 170 255>;
		#cooling-cells = <2>;
	};

	thermal-zones {
		case-thermal {
			polling-delay-passive = <1000>;
			polling-delay = <5000>;
			thermal-sensors = <&case_temp>;

			trips {
				case_active: trip0 {
					temperature = <60000>;
					hysteresis = <2000>;
					type = "active";
				};
			};

			cooling-maps {
				map0 {
					trip = <&case_active>;
					cooling-device = <&fan0 0 3>;
				};
			};
		};
	};
};

&i2c1 {
	case_temp: temperature-sensor@70 {
		compatible = "ti,tmp103";
		reg = <0x70>;
		#thermal-sensor-cells = <0>;
	};
};
```

센서 드라이버는 `CONFIG_SENSORS_TMP103`, fan은 `CONFIG_SENSORS_PWM_FAN`입니다. 이 zone에는 `critical`이 없으므로 fan이 고장 나도 시스템을 끄지 않습니다. 칩의 zone은 그대로 둡니다.

</details>

<details>
<summary>governor 바꾸기</summary>

cooling device의 단계를 고르는 규칙이 governor입니다. 기본값은 한 단계씩 움직이는 `step_wise`이고, DT에는 governor를 고르는 속성이 없습니다. 기본값은 커널 설정(`THERMAL_DEFAULT_GOV_*`)으로, 실행 중에는 zone의 `policy` 파일로 바꿉니다. 고를 수 있는 이름은 `available_policies`에 있습니다. fan처럼 켜고 끄기만 하면 되는 장치에는 `bang_bang`, 전력 예산을 나눠야 하는 SoC에는 `power_allocator`가 있습니다. `power_allocator`는 DT의 `sustainable-power`를 씁니다.

</details>

## 정리

- 보호가 켜졌는지는 dts가 아니라 부팅한 보드에서 봅니다. 드라이버가 빠지면 zone이 없고, trip 값은 U-Boot가 칩의 등급에 맞춰 바꿉니다.
- 과열은 끄고 끝납니다. 강제로 끌 시간은 직접 정해야 하고, `critical-action = "reboot"`는 부트로더가 온도를 볼 때만 씁니다.
- watchdog이 돈다고 앱이 감시받는 것은 아닙니다. `RuntimeWatchdogSec`, `WatchdogSec`, `open_timeout`까지 이어야 systemd와 앱의 멈춤이 reset으로 이어집니다.
- 원인은 PMIC의 `PWRON_STAT`과 직전 부팅의 로그를 함께 보고 정합니다. 한쪽만으로는 재부팅과 멈춤을 가르지 못합니다.

## 다음 편 예고

[Ch 15: 부트 시간 최적화](/blog/embedded/bsp/chapter15-boot-time-optimization)에서는 전원을 넣은 뒤 제품이 일을 시작할 때까지의 시간을 단계별로 재고 줄입니다. 이 글에서 정한 `open_timeout`도 그 시간보다 길어야 합니다.

## 관련 항목

- [Ch 13: Power Management](/blog/embedded/bsp/chapter13-power-management) — passive trip이 쓰는 OPP table과 cpufreq
- [Ch 19: 안정성 시험](/blog/embedded/bsp/chapter19-stability-testing) — 시험 중에 watchdog이 재부팅한 것을 놓치지 않는 법
- [Recipe 12-08: Edge Thermal Management](/blog/embedded/modern-recipes/part12-08-thermal) — 오래 돌렸을 때의 온도와 전력 한도
- [Recipe 4-12: IWDG·WWDG 워치독](/blog/embedded/modern-recipes/part4-12-watchdog) — Linux가 없는 MCU의 watchdog
