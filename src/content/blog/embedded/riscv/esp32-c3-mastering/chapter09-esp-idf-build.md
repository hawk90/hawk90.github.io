---
title: "ESP-IDF 빌드 시스템 분석 — 컴포넌트 구조와 CMake 통합"
slug: "embedded/riscv/esp32-c3-mastering/chapter09-esp-idf-build"
date: 2026-05-20T09:09:00
description: "같은 커밋을 빌드했는데 CI의 펌웨어와 내 펌웨어가 다르게 동작합니다. ESP-IDF v5.4.2에서 설정값이 어디서 정해지는지 따라가 원인을 찾고, component 의존성과 외부 라이브러리 버전까지 누가 빌드해도 같게 만듭니다."
series: "ESP32-C3 Mastering"
seriesOrder: 9
tags: [esp-idf, cmake, build, component, esp32-c3]
draft: false
topics: ["embedded", "embedded/riscv"]
---

## 한 줄 요약

> **`sdkconfig.defaults`를 고쳐도 이미 만들어진 `sdkconfig`의 값은 바뀌지 않습니다.** 오류도 경고도 없습니다. 그래서 같은 커밋이 PC마다 다른 펌웨어가 됩니다. 빌드한 뒤 원하는 값이 `sdkconfig`에 들어갔는지 확인하는 단계를 둡니다.

## 어떤 문제를 푸는가

센서를 1초에 200번 읽던 제품을 500번으로 바꾸기로 했습니다. 동료가 `sdkconfig.defaults`의 숫자를 고쳐 커밋했고, CI(Continuous Integration)가 만든 펌웨어는 500번 읽습니다. 나도 같은 커밋을 받아 빌드했습니다. 성공했습니다. 그런데 내 펌웨어는 여전히 200번 읽습니다.

소스도 같고 ESP-IDF 버전도 같습니다. 다른 것은 내 PC에는 **지난번 빌드가 남아 있다**는 점뿐입니다. 이 장은 빌드 결과를 정하는 것들이 어디에 적혀 있는지 따라가며 이 차이를 찾고, 누가 어디서 빌드해도 같은 결과가 나오게 합니다. ESP-IDF v5.4.2 기준입니다.

## 프로젝트는 component의 모음입니다

새 프로젝트를 만들고 빌드합니다. `set-target`은 처음 한 번만 합니다.

```bash
. "$IDF_PATH/export.sh"
idf.py create-project my_app
cd my_app
idf.py set-target esp32c3
idf.py build
```

`idf.py`는 CMake를 부르는 도구입니다. 맨 위의 `CMakeLists.txt`는 세 줄이고 순서를 바꾸면 안 됩니다.

```cmake title="c3-project-CMakeLists.txt"
cmake_minimum_required(VERSION 3.16)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(my_app)
```

일반 CMake라면 `add_executable()`이 있을 자리에 아무것도 없습니다. 둘째 줄이 ESP-IDF와 내 프로젝트에서 **component**를 모두 찾아 묶기 때문입니다. component는 `CMakeLists.txt`에서 `idf_component_register()`를 부르는 폴더 하나입니다. 내 코드가 있는 `main`도, FreeRTOS도 component입니다.

센서 드라이버를 따로 떼면 이런 모양이 됩니다.

```text
my_app/
├── CMakeLists.txt
├── sdkconfig.defaults
├── main/
│   ├── CMakeLists.txt
│   └── my_app.c
└── components/
    └── my_sensor/
        ├── CMakeLists.txt
        ├── Kconfig
        ├── include/my_sensor.h
        └── my_sensor.c
```

빌드 결과를 정하는 것은 셋입니다. **설정값**, **component 사이의 의존성**, **외부 component의 버전**입니다. 처음의 문제는 설정값에 있습니다.

## 설정값은 세 곳에서 옵니다

component는 `Kconfig` 파일에 자기 설정을 선언합니다. `idf.py menuconfig`로 여는 메뉴에 이 항목이 나타납니다.

```text title="Kconfig"
menu "My Sensor"

    config MY_SENSOR_ENABLE
        bool "Enable my sensor driver"
        default y

    config MY_SENSOR_SAMPLE_RATE_HZ
        int "Sample rate (Hz)"
        depends on MY_SENSOR_ENABLE
        range 1 1000
        default 100

endmenu
```

빌드하면 값이 정해져 `sdkconfig`에 적히고, C가 읽을 `sdkconfig.h`가 만들어집니다. 코드에서는 앞에 `CONFIG_`를 붙여 씁니다.

```c title="my_sensor.c"
#include "sdkconfig.h"

int my_sensor_rate_hz(void) {
#if CONFIG_MY_SENSOR_ENABLE
    return CONFIG_MY_SENSOR_SAMPLE_RATE_HZ;
#else
    return 0;                   /* the rate has no macro when the sensor is off */
#endif
}
```

값이 정해지는 순서는 이렇습니다.

![설정값의 우선순위. 이미 있는 sdkconfig가 1순위, sdkconfig.defaults가 2순위, Kconfig의 기본값이 3순위이며, 그 결과가 새 sdkconfig와 sdkconfig.h가 된다](/images/blog/esp32-c3/diagrams/ch09-config-flow.svg)

`sdkconfig`는 결과이면서 다음 빌드의 입력입니다. 그것도 가장 센 입력입니다. ESP-IDF가 설정을 만들 때 부르는 도구 `kconfgen`(esp-idf-kconfig 2.6.0)을 직접 돌려 확인했습니다. 위의 `Kconfig`를 쓰고, `gen.sh`는 이 도구를 부른 뒤 결과를 한 줄로 보여 주는 스크립트입니다([글 끝](#직접-해-보기)).

```text
$ echo CONFIG_MY_SENSOR_SAMPLE_RATE_HZ=200 > sdkconfig.defaults
$ sh gen.sh sdkconfig.defaults
exit 0: CONFIG_MY_SENSOR_ENABLE 1 CONFIG_MY_SENSOR_SAMPLE_RATE_HZ 200

$ echo CONFIG_MY_SENSOR_SAMPLE_RATE_HZ=500 > sdkconfig.defaults
$ sh gen.sh sdkconfig.defaults
exit 0: CONFIG_MY_SENSOR_ENABLE 1 CONFIG_MY_SENSOR_SAMPLE_RATE_HZ 200

$ mv sdkconfig sdkconfig.mine
$ sh gen.sh sdkconfig.defaults
exit 0: CONFIG_MY_SENSOR_ENABLE 1 CONFIG_MY_SENSOR_SAMPLE_RATE_HZ 500
```

둘째가 내 PC, 셋째가 CI입니다. CI는 매번 빈 폴더에서 시작해 `sdkconfig`가 없으므로 500이 됐습니다. 전체 프로젝트를 `idf.py build`로 빌드해도 같습니다.

도구가 잘못한 것은 아닙니다. `menuconfig`로 고른 값도 `sdkconfig`에 적힙니다. defaults가 그것을 덮어쓰면 사용자가 고른 값이 사라집니다. 도구는 그 줄이 직접 고른 값인지 지난번 defaults에서 온 값인지 구별할 수 없습니다. `Kconfig`의 `default`를 고칠 때도 같습니다. 100을 50으로 바꿔도 `sdkconfig`가 있으면 100이 남았습니다.

### 빌드는 성공하는데 값이 안 들어가는 경우

같은 방법으로 흔한 실수를 넣어 봤습니다. **모두 성공(exit 0)으로 끝납니다.**

| defaults에 적은 것 | 결과 | 알려 주나 |
|---|---|---|
| 이름을 틀림(`..._RATE=200`) | 기본값 100 | `unknown kconfig symbol` 경고 |
| 범위를 벗어남(`=5000`) | 기본값 100 | `outside the active range` 경고 |
| 상위 항목을 끔(`MY_SENSOR_ENABLE=n`) | 항목이 아예 없음 | 없음 |
| 이미 `sdkconfig`에 있음 | 옛 값 | **없음** |

경고는 빌드 로그 수백 줄의 앞쪽에 섞여 지나갑니다. 셋째 줄에서는 매크로가 정의되지 않습니다. 켜고 끄는 항목은 C에서 `if (CONFIG_X)`가 아니라 `#if CONFIG_X`로 확인합니다.

### 빌드가 대신 확인하게 합니다

defaults에 적은 값이 실제로 들어갔는지 비교하는 스크립트를 빌드 뒤에 돌립니다.

```bash title="check-config.sh"
# usage: sh check-config.sh sdkconfig defaults [more defaults ...]
# Fails if a value asked for in the defaults did not arrive in sdkconfig.
sdkconfig=$1; shift
awk '
    /^# CONFIG_.* is not set/ { name = $2; value = "n" }
    /^CONFIG_[A-Za-z0-9_]*=/  { name = $0; sub(/=.*/, "", name); value = $0; sub(/^[^=]*=/, "", value) }
    name == ""                { next }
    FILENAME == last          { got[name] = value; name = ""; next }
                              { want[name] = value; name = "" }
    END {
        for (n in want) {
            has = (n in got) ? got[n] : "n"
            if (has != want[n]) { print n ": wanted " want[n] ", sdkconfig has " ((n in got) ? has : "nothing"); bad = 1 }
        }
        exit bad
    }
' last="$sdkconfig" "$@" "$sdkconfig"
```

```text
$ sh check-config.sh sdkconfig sdkconfig.defaults
CONFIG_MY_SENSOR_SAMPLE_RATE_HZ: wanted 500, sdkconfig has 200
```

다르면 1을 돌려주므로 CI에 그대로 넣을 수 있습니다. 앞의 표에서 이름을 틀린 경우와 범위를 벗어난 경우도 잡았습니다. 실험하려고 `menuconfig`로 일부러 바꾼 값도 나오는데, 그것도 알아야 할 차이입니다.

차이가 나오면 이렇게 고칩니다.

1. `sdkconfig`를 `sdkconfig.mine`으로 옮기고 다시 빌드합니다.
2. `diff sdkconfig.mine sdkconfig`로 무엇이 달라졌는지 봅니다. 여기에 내가 `menuconfig`로 고른 값도 나옵니다.
3. 남겨야 할 값은 `sdkconfig.defaults`에 옮겨 적습니다. `idf.py save-defconfig`는 기본값과 다른 것만 골라 이 파일을 **새로 씁니다.** 주석이 사라지므로 커밋하기 전에 비교합니다.

`sdkconfig`는 커밋하지 않고 defaults만 커밋하는 쪽을 권합니다. 이때 **`sdkconfig.defaults`에 `CONFIG_IDF_TARGET="esp32c3"`을 꼭 넣습니다.** `set-target`으로 고른 칩은 `sdkconfig`와 빌드 폴더에만 남습니다. 이 줄이 없으면 새로 받은 사람과 CI의 `idf.py build`는 [기본값인 ESP32용](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-guides/tools/idf-py.html)으로 빌드합니다. 커밋하기 전에 새 폴더에 clone해서 한 번 빌드해 봅니다.

둘 다 커밋하면 defaults를 고쳐도 아무 일도 일어나지 않는 저장소가 됩니다. 반대로 모든 설정을 한 줄까지 고정해야 하는 제품이라면 `sdkconfig`를 커밋하고, defaults가 아니라 그것을 고칩니다.

## Debug와 Release를 나눕니다

같은 함정이 한 번 더 나옵니다. 빌드 폴더만 나누고 `sdkconfig`를 함께 쓰면 먼저 빌드한 쪽의 값이 남아, 두 번째의 defaults가 듣지 않습니다. **`sdkconfig`도 나눕니다.**

```bash
idf.py -B build-debug -DIDF_TARGET=esp32c3 -DSDKCONFIG=sdkconfig.debug \
       -DSDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.defaults.debug" build

idf.py -B build-release -DIDF_TARGET=esp32c3 -DSDKCONFIG=sdkconfig.release \
       -DSDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.defaults.release" build
```

defaults를 여러 개 주면 **뒤에 적은 파일이 이깁니다.** 공통 파일에 200, release에 10을 적고 순서대로 주면 10이고, 순서를 바꾸면 200이었습니다. 두 파일에는 이런 것을 넣습니다.

| 항목 | Debug | Release |
|---|---|---|
| 최적화 | `CONFIG_COMPILER_OPTIMIZATION_DEBUG=y` | `CONFIG_COMPILER_OPTIMIZATION_SIZE=y` |
| 로그 | `CONFIG_LOG_DEFAULT_LEVEL_DEBUG=y` | `CONFIG_LOG_DEFAULT_LEVEL_INFO=y` |
| bootloader 로그 | `CONFIG_BOOTLOADER_LOG_LEVEL_DEBUG=y` | `CONFIG_BOOTLOADER_LOG_LEVEL_WARN=y` |
| panic이 나면 | `CONFIG_ESP_SYSTEM_PANIC_PRINT_HALT=y` (멈춤) | `CONFIG_ESP_SYSTEM_PANIC_PRINT_REBOOT=y` (찍고 재부팅) |

Release에서 panic을 조용히 넘기는 `PANIC_SILENT_REBOOT`는 권하지 않습니다. 현장에서 재부팅을 되풀이해도 원인이 남지 않습니다. 반대로 Debug의 "멈춤"을 제품에 넣으면 전원을 뽑을 때까지 돌아오지 않습니다. 이 두 줄이 섞이는 것이 가장 위험하므로 출시용 이미지를 만들 때는 빌드에 준 순서 그대로 검사합니다.

```bash
sh check-config.sh sdkconfig.release sdkconfig.defaults sdkconfig.defaults.release
```

## component끼리는 의존성을 적습니다

설정이 맞는데 헤더를 찾지 못한다면 의존성 문제입니다. `my_sensor`의 `CMakeLists.txt`입니다.

```cmake
idf_component_register(
    SRCS          "my_sensor.c"
    INCLUDE_DIRS  "include"
    REQUIRES      esp_timer
    PRIV_REQUIRES nvs_flash
)
```

- **`REQUIRES`**: 내 **헤더**가 쓰는 것. `my_sensor.h`가 `esp_timer.h`를 include하므로, 나를 쓰는 쪽도 그 헤더를 볼 수 있어야 합니다.
- **`PRIV_REQUIRES`**: 내 **`.c` 파일만** 쓰는 것. 나를 쓰는 쪽에는 보이지 않습니다.

`main/CMakeLists.txt`가 `idf_component_register(SRCS "my_app.c" REQUIRES my_sensor)`인 상태에서 `my_app.c`에 `#include "nvs_flash.h"`를 넣으면 멈춥니다.

```text
.../my_app/main/my_app.c:1:10: fatal error: nvs_flash.h: No such file or directory
```

여기에 헷갈리는 규칙이 하나 있습니다. **`main`에 의존성을 하나도 적지 않으면 모든 component가 보입니다.** [`project.cmake`](https://github.com/espressif/esp-idf/blob/v5.4.2/tools/cmake/project.cmake#L727-L752)가 `main`만 특별히 다룹니다. 하나라도 적는 순간 이 편의가 꺼지고, 적은 것만 보입니다. 잘 되던 프로젝트에 `REQUIRES my_sensor` 한 줄을 더했더니 다른 헤더들이 한꺼번에 없어지는 까닭입니다. 고치는 방법은 둘입니다.

- 작은 프로젝트라면 `main`의 `REQUIRES`를 지웁니다.
- 적기로 했다면 직접 쓰는 것을 모두 적습니다. 여기서는 `REQUIRES my_sensor nvs_flash`입니다.

`main`의 코드를 새 component로 옮길 때도 같은 오류가 납니다. 옮긴 곳에는 이 편의가 없습니다.

`REQUIRES`를 `if(CONFIG_...)`로 감싸지 않습니다. 의존성은 [설정을 읽기 전에 먼저 모으기](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-guides/build-system.html) 때문에 그 값이 아직 없습니다. 의존성은 늘 적고, 소스 파일을 넣을지만 설정으로 정합니다.

## 외부 component는 lock 파일로 고정합니다

세 번째로 달라질 수 있는 것은 남이 만든 코드입니다.

```bash
idf.py add-dependency "espressif/led_strip^2.5.0"
idf.py reconfigure
```

`main/idf_component.yml`에는 `^2.5.0`이 적힙니다. "2.5.0 이상, 3.0.0 미만"이라는 범위입니다. 실제로 받은 것은 2.5.5였고, 그 사실은 `dependencies.lock`에 적힙니다.

```yaml
dependencies:
  espressif/led_strip:
    component_hash: 28c6509a727ef74925b372ed404772aeedf11cce10b78c3f69b3c66799095e2d
    ...
    version: 2.5.5
```

**`dependencies.lock`을 커밋합니다.** 커밋하지 않으면 다음 달에 새로 받은 사람은 2.5.6을 받을 수 있습니다. 받은 코드가 들어가는 `managed_components/`는 커밋하지 않고, 그 안의 파일도 고치지 않습니다. 고쳐야 한다면 `components/`로 옮겨 내 것으로 관리합니다.

## 같은 커밋인데 다르게 동작한다면

두 빌드에서 다음 파일을 가져와 위에서부터 비교합니다. 처음 다른 곳이 원인일 때가 많습니다.

| 순서 | 비교할 것 | 다르면 |
|---:|---|---|
| 1 | `sdkconfig` | 지난 빌드의 값이 남음. 옮기고 다시 빌드 |
| 2 | `dependencies.lock` | 외부 component의 버전이 다름. lock을 커밋 |
| 3 | `idf.py --version` | ESP-IDF 버전이 다름. CI와 같은 태그를 씀 |
| 4 | `build/compile_commands.json`의 컴파일러 경로와 옵션 | 툴체인이 다름. `install.sh`를 다시 실행 |
| 5 | 1~4가 모두 같음 | 빌드 폴더에 남은 것. `idf.py fullclean` |

`fullclean`이 마지막인 데는 까닭이 있습니다. 이 명령은 빌드 폴더만 지우고 **`sdkconfig`는 남깁니다.** "다 지우고 다시 빌드했는데도 그대로"라면 1번이 원인입니다.

칩을 바꾸는 `idf.py set-target`은 반대입니다. 기존 `sdkconfig`를 [`sdkconfig.old`로 옮기고](https://github.com/espressif/esp-idf/blob/v5.4.2/tools/cmake/project.cmake#L13-L19) 새로 만듭니다. `menuconfig`로 고른 값이 사라졌다면 그 파일에 있습니다.

## 정리

- 설정값은 이미 있는 `sdkconfig`, `sdkconfig.defaults`, `Kconfig` 순으로 정해집니다. defaults를 고쳤으면 들어갔는지 확인합니다.
- Debug와 Release는 빌드 폴더와 `sdkconfig`를 모두 나눕니다.
- `main`에 `REQUIRES`를 하나라도 적으면 쓰는 것을 모두 적어야 합니다.
- `CONFIG_IDF_TARGET`을 넣은 `sdkconfig.defaults`와 `dependencies.lock`을 커밋하고, `sdkconfig`와 `managed_components/`는 커밋하지 않습니다.

## 직접 해 보기

ESP-IDF 전체가 없어도 설정 부분은 PC에서 해 볼 수 있습니다. 앞의 `Kconfig`와 이 스크립트를 한 폴더에 둡니다.

```bash title="gen.sh"
# usage: sh gen.sh [defaults file ...]: what idf.py does with the settings on every configure
set -- $(for f in "$@"; do echo "--defaults $f"; done)
python3 -m kconfgen --kconfig Kconfig --config sdkconfig "$@" --output config sdkconfig --output header sdkconfig.h
echo "exit $?: $(grep SENSOR sdkconfig.h | cut -d' ' -f2- | tr '\n' ' ')"
```

```bash
python3 -m venv venv && . venv/bin/activate
pip install "esp-idf-kconfig==2.6.0"
export IDF_TARGET=esp32c3
echo CONFIG_MY_SENSOR_SAMPLE_RATE_HZ=200 > sdkconfig.defaults
sh gen.sh sdkconfig.defaults
```

`Loading defaults file ...` 줄은 본문에서 뺐습니다. component의 헤더 오류와 `led_strip` 버전은 전체 ESP-IDF v5.4.2로 프로젝트를 빌드해 얻은 것이고, 보드에는 올리지 않았습니다.

## 근거 자료

- ESP-IDF v5.4.2 [Build System](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-guides/build-system.html): `sdkconfig.defaults`, 의존성, `main`의 예외
- [`tools/cmake/kconfig.cmake`](https://github.com/espressif/esp-idf/blob/v5.4.2/tools/cmake/kconfig.cmake#L145-L205): `kconfgen`을 부르는 곳과 defaults의 순서
- [ESP Component Registry](https://components.espressif.com/)

## 관련 항목

- [Ch 3: 메모리 맵과 플래시](/blog/embedded/riscv/esp32-c3-mastering/chapter03-memory-flash) — 빌드가 검사하는 partition table을 나누는 법
- [Ch 11: 보안](/blog/embedded/riscv/esp32-c3-mastering/chapter11-security) — 설정 하나가 잘못 들어가면 되돌릴 수 없는 경우
- [Modern Recipes 3-11: Make와 CMake](/blog/embedded/modern-recipes/part3-11-make-cmake-cross) — ESP-IDF가 숨긴 CMake의 toolchain 파일

## 다음 장

[Ch 10](/blog/embedded/riscv/esp32-c3-mastering/chapter10-freertos)에서는 빌드한 펌웨어 안에서 task가 어떻게 도는지 봅니다.
