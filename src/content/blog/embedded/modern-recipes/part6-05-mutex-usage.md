---
title: "FreeRTOS Mutex 활용 — Timeout 결과·재귀·우선순위 상속"
slug: "embedded/modern-recipes/part6-05-mutex-usage"
date: 2026-04-15T09:04:00
description: "FreeRTOS에서 잠금 timeout과 전송 오류를 구분하고, 복사 불가 guard·재귀 잠금·우선순위 상속의 적용 범위를 설명합니다."
series: "Modern Embedded Recipes"
seriesOrder: 67
tags: [recipes, rtos, mutex]
topics: ["embedded"]
---

## 한 줄 요약

> **"Mutex는 남이 못 들어오게 막는 문에, 누가 안에 있는지 적은 명패를 단 것입니다."** 명패가 있어서 우선순위 상속과 owner-only release가 가능합니다.

## 어떤 상황에서 쓰나

두 태스크가 같은 SPI bus, 같은 버퍼, 같은 flash sector를 쓸 때 mutex로 한 번에 한 태스크만 들어가게 합니다. 한 태스크의 transaction 도중 다른 태스크가 끼어들면 두 transaction의 byte가 섞입니다.

실행 환경은 [6-01](/blog/embedded/modern-recipes/part6-01-rtos-decision)과 같습니다(FreeRTOS V11.2.0 `ARM_CM3` + `heap_4`, `configASSERT` 정의, QEMU 11.1.4 `mps2-an385` `-icount shift=5`). 아래 코드 중 `spi_xfer()`, `log_err()`, `write_raw()` 같은 함수는 애플리케이션 함수이고, 실행한 코드는 "측정" 절에 있습니다.

mutex 대신 binary semaphore를 쓰면 코드는 거의 같지만 우선순위 상속이 없습니다. 아래 예제는 중간 태스크의 간섭을 줄이는지 비교합니다. 실물 보드의 최대 지연 시간을 산정하는 시험은 아닙니다.

## 핵심 개념

| 속성 | Mutex | Binary semaphore |
|------|-------|-------------------|
| owner 추적 | yes | no |
| 우선순위 상속 | yes | no |
| ISR에서 사용 | 불가(`semphr.h` 703행: "Mutex type semaphores cannot be used from within interrupt service routines") | `xSemaphoreGiveFromISR()` |
| recursive 옵션 | 있음 | 없음 |
| 용도 | mutual excl. | signal |

PI(Priority Inheritance, 우선순위 상속)는 대기자의 우선순위를 잠금 보유자에게 임시로 빌려주는 동작입니다. Owner 추적이 핵심입니다. Mutex는 "누가 잠갔는지"를 기억하므로 그 태스크에게만 release 권한이 있고, 더 높은 우선순위의 태스크가 기다리면 owner의 우선순위를 일시적으로 올려 빨리 끝내게 합니다.

| 상황 | 결과 |
|---|---|
| hold time이 길면 | PI가 있어도 기다리는 태스크는 hold time만큼 기다림 |
| 여러 mutex를 다른 순서로 잡음 | deadlock (아래 lock ordering) |

## 코드 / 실제 사용 예

### 기본 SPI bus 보호

SPI 트랜잭션이 섞이지 않도록 잠금을 얻은 태스크만 버스에 접근합니다. 획득 timeout은 정상 경로와 분리해 처리합니다.

```c
typedef enum { SPI_OK, SPI_LOCK_TIMEOUT, SPI_IO_ERROR } spi_result_t;
SemaphoreHandle_t spi_mutex;

spi_result_t spi_xfer_safe(const uint8_t *tx, uint8_t *rx, size_t n) {
    if (xSemaphoreTake(spi_mutex, pdMS_TO_TICKS(2)) != pdTRUE)
        return SPI_LOCK_TIMEOUT;
    int ok = spi_xfer(tx, rx, n);
    BaseType_t released = xSemaphoreGive(spi_mutex);
    configASSERT(released == pdTRUE);
    return ok ? SPI_OK : SPI_IO_ERROR;
}
```

`spi_mutex`는 스케줄러 시작 전에 `xSemaphoreCreateMutex()`로 만들고 NULL 여부를 확인합니다. 이 예제의 `spi_xfer()`는 드라이버 성공에 0이 아닌 값, 실패에 0을 반환하는 애플리케이션 함수입니다. 잠금을 얻지 못하면 드라이버를 부르지 않고 `SPI_LOCK_TIMEOUT`을 반환합니다. 얻었다면 드라이버 성공 여부와 무관하게 잠금을 반환한 뒤 `SPI_OK` 또는 `SPI_IO_ERROR`를 돌려줍니다.

호출자는 timeout을 재시도할지, 드라이버 오류를 복구할지 구별할 수 있습니다. 2 ms는 아래 시험의 대기값이며 제품의 권장 timeout이 아닙니다. tick 해상도와 정상 전송 시간을 고려해 정합니다.

### RAII 스타일 (C++ scope guard)

조기 반환이 여러 곳이면 잠금을 해제하는 줄을 빠뜨리기 쉽습니다. 다음 guard는 획득 여부와 반환 책임을 한 객체에 묶습니다.

```cpp
class mutex_guard {
public:
    explicit mutex_guard(SemaphoreHandle_t m, TickType_t timeout)
        : m_(m), owns_(xSemaphoreTake(m, timeout) == pdTRUE) {}
    ~mutex_guard() { if (owns_) (void)xSemaphoreGive(m_); }
    mutex_guard(const mutex_guard&) = delete;
    mutex_guard& operator=(const mutex_guard&) = delete;
    bool owns_lock() const noexcept { return owns_; }
private:
    SemaphoreHandle_t m_;
    bool owns_;
};

void do_spi(void) {
    mutex_guard g(spi_mutex, pdMS_TO_TICKS(100));
    if (!g.owns_lock()) { log_err("spi busy"); return; }
    spi_write(buf, len);
}
```

C++에서는 scope를 벗어날 때 소멸자가 잠금을 반환합니다. 복사를 금지해 같은 잠금을 두 객체가 중복 반환하지 못하게 하고, 획득에 실패한 guard는 반환도 하지 않습니다. guard가 살아 있는 동안 mutex 객체를 삭제하거나 태스크를 외부에서 강제 삭제해서는 안 됩니다. 태스크 삭제는 C++ 스택을 풀어 소멸자를 호출하는 동작이 아닙니다.

### Static mutex

생성 시 동적 할당을 쓰지 않으려면 mutex 저장 공간을 호출자가 준비합니다. `configSUPPORT_STATIC_ALLOCATION=1`이 필요합니다.

```c
static StaticSemaphore_t spi_mutex_buf;
SemaphoreHandle_t spi_mutex;

void init(void) {
    spi_mutex = xSemaphoreCreateMutexStatic(&spi_mutex_buf);
}
```

`*Static` 변종은 힙 대신 호출자가 넘긴 `StaticSemaphore_t`에 mutex를 만듭니다.

### Recursive mutex

같은 태스크의 호출 경로가 잠금을 다시 잡아야 할 때만 재귀 mutex를 씁니다. 일반 mutex API와 섞지 않고 재귀용 take·give를 짝지어 사용합니다.

```c
SemaphoreHandle_t log_mtx;

void log_line(const char *s);
void log_with_prefix(const char *p, const char *s) {
    xSemaphoreTakeRecursive(log_mtx, portMAX_DELAY);
    write_raw(p);
    log_line(s);    /* Acquires the same recursive mutex. */
    xSemaphoreGiveRecursive(log_mtx);
}

void log_line(const char *s) {
    xSemaphoreTakeRecursive(log_mtx, portMAX_DELAY);
    write_raw(s);
    xSemaphoreGiveRecursive(log_mtx);
}

int main(void) {
    log_mtx = xSemaphoreCreateRecursiveMutex();
}
```

같은 태스크가 여러 번 take 할 수 있고, 같은 수만큼 give 해야 풀립니다. 비재귀 mutex를 같은 태스크가 두 번 take하면 두 번째 take가 자기 자신을 기다립니다.

### 우선순위 상속이 줄이는 것

우선순위 역전은 높은 우선순위 태스크가 낮은 우선순위 태스크의 잠금을 기다리는데, 중간 우선순위 태스크까지 끼어들어 반환을 늦추는 상황입니다. PI는 잠금 보유자의 우선순위를 올려 중간 태스크의 간섭을 줄입니다. 잠금 안의 작업 자체를 짧게 만들지는 않습니다.

FreeRTOS V11.2.0은 단순화한 PI를 사용합니다. 여러 mutex를 동시에 쥔 태스크는 그 mutex를 모두 반환할 때까지 상속 우선순위가 남을 수 있습니다([xTaskPriorityDisinherit](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c)). timeout이나 중첩 잠금이 있는 구조를 단일 mutex 예제의 지연 값으로 보장해서는 안 됩니다.

### Timeout으로 deadlock 감지

잠금 획득이 늦어졌다는 사실만으로 교착 상태를 확정할 수는 없습니다. timeout을 정상 혼잡과 고장 상태를 구별하는 관찰 지점으로 사용합니다.

```c
if (xSemaphoreTake(m, pdMS_TO_TICKS(200)) != pdTRUE) {
    log_err("possible deadlock");
    /* Abort this transaction. */
    return ERR_BUSY;
}
```

timeout은 그 lock의 정상 hold time보다 길게 두고, 넘으면 기록하고 transaction을 포기합니다.

### Lock ordering 규칙

두 계좌 사이 작업처럼 mutex를 둘 이상 잡으면 순환 대기를 막는 공통 순서가 필요합니다.

```c
/* lock_id is unique and immutable for each account. */
void transfer(account_t *a, account_t *b, unsigned amount) {
    if (a == b) return;
    if (a->lock_id == b->lock_id) { log_err("duplicate lock ID"); return; }
    account_t *first  = a->lock_id < b->lock_id ? a : b;
    account_t *second = a->lock_id < b->lock_id ? b : a;
    if (xSemaphoreTake(first->mtx, portMAX_DELAY) != pdTRUE) return;
    if (xSemaphoreTake(second->mtx, portMAX_DELAY) != pdTRUE) {
        (void)xSemaphoreGive(first->mtx);
        return;
    }
    transfer_locked(a, b, amount);
    (void)xSemaphoreGive(second->mtx);
    (void)xSemaphoreGive(first->mtx);
}
```

`account_t`는 고유한 불변 `lock_id`와 `mtx`를 가진 애플리케이션 타입이고, `transfer_locked()`가 잠금 안의 작업입니다. 서로 다른 객체 포인터를 `<`로 비교하는 방식 대신 명시적인 ID를 비교합니다. 같은 계좌를 넘기면 아무 작업도 하지 않아 비재귀 mutex를 두 번 잡지 않습니다. 모든 경로가 이 순서를 지키면 이 mutex 집합의 순환 대기를 막을 수 있지만, 다른 잠금이나 이벤트를 기다리는 교착 상태까지 없애는 것은 아닙니다.

## 측정

[실행 스크립트](https://github.com/hawk90/hawk90.github.io/blob/main/scripts/verify-modern-recipes-rtos-ipc.mjs)는 아래 application 파일을 실제 FreeRTOS V11.2.0에 링크합니다. 공통 시작 코드·설정·UART 출력은 스크립트가 생성하며, 아래 발췌의 `spi_xfer()`·`log_err()` 같은 함수는 애플리케이션이 제공해야 합니다.

### Priority inheritance: mutex와 binary semaphore

Low(우선순위 1)는 잠금을 쥔 채 고정된 루프를 120,000회 실행합니다. High(5)는 tick 2에 잠금을 요청하고 Med(3)는 tick 3부터 360,000회 루프를 실행합니다. mutex와 binary semaphore를 각각 사용해 High의 대기를 비교합니다. 루프를 돈 횟수는 같아도 경과 tick은 스케줄링 간섭에 따라 달라집니다.

```c
/* pi.c: Low (prio 1) runs 120000 loop iterations with a lock.
   High (prio 5) asks at tick 2; Med (prio 3) starts 360000 iterations at tick 3.
   Lock is a mutex, or a binary semaphore with -DUSE_BINARY. */
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"
extern void pr(const char *, ...); extern void hosted_exit(int);

static SemaphoreHandle_t lock;
static void work(unsigned iterations) {
    for (volatile unsigned i = 0; i < iterations; i++) {
        __asm volatile("nop");
    }
}

static void low(void *a) { (void)a;
    xSemaphoreTake(lock, portMAX_DELAY);
    work(120000);                                /* fixed loop count */
    xSemaphoreGive(lock);
    for (;;) vTaskDelay(1000);
}
static void med(void *a) {
    (void)a;
    vTaskDelay(3);
    work(360000);
    for (;;) vTaskDelay(1000);
}
static void high(void *a) { (void)a;
    vTaskDelay(2);
    TickType_t t0 = xTaskGetTickCount();
    xSemaphoreTake(lock, portMAX_DELAY);
    pr("%s: High asked at tick %u, got it at tick %u (waited %u)\n",
#ifdef USE_BINARY
       "binary semaphore",
#else
       "mutex",
#endif
       (unsigned)t0, (unsigned)xTaskGetTickCount(), (unsigned)(xTaskGetTickCount() - t0));
    hosted_exit(0);
}

int main(void) {
#ifdef USE_BINARY
    lock = xSemaphoreCreateBinary(); xSemaphoreGive(lock);
#else
    lock = xSemaphoreCreateMutex();
#endif
    configASSERT(lock != NULL);
    if (xTaskCreate(low, "L", 256, NULL, 1, NULL) != pdPASS) hosted_exit(2);
    if (xTaskCreate(med, "M", 256, NULL, 3, NULL) != pdPASS) hosted_exit(2);
    if (xTaskCreate(high, "H", 256, NULL, 5, NULL) != pdPASS) hosted_exit(2);
    vTaskStartScheduler();
    hosted_exit(3);
    return 3;
}
```

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
FREERTOS_KERNEL_DIR=/path/to/FreeRTOS-Kernel-11.2.0 \
MODERN_IPC_WORK=/tmp/modern-ipc \
node scripts/verify-modern-recipes-rtos-ipc.mjs
```

```text
mutex: High asked at tick 2, got it at tick 26 (waited 24)
binary semaphore: High asked at tick 2, got it at tick 107 (waited 105)
```

다음 그림은 실행 구간의 길이를 재는 시간축이 아니라 선점 관계를 보여 주는 순서도입니다. mutex에서는 Low의 상속 우선순위 때문에 Med가 끼어들지 못하고, binary semaphore에서는 Med가 Low를 밀어낼 수 있습니다.

![mutex에서는 High를 기다리게 한 Low가 우선순위를 상속해 먼저 반환하고, binary semaphore에서는 Med의 선점으로 반환이 늦어지는 관계](/images/blog/modern-recipes/diagrams/part6-05-priority-inheritance.svg)

mutex에서는 Low가 High의 우선순위를 물려받아 Med보다 먼저 잠금 안의 루프를 마칩니다. binary semaphore에서는 Med가 Low를 밀어낼 수 있어 대기가 길어집니다. 출력의 tick은 이 QEMU·컴파일러·루프 구성의 관찰값이며 실물 CPU의 실행 시간이나 보편적인 배율은 아닙니다.

### 잠금 실패와 드라이버 오류를 구별하기

앞의 `spi_xfer_safe()`를 실제 mutex 경쟁에 연결합니다. 소유자 태스크가 잠금을 쥔 채 별도 신호를 기다리게 하고, 호출자는 timeout까지 기다립니다. 이 상태에서 반환값이 `SPI_LOCK_TIMEOUT`이고 드라이버 호출 횟수가 0이며 소유자가 그대로인지 확인합니다. 소유자에게 반환 신호를 준 다음 성공과 드라이버 오류를 각각 넣습니다.

같은 실행 스크립트의 `spi-contract` 시험은 전기적 SPI 전송 대신 호출 횟수와 성공·실패를 제어하는 드라이버 대역을 사용합니다. mutex 자체는 FreeRTOS 구현이며 관찰 결과는 다음과 같습니다.

```text
SPI_LOCK_TIMEOUT: calls=0 owner_kept=1
SPI_OK: calls=1
SPI_IO_ERROR: calls=2 released=1
```

timeout은 전송을 시도하지 못한 상태이고 `SPI_IO_ERROR`는 잠금을 얻어 드라이버를 호출한 뒤 실패한 상태입니다. 이 차이를 로그에만 남기지 않고 반환 타입에 담으면 상위 코드가 재시도와 장치 복구를 나눌 수 있습니다. 실패한 호출 뒤에도 원래 소유자의 잠금을 풀어 버리지 않는 것이 guard와 공통된 소유권 계약입니다.

### Owner가 아닌 태스크의 give

```c
/* nonowner.c: task A takes a mutex, task B gives it */
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"
extern void pr(const char *, ...); extern void hosted_exit(int);
static SemaphoreHandle_t m;
static void a(void *p) {
    (void)p;
    xSemaphoreTake(m, portMAX_DELAY);
    pr("A took the mutex\n");
    for (;;) vTaskDelay(1000);
}
static void b(void *p) {
    (void)p;
    vTaskDelay(1);
    pr("B gives it\n");
    xSemaphoreGive(m);
    pr("B: give returned\n");
    hosted_exit(0);
}
int main(void) {
    m = xSemaphoreCreateMutex();
    configASSERT(m != NULL);
    if (xTaskCreate(a, "A", 256, NULL, 2, NULL) != pdPASS) hosted_exit(2);
    if (xTaskCreate(b, "B", 256, NULL, 1, NULL) != pdPASS) hosted_exit(2);
    vTaskStartScheduler();
    hosted_exit(3);
    return 3;
}
```

```text
A took the mutex
B gives it
ASSERT /private/tmp/FreeRTOS-Kernel-11.2.0/tasks.c:6755
```

mutex give는 우선순위 상속을 되돌리는 `xTaskPriorityDisinherit()`을 거치고, 그 첫머리의 `configASSERT( pxTCB == pxCurrentTCB )`([tasks.c](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6755))가 give하는 태스크가 owner인지 검사합니다.

## 자주 보는 함정

> ISR에서 mutex

```c
void IRQ(void) {
    xSemaphoreGiveFromISR(m, &hp);   /* m is a mutex */
}
```

이름에 `FromISR`이 있어도 mutex에 사용할 수 있는 것은 아닙니다. FreeRTOS는 [mutex에 대한 ISR 사용을 허용하지 않습니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L562-L563). ISR과 태스크 사이 신호에는 semaphore나 notification을 씁니다. 앞의 비소유자 반환 예제처럼 잘못된 소유권은 개발 빌드에서 `configASSERT`로 확인합니다.

> 긴 hold time

```c
xSemaphoreTake(m, ...);
printf_to_uart(big);    /* slow UART output */
xSemaphoreGive(m);
```

PI가 있어도 기다리는 태스크는 hold time만큼 기다립니다(앞의 잠금 대기 측정). 공유 자원 접근만 lock 안에 두고, 가공과 로깅은 밖에서 합니다.

> Recursive를 기본으로

```c
SemaphoreHandle_t m = xSemaphoreCreateRecursiveMutex();   /* Only when re-entry is required. */
```

recursive mutex는 같은 태스크가 몇 번 잡았는지 세므로, 잡고 놓는 짝이 호출 경로마다 맞는지 따로 확인해야 합니다. 같은 태스크의 재진입이 실제로 필요한 경로에만 씁니다.

> Timeout 없이 portMAX_DELAY 남용

```c
xSemaphoreTake(m, portMAX_DELAY);   /* Wait without a timeout when supported. */
```

deadlock이 나면 그 태스크는 영원히 기다리고, 기록도 남지 않습니다. timeout을 두고 넘으면 기록합니다.

## 정리

- Mutex의 본질은 owner 추적입니다. 그 위에 PI, owner-only release, recursive가 얹힙니다.
- ISR은 mutex를 쓰지 않습니다. semaphore나 태스크 notification으로 신호합니다.
- Hold time은 짧게, 가공은 lock 밖에서 합니다. PI는 중간 우선순위의 끼어들기를 막을 뿐 hold time 자체는 줄이지 않습니다.
- 여러 mutex를 잡을 때는 글로벌한 lock order 규칙을 정해 deadlock을 막습니다.
- Recursive는 마지막 수단입니다. 가능하면 비재귀로 설계합니다.
- PI는 중간 우선순위 태스크의 간섭을 줄입니다. 소유자가 아닌 태스크의 반환은 `configASSERT`로 확인하고, 중첩 잠금은 별도로 분석합니다.

다음 편은 **Queue 활용**입니다. Producer-consumer, by-value와 by-pointer, backpressure를 다룹니다.

## 관련 항목

- [PRTOS 1-08: Mutex 개념](/blog/embedded/rtos/practical-internals/part1-08-mutex) — semaphore와 다른 소유권 규칙을 정리합니다.
- [PRTOS 3-04: Priority Inversion](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion) — 중간 우선순위 작업이 만드는 대기를 살펴봅니다.
- [PRTOS 3-05: Priority Inheritance](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance) — 상속 우선순위를 커널이 관리하는 과정을 따라갑니다.
- [PRTOS 3-10: Deadlock](/blog/embedded/rtos/practical-internals/part3-10-deadlock) — 여러 잠금을 함께 잡는 교착 조건을 분석합니다.
- [9-07: Spinlock vs Mutex](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex) — 인터럽트와 데이터를 나눌 때 어떤 잠금을 쓸지 고릅니다.
