---
title: "BSP Power Management — Suspend/Resume·Runtime PM·Regulator"
slug: "embedded/bsp/chapter13-power-management"
date: 2026-05-18T09:13:00
description: "가만히 둔 보드의 전류가 줄지 않을 때 suspend, runtime PM, cpuidle, cpufreq 가운데 무엇이 빠졌는지 찾습니다. i.MX 8M Plus DT와 sysfs를 확인하고, 드라이버에 runtime PM을 붙이는 코드와 suspend를 단계별로 시험하는 방법을 다룹니다."
series: "BSP Development"
seriesOrder: 13
tags: [embedded, bsp, power-management, pm, runtime-pm]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

**가만히 둔 보드의 전류가 줄지 않으면 system sleep, runtime PM(Power Management), cpuidle, cpufreq 가운데 어느 것이 빠졌는지부터 찾습니다.** 네 기능은 커널 설정만으로 켜지지 않습니다. 디바이스 트리(DT), 드라이버, 펌웨어가 각각 필요한 것을 주어야 합니다.

## 보드가 쉬고 있는데 전류가 그대로다

i.MX 8M Plus EVK를 바탕으로 만든 보드가 부팅을 마치고 아무 일도 하지 않습니다. 그런데 입력 전류는 일할 때와 별로 다르지 않습니다. 커널 설정에는 `CONFIG_PM`, `CONFIG_CPU_IDLE`, `CONFIG_CPU_FREQ`가 모두 켜져 있습니다.

설정이 켜져 있다는 것은 기능을 쓸 코드가 들어 있다는 뜻일 뿐입니다. 전력을 줄이는 기능은 보드가 어떤 상태인지에 따라 다르게 일하므로, 먼저 어느 구간의 전류가 문제인지 정합니다.

![보드가 일하는 중에는 cpufreq가 주파수와 전압을, 켜져 있지만 한가할 때는 cpuidle과 runtime PM이 CPU와 장치를, 전체 정지 때는 system sleep이 담당하는 것을 시간에 따라 낮아지는 소비 전력으로 나타낸 그림](/images/blog/bsp/diagrams/ch13-pm-axes.svg)

그림의 높이는 관계만 나타낸 것이며 측정값이 아닙니다. 왼쪽부터 차례로 담당하는 기능이 바뀌는 점을 봅니다.

| 기능 | 하는 일 | 필요한 것 | 없을 때 보이는 것 |
|---|---|---|---|
| system sleep | 시스템 전체를 멈추고 정해 둔 장치로 깨움 | 펌웨어의 suspend 지원, 드라이버의 suspend 콜백 | `mem_sleep`에 `deep`이 없음 |
| runtime PM | 쓰지 않는 장치를 하나씩 끔 | 드라이버의 runtime PM 코드 | `runtime_status`가 `active`나 `unsupported`에 머묾 |
| cpuidle | 할 일이 없는 CPU를 더 깊이 쉬게 함 | DT의 `idle-states`, 펌웨어의 `CPU_SUSPEND` | DT에 상태가 없으면 `current_driver`가 `none`. 펌웨어가 거절하면 `state1/rejected`가 늘어남 |
| cpufreq | 부하에 맞춰 CPU 주파수와 전압을 바꿈 | DT의 OPP table과 `cpu-supply` | `cpufreq` 디렉터리가 없음 |

화면을 켜 둔 채 기다리는 제품이라면 cpuidle과 runtime PM부터 봅니다. 몇 분에서 몇 시간씩 쓰지 않는 제품이라면 system sleep이 먼저입니다. 네 가지를 한꺼번에 고치면 무엇이 전류를 줄였는지 알 수 없으므로 하나씩 바꾸고 잽니다.

DT와 드라이버 코드는 Linux v6.12를 기준으로 합니다. 아래 sysfs 출력은 Debian 13 QEMU guest(커널 6.12.116)에서 읽었습니다. 이 가상 머신에는 전력 관리용 하드웨어가 거의 없습니다. 그래서 필요한 정보가 **없을 때** 어떻게 보이는지 알려 주는 예로 씁니다. 실제 보드의 값은 아닙니다.

## CPU가 한가할 때: cpuidle

CPU는 할 일이 없으면 기본적으로 WFI(Wait For Interrupt) 명령을 실행해 인터럽트를 기다립니다. cpuidle은 여기서 더 나아가 CPU 전원까지 내리는 깊은 상태를 골라 줍니다. arm64에서 고를 수 있는 상태는 DT에 적고, 실제로 전원을 내리는 일은 EL3 펌웨어가 PSCI(Power State Coordination Interface) `CPU_SUSPEND`로 처리합니다.

같은 계열의 i.MX 8M Mini에는 `imx8mm.dtsi`에 상태가 하나 있습니다.

```dts
idle-states {
	entry-method = "psci";

	cpu_pd_wait: cpu-pd-wait {
		compatible = "arm,idle-state";
		arm,psci-suspend-param = <0x0010033>;
		local-timer-stop;
		entry-latency-us = <1000>;
		exit-latency-us = <700>;
		min-residency-us = <2700>;
	};
};
```

들어가는 데 최대 1 ms, 나오는 데 최대 0.7 ms가 걸리고, 적어도 2.7 ms는 쉬어야 이득이라는 뜻입니다. 커널은 다음 일까지 남은 시간을 예측해 이보다 짧으면 WFI에 머뭅니다. 그래서 1 ms마다 깨우는 타이머나 인터럽트가 있으면 상태를 정의해도 거의 쓰이지 않습니다.

반면 v6.12의 `imx8mp.dtsi`에는 `idle-states`가 없습니다. 앞의 보드가 이 DT를 그대로 쓴다면 CPU는 WFI까지만 갑니다. 이 상태가 sysfs에 어떻게 보이는지는 역시 `idle-states`가 없는 guest에서 볼 수 있습니다.

```text
$ ls /sys/devices/system/cpu/cpu0/cpuidle
ls: cannot access '/sys/devices/system/cpu/cpu0/cpuidle': No such file or directory
$ cat /sys/devices/system/cpu/cpuidle/current_driver
none
$ cat /sys/devices/system/cpu/cpuidle/current_governor
menu
```

governor는 상태를 고르는 정책이고 driver는 상태 목록을 제공하는 쪽입니다. `menu`가 보여도 driver가 `none`이면 고를 상태가 없습니다.

상태는 정의하는 것만으로 쓰이지 않습니다. `imx8mm.dtsi`는 CPU 노드 네 개에 모두 `cpu-idle-states = <&cpu_pd_wait>;`를 적어 이 상태를 가리킵니다. 커널은 이 속성을 따라가 상태를 찾습니다.

그렇다고 Mini의 노드를 Plus에 그대로 복사하는 것은 해결책이 아닙니다. `arm,psci-suspend-param`은 펌웨어와 약속한 값이고, 지연 시간은 그 칩에서 잰 값이어야 합니다. 사용하는 TF-A(Trusted Firmware-A)가 그 값을 받아들이는지, 칩 제조사의 커널이 어떤 값을 쓰는지 먼저 확인합니다. 상태를 추가한 뒤에는 `cpu0/cpuidle/state1`의 두 파일을 봅니다.

- `usage`가 늘어나면 깊은 상태에 들어갔다 나온 것입니다.
- `usage`는 그대로인데 `rejected`가 늘어나면 펌웨어가 `CPU_SUSPEND`를 거절한 것입니다. `current_driver`는 이때도 `psci_idle`로 나오므로 드라이버 이름만 보면 놓칩니다. `arm,psci-suspend-param`과 TF-A를 확인합니다.
- 둘 다 그대로면 상태가 골라지지 않은 것입니다. CPU를 자주 깨우는 타이머나 인터럽트를 찾습니다.

## CPU가 일할 때: cpufreq와 전압

CPU 주파수만 낮추는 것보다 전압까지 함께 낮추는 편이 전력을 더 줄입니다. CPU가 동작하며 쓰는 전력은 주파수에 비례하고 전압에는 **제곱으로** 비례하기 때문입니다(커널의 `cpus.yaml` binding에 있는 식). 주파수마다 필요한 전압을 적은 표가 OPP(Operating Performance Point) table입니다. `imx8mp.dtsi`에는 세 항목이 있습니다.

```dts
a53_opp_table: opp-table {
	compatible = "operating-points-v2";
	opp-shared;

	opp-1200000000 {
		opp-hz = /bits/ 64 <1200000000>;
		opp-microvolt = <850000>;
		opp-supported-hw = <0x8a0>, <0x7>;
		clock-latency-ns = <150000>;
		opp-suspend;
	};

	opp-1600000000 {
		opp-hz = /bits/ 64 <1600000000>;
		opp-microvolt = <950000>;
		opp-supported-hw = <0xa0>, <0x7>;
		...
	};

	opp-1800000000 {
		opp-hz = /bits/ 64 <1800000000>;
		opp-microvolt = <1000000>;
		opp-supported-hw = <0x20>, <0x3>;
		...
	};
};
```

EVK의 DT는 CPU에 `cpu-supply = <&reg_arm>;`을 적어 이 전압을 낼 전원을 연결합니다. `reg_arm`은 전원 관리 칩(PMIC)의 출력 BUCK2입니다.

```dts
reg_arm: BUCK2 {
	regulator-name = "BUCK2";
	regulator-min-microvolt = <720000>;
	regulator-max-microvolt = <1025000>;
	regulator-boot-on;
	regulator-always-on;
	regulator-ramp-delay = <3125>;
	nxp,dvs-run-voltage = <950000>;
	nxp,dvs-standby-voltage = <850000>;
};
```

regulator는 이렇게 전압을 내는 전원 하나를 커널이 다루는 단위입니다. 새 보드에서는 이 속성들을 회로도와 PMIC 데이터시트를 보고 직접 적습니다.

| 속성 | 뜻 |
|---|---|
| `regulator-min-microvolt`, `regulator-max-microvolt` | 커널이 요청할 수 있는 전압의 범위 |
| `regulator-boot-on` | 부트로더나 펌웨어가 이미 켜 둔 전원 |
| `regulator-always-on` | 커널이 끄면 안 되는 전원 |
| `regulator-ramp-delay` | 전압이 바뀌는 속도(µV/µs). 커널은 이 값으로 전압이 자리 잡을 때까지 기다릴 시간을 계산 |
| `nxp,dvs-run-voltage`, `nxp,dvs-standby-voltage` | PMIC가 RUN과 STANDBY 상태에서 기본으로 낼 전압 |

지금 전압과 그 전원을 쓰는 장치는 `/sys/kernel/debug/regulator/regulator_summary`에서 봅니다. 끄려는 레일이 켜져 있으면 여기서 누가 쓰는지부터 찾습니다.

허용 범위 720~1025 mV 안에 OPP의 850~1000 mV가 모두 들어갑니다. 새 보드에서 범위를 좁게 적으면 커널은 `not supported by regulator`라는 경고를 남기고 그 OPP를 쓰지 않습니다. 범위를 넓히기 전에 데이터시트의 최대 전압을 확인합니다. 잘못 넓힌 값은 칩을 손상시킬 수 있습니다.

> ⚠️ `regulator-always-on`을 지우는 것도 신중해야 합니다. CPU나 DRAM처럼 계속 필요한 레일에서 이 속성을 지우면 쓰는 드라이버가 없다고 판단한 커널이 전원을 끌 수 있습니다. 회로도에서 레일에 연결된 부품을 모두 확인한 다음 바꿉니다.

`cpufreq` 디렉터리가 없다면 OPP table, `cpu-supply`, `CONFIG_ARM_IMX_CPUFREQ_DT`를 차례로 확인합니다. guest에는 OPP table이 없어 `CONFIG_CPU_FREQ=y`인데도 디렉터리가 없었습니다.

### 1.8 GHz가 보이지 않는 칩

같은 DT를 써도 칩에 따라 최고 주파수가 다를 수 있습니다. 공장에서 칩 안의 퓨즈에 적어 둔 속도 등급과 `opp-supported-hw`를 비교해 맞는 항목만 쓰기 때문입니다. 부팅 로그의 `cpu speed grade`로 시작하는 줄에 등급이 나옵니다. 첫 번째 마스크를 풀면 다음과 같습니다.

| 주파수 | 마스크 | 쓸 수 있는 속도 등급 |
|---|---|---|
| 1.2 GHz | `0x8a0` | 5, 7, 11 |
| 1.6 GHz | `0xa0` | 5, 7 |
| 1.8 GHz | `0x20` | 5 |

등급 7인 칩에서 `scaling_available_frequencies`가 1.6 GHz까지만 나오는 것은 정상입니다. DT의 마스크를 고쳐 1.8 GHz를 켜면 제조사가 그 칩에 보장하지 않은 속도로 동작합니다. 실제로는 두 번째 마스크인 시장 구분(market segment)도 맞아야 합니다.

## 장치가 한가할 때: runtime PM

runtime PM은 드라이버가 "지금 쓴다"와 "다 썼다"를 알려 주면 커널이 사용 횟수를 세고, 아무도 쓰지 않을 때 장치를 끄는 기능입니다. 드라이버가 알려 주지 않으면 커널은 장치를 꺼도 되는지 모릅니다.

[Ch 12](/blog/embedded/bsp/chapter12-driver-add)의 `mychip` 뼈대는 probe에서 클록을 켜고 장치가 사라질 때까지 끄지 않습니다. 여기에 runtime PM을 붙이겠습니다. 먼저 레지스터 정의와 켜고 끄는 콜백입니다. `struct mychip_data`에는 `u32 ctrl;`을 더하고, `<linux/pm_runtime.h>`를 포함합니다.

```c
#define MYCHIP_CTRL	0x00
#define MYCHIP_DATA	0x04
#define MYCHIP_CTRL_EN	BIT(0)

static int mychip_runtime_suspend(struct device *dev)
{
	struct mychip_data *priv = dev_get_drvdata(dev);

	clk_disable_unprepare(priv->clk);
	return 0;
}

static int mychip_runtime_resume(struct device *dev)
{
	struct mychip_data *priv = dev_get_drvdata(dev);
	int ret;

	ret = clk_prepare_enable(priv->clk);
	if (ret)
		return ret;
	/* Registers may be lost while the power domain is off */
	writel(priv->ctrl, priv->base + MYCHIP_CTRL);
	return 0;
}

static DEFINE_RUNTIME_DEV_PM_OPS(mychip_pm_ops, mychip_runtime_suspend,
				 mychip_runtime_resume, NULL);
```

레지스터를 읽는 쪽은 앞뒤에서 사용을 알립니다. 이 함수는 사용자가 값을 요청하는 곳, 예를 들어 sysfs 파일의 `show` 함수에서 부릅니다. 뼈대에는 아직 부르는 곳이 없으므로 그대로 빌드하면 쓰지 않는 함수라는 경고가 나옵니다.

```c
static int mychip_read_data(struct device *dev, u32 *val)
{
	struct mychip_data *priv = dev_get_drvdata(dev);
	int ret;

	ret = pm_runtime_resume_and_get(dev);
	if (ret)
		return ret;
	*val = readl(priv->base + MYCHIP_DATA);
	pm_runtime_mark_last_busy(dev);
	pm_runtime_put_autosuspend(dev);
	return 0;
}
```

`pm_runtime_resume_and_get()`는 장치가 켜질 때까지 기다리고, 실패하면 사용 횟수를 되돌립니다. 이름이 비슷한 `pm_runtime_get()`은 켜 달라고 요청만 하고 바로 돌아옵니다. 그 뒤에 곧바로 `readl()`을 부르면 클록이 꺼진 레지스터를 읽을 수 있습니다. 인터럽트 처리 함수에서 레지스터를 읽는 드라이버라면 장치가 꺼진 동안 인터럽트가 들어오는 경우도 막아야 합니다.

마지막으로 probe에서 클록을 얻는 부분을 바꾸고, `remove`를 추가합니다.

```c
	/* In probe: replaces devm_clk_get_enabled() and what follows it */
	priv->clk = devm_clk_get(&pdev->dev, NULL);
	if (IS_ERR(priv->clk))
		return dev_err_probe(&pdev->dev, PTR_ERR(priv->clk), "no clock\n");

	priv->ctrl = MYCHIP_CTRL_EN;
	platform_set_drvdata(pdev, priv);

	pm_runtime_set_autosuspend_delay(&pdev->dev, 100);
	pm_runtime_use_autosuspend(&pdev->dev);
	pm_runtime_enable(&pdev->dev);
	return 0;
}

static void mychip_remove(struct platform_device *pdev)
{
	struct device *dev = &pdev->dev;

	pm_runtime_disable(dev);
	if (!pm_runtime_status_suspended(dev))
		mychip_runtime_suspend(dev);
	pm_runtime_set_suspended(dev);
	pm_runtime_dont_use_autosuspend(dev);
}
```

`mychip_driver`에는 `.driver.pm = pm_ptr(&mychip_pm_ops)`와 `.remove = mychip_remove`를 더합니다. 이제 마지막으로 쓴 지 100 ms가 지나면 클록이 꺼집니다. 이 값은 예시입니다. 짧으면 켜고 끄는 일이 잦아지고, 길면 덜 아낍니다. 이 드라이버는 `CONFIG_PM`이 꺼지면 클록을 켤 곳이 없으므로 `Kconfig`에 `depends on PM`을 적습니다.

### 클록을 두 번 끄는 실수

`devm_clk_get_enabled()`를 그대로 두고 위 콜백만 붙이면 클록을 켜고 끄는 주인이 둘이 됩니다. 증상은 probe에서 장치의 상태를 어떻게 알렸는지에 따라 다릅니다.

- **위의 probe 그대로라면 클록이 꺼지지 않습니다.** probe가 켠 1회에 resume이 1회를 더합니다. suspend가 하나를 빼도 1이 남습니다. `runtime_status`는 `suspended`인데 `clk_summary`에는 켜져 있습니다.
- **probe에서 `pm_runtime_set_active()`를 불렀다면 두 번 끕니다.** 이미 켜진 상태에서 시작하므로 suspend가 probe의 1회를 가져가 0이 됩니다. 그 상태에서 장치를 떼면 `devm_clk_get_enabled()`가 한 번 더 끄고 `already disabled` 경고가 남습니다.

system sleep 콜백에서도 같은 일이 생깁니다. 쉬는 장치는 이미 runtime PM이 클록을 끈 상태일 수 있습니다. 따로 만든 suspend 콜백이 여기서 `clk_disable_unprepare()`를 또 부르면 같은 경고가 남고, 레지스터를 읽으면 버스 오류나 멈춤으로 이어질 수 있습니다.

`DEFINE_RUNTIME_DEV_PM_OPS`는 system sleep 콜백에 `pm_runtime_force_suspend()`와 `pm_runtime_force_resume()`을 넣어 이 문제를 피합니다. 이미 꺼진 장치는 건너뛰고, 켜진 장치만 runtime 콜백으로 끕니다. runtime PM을 쓰지 않는 드라이버라면 `DEFINE_SIMPLE_DEV_PM_OPS`와 `pm_sleep_ptr()`로 suspend와 resume만 등록합니다. 콜백 안의 순서는 다음과 같습니다.

1. suspend: 인터럽트를 막고, 레지스터 값을 저장하고, 클록을 끕니다. 클록을 끈 뒤에는 레지스터를 읽을 수 없으므로 저장이 먼저입니다.
2. resume: 거꾸로 클록을 켜고, 값을 되돌리고, 인터럽트를 엽니다.

### 꺼졌는지 확인하기

장치의 `power` 디렉터리에서 상태를 읽습니다. guest의 PL011 UART는 콘솔로 쓰는 중이라 켜져 있습니다.

```text
$ cat /sys/bus/amba/devices/9000000.pl011/power/runtime_status
active
$ cat /sys/bus/amba/devices/9000000.pl011/power/control
auto
```

| `runtime_status` | 뜻 | 다음에 볼 것 |
|---|---|---|
| `suspended` | 꺼짐 | `clk_summary`에서 클록도 꺼졌는지 |
| `active` | 켜짐 | `control`이 `on`이면 runtime PM이 막힌 것. `auto`이면 사용을 끝내지 않은 드라이버나 켜진 자식 장치 |
| `unsupported` | runtime PM을 쓰지 않음 | 드라이버의 `pm_runtime_enable()` |
| `error` | 콜백이 실패함 | 커널 로그와 콜백의 반환값 |

`control`의 `on`은 사용자가 쓴 값일 수도 있고 커널이 정한 처음 값일 수도 있습니다. PCI와 USB 장치는 커널이 `on`으로 시작합니다. 장치가 꺼졌다 켜져도 문제가 없는지 확인한 뒤 root로 `auto`를 써서 허용합니다.

클록은 `/sys/kernel/debug/clk/clk_summary`([Ch 4](/blog/embedded/bsp/chapter04-pinmux-clock)), 전원 도메인은 `/sys/kernel/debug/pm_genpd/pm_genpd_summary`에서 봅니다. 장치 하나가 꺼져도 같은 도메인의 다른 장치가 켜져 있으면 도메인은 꺼지지 않습니다.

## 시스템 전체를 멈출 때: system sleep

`/sys/power/state`에 `mem`이 있다고 RAM만 남기고 전부 끄는 suspend-to-RAM이 되는 것은 아닙니다. `mem`이 무엇을 뜻하는지는 `mem_sleep`이 정합니다.

```text
$ cat /sys/power/state
freeze mem disk
$ cat /sys/power/mem_sleep
[s2idle]
```

대괄호가 현재 선택입니다. 이 guest에는 `s2idle`만 있으므로 `mem`을 써도 장치를 멈추고 CPU를 쉬게 할 뿐 펌웨어로 전원을 내리지는 않습니다. `deep`이 suspend-to-RAM입니다. arm64에서 `deep`이 보이려면 펌웨어가 PSCI `SYSTEM_SUSPEND`를 제공해야 합니다. i.MX 8M Plus에서는 TF-A의 BL31이 그 일을 합니다([Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)). 보드에서 `deep`이 없으면 드라이버보다 BL31의 버전과 설정을 먼저 봅니다.

### 깨울 방법부터 정한다

깨울 장치가 없으면 재운 보드를 다시 쓸 방법이 전원 차단뿐입니다. EVK는 전원 키를 씁니다. `imx8mp.dtsi`의 노드에 `wakeup-source`가 있고, `imx8mp-evk.dts`가 이 노드를 켭니다.

```dts
snvs_pwrkey: snvs-powerkey {
	compatible = "fsl,sec-v4.0-pwrkey";
	regmap = <&snvs>;
	interrupts = <GIC_SPI 4 IRQ_TYPE_LEVEL_HIGH>;
	clocks = <&clk IMX8MP_CLK_SNVS_ROOT>;
	clock-names = "snvs-pwrkey";
	linux,keycode = <KEY_POWER>;
	wakeup-source;
	status = "disabled";
};
```

속성만 적는다고 어떤 장치든 깨울 수 있는 것은 아닙니다. 드라이버가 속성을 읽어 등록해야 하고, 잠든 동안 그 장치의 전원과 인터럽트가 살아 있어야 합니다. 장치의 `power/wakeup`이 `enabled`인지 확인합니다. guest의 RTC는 `enabled`였습니다. `disabled`이면 root로 그 파일에 `enabled`를 써서 켭니다. 내용이 비어 있거나 파일이 없으면 드라이버가 깨우는 기능을 등록하지 않은 것입니다.

### 한 번에 재우지 않고 단계별로 시험한다

처음부터 `echo mem > /sys/power/state`를 실행했다가 화면이 멈추면 드라이버, CPU, 펌웨어 가운데 어디가 문제인지 알 수 없습니다. `CONFIG_PM_DEBUG`를 켠 커널은 정한 단계까지만 갔다가 몇 초 뒤 돌아오게 할 수 있습니다. 직렬 콘솔을 연결하고, 커널 명령줄에 `no_console_suspend`를 더한 뒤 root 셸에서 실행합니다.

```bash
echo devices > /sys/power/pm_test
echo mem > /sys/power/state
cat /sys/power/suspend_stats/success /sys/power/suspend_stats/fail
cat /sys/power/suspend_stats/last_failed_dev
echo none > /sys/power/pm_test
```

`pm_test`는 다시 쓰거나 재부팅할 때까지 남습니다. 마지막 줄로 `none`을 되돌리지 않으면 실제로 재우려 할 때도 시험만 하고 돌아옵니다.

| `pm_test` | 새로 더해지는 일 | 여기서 처음 실패하면 |
|---|---|---|
| `freezer` | 프로세스 멈춤 | 멈추지 않는 프로세스. 커널 로그에 이름이 나옴 |
| `devices` | 드라이버의 `suspend`와 `resume` | `last_failed_dev`의 드라이버 |
| `platform` | 드라이버의 `suspend_late`와 `suspend_noirq`, 플랫폼 준비 | 역시 `last_failed_dev`의 드라이버부터 |
| `processors` | CPU0 외의 CPU 끄기 | 펌웨어의 `CPU_OFF`와 `CPU_ON` |
| `core` | 시스템 장치까지 멈춤 | 인터럽트 컨트롤러와 타이머 |
| `none` | 펌웨어에 넘겨 실제로 잠듦 | BL31, DRAM 유지, wakeup 설정 |

`platform`이라는 이름만 보고 PMIC를 의심하기 쉽습니다. 하지만 `devices`는 첫 콜백까지만 시험하고 돌아옵니다. 인터럽트를 막은 뒤에 부르는 `suspend_noirq`는 `platform`에서 처음 실행됩니다. i.MX의 GPIO와 UART 드라이버가 이 콜백을 씁니다. PSCI로 재우는 arm64에는 이 단계에서 할 플랫폼 준비가 없으므로 드라이버를 먼저 봅니다.

위에서 아래로 진행하고 단계마다 여러 번 반복합니다. `s2idle`은 CPU를 끄지 않으므로 `processors`와 `core`를 고르면 시험하지 않고 오류를 돌려줍니다. 이 두 단계는 `mem_sleep`이 `deep`일 때 시험합니다.

앞의 guest에서는 이 시험을 하지 않았습니다. CPU를 끄는 것만으로 커널이 멈추는 환경이기 때문입니다([Ch 9](/blog/embedded/bsp/chapter09-smp-bringup)). 표는 v6.12 문서의 단계를 정리한 것이므로 결과는 보드에서 확인합니다.

재우자마자 깨어난다면 `/sys/power/pm_wakeup_irq`를 읽습니다. 깨운 인터럽트 번호가 나오므로 `/proc/interrupts`에서 장치를 찾습니다. 이 파일은 `CONFIG_PM_SLEEP_DEBUG`가 켜져 있어야 생기고, 기록된 인터럽트가 없으면 `No data available` 오류가 납니다. 그럴 때는 재우기 전과 깨어난 뒤에 다음을 읽어 비교합니다.

```bash
cat /sys/kernel/debug/wakeup_sources
```

`event_count`가 늘어난 줄이 깨우는 신호를 낸 장치입니다.

## 고친 뒤 무엇을 잴까

sysfs는 기능이 동작했는지를 알려 주지만 전류가 얼마나 줄었는지는 알려 주지 않습니다. 보드 입력이나 해당 레일의 전류를 재야 합니다. 화면, 네트워크, 온도 같은 조건을 고정하고 하나만 바꾼 뒤 다음을 짝지어 기록합니다.

| 바꾼 것 | 동작 확인 | 전류를 잴 때의 조건 |
|---|---|---|
| cpuidle 상태 추가 | `stateN/usage`와 `time`이 늘어나고 `rejected`는 그대로 | 부팅 후 아무 작업 없이 대기 |
| cpufreq 정책 변경 | `scaling_cur_freq` | 같은 작업을 끝낼 때까지의 평균과 걸린 시간 |
| 드라이버 runtime PM | `runtime_suspended_time`이 늘어남 | 그 장치를 쓰지 않는 대기 |
| system sleep | `suspend_stats/success`가 늘어남 | 잠든 동안과 깨어나는 구간을 따로 |

동작은 확인됐는데 전류가 그대로라면 더 큰 소비자가 따로 있는 것입니다. 레일별 전류를 재서 큰 것부터 다시 찾습니다. 주파수를 낮추면 순간 전력은 줄지만 작업 시간이 늘어나므로, 한 작업에 쓴 에너지는 오히려 늘 수도 있습니다.

## 정리

- 처음의 보드에서는 cpuidle부터 확인합니다. v6.12의 i.MX 8M Plus DT에는 `idle-states`가 없어 CPU가 WFI보다 깊이 쉬지 못합니다.
- 그다음 `clk_summary`와 `runtime_status`에서 쓰지 않는데 켜져 있는 장치를 찾습니다. 클록을 끄는 주인은 드라이버 안에서 한 곳이어야 합니다.
- 오래 쉬는 제품은 `mem_sleep`에 `deep`이 있는지 보고, 깨울 장치를 정한 뒤 `pm_test`로 단계를 나눠 시험합니다.
- DT의 전압 범위, 속도 등급 마스크, `always-on`은 전류를 줄이려고 임의로 바꿀 값이 아닙니다.

## 다음 편 예고

[Ch 14: Thermal과 watchdog](/blog/embedded/bsp/chapter14-thermal-watchdog)에서는 온도가 오를 때 커널이 이 장의 OPP table을 이용해 CPU를 늦추는 과정과, 시스템이 멈췄을 때 되살리는 watchdog을 봅니다.

## 근거 자료

- Linux v6.12 문서: [system sleep 상태](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/pm/sleep-states.rst), [suspend 단계별 시험](https://github.com/torvalds/linux/blob/v6.12/Documentation/power/basic-pm-debugging.rst), [runtime PM](https://github.com/torvalds/linux/blob/v6.12/Documentation/power/runtime_pm.rst), [장치의 `power` 파일](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-devices-power), [`/sys/power`](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-power)
- Linux v6.12 DT: [`imx8mp.dtsi`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/boot/dts/freescale/imx8mp.dtsi), [`imx8mp-evk.dts`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/boot/dts/freescale/imx8mp-evk.dts), [`imx8mm.dtsi`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/boot/dts/freescale/imx8mm.dtsi)
- Linux v6.12 코드: [`pm_runtime.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/pm_runtime.h), [`runtime.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/base/power/runtime.c), [`imx-cpufreq-dt.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cpufreq/imx-cpufreq-dt.c), [`cpuidle-psci.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cpuidle/cpuidle-psci.c), [`suspend.c`](https://github.com/torvalds/linux/blob/v6.12/kernel/power/suspend.c), [`wakeup.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/base/power/wakeup.c)
- DT binding: [`regulator.yaml`](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/regulator/regulator.yaml), [`idle-states.yaml`](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/cpu/idle-states.yaml), [`cpus.yaml`](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/arm/cpus.yaml), [`nxp,pca9450-regulator.yaml`](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/regulator/nxp,pca9450-regulator.yaml)

## 관련 항목

- [Ch 9: Multi-core SMP bring-up](/blog/embedded/bsp/chapter09-smp-bringup) — CPU를 끄는 `CPU_OFF`가 실패했을 때의 증거
- [Ch 12: 드라이버 추가](/blog/embedded/bsp/chapter12-driver-add) — 이 장이 고친 `mychip`의 전체 뼈대
- [전력과 성능 선택](/blog/embedded/performance-engineering/part3-09-power-vs-performance) — 빨리 끝내고 쉬는 것과 천천히 실행하는 것을 에너지로 비교
- [전력 최적화](/blog/embedded/modern-recipes/part8-11-power-optimization) — MCU에서 주기마다 쓰는 전하를 계산하는 방법
