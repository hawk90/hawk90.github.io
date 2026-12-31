---
title: "Zephyr에 내 센서 드라이버 넣기 — 바인딩부터 undefined __device_dts_ord까지"
slug: "embedded/rtos/practical-internals/part5-08-zephyr-sensor-driver"
date: 2026-12-31T15:10:00
description: "Zephyr가 모르는 I2C 온도 센서의 드라이버를 앱 폴더 안에서 만듭니다. 바인딩, overlay, Kconfig, 초기화 매크로를 하나씩 잇고, 빠뜨리면 나오는 __device_dts_ord 링크 오류와 초기화 순서 오류를 QEMU 보드로 재현합니다."
series: "Practical RTOS Internals"
seriesOrder: 54
tags: [zephyr, device-tree, driver, i2c, sensor]
topics: ["embedded", "embedded/rtos"]
draft: true
---

## 한 줄 요약

> Zephyr 드라이버는 파일 네 개가 **같은 이름으로 이어져야** 만들어집니다. 바인딩의 `compatible`, overlay의 노드, Kconfig의 `DT_HAS_...`, C의 `DT_DRV_COMPAT`입니다. 하나가 끊기면 대개 `__device_dts_ord_7` 같은 링크 오류로 나타납니다.

## 어떤 문제를 푸는가

I2C 온도 센서를 하나 골랐는데 Zephyr에 드라이버가 없습니다. 비슷한 드라이버를 복사해 이름을 바꾸고 빌드하니 이렇게 끝납니다.

```text
app/src/main.c:23:(.text.main+0x54): undefined reference to `__device_dts_ord_7'
```

내 코드에는 `__device_dts_ord_7`이라는 말이 없습니다. 어디를 고쳐야 할지 알 수 없습니다.

[5-02](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source)에서는 이미 있는 드라이버를 읽으며 이 번호가 나오는 길을 따라갔습니다. 이 글에서는 반대로 처음부터 만듭니다. Zephyr 소스는 고치지 않고 앱 폴더 안에서만 작업합니다.

Zephyr v4.5.1을 Arm GNU Toolchain 14.2로 빌드해 QEMU 11.2.0의 `qemu_cortex_m3` 보드에서 돌렸습니다. 센서 `acme,tp1`은 **지어낸 부품**이고, QEMU에는 이 센서가 없으므로 Zephyr의 I2C 에뮬레이터로 흉내 냈습니다. 실제 센서와 I2C 배선에서는 돌리지 않았습니다. [5-02](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source)는 v3.7.0의 소스를 읽은 글이라, 파일 위치와 매크로가 이 글과 다를 수 있습니다.

## 센서가 하는 말

이 센서의 데이터시트에는 두 줄만 있다고 합시다. 드라이버가 할 일도 두 가지입니다. 부팅할 때 ID를 확인하고, 부르면 온도를 읽습니다.

| 레지스터 | 내용 |
|---|---|
| `0x00`~`0x01` | 온도. 부호 있는 16비트, 앞 바이트가 상위, 1/128 °C 단위 |
| `0x0F` | 칩 ID. 항상 `0x7A` |

폴더는 이렇게 됩니다.

```text
app/
├── CMakeLists.txt
├── Kconfig
├── prj.conf
├── app.overlay
├── dts/bindings/sensor/acme,tp1.yaml
└── src/
    ├── main.c
    ├── tp1.c
    └── tp1_emul.c
```

## 1. 바인딩: 이 부품에는 무엇을 적을 수 있나

바인딩은 디바이스 트리 노드의 양식입니다. 어떤 이름의 부품이고 어떤 속성을 적을 수 있는지 정합니다.

```yaml title="dts/bindings/sensor/acme,tp1.yaml"
description: ACME TP1 temperature sensor
compatible: "acme,tp1"
include: [sensor-device.yaml, i2c-device.yaml]
properties:
  offset-mdegc:
    type: int
    default: 0
    description: Added to every reading, in 1/1000 degree Celsius
```

`include`의 `i2c-device.yaml`이 I2C 주소를 적는 `reg`를 가져옵니다. 이 부품에만 있는 값은 `offset-mdegc` 하나입니다. 앱의 `dts/bindings` 폴더는 Zephyr가 알아서 찾습니다.

## 2. overlay: 이 보드에 달려 있다

보드의 디바이스 트리에 덧붙일 노드를 적습니다. 실제 보드라면 `&i2c1 { ... };`처럼 있는 버스 안에 센서 노드만 넣습니다. 여기서는 버스도 에뮬레이터라서 함께 만들었습니다.

```dts title="app.overlay"
/ {
    fake_i2c: i2c@50000000 {
        compatible = "zephyr,i2c-emul-controller";
        reg = <0x50000000 0x1000>;
        clock-frequency = <100000>;
        #address-cells = <1>;
        #size-cells = <0>;
        status = "okay";

        tp1: tp1@48 {
            compatible = "acme,tp1";
            reg = <0x48>;
            offset-mdegc = <(-500)>;
        };
    };
};
```

`tp1:`은 C에서 노드를 찾을 때 쓰는 라벨이고, `@48`과 `reg`는 I2C 주소입니다.

## 3. Kconfig와 CMake: 드라이버를 빌드에 넣는다

바인딩과 `okay`인 노드가 있으면 Zephyr가 `DT_HAS_ACME_TP1_ENABLED`를 자동으로 켭니다. `compatible`의 쉼표와 `-`를 `_`로 바꾸고 대문자로 쓴 이름입니다. 드라이버는 이것을 조건으로 켭니다.

```text title="Kconfig"
config ACME_TP1
    bool "ACME TP1 temperature sensor"
    default y
    depends on DT_HAS_ACME_TP1_ENABLED && SENSOR
    select I2C

config ACME_TP1_INIT_PRIORITY
    int "TP1 init priority"
    depends on ACME_TP1
    default SENSOR_INIT_PRIORITY

source "Kconfig.zephyr"
```

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.20)
find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})
project(tp1_app)
target_sources(app PRIVATE src/main.c)
target_sources_ifdef(CONFIG_ACME_TP1 app PRIVATE src/tp1.c)
target_sources_ifdef(CONFIG_EMUL app PRIVATE src/tp1_emul.c)
```

```ini title="prj.conf"
CONFIG_SENSOR=y
CONFIG_LOG=y
CONFIG_EMUL=y
```

`CONFIG_EMUL`은 흉내 낸 센서 때문에 필요합니다. 실제 센서라면 이 줄과 `tp1_emul.c`를 뺍니다.

## 4. 드라이버

아래에서 위로 읽으면 쉽습니다. 맨 끝줄이 `okay`인 `acme,tp1` 노드마다 `TP1_DEFINE`을 한 번씩 펼치고, 그 매크로가 설정, 데이터, 초기화 함수, 센서 함수 표를 묶어 `struct device` 하나를 만듭니다.

```c title="src/tp1.c"
#define DT_DRV_COMPAT acme_tp1                  /* "acme,tp1" with the comma as _ */

#include <zephyr/device.h>
#include <zephyr/drivers/i2c.h>
#include <zephyr/drivers/sensor.h>
#include <zephyr/logging/log.h>
#include <zephyr/sys/byteorder.h>

LOG_MODULE_REGISTER(tp1, CONFIG_SENSOR_LOG_LEVEL);

#define TP1_REG_TEMP 0x00                       /* 16 bit, big endian, 1/128 degree */
#define TP1_REG_ID   0x0f
#define TP1_ID       0x7a

struct tp1_config {                             /* from devicetree, stays in flash */
    struct i2c_dt_spec i2c;
    int32_t offset_mdegc;
};

struct tp1_data {                               /* changes while running, in RAM */
    int16_t raw;
};

static int tp1_sample_fetch(const struct device *dev, enum sensor_channel chan)
{
    const struct tp1_config *cfg = dev->config;
    struct tp1_data *data = dev->data;
    uint8_t buf[2];

    if (chan != SENSOR_CHAN_ALL && chan != SENSOR_CHAN_AMBIENT_TEMP) {
        return -ENOTSUP;
    }
    int ret = i2c_burst_read_dt(&cfg->i2c, TP1_REG_TEMP, buf, sizeof(buf));
    if (ret < 0) {
        return ret;
    }
    data->raw = (int16_t)sys_get_be16(buf);
    return 0;
}

static int tp1_channel_get(const struct device *dev, enum sensor_channel chan,
               struct sensor_value *val)
{
    const struct tp1_config *cfg = dev->config;
    const struct tp1_data *data = dev->data;

    if (chan != SENSOR_CHAN_AMBIENT_TEMP) {
        return -ENOTSUP;
    }
    int64_t micro = (int64_t)data->raw * 1000000 / 128 + (int64_t)cfg->offset_mdegc * 1000;
    return sensor_value_from_micro(val, micro);
}

static DEVICE_API(sensor, tp1_api) = {
    .sample_fetch = tp1_sample_fetch,
    .channel_get = tp1_channel_get,
};

static int tp1_init(const struct device *dev)
{
    const struct tp1_config *cfg = dev->config;
    uint8_t id;

    if (!i2c_is_ready_dt(&cfg->i2c)) {
        LOG_ERR("I2C bus is not ready");
        return -ENODEV;
    }
    int ret = i2c_reg_read_byte_dt(&cfg->i2c, TP1_REG_ID, &id);
    if (ret < 0) {
        LOG_ERR("no answer at 0x%02x: %d", cfg->i2c.addr, ret);
        return ret;
    }
    if (id != TP1_ID) {
        LOG_ERR("wrong id 0x%02x", id);
        return -ENODEV;
    }
    return 0;
}

#define TP1_DEFINE(inst)                                                      \
    static struct tp1_data tp1_data_##inst;                               \
    static const struct tp1_config tp1_config_##inst = {                  \
        .i2c = I2C_DT_SPEC_INST_GET(inst),                            \
        .offset_mdegc = DT_INST_PROP(inst, offset_mdegc),             \
    };                                                                    \
    SENSOR_DEVICE_DT_INST_DEFINE(inst, tp1_init, NULL, &tp1_data_##inst,  \
                     &tp1_config_##inst, POST_KERNEL,         \
                     CONFIG_ACME_TP1_INIT_PRIORITY, &tp1_api);

DT_INST_FOREACH_STATUS_OKAY(TP1_DEFINE)
```

`SENSOR_DEVICE_DT_INST_DEFINE`은 일반 드라이버가 쓰는 `DEVICE_DT_INST_DEFINE`에 센서 정보 등록을 더한 매크로입니다. 온도 계산에서는 먼저 `int64_t`로 바꿉니다. `raw * 1000000`은 32비트를 쉽게 넘기기 때문입니다.

센서 API는 읽기를 둘로 나눕니다. `sample_fetch`가 버스에서 값을 가져와 두고, `channel_get`은 가져온 값을 단위에 맞춰 돌려줍니다. 온도와 습도를 함께 재는 센서에서 버스를 한 번만 쓰고, 같은 순간의 값을 꺼내기 위해서입니다.

```c title="src/main.c"
#include <zephyr/device.h>
#include <zephyr/drivers/sensor.h>
#include <zephyr/kernel.h>

int main(void)
{
    const struct device *dev = DEVICE_DT_GET(DT_NODELABEL(tp1));
    struct sensor_value t;

    if (!device_is_ready(dev)) {
        printk("%s is not ready, init result %u\n", dev->name, dev->state->init_res);
        return 0;
    }
    int ret = sensor_sample_fetch(dev);
    if (ret == 0) {
        ret = sensor_channel_get(dev, SENSOR_CHAN_AMBIENT_TEMP, &t);
    }
    if (ret < 0) {
        printk("read failed: %d\n", ret);
        return 0;
    }
    printk("%s: %d.%06d C\n", dev->name, t.val1, t.val2);
    return 0;
}
```

## 5. 빌드하고 돌립니다

보통은 `west`로 Zephyr와 모듈을 모두 받습니다. 여기서는 필요한 두 저장소만 받았습니다. `cmsis_6`의 커밋은 Zephyr v4.5.1의 `west.yml`에 적힌 것입니다. 아래는 `app`의 바로 위 폴더에서 실행합니다.

```bash
git clone --depth 1 -b v4.5.1 https://github.com/zephyrproject-rtos/zephyr
git init cmsis_6
git -C cmsis_6 fetch --depth 1 https://github.com/zephyrproject-rtos/CMSIS_6 \
    1c1840af7a7e757d6e2fec3ddb0e5ce0dfcc93c8
git -C cmsis_6 checkout FETCH_HEAD
python3 -m venv venv && . venv/bin/activate
pip install pyelftools pyyaml pykwalify jsonschema packaging semver tabulate intelhex anytree tqdm psutil

export ZEPHYR_BASE=$PWD/zephyr
export ZEPHYR_TOOLCHAIN_VARIANT=gnuarmemb
export GNUARMEMB_TOOLCHAIN_PATH=/path/to/arm-gnu-toolchain    # the folder that holds bin/
cmake -GNinja -S app -B build -DBOARD=qemu_cortex_m3 -DZEPHYR_MODULES=$PWD/cmsis_6
ninja -C build
qemu-system-arm -M lm3s6965evb -cpu cortex-m3 -nographic -kernel build/zephyr/zephyr.elf
```

끝낼 때는 `Ctrl-A`를 누르고 `x`를 누릅니다.

```text
<inf> emul: Registering 1 emulator(s) for i2c@50000000
<inf> i2c_emul_ctlr: Register emulator 'tp1@48' at I2C addr 48
*** Booting Zephyr OS build v4.5.1 ***
tp1@48: 24.000000 C
```

앞의 시각과 색 코드는 지웠습니다. 에뮬레이터가 주는 값은 `0x0C40`, 십진수로 3136이고 128로 나누면 24.5입니다. overlay에 적은 보정값 -0.5를 더해 24.0이 맞습니다.

## 6. 하나씩 끊어 봅니다

### undefined reference to __device_dts_ord_7

7은 디바이스 트리 노드에 매긴 번호입니다. 생성된 헤더의 앞부분에서 찾습니다. 번호는 노드를 더하거나 빼면 바뀝니다.

```bash
grep -E '^ \* +7 ' build/zephyr/include/generated/zephyr/devicetree_generated.h
```

```text
 *   7   /i2c@50000000/tp1@48
```

뜻은 이렇습니다. **노드는 있는데 그 노드의 `struct device`를 만든 드라이버가 없습니다.** `main.c`가 `DEVICE_DT_GET`으로 이름을 불렀지만, `tp1.c`가 빌드되지 않았거나 매크로가 펼쳐지지 않았습니다.

두 가지로 만들어 봤는데 **오류 글자가 똑같았습니다.** 다른 것은 `build/zephyr/.config`입니다.

| 망가뜨린 것 | `grep -E 'ACME\|CONFIG_SENSOR\b' build/zephyr/.config` |
|---|---|
| `prj.conf`에서 `CONFIG_SENSOR=y`를 지움 | `CONFIG_DT_HAS_ACME_TP1_ENABLED=y`는 있고 `CONFIG_ACME_TP1`은 없음. `# CONFIG_SENSOR is not set` |
| 바인딩의 `compatible`을 `acme,tp-1`로 잘못 씀 | `ACME`가 들어간 줄이 하나도 없음 |

`DT_HAS_...`가 없으면 바인딩과 overlay의 이름을 대조합니다. 그것은 있는데 `CONFIG_ACME_TP1`이 없으면 Kconfig의 `depends on`을 봅니다. 둘 다 있으면 `CMakeLists.txt`에 파일이 있는지, C의 `DT_DRV_COMPAT`이 `acme_tp1`인지 봅니다. 이 마지막 경우는 따로 만들어 보지 않았습니다.

### 버스보다 먼저 초기화

드라이버의 초기화 함수는 `main()` 전에, 우선순위 숫자가 작은 것부터 불립니다. I2C는 기본 50, 센서는 90입니다. 센서를 40으로 바꾸면 버스보다 먼저 돕니다. `cmake`에 `-DCONFIG_ACME_TP1_INIT_PRIORITY=40`을 주고 빌드했습니다.

```text
ERROR: Device initialization priority validation failed, the sequence of initialization calls does not match the devicetree dependencies.
ERROR: /i2c@50000000/tp1@48 <tp1_init> is initialized before its dependency /i2c@50000000 <i2c_emul_init> (POST_KERNEL+1 < POST_KERNEL+2)
```

센서 노드가 버스 노드 안에 있으므로 Zephyr가 순서를 알고 빌드를 멈춥니다. 이 검사는 디바이스 트리에 적힌 관계만 봅니다. 검사를 `CONFIG_CHECK_INIT_PRIORITIES=n`으로 끄고 돌리면 실행할 때 드러납니다.

```text
<err> tp1: I2C bus is not ready
...
tp1@48 is not ready, init result 19
```

19는 `ENODEV`입니다. 드라이버가 돌려준 `-ENODEV`를 Zephyr가 양수로 적어 둔 값입니다. `i2c_is_ready_dt()`를 초기화 함수에서 확인했기 때문에 원인이 한 줄로 나왔습니다.

### 다른 칩이 달려 있을 때

에뮬레이터의 ID를 `0x55`로 바꿨습니다.

```text
<err> tp1: wrong id 0x55
*** Booting Zephyr OS build v4.5.1 ***
tp1@48 is not ready, init result 19
```

결과 번호는 앞의 경우와 같습니다. 그래서 초기화 함수에서 **실패할 때마다 다른 로그를 남깁니다.** 로그가 없으면 버스, 주소, 칩 가운데 무엇이 틀렸는지 구분할 수 없습니다.

## 흉내 낸 센서로 알 수 없는 것

`tp1_emul.c`는 드라이버가 보낸 I2C 메시지를 받아 배열의 값을 돌려줍니다. 레지스터 번호, 바이트 순서, 계산, 초기화 순서는 이것으로 시험할 수 있습니다. 풀업 저항, 배선, 클럭 속도, 센서가 측정을 끝내는 데 걸리는 시간은 모릅니다. 이 드라이버는 측정이 끝나기를 기다리지 않으므로, 실제 부품이라면 데이터시트의 변환 시간부터 확인해야 합니다.

<details>
<summary>src/tp1_emul.c 전체</summary>

```c title="src/tp1_emul.c"
/* The sensor chip itself, played by software. Not needed with a real sensor. */
#define DT_DRV_COMPAT acme_tp1

#include <zephyr/device.h>
#include <zephyr/drivers/emul.h>
#include <zephyr/drivers/i2c.h>
#include <zephyr/drivers/i2c_emul.h>

static int tp1_emul_transfer(const struct emul *target, struct i2c_msg *msgs,
                 int num_msgs, int addr)
{
    uint8_t regs[16] = { [0x00] = 0x0c, [0x01] = 0x40, [0x0f] = 0x7a };  /* 24.5 C */

    if (num_msgs != 2 || msgs[0].len != 1 || !(msgs[1].flags & I2C_MSG_READ)) {
        return -EIO;
    }
    for (uint32_t i = 0; i < msgs[1].len; i++) {
        msgs[1].buf[i] = regs[(msgs[0].buf[0] + i) % sizeof(regs)];
    }
    return 0;
}

static int tp1_emul_init(const struct emul *target, const struct device *parent)
{
    return 0;
}

static const struct i2c_emul_api tp1_emul_api = { .transfer = tp1_emul_transfer };

#define TP1_EMUL(inst) \
    EMUL_DT_INST_DEFINE(inst, tp1_emul_init, NULL, NULL, &tp1_emul_api, NULL)
DT_INST_FOREACH_STATUS_OKAY(TP1_EMUL)
```

</details>

## 정리

- `compatible` 하나가 바인딩, overlay, Kconfig, C 매크로를 잇습니다. 쉼표와 `-`는 C와 Kconfig에서 `_`가 됩니다.
- `__device_dts_ord_N`은 N번 노드의 드라이버가 빌드에 없다는 뜻입니다. `.config`에서 어디까지 이어졌는지 봅니다.
- 초기화 함수에서 버스가 준비됐는지와 칩 ID를 확인하고, 실패마다 로그를 남깁니다.
- 부모 버스보다 먼저 초기화하면 기본 설정에서는 빌드가 멈춥니다.

## 근거 자료

- Zephyr v4.5.1: [`include/zephyr/drivers/sensor.h`](https://github.com/zephyrproject-rtos/zephyr/blob/v4.5.1/include/zephyr/drivers/sensor.h)(`SENSOR_DEVICE_DT_INST_DEFINE`), [`kernel/device.c`](https://github.com/zephyrproject-rtos/zephyr/blob/v4.5.1/kernel/device.c)(`init_res`), [`Kconfig.zephyr`](https://github.com/zephyrproject-rtos/zephyr/blob/v4.5.1/Kconfig.zephyr)(`CHECK_INIT_PRIORITIES`)
- Zephyr v4.5.1의 비슷한 드라이버: [`drivers/sensor/bosch/bme280`](https://github.com/zephyrproject-rtos/zephyr/tree/v4.5.1/drivers/sensor/bosch/bme280)
- Zephyr v4.5.1 문서 원본: [Troubleshooting devicetree](https://github.com/zephyrproject-rtos/zephyr/blob/v4.5.1/doc/build/dts/troubleshooting.rst)

## 관련 항목

- [5-02: Zephyr 커널 분석](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source) — 같은 오류를 이미 있는 드라이버에서 추적하기
- [5-04: RTOS 포팅](/blog/embedded/rtos/practical-internals/part5-04-porting) — 드라이버 아래, 코어에 맞추는 일
