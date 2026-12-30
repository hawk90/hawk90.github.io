---
title: "Zephyr 커널 분석 — k_thread·k_sem·Driver Model"
slug: "embedded/rtos/practical-internals/part5-02-zephyr-source"
date: 2026-05-08T09:47:00
description: "Zephyr에서 센서가 빌드 오류나 not ready로 끝날 때 어디를 읽을지 정리합니다. devicetree 노드가 드라이버 객체가 되는 길을 끊어 보고, I2C 드라이버가 기다리는 k_sem과 k_thread까지 따라갑니다."
series: "Practical RTOS Internals"
seriesOrder: 47
tags: [zephyr, source-analysis, k_thread, device-model, device-tree]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> Zephyr의 드라이버는 보드 설정으로 빌드 때 만들어집니다. 센서가 안 되면 빌드 오류의 번호나 `init_res` 값에서 출발해, 설정·빌드·부팅 가운데 끊긴 곳을 찾습니다.

## 어떤 문제를 푸는가

STM32F407이 든 `stm32f4_disco` 보드에 온습도 센서 BME280을 I2C로 연결했습니다. 앱 코드는 두 줄입니다.

```c
const struct device *dev = DEVICE_DT_GET(DT_NODELABEL(env));
if (!device_is_ready(dev)) { return -ENODEV; }
```

그런데 빌드가 이렇게 끝납니다.

```text
undefined reference to `__device_dts_ord_85'
```

소스 전체를 검색해도 `__device_dts_ord_85`는 나오지 않습니다. 링크 오류를 고치고 나면 이번에는 `device_is_ready()`가 false를 돌려줍니다. 드라이버 파일을 열어도 초기화 함수를 부르는 코드가 없습니다.

[5-01](/blog/embedded/rtos/practical-internals/part5-01-freertos-source)의 FreeRTOS는 함수 호출을 따라가면 길이 이어졌습니다. Zephyr는 길의 일부를 빌드 시스템이 만듭니다. 그래서 소스와 함께 **빌드 폴더에 생긴 파일**을 읽어야 합니다. 이 글은 센서 하나를 설정 파일에서 커널의 semaphore까지 따라가며, 어디가 끊기면 어떤 증상이 나오는지 정리합니다. 기준은 Zephyr v3.7.0입니다.

## 설정이 struct device가 되기까지

![보드 dts와 overlay에서 zephyr.dts와 헤더, .config가 생기고, 드라이버가 노드마다 struct device를 만든 뒤 부팅 때 init을 실행한다. 꺼진 노드는 컴파일 오류, 이름 오타나 꺼진 드라이버는 링크 오류, init 실패는 not ready가 된다](/images/blog/rtos/diagrams/part5-02-node-to-device.svg)

**1. 보드에 무엇이 달렸는지 적습니다.** 하드웨어 구성은 devicetree라는 트리 모양의 설정 파일에 있습니다. 보드 파일을 직접 고치지 않고, 앱 폴더의 `app.overlay`에 덧붙일 내용을 적습니다.

```dts title="app.overlay"
&i2c1 {
	pinctrl-0 = <&i2c1_scl_pb6 &i2c1_sda_pb7>;
	pinctrl-names = "default";
	status = "okay";

	env: bme280@76 {
		compatible = "bosch,bme280";
		reg = <0x76>;
		status = "okay";
	};
};
```

`compatible`은 이 노드를 맡을 드라이버를 고르는 이름입니다. `status`가 `"okay"`여야 쓰는 노드로 칩니다. F407의 `i2c1`은 칩 파일에서 `"disabled"`이므로(`dts/arm/st/f4/stm32f4.dtsi:261`) 버스도 함께 켰습니다. 핀은 보드 회로도에서 다른 부품과 겹치지 않는지 확인하고 고릅니다.

**2. 빌드가 두 파일을 만듭니다.** `scripts/dts/gen_defines.py`가 보드 파일과 overlay를 합쳐 최종 결과인 `zephyr.dts`를 쓰고, C에서 읽을 매크로를 `devicetree_generated.h`에 씁니다. 이때 노드마다 번호를 매깁니다. 링크 오류의 85가 이 번호입니다.

**3. 드라이버를 컴파일할지 정합니다.** 기능을 켜고 끄는 설정은 Kconfig가 맡습니다. BME280 드라이버의 조건은 이렇습니다.

```text
menuconfig BME280
	bool "BME280/BMP280 sensor"
	default y
	depends on DT_HAS_BOSCH_BME280_ENABLED
```

`DT_HAS_BOSCH_BME280_ENABLED`는 okay인 BME280 노드가 있으면 켜집니다. 노드만 제대로 적으면 드라이버도 따라 켜지는 구조입니다. 다만 센서 폴더 전체는 `CONFIG_SENSOR`가 켜져야 빌드되고, 이 값은 기본이 꺼짐이라 `prj.conf`에 `CONFIG_SENSOR=y`를 적어야 합니다. 최종 값은 `.config`에 남습니다.

**4. 드라이버가 노드마다 객체를 만듭니다.** `drivers/sensor/bosch/bme280/bme280.c`의 마지막 줄입니다.

```c
DT_INST_FOREACH_STATUS_OKAY(BME280_DEFINE)
```

okay인 노드 수만큼 `BME280_DEFINE`을 펼칩니다. 센서가 둘이면 `struct device`도 둘이 생깁니다. 객체 하나에는 노드에서 읽은 값(`config`), 실행 중에 바뀌는 값(`data`), 함수 표(`api`)가 연결됩니다. 이름은 `__device_dts_ord_`에 노드 번호를 붙여 만듭니다. 매크로가 조립한 이름이라 소스 검색에 나오지 않습니다.

**5. 부팅 때 커널이 초기화 함수를 부릅니다.** 매크로는 초기화 함수의 주소도 표에 넣어 둡니다. `kernel/init.c`의 `z_sys_init_run_level()`이 `main()` 전에 이 표를 단계와 우선순위 순서로 돕니다. 같은 `POST_KERNEL` 단계에서 I2C는 기본 50, 센서는 90이라 버스가 먼저 준비됩니다. 함수가 실패해도 부팅은 계속되고, 오류 번호만 `dev->state->init_res`에 남습니다. `device_is_ready()`는 초기화가 끝났고 이 값이 0인지 봅니다(`kernel/device.c:152`).

## 하나씩 끊어 봅니다

실제 `stm32f4_disco.dts`와 위 overlay를 Zephyr의 `gen_defines.py`에 넣고, 한 번에 한 곳씩 잘못 고쳐 봤습니다. 번호와 devicetree 매크로는 Zephyr 것이고, 드라이버와 부팅 코드는 PC에서 돌도록 짧게 새로 쓴 코드입니다. 마지막 줄의 5도 이 코드가 "센서가 답하지 않음"을 흉내 내 돌려준 값입니다.

```text
correct           /soc/i2c@40005400/bme280@76 init_res=0
node disabled     undeclared: ord 85 -> /soc/i2c@40005400/bme280@76
compatible typo   undefined reference: ord 85 -> /soc/i2c@40005400/bme280@76
driver not built  undefined reference: ord 85 -> /soc/i2c@40005400/bme280@76
bus disabled      undeclared: ord 16 -> /soc/i2c@40005400
sensor silent     /soc/i2c@40005400/bme280@76 init_res=5
```

먼저 **메시지의 종류**를 봅니다. `device.h`는 okay인 노드의 `struct device`만 선언합니다(1192행). 그래서 꺼진 노드를 쓰면 컴파일 단계에서 `undeclared`가 나옵니다. 선언은 있는데 만든 드라이버가 없으면 링크 단계에서 `undefined reference`가 나옵니다. Zephyr 문서는 `undefined reference`에서도 노드가 켜졌는지부터 보라고 하지만, v3.7.0의 `device.h`에서 꺼진 노드는 링크까지 가지 못합니다.

그다음 **번호가 가리키는 노드**를 봅니다. `bus disabled`에서 문제가 된 것은 센서가 아니라 `i2c@40005400`입니다. BME280 드라이버가 자기 버스의 `struct device`를 참조하는데 버스가 꺼져 있었습니다. 번호를 확인하지 않으면 멀쩡한 센서 노드만 계속 들여다보게 됩니다.

| 메시지 | 확인할 곳 | 원인 |
|---|---|---|
| `__device_dts_ord_85` undeclared | `zephyr.dts`에서 그 노드의 `status` | 노드나 버스를 켜지 않음 |
| `__device_dts_ord_DT_N_NODELABEL_env_ORD` undeclared | `zephyr.dts`에 `env`가 있는지 | overlay가 빌드에 들어가지 않았거나 라벨이 다름 |
| undefined reference | `zephyr.dts`의 `compatible`이 드라이버의 이름과 같은지 | 오타이거나 지원하는 드라이버가 없음 |
| undefined reference, `compatible`은 맞음 | `.config`에 `CONFIG_BME280=y`가 있는지 | `CONFIG_SENSOR`처럼 상위 설정이 꺼짐 |

이 글 처음의 오류는 아래 두 줄에 해당합니다. `compatible`의 오타는 빌드가 따로 알려 주지 않았습니다. 드라이버의 이름은 `DT_DRV_COMPAT`으로 찾습니다. 쉼표와 `-`를 `_`로 바꾼 `bosch_bme280`을 검색하면 됩니다.

번호는 빌드마다 다시 매겨집니다. 노드를 더하면 85가 다른 노드를 가리킬 수 있으므로, 오류가 난 그 빌드의 헤더에서 찾습니다.

```bash
grep -E '^ \*   85 ' build/zephyr/include/generated/zephyr/devicetree_generated.h
grep -n -A6 'bme280@76' build/zephyr/zephyr.dts
grep -E 'CONFIG_(SENSOR|BME280|I2C)=' build/zephyr/.config
```

예제에 자주 나오는 `DEVICE_DT_GET_ANY(bosch_bme280)`은 증상이 다릅니다. okay인 노드가 없으면 빌드 오류 대신 `NULL`이 됩니다. 노드를 껐거나 이름을 틀린 경우가 실행할 때에야 드러나므로, `NULL`이면 위 표의 `zephyr.dts`부터 봅니다. 드라이버만 꺼진 경우는 여기서도 링크 오류입니다.

## not ready는 커널까지 따라갑니다

링크가 되었다면 객체는 있습니다. `device_is_ready()`가 false일 때는 디버거에서 `p *dev->state`로 두 값을 봅니다. BME280에서 나올 수 있는 값은 이렇습니다.

| `initialized` | `init_res` | 뜻 | 볼 곳 |
|---|---|---|---|
| false | 0 | 아직 초기화 전 | `main()` 전에 쓴 코드, `zephyr,deferred-init` 속성 |
| true | 19 (`ENODEV`) | I2C 버스가 준비되지 않음 | 버스의 `init_res` |
| true | 5 (`EIO`) | 센서와 통신 실패 | 주소, 배선, 전원 |
| true | 134 (`ENOTSUP`) | 읽은 칩 ID가 다름 | 다른 센서가 달렸는지 |

5는 원인이 둘로 더 갈립니다. 센서 드라이버가 부른 I2C 드라이버 `i2c_ll_stm32_v1.c`를 보면 전송을 시작한 뒤 이렇게 기다립니다.

```c
/* drivers/i2c/i2c_ll_stm32_v1.c:651-656 */
if (k_sem_take(&data->device_sync_sem,
		K_MSEC(STM32_I2C_TRANSFER_TIMEOUT_MSEC)) != 0) {
	LOG_DBG("%s: WRITE timeout", __func__);
	stm32_i2c_reset(dev);
	return -EIO;
}
```

전송이 끝나거나 오류가 나면 인터럽트가 `k_sem_give()`로 깨웁니다. 그 주소에 답하는 장치가 없으면 NACK 오류 인터럽트가 바로 오고, 드라이버는 `NACK`을 기록하고 `-EIO`를 돌려줍니다. 인터럽트가 아예 오지 않으면 500 ms를 다 기다린 뒤 `-EIO`입니다. `prj.conf`에 `CONFIG_LOG=y`와 `CONFIG_I2C_LOG_LEVEL_DBG=y`를 넣으면 둘이 로그로 구분됩니다.

- `NACK`이면 신호는 나갔습니다. 주소(0x76인지 0x77인지)와 센서의 전원을 봅니다.
- `timeout`이면 버스가 움직이지 않았습니다. 핀 설정, 풀업 저항, 한 선이 계속 0에 묶여 있는지를 봅니다.

### k_sem_take 안에서 일어나는 일

[서문](/blog/embedded/rtos/practical-internals/00-preface)에서 FreeRTOS의 `xSemaphoreTake()`를 다섯 단계로 읽었습니다. `k_sem_take()`도 같은 순서로 읽힙니다.

| 단계 | Zephyr v3.7.0 | FreeRTOS와 다른 점 |
|---|---|---|
| 1. 입구 | `z_impl_k_sem_take()` (`kernel/sem.c:132`) | 앞에 `z_impl_`이 붙은 함수가 본체입니다 |
| 2. 자료구조 | `struct k_sem`의 `wait_q`, `count`, `limit` (`kernel.h:3114`) | 큐를 빌리지 않는 전용 구조체입니다 |
| 3. 임계 구역 | `k_spin_lock(&lock)`, 0보다 크면 `count--` (`sem.c:144`) | `lock`은 파일에 하나뿐이라 모든 semaphore가 함께 씁니다(`sem.c:39`) |
| 4. 잠들기 | `z_pend_curr()` (`sched.c:677`) | 스케줄러 lock을 잡고 대기 목록에 넣은 뒤 앞의 lock을 놓습니다 |
| 5. 전환 | 같은 함수 끝의 `z_swap()` | 아키텍처 코드로 넘어갑니다 |

4단계의 순서 덕분에 검사와 잠들기 사이에 온 신호를 잃지 않습니다. FreeRTOS는 잠근 뒤 개수를 다시 확인했고, Zephyr는 lock을 겹쳐 잡아 틈을 없앴습니다.

깨어나는 길은 둘입니다. `k_sem_give()`는 기다리는 thread가 있으면 `count`를 늘리지 않고 그 thread에 직접 0을 돌려줍니다. v3.7.0을 PC용 보드 `native_sim`에서 돌려 봤을 때도, 기다리던 thread가 give를 받은 뒤 `count`는 0이었습니다(시험 코드는 싣지 않았습니다). 그러니 디버거에서 `count`가 0이라고 해서 give가 없었다는 뜻은 아닙니다. 제한 시간이 지나면 `z_thread_timeout()`이 깨우고 반환값은 `-EAGAIN`입니다. 기다리지 않는 `K_NO_WAIT`로 실패하면 `-EBUSY`이므로, 두 실패는 반환값으로 구분됩니다.

누가 기다리는지는 `struct k_thread`에 있습니다. FreeRTOS의 TCB에 해당하고, 맨 앞의 `base`에 상태와 우선순위, 대기 목록 연결이 있습니다. 멈춘 thread의 `base.pended_on`이 `device_sync_sem`의 `wait_q` 주소와 같다면 그 thread는 I2C 전송이 끝나기를 기다리는 중입니다.

## 다른 드라이버도 같은 순서로 읽습니다

파일이 많아도 볼 폴더는 정해져 있습니다.

| 알고 싶은 것 | 볼 곳 |
|---|---|
| 보드에 무엇이 켜져 있나 | `boards/`의 `.dts`, 결과는 `build/zephyr/zephyr.dts` |
| 칩에 무엇이 들어 있나 | `dts/`의 `.dtsi`, `soc/` |
| 노드에 어떤 속성을 쓸 수 있나 | `dts/bindings/`에서 `compatible` 이름의 `.yaml` |
| 드라이버가 무엇을 하나 | `drivers/`에서 `DT_DRV_COMPAT` 검색 |
| 기다리고 깨우는 규칙 | `kernel/`의 `sem.c`, `sched.c` |
| CPU마다 다른 전환 코드 | `arch/` |

`drivers/serial/uart_stm32.c`의 UART도 맨 끝에 `DT_INST_FOREACH_STATUS_OKAY(STM32_UART_INIT)`가 있습니다. 파일을 열면 끝줄의 매크로에서 초기화 함수와 함수 표의 이름을 먼저 찾고, 그 함수부터 읽으면 됩니다.

보드 이름도 설정의 일부입니다. `nucleo_f407g`는 있을 법한 이름이지만 v3.7.0의 `boards/`에 없고, F407 보드로는 `stm32f4_disco`가 있습니다. 이름을 짐작하지 말고 쓰려는 버전의 `boards/`에서 찾습니다.

하드웨어 없이 커널 동작만 보려면 `native_sim` 보드를 씁니다. 커널을 Linux 프로세스로 돌리므로 semaphore와 스케줄러를 PC 디버거로 따라갈 수 있습니다. 실제 I2C 배선이나 인터럽트 시간은 확인할 수 없습니다.

## 자주 보는 함정

- **`prj.conf`만 보고 켜졌다고 생각합니다.** 의존하는 설정이 꺼져 있으면 적은 값이 들어가지 않습니다. `.config`를 확인합니다.
- **`device_is_ready()`를 빼고 씁니다.** 초기화가 실패해도 부팅은 계속되므로, 첫 읽기에서야 엉뚱한 오류로 나타납니다.
- **`K_MSEC(50)`이 정확히 50 ms라고 봅니다.** tick 단위로 올리고 한 tick을 더합니다(`kernel/timeout.c:122`). tick이 10 ms인 빌드라면 최대 60 ms까지 기다립니다.
- **stack 크기를 FreeRTOS 숫자 그대로 옮깁니다.** Zephyr는 byte 단위이고 FreeRTOS는 `StackType_t` 개수입니다([4-04](/blog/embedded/rtos/practical-internals/part4-04-static-allocation)).

user mode에서 같은 함수를 부를 때 더해지는 검사는 [4-10](/blog/embedded/rtos/practical-internals/part4-10-syscall)에, 여러 코어의 실행 대기열은 [4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)에 있습니다.

## 정리

- `struct device`는 okay인 노드를 보고 드라이버의 매크로가 빌드 때 만듭니다. 실행 중에 등록하는 코드는 없습니다.
- `__device_dts_ord_N` 오류는 N이 어느 노드인지부터 확인합니다. 센서가 아니라 버스일 수 있습니다.
- `undeclared`면 노드가 꺼졌는지 보고, `undefined reference`면 `compatible`을 본 다음 `.config`를 봅니다.
- 링크는 되는데 not ready라면 `init_res`를 읽고, 5라면 로그로 NACK과 timeout을 가릅니다.

다음 편은 [5-03 RT-Thread](/blog/embedded/rtos/practical-internals/part5-03-rt-thread)입니다. `main()`이 부르지 않는 모듈을 RT-Thread가 부팅 때 어떻게 찾아 실행하는지 봅니다.

## 직접 돌려 보기

Python 3와 PyYAML, C 컴파일러가 필요합니다. Zephyr 전체를 빌드하지 않으므로 SDK는 없어도 됩니다. 빈 폴더에서 필요한 부분만 받습니다. 핀 이름이 든 파일은 STM32용 저장소에 따로 있습니다.

```bash
git clone --depth 1 --filter=blob:none --sparse -b v3.7.0 \
    https://github.com/zephyrproject-rtos/zephyr.git
git -C zephyr sparse-checkout set include dts scripts/dts boards/st/stm32f4_disco
mkdir -p hal/st/f4
curl -fgL -o 'hal/st/f4/stm32f407v(e-g)tx-pinctrl.dtsi' \
    'https://raw.githubusercontent.com/zephyrproject-rtos/hal_stm32/f1317150eac951fdd8259337a47cbbc4c2e6d335/dts/st/f4/stm32f407v(e-g)tx-pinctrl.dtsi'
```

앞의 `app.overlay`와 아래 다섯 파일을 같은 폴더에 저장하고 `sh try.sh`를 실행합니다. `mini.h`는 `device.h`에서 이름과 선언 규칙만 흉내 냅니다.

```c title="mini.h"
/* Stand-in for device.h. The devicetree macros below are Zephyr's own. */
#include <stdio.h>
#include <zephyr/devicetree.h>

struct device { const char *path; int (*init)(void); int init_res; };

#define PASTE_(a, b)  a##b
#define PASTE(a, b)   PASTE_(a, b)
#define DEV(node)     PASTE(__device_dts_ord_, DT_DEP_ORD(node))
/* Like device.h, declare a device only for nodes whose status is okay. */
#define DECLARE_DEV(node) extern struct device DEV(node);
DT_FOREACH_STATUS_OKAY_NODE(DECLARE_DEV)

#define DEFINE_DEV(i) struct device DEV(DT_DRV_INST(i)) = { DT_NODE_PATH(DT_DRV_INST(i)), init, 0 };
```

```c title="drv_i2c.c"
#define DT_DRV_COMPAT st_stm32_i2c_v1
#include "mini.h"

static int init(void) { return 0; }

DT_INST_FOREACH_STATUS_OKAY(DEFINE_DEV)
```

`drv_bme280.c`는 실제 드라이버처럼 자기 버스의 객체를 참조합니다.

```c title="drv_bme280.c"
#define DT_DRV_COMPAT bosch_bme280
#include "mini.h"

#define BUS(i) &DEV(DT_INST_BUS(i)),
struct device *used_bus[] = { DT_INST_FOREACH_STATUS_OKAY(BUS) NULL };

static int init(void) { return SENSOR_ANSWERS ? 0 : -5; }     /* -EIO */

DT_INST_FOREACH_STATUS_OKAY(DEFINE_DEV)
```

앱은 부팅 때 커널이 할 일을 대신 하고 결과를 찍습니다.

```c title="app.c"
#include "mini.h"

int main(void)
{
    struct device *dev = &DEV(DT_NODELABEL(env));

    dev->init_res = -dev->init();             /* Zephyr does this before main() */
    printf("%s init_res=%d\n", dev->path, dev->init_res);
    return 0;
}
```

스크립트는 overlay를 한 곳씩 바꿔 가며 빌드하고, 오류에 나온 번호를 헤더에서 찾아 줍니다.

```bash title="try.sh"
set -eu
PY=${PY:-python3}                             # needs PyYAML
Z=zephyr
mkdir -p gen/zephyr
one() {                                       # name, edit of app.overlay, sensor answers, drivers
    name=$1 edit=$2 answers=$3; shift 3
    sed "$edit" app.overlay > gen/app.overlay
    cat "$Z/boards/st/stm32f4_disco/stm32f4_disco.dts" gen/app.overlay > gen/all.dts
    cc -E -x assembler-with-cpp -nostdinc -undef -D__DTS__ -I"$Z/include" -I"$Z/dts" \
        -I"$Z/dts/common" -I"$Z/dts/arm" -Ihal gen/all.dts -o gen/zephyr.dts.pre
    $PY "$Z/scripts/dts/gen_defines.py" --dtc-flags= --dts gen/zephyr.dts.pre \
        --bindings-dirs "$Z/dts/bindings" --dts-out gen/zephyr.dts \
        --header-out gen/zephyr/devicetree_generated.h
    printf '%-17s ' "$name"
    if cc -DCONFIG_ARCH_POSIX -DSENSOR_ANSWERS="$answers" -Igen -I"$Z/include" \
        app.c "$@" -o gen/app 2> gen/log; then
        gen/app
    else
        kind="undefined reference"
        if grep -q undeclared gen/log; then kind="undeclared"; fi
        n=$(sed -n 's/.*__device_dts_ord_\([0-9][0-9]*\).*/\1/p' gen/log | sort -u)
        [ -n "$n" ] || { cat gen/log; exit 1; }           # some other error
        echo "$kind: ord $n ->$(sed -n "s/^ \*   $n  *\(\/.*\)/ \1/p" \
            gen/zephyr/devicetree_generated.h)"
    fi
}
one "correct"          ''                               1 drv_i2c.c drv_bme280.c
one "node disabled"    '9s/okay/disabled/'              1 drv_i2c.c drv_bme280.c
one "compatible typo"  's/bosch,bme280/bosch,bme-280/'  1 drv_i2c.c drv_bme280.c
one "driver not built" ''                               1 drv_i2c.c
one "bus disabled"     '4s/okay/disabled/'              1 drv_i2c.c drv_bme280.c
one "sensor silent"    ''                               0 drv_i2c.c drv_bme280.c
```

`CONFIG_ARCH_POSIX`는 Zephyr 헤더를 PC에서 컴파일하려고 넣은 값입니다. macOS의 Clang과 Python 3.14에서 실행했습니다. 실제 보드의 펌웨어 빌드와 실행은 하지 않았습니다.

실제 프로젝트에서는 west가 소스와 HAL을 정해진 버전으로 받아 빌드합니다. 앱 폴더에 `app.overlay`와 `prj.conf`를 두면 됩니다.

```bash
west init -m https://github.com/zephyrproject-rtos/zephyr --mr v3.7.0 zephyr-workspace
cd zephyr-workspace
west update
west build -b stm32f4_disco path/to/app
west build -t menuconfig      # browse the options and their dependencies
```

## 근거 자료

- 장치 생성과 부팅: v3.7.0 [bme280.c](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/drivers/sensor/bosch/bme280/bme280.c#L422-L441), [device.h](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/include/zephyr/device.h#L92-L102), [init.c](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/init.c#L306-L376), [device.c](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/device.c#L142-L153)
- 꺼진 노드를 선언하지 않는 규칙: [device.h L1178-1192](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/include/zephyr/device.h#L1178-L1192). 번호로 노드를 찾는 순서: [Troubleshooting devicetree](https://docs.zephyrproject.org/3.7.0/build/dts/troubleshooting.html)
- I2C 대기와 semaphore: [i2c_ll_stm32_v1.c](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/drivers/i2c/i2c_ll_stm32_v1.c#L640-L681), [sem.c](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/sem.c#L96-L164), [sched.c](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/sched.c#L677-L697), [thread.h](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/include/zephyr/kernel/thread.h#L58-L275)

## 관련 항목

- [5-01: FreeRTOS 소스 분석](/blog/embedded/rtos/practical-internals/part5-01-freertos-source) — 함수 호출만 따라가면 되는 커널을 읽는 방법
- [3-02: Semaphore 내부 구현](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl) — 검사와 잠들기 사이의 신호를 FreeRTOS가 지키는 방법
- [5-04: RTOS 포팅 가이드](/blog/embedded/rtos/practical-internals/part5-04-porting) — 쓰려는 보드가 `boards/`에 없을 때 할 일
- [5-05: RTOS 선택 가이드](/blog/embedded/rtos/practical-internals/part5-05-selection-guide) — Zephyr를 고를지 정하는 기준
