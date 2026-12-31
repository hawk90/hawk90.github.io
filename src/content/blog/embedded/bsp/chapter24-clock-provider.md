---
title: "클록을 주는 쪽 드라이버 쓰기 — provider 등록, cell 수, 그리고 조용히 잘못된 클록"
slug: "embedded/bsp/chapter24-clock-provider"
date: 2026-12-31T19:00:00
description: "다른 드라이버에 클록을 나눠 주는 칩의 드라이버를 작성합니다. 출력 두 개짜리 가상 칩으로 provider를 등록하고, provider가 없을 때와 #clock-cells가 틀렸을 때 소비자가 무엇을 보는지 확인합니다. PWM과 핀 컨트롤러는 어디가 다른지도 소스로 정리합니다."
series: "BSP Development"
seriesOrder: 24
tags: [embedded, bsp, clock, provider, device-tree]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **provider 드라이버가 할 일은 셋입니다. 하드웨어를 만지는 함수를 채우고, 출력마다 등록하고, 디바이스 트리의 번호를 출력으로 바꿔 주는 함수를 답니다.** 마지막 함수가 숫자의 개수를 확인하지 않으면, 소비자는 오류 없이 다른 클록을 받을 수 있습니다.

## 어떤 문제를 푸는가

보드에 새 칩이 올라왔습니다. 24 MHz를 받아 나눈 클록 두 개를 센서와 오디오 칩에 줍니다. 센서 드라이버는 이미 있고, 안에서 `devm_clk_get()`을 부릅니다. 그런데 그 클록을 **내주는** 드라이버가 없습니다.

클록을 받아 쓰는 쪽은 [Ch 12: 드라이버 추가](/blog/embedded/bsp/chapter12-driver-add)에서, 이미 있는 클록의 값이 틀렸을 때는 [Ch 4: Pin Mux와 Clock Tree](/blog/embedded/bsp/chapter04-pinmux-clock)에서 다뤘습니다. 이 글은 반대쪽인 provider를 작성합니다.

실습 칩은 지어낸 `acme,cc`입니다. QEMU `virt` 머신(CPU 2개, 메모리 1 GB)의 Debian 13, 커널 `6.12.123+deb13-arm64`에서 돌렸습니다. 레지스터 자리에는 커널이 쓰지 않도록 떼어 둔 RAM을 썼습니다. 그래서 **드라이버가 어떤 값을 어디에 쓰는지는 보이지만, 실제 파형이 나오는지는 이 실험으로 알 수 없습니다.** 소스 링크는 모두 Linux v6.12입니다.

## 디바이스 트리의 약속부터 정합니다

provider와 소비자는 서로의 코드를 모릅니다. 디바이스 트리에 적은 숫자로만 만납니다.

```dts
cc: clock-controller@7f000000 {
	compatible = "acme,cc";
	reg = <0x0 0x7f000000 0x0 0x1000>;
	clocks = <&osc>;
	#clock-cells = <1>;		/* which output */
};

good {
	compatible = "acme,user";
	clocks = <&cc 1>;		/* output 1 */
};
```

`#clock-cells = <1>`은 "나를 가리킬 때는 이름 뒤에 숫자를 하나 더 적어라"는 뜻입니다. 이 숫자를 cell이라고 합니다. 출력이 하나뿐인 칩은 `0`, 여러 개인 칩은 보통 `1`입니다. 그 숫자가 무슨 뜻인지는 provider가 정하고 binding 문서에 적습니다.

## provider 드라이버

출력마다 레지스터가 두 개 있습니다. 하나는 나누는 값, 하나는 켜기 비트입니다.

```c
	for (n = 0; n < CC_OUTPUTS; n++) {
		/* init.ops = &cc_ops, parent = first entry of our own "clocks" */
		init.name = devm_kasprintf(dev, GFP_KERNEL, "%s-out%d", dev_name(dev), n);
		out[n].hw.init = &init;
		ret = devm_clk_hw_register(dev, &out[n].hw);
		data->hws[n] = &out[n].hw;
	}
	/* last: from here on other drivers can get our clocks */
	return devm_of_clk_add_hw_provider(dev, cc_get, data);
```

위는 `probe`의 뼈대만 남긴 것입니다. 오류 처리까지 있는 전체 파일은 접어 두었습니다.

<details>
<summary>provider 드라이버 전체 <code>acme-cc.c</code></summary>

```c title="acme-cc.c"
// SPDX-License-Identifier: GPL-2.0
/* acme-cc: two clock outputs, each with one divider and one enable bit */
#include <linux/clk-provider.h>
#include <linux/io.h>
#include <linux/mod_devicetable.h>
#include <linux/module.h>
#include <linux/platform_device.h>

#define CC_OUTPUTS	2
#define CC_DIV(n)	(0x00 + 8 * (n))	/* divides by value + 1, 1..256 */
#define CC_EN(n)	(0x04 + 8 * (n))	/* bit 0 */

struct cc_out {
	struct clk_hw hw;
	struct device *dev;
	void __iomem *regs;
	int n;
};
#define to_out(h) container_of(h, struct cc_out, hw)

static void cc_write(struct cc_out *o, u32 reg, u32 val)
{
	dev_dbg(o->dev, "reg 0x%02x = %u\n", reg, val);
	writel(val, o->regs + reg);
}

static int cc_enable(struct clk_hw *hw)		/* atomic context: must not sleep */
{
	cc_write(to_out(hw), CC_EN(to_out(hw)->n), 1);
	return 0;
}

static void cc_disable(struct clk_hw *hw)
{
	cc_write(to_out(hw), CC_EN(to_out(hw)->n), 0);
}

static int cc_is_enabled(struct clk_hw *hw)
{
	return readl(to_out(hw)->regs + CC_EN(to_out(hw)->n)) & 1;
}

static unsigned long cc_recalc_rate(struct clk_hw *hw, unsigned long parent)
{
	u32 div = readl(to_out(hw)->regs + CC_DIV(to_out(hw)->n)) & 0xff;

	return parent / (div + 1);
}

/* largest rate that is not above the request */
static unsigned long cc_div(unsigned long parent, unsigned long rate)
{
	return clamp(DIV_ROUND_UP(parent, max(rate, 1UL)), 1UL, 256UL);
}

static int cc_determine_rate(struct clk_hw *hw, struct clk_rate_request *req)
{
	req->rate = req->best_parent_rate / cc_div(req->best_parent_rate, req->rate);
	return 0;
}

static int cc_set_rate(struct clk_hw *hw, unsigned long rate, unsigned long parent)
{
	cc_write(to_out(hw), CC_DIV(to_out(hw)->n), cc_div(parent, rate) - 1);
	return 0;
}

static const struct clk_ops cc_ops = {
	.enable = cc_enable,
	.disable = cc_disable,
	.is_enabled = cc_is_enabled,
	.recalc_rate = cc_recalc_rate,
	.determine_rate = cc_determine_rate,
	.set_rate = cc_set_rate,
};

/* turn the cells after our phandle into one of our clocks */
static struct clk_hw *cc_get(struct of_phandle_args *spec, void *data)
{
	if (spec->args_count != 1) {
		pr_err("acme-cc: %pOF: #clock-cells must be 1\n", spec->np);
		return ERR_PTR(-EINVAL);
	}
	return of_clk_hw_onecell_get(spec, data);
}

static int cc_probe(struct platform_device *pdev)
{
	static const struct clk_parent_data parent = { .index = 0 };	/* first entry of our "clocks" */
	struct device *dev = &pdev->dev;
	struct clk_hw_onecell_data *data;
	struct cc_out *out;
	void __iomem *regs;
	int n, ret;

	regs = devm_platform_ioremap_resource(pdev, 0);
	if (IS_ERR(regs))
		return PTR_ERR(regs);
	out = devm_kcalloc(dev, CC_OUTPUTS, sizeof(*out), GFP_KERNEL);
	data = devm_kzalloc(dev, struct_size(data, hws, CC_OUTPUTS), GFP_KERNEL);
	if (!out || !data)
		return -ENOMEM;
	data->num = CC_OUTPUTS;

	for (n = 0; n < CC_OUTPUTS; n++) {
		struct clk_init_data init = {
			.ops = &cc_ops,
			.parent_data = &parent,
			.num_parents = 1,
		};

		init.name = devm_kasprintf(dev, GFP_KERNEL, "%s-out%d", dev_name(dev), n);
		if (!init.name)
			return -ENOMEM;
		out[n].dev = dev;
		out[n].regs = regs;
		out[n].n = n;
		out[n].hw.init = &init;
		ret = devm_clk_hw_register(dev, &out[n].hw);
		if (ret)
			return dev_err_probe(dev, ret, "output %d\n", n);
		data->hws[n] = &out[n].hw;
	}
	/* last: from here on other drivers can get our clocks */
	return devm_of_clk_add_hw_provider(dev, cc_get, data);
}

static const struct of_device_id cc_match[] = {
	{ .compatible = "acme,cc" },
	{ }
};
MODULE_DEVICE_TABLE(of, cc_match);

static struct platform_driver cc_driver = {
	.probe = cc_probe,
	.driver = { .name = "acme-cc", .of_match_table = cc_match },
};
module_platform_driver(cc_driver);
MODULE_DESCRIPTION("Example clock provider");
MODULE_LICENSE("GPL");
```

</details>

봐야 할 곳은 네 군데입니다.

**`clk_ops`** — 하드웨어를 만지는 함수 모음입니다. `enable`은 잠들면 안 되고 `prepare`는 잠들어도 됩니다([`clk-provider.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/clk-provider.h#L92-L112)). 이 칩은 메모리에 바로 쓰니 `enable`을 채웠습니다. I2C로 연결된 칩이라면 전송하는 동안 잠들기 때문에 켜고 끄는 일을 `prepare`와 `unprepare`에 넣어야 합니다.

**레지스터 나누기** — `set_rate`와 `enable`은 서로 다른 잠금 아래에서 불립니다. 이 칩은 두 값이 다른 레지스터에 있어 괜찮습니다. 한 레지스터를 함께 쓰는 칩이라면 읽고 고쳐 쓰는 구간을 드라이버의 spinlock으로 묶어야 합니다.

**이름** — 클록 이름은 시스템 전체에서 하나뿐이어야 합니다. 처음에는 노드 이름만 써서 `clock-controller-out0`으로 지었습니다. 같은 칩이 두 개가 되자 두 번째가 이렇게 실패했습니다.

```text
acme-cc 7f001000.clock-controller: error -EEXIST: output 0
acme-cc 7f001000.clock-controller: probe with driver acme-cc failed with error -17
```

주소가 들어 있는 `dev_name(dev)`로 바꾸면 겹치지 않습니다.

**등록 순서** — `devm_of_clk_add_hw_provider()`가 맨 뒤에 있습니다. 이 줄이 끝나면 다른 드라이버가 바로 클록을 가져갈 수 있습니다. 그 전에 출력이 모두 준비돼 있어야 합니다.

## 소비자

확인용 소비자는 1 MHz가 필요한 장치입니다. 전체 코드는 [끝](#전체-코드로-재현하기)에 있습니다.

```c
clk = devm_clk_get(dev, NULL);
if (IS_ERR(clk))
	return dev_err_probe(dev, PTR_ERR(clk), "no clock\n");
ret = clk_set_rate(clk, 1000000);	/* first the rate, then switch it on */
```

주파수를 먼저 정하고 켭니다. 순서를 바꾸면 이 칩은 24 MHz로 켜졌다가 1 MHz로 내려갑니다. 소비자가 그 사이를 견디지 못할 수 있습니다.

## provider가 아직 없을 때

소비자 모듈만 먼저 올렸습니다. `good`의 probe는 불리지도 않았습니다. 이유는 debugfs에 있습니다.

```text
# cat /sys/kernel/debug/devices_deferred
good	platform: supplier 7f000000.clock-controller not ready
```

커널이 `clocks` 속성을 읽고 "이 장치는 저 장치가 먼저"라는 연결을 만들어 둔 것입니다. 이 상태에서 provider를 올리면 소비자가 저절로 붙습니다. `dyndbg=+p`는 드라이버의 `dev_dbg()`를 켭니다.

```text
# insmod acme-cc.ko dyndbg=+p
# dmesg -t
acme-user good: probe
acme-cc 7f000000.clock-controller: reg 0x08 = 23
acme-cc 7f000000.clock-controller: reg 0x0c = 1
acme-user good: 7f000000.clock-controller-out1 runs at 1000000 Hz
```

24 MHz를 24로 나누려고 23을 썼고, 그다음 켰습니다. 번호 1이 출력 1의 레지스터 `0x08`, `0x0c`로 이어진 것도 보입니다.

provider가 끝내 오지 않으면 커널은 기다리기를 그만둡니다. 기본값은 [10초](https://github.com/torvalds/linux/blob/v6.12/drivers/base/dd.c#L257-L263)이고, 드라이버가 새로 등록될 때마다 다시 셉니다. 13초 뒤의 모습입니다.

```text
acme-user good: probe
platform good: deferred probe pending: acme-user: no clock

# cat /sys/kernel/debug/devices_deferred
good	acme-user: no clock
```

이번에는 probe가 불렸고 `devm_clk_get()`이 `-EPROBE_DEFER`를 돌려줬습니다. 소비자가 `dev_err_probe()`로 그 값을 그대로 돌려줬기 때문에 목록에 이유까지 남았습니다. 이 값은 "나중에 다시 불러 달라"는 뜻이라, 늦게라도 provider를 올리면 붙습니다. 소비자가 이 값을 다른 오류로 바꾸면 다시 불리지 않습니다.

늦게 붙은 경우에는 하나가 다릅니다. 10초가 지나면 커널은 장치 사이의 연결을 [느슨하게 바꿉니다](https://github.com/torvalds/linux/blob/v6.12/drivers/base/core.c#L1768). provider를 떼어 냈을 때 결과가 갈렸습니다.

| provider를 올린 때 | provider를 `unbind`하면 |
|---|---|
| 10초 전 | 소비자의 `remove`가 먼저 불리고 클록이 꺼짐 |
| 10초 뒤 | 소비자는 붙은 채 남고 `clk_unregister: unregistering prepared clock` 경고 |

`rmmod`는 소비자가 클록을 쥐고 있는 동안 `Module is in use`로 거절됐습니다. 위험한 것은 `unbind`입니다. 제품에서 떼어 낼 일이 없는 provider라면 `.driver`에 `.suppress_bind_attrs = true`를 넣어 `unbind` 파일을 없앨 수 있습니다. 이 설정은 돌려 보지 않았습니다.

## 숫자가 틀렸을 때

디바이스 트리에 틀린 노드 세 개를 넣었습니다.

| 노드 | 적은 것 | 소비자가 본 것 |
|---|---|---|
| `short` | `<&cc>`, 번호가 없음 | `-ENOENT` |
| `high` | `<&cc 2>`, 출력은 0과 1뿐 | `-ENOENT` |
| `quiet` | `<&cc0 1>`, `cc0` 쪽이 `#clock-cells = <0>` | **성공. 그런데 출력 0** |

### 시끄러운 두 가지

```text
OF: /short: #clock-cells = 1 found 0
acme-user short: error -ENOENT: no clock

of_clk_hw_onecell_get: invalid index 2
acme-user high: error -ENOENT: no clock
```

소비자가 받은 오류는 둘 다 "그런 클록 없음"입니다. 안쪽에서는 `-EINVAL`이 났지만 [`clk_get()`](https://github.com/torvalds/linux/blob/v6.12/drivers/clk/clkdev.c#L100)은 `-EPROBE_DEFER`가 아닌 오류를 버리고 옛 방식의 표를 한 번 더 찾습니다. 거기에도 없으니 `-ENOENT`가 됩니다. **그래서 오류 번호만 보지 말고 바로 윗줄을 봅니다.** 진짜 이유는 거기 있습니다.

### 조용한 한 가지

`quiet`는 출력 1을 달라고 적었습니다. provider 노드의 `#clock-cells`를 `0`으로 잘못 적은 것이 문제입니다. 처음에는 provider가 커널의 `of_clk_hw_onecell_get()`을 바로 쓰게 했습니다.

```text
acme-user quiet: probe
acme-cc 7f001000.clock-controller: reg 0x00 = 23
acme-cc 7f001000.clock-controller: reg 0x04 = 1
acme-user quiet: 7f001000.clock-controller-out0 runs at 1000000 Hz
```

오류가 없습니다. 로그에는 원하던 1 MHz까지 찍혔습니다. 하지만 켜진 것은 출력 **0**입니다. 보드에서라면 출력 1에 연결된 칩은 조용하고, 출력 0에 연결된 엉뚱한 칩의 클록이 바뀝니다.

[`of_clk_hw_onecell_get()`](https://github.com/torvalds/linux/blob/v6.12/drivers/clk/clk.c#L4979-L4991)은 첫 숫자를 읽을 뿐 숫자가 몇 개 왔는지 보지 않습니다. 여기서는 숫자가 0개 왔으니 채워지지 않은 자리를 읽었습니다. 이 커널은 스택을 0으로 채우는 설정(`CONFIG_INIT_STACK_ALL_ZERO=y`)이라 0번이 됐습니다. 그 설정이 없는 커널에서는 어떤 값일지 알 수 없습니다.

그래서 번역 함수를 직접 만들어 개수를 먼저 봅니다.

```c
static struct clk_hw *cc_get(struct of_phandle_args *spec, void *data)
{
	if (spec->args_count != 1) {
		pr_err("acme-cc: %pOF: #clock-cells must be 1\n", spec->np);
		return ERR_PTR(-EINVAL);
	}
	return of_clk_hw_onecell_get(spec, data);
}
```

이 버전을 올리면 같은 노드가 시끄럽게 실패합니다.

```text
acme-cc: /clock-controller@7f001000: #clock-cells must be 1
acme-user quiet: error -ENOENT: no clock
```

이제 `cc0`의 `#clock-cells`를 `1`로 고치면 됩니다. 고친 모습은 `good` 노드와 같습니다.

### 굽기 전에 잡기

`dtc`는 `short`와 `quiet`를 빌드할 때 알려 줬습니다. 앞에 붙는 파일 위치는 뺐습니다.

```text
Warning (clocks_property): /short:clocks: property size (4) too small for cell size 1
Warning (clocks_property): /quiet:clocks: cell 1 is not a phandle reference
```

오류가 아니라 경고라서 DTB는 만들어집니다. `high`는 `dtc`가 출력 개수를 모르니 말이 없습니다. provider의 binding에 `"#clock-cells": const: 1`을 적어 두면 스키마 검사가 provider 노드의 값을 봅니다. 검사 방법은 [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)에 있고, 이 칩의 binding은 만들지 않았습니다.

## `clk_summary`로 확인합니다

붙은 뒤에는 이 파일 하나로 대부분 확인됩니다. 오른쪽의 정확도, 위상 열과 다른 줄은 뺐습니다.

```text
# cat /sys/kernel/debug/clk/clk_summary
                                 enable  prepare  protect
   clock                          count    count    count        rate
 osc-24m                             1       1        0        24000000
    7f001000.clock-controller-out1   0       0        0        24000000
    7f001000.clock-controller-out0   0       0        0        24000000
    7f000000.clock-controller-out1   1       1        0        1000000
    7f000000.clock-controller-out0   0       0        0        24000000
```

- **들여쓰기**가 부모와 자식입니다. 우리 클록이 `osc-24m` 아래에 없으면 provider 노드의 `clocks`나 `parent_data`를 봅니다.
- **enable count**가 0이면 켜 달라고 한 소비자가 없습니다.
- **rate**는 `recalc_rate`가 레지스터를 읽어 계산한 값을 커널이 기억한 것입니다. 측정한 값이 아닙니다. 계산식이 틀리면 여기서도 틀린 숫자가 맞는 척합니다. 보드에서는 핀을 오실로스코프로 한 번 재서 맞춥니다.
- 원본에는 **consumer** 열도 있습니다. `quiet`가 출력 0 옆에 적혀 있던 것으로도 앞의 잘못을 찾을 수 있습니다.

## PWM과 핀 컨트롤러는 어디가 다른가

이 절은 소스를 읽고 정리한 것이고 돌려 보지 않았습니다.

| | 클록 | PWM | 핀 컨트롤러 |
|---|---|---|---|
| 채우는 함수 | `clk_ops` | `pwm_ops`의 `apply`, `get_state` | `pinctrl_ops`, `pinmux_ops`, `pinconf_ops` |
| 등록 | `devm_clk_hw_register()` 뒤 `devm_of_clk_add_hw_provider()` | `devm_pwmchip_alloc()` 뒤 `devm_pwmchip_add()` | `devm_pinctrl_register_and_init()` 뒤 `pinctrl_enable()` |
| DT의 약속 | `#clock-cells` | `#pwm-cells`, 보통 번호·주기(ns)·플래그 | 소비자 쪽 숫자 없음. 자식 노드의 내용 |
| 확인할 곳 | `clk/clk_summary` | `pwm` | `pinctrl/<장치>/pinmux-pins` |

**PWM**은 클록과 거의 같은 모양입니다. 번역 함수를 따로 달지 않으면 커널의 [`of_pwm_xlate_with_flags()`](https://github.com/torvalds/linux/blob/v6.12/drivers/pwm/core.c#L446-L467)가 쓰입니다. 이 함수는 숫자가 하나도 없으면 `-EINVAL`을 내지만, 주기와 플래그는 없어도 넘어갑니다. `#pwm-cells = <1>`인 칩을 쓰면 주기가 0인 채로 소비자에게 갑니다.

**핀 컨트롤러**는 다릅니다. 소비자는 `pinctrl-0 = <&uart3_pins>`처럼 숫자 없이 노드를 가리킵니다. 그 노드는 핀 컨트롤러의 자식이고, 안에 무엇을 적을지는 핀 컨트롤러 드라이버가 정합니다. 커널은 [부모를 따라 올라가 핀 컨트롤러를 찾고](https://github.com/torvalds/linux/blob/v6.12/drivers/pinctrl/devicetree.c#L109) 그 드라이버의 `dt_node_to_map()`에 노드를 넘깁니다. 드라이버는 이것을 "이 핀 묶음을 이 기능으로"라는 표로 바꿔 줍니다. 그러면 커널이 `set_mux()`를 불러 레지스터를 씁니다. 소비자 코드가 아무것도 하지 않아도 [probe 직전에](https://github.com/torvalds/linux/blob/v6.12/drivers/base/dd.c#L635-L638) 일어납니다.

그래서 처음 작성할 것은 세 가지입니다. 핀 목록, 기능 목록, 그리고 둘을 레지스터 값으로 바꾸는 `set_mux()`입니다. 작은 예로는 [`pinctrl-digicolor.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pinctrl/pinctrl-digicolor.c)(344줄)가 읽기 좋습니다. 핀마다 레지스터 하나인 단순한 구조라면 새로 쓰기 전에 [`pinctrl-single`](https://github.com/torvalds/linux/blob/v6.12/drivers/pinctrl/pinctrl-single.c)로 되는지 먼저 봅니다.

## 증상에서 거꾸로 찾습니다

| 보이는 것 | 볼 곳 |
|---|---|
| 소비자의 probe가 불리지 않음 | `devices_deferred`. `supplier … not ready`면 provider가 아직 안 붙음 |
| `devices_deferred`에 `no clock` | provider 모듈이 없거나, 붙다가 실패함. provider 쪽 `dmesg`를 봄 |
| `-ENOENT` | 바로 윗줄. cell 수나 번호가 틀림 |
| provider가 `-EEXIST` | 클록 이름이 겹침 |
| 성공했는데 장치가 조용함 | `clk_summary`에서 켜진 출력이 원한 출력인지, 그다음 파형 |

## 전체 코드로 재현하기

<details>
<summary>소비자 드라이버 <code>acme-user.c</code></summary>

```c title="acme-user.c"
// SPDX-License-Identifier: GPL-2.0
/* acme-user: a device that needs one clock at 1 MHz */
#include <linux/clk.h>
#include <linux/mod_devicetable.h>
#include <linux/module.h>
#include <linux/platform_device.h>

static int user_probe(struct platform_device *pdev)
{
	struct device *dev = &pdev->dev;
	struct clk *clk;
	int ret;

	dev_info(dev, "probe\n");
	clk = devm_clk_get(dev, NULL);
	if (IS_ERR(clk))
		return dev_err_probe(dev, PTR_ERR(clk), "no clock\n");
	ret = clk_set_rate(clk, 1000000);	/* first the rate, then switch it on */
	if (ret)
		return dev_err_probe(dev, ret, "cannot set the rate\n");
	ret = clk_prepare_enable(clk);
	if (ret)
		return dev_err_probe(dev, ret, "cannot enable the clock\n");
	platform_set_drvdata(pdev, clk);
	dev_info(dev, "%pC runs at %lu Hz\n", clk, clk_get_rate(clk));
	return 0;
}

static void user_remove(struct platform_device *pdev)
{
	clk_disable_unprepare(platform_get_drvdata(pdev));
	dev_info(&pdev->dev, "removed\n");
}

static const struct of_device_id user_match[] = {
	{ .compatible = "acme,user" },
	{ }
};
MODULE_DEVICE_TABLE(of, user_match);

static struct platform_driver user_driver = {
	.probe = user_probe,
	.remove = user_remove,
	.driver = { .name = "acme-user", .of_match_table = user_match },
};
module_platform_driver(user_driver);
MODULE_DESCRIPTION("Example clock consumer");
MODULE_LICENSE("GPL");
```

</details>

<details>
<summary>디바이스 트리 조각 <code>acme.dtsi</code> (틀린 노드 포함)</summary>

```dts title="acme.dtsi"
/ {
	reserved-memory {
		#address-cells = <2>;
		#size-cells = <2>;
		ranges;

		/* RAM that the kernel leaves alone: it stands in for the registers */
		regs@7f000000 {
			reg = <0x0 0x7f000000 0x0 0x2000>;
			no-map;
		};
	};

	osc: osc-24m {
		compatible = "fixed-clock";
		#clock-cells = <0>;
		clock-frequency = <24000000>;
	};

	cc: clock-controller@7f000000 {
		compatible = "acme,cc";
		reg = <0x0 0x7f000000 0x0 0x1000>;
		clocks = <&osc>;
		#clock-cells = <1>;		/* which output */
	};

	good {
		compatible = "acme,user";
		clocks = <&cc 1>;
	};

	short {
		compatible = "acme,user";
		clocks = <&cc>;			/* wrong: the output number is missing */
	};

	high {
		compatible = "acme,user";
		clocks = <&cc 2>;		/* wrong: outputs are 0 and 1 */
	};

	cc0: clock-controller@7f001000 {
		compatible = "acme,cc";
		reg = <0x0 0x7f001000 0x0 0x1000>;
		clocks = <&osc>;
		#clock-cells = <0>;		/* wrong: this chip has two outputs */
	};

	quiet {
		compatible = "acme,user";
		clocks = <&cc0 1>;
	};
};
```

</details>

QEMU가 만드는 DTB를 꺼내 조각을 더하고, 그 DTB로 부팅합니다. 메모리 크기를 바꾸면 `7f000000`이 RAM 밖이 될 수 있으니 1 GB로 맞춥니다.

```bash
# on the host
qemu-system-aarch64 -M virt,dumpdtb=virt.dtb -cpu host -accel hvf -smp 2 -m 1G
dtc -I dtb -O dts -o virt.dts virt.dtb
printf '/include/ "virt.dts"\n/include/ "acme.dtsi"\n' > board.dts
dtc -I dts -O dtb -o board.dtb board.dts
# then boot your guest with the same options plus: -kernel ... -initrd ... -append ... -dtb board.dtb
```

`-accel hvf`는 macOS용입니다. 리눅스 arm64 호스트라면 `kvm`을 씁니다. 펌웨어(`-bios`)를 거치면 커널이 DTB가 아니라 펌웨어가 준 표로 장치를 찾을 수 있어, `-kernel`로 바로 부팅했습니다.

```bash
# in the guest, as root, with the headers of the running kernel installed
echo "obj-m := acme-cc.o acme-user.o" > Makefile
make -C /lib/modules/$(uname -r)/build M=$PWD modules
insmod acme-user.ko
cat /sys/kernel/debug/devices_deferred
insmod acme-cc.ko dyndbg=+p
dmesg -t | tail -20
cat /sys/kernel/debug/clk/clk_summary
```

조용한 잘못을 보려면 `cc_get` 자리에 `of_clk_hw_onecell_get`을 넣어 다시 빌드합니다. 실제 칩과 보드, I2C로 연결된 칩, PWM과 핀 컨트롤러 드라이버는 돌려 보지 않았습니다.

## 정리

- provider는 `clk_ops`를 채우고, 출력을 모두 등록한 뒤, 마지막에 번호를 출력으로 바꾸는 함수를 답니다.
- provider가 없으면 소비자는 기다립니다. `devices_deferred`가 누구를 기다리는지 알려 줍니다.
- cell 수가 틀리면 대부분 `-ENOENT`이지만, provider의 `#clock-cells`가 `0`이면 조용히 다른 출력이 켜질 수 있습니다. 개수를 확인하는 코드가 이것을 막습니다.
- `clk_summary`의 rate는 드라이버의 계산값입니다. 실제 주파수는 핀에서 잽니다.

## 근거 자료

- Linux v6.12: [`clk-provider.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/clk-provider.h), [`clk.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/clk/clk.c), [`clkdev.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/clk/clkdev.c), [`drivers/base/dd.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/base/dd.c), [`pwm.yaml`](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/pwm/pwm.yaml), [`pin-control.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/pin-control.rst)

## 관련 항목

- [Ch 3: 디바이스 트리 설계](/blog/embedded/bsp/chapter03-device-tree-design) — `&이름`이 숫자로 바뀌는 방식과 스키마 검사
- [Ch 4: Pin Mux와 Clock Tree 분석](/blog/embedded/bsp/chapter04-pinmux-clock) — 이미 있는 provider의 값이 틀렸을 때
- [Ch 12: 드라이버 추가](/blog/embedded/bsp/chapter12-driver-add) — 소비자 쪽에서 한 단계씩 끊어 보는 순서
