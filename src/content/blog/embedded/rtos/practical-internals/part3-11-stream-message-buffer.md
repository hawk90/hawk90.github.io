---
title: "Stream Buffer와 Message Buffer — FreeRTOS SPSC 계약과 Byte·Message 경계"
slug: "embedded/rtos/practical-internals/part3-11-stream-message-buffer"
date: 2026-05-06T09:32:00
description: "UART 버퍼가 한 번 넘친 뒤로 명령이 모두 깨지고 돌아오지 않습니다. 바이트만 넘기는 stream buffer와 경계를 지키는 message buffer를 같은 입력으로 비교하고, 프레임을 다시 맞추는 법과 trigger, 0을 돌려주는 receive를 다룹니다."
series: "Practical RTOS Internals"
seriesOrder: 32
tags: [stream-buffer, message-buffer, freertos, ipc, lock-free, spsc]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **stream buffer는 바이트를, message buffer는 메시지를 통째로 넘깁니다.** 보내는 쪽이 메시지의 끝을 알면 message buffer가 쉽습니다. 바이트만 안다면 stream buffer를 쓰고, 받는 쪽이 메시지의 시작을 스스로 찾아야 합니다. 둘 다 넣는 쪽 하나와 꺼내는 쪽 하나만 있을 때 안전합니다.

## 어떤 문제를 푸는가

UART로 8바이트짜리 명령이 이어서 들어옵니다. 인터럽트가 받은 바이트를 stream buffer에 넣고, 해석 task가 8바이트씩 꺼내 명령으로 처리합니다. 잘 돌다가 어느 날 **한 번 버퍼가 넘쳤고, 그 뒤로는 모든 명령의 체크섬이 틀립니다.** 부하가 사라져도 돌아오지 않고, 다시 켜야 낫습니다. 어떤 날은 넘쳐도 멀쩡합니다.

[1-09](/blog/embedded/rtos/practical-internals/part1-09-queues)의 큐는 크기가 정해진 항목을 하나씩 넘깁니다. 하나를 잃으면 그 항목만 없어집니다. 바이트의 흐름은 다릅니다. 하나를 잃으면 **그 뒤의 경계가 전부 밀립니다.** 이 글은 같은 입력을 네 가지 방법으로 받아 고장을 재현하고, 두 버퍼 가운데 무엇을 고를지 정합니다. 커널은 FreeRTOS V11.2.0이고 줄 번호도 그 버전입니다.

## 두 버퍼가 약속하는 것

| | stream buffer | message buffer |
|---|---|---|
| 넣는 것 | 바이트 몇 개든 | 메시지 하나 |
| 자리가 모자라면 | 들어가는 만큼만 넣음 | 하나도 넣지 않고 0 |
| 꺼내는 것 | 있는 만큼, 받는 버퍼의 크기까지 | 메시지 하나 |
| 받는 버퍼가 작으면 | 들어가는 만큼만 꺼냄 | 0을 돌려주고 메시지는 남음 |
| 추가로 드는 메모리 | 없음 | 메시지마다 길이 값. 32비트 MCU에서 4바이트 |
| 넣는 쪽과 꺼내는 쪽 | 하나씩 | 하나씩 |

message buffer는 stream buffer 위에 만든 것입니다. 메시지 앞에 길이를 적어 넣고, 꺼낼 때 길이를 먼저 읽습니다. 길이 값의 타입은 `configMESSAGE_BUFFER_LENGTH_TYPE`이고 기본값은 `size_t`입니다. 메시지가 항상 65,535바이트 이하라면 `FreeRTOSConfig.h`에서 `uint16_t`로 바꿔 메시지마다 2바이트를 아낄 수 있습니다.

## 한 번 넘친 뒤 돌아오지 않습니다

명령 하나는 이렇게 생겼습니다. 24개를 이어서 보냅니다.

| 바이트 | 0 | 1 | 2~6 | 7 |
|---|---|---|---|---|
| 내용 | 시작 표시 `0xA5` | 번호 1~24 | 데이터 | 앞 7바이트의 합 |

수신 인터럽트는 명령의 경계를 모르므로 바이트를 3, 5, 8, 1, 7, 6, 10개씩 묶음으로 넘깁니다. DMA나 FIFO로 받을 때 흔한 모양입니다. 버퍼는 40바이트로 명령 다섯 개가 들어가고, 해석 task는 명령을 다섯 개 받은 뒤 한 번 오래 밀려 묶음 11개가 오는 동안 돌지 못합니다. 받는 방법은 넷입니다.

| 이름 | 받는 방법 |
|---|---|
| `once` | receive 한 번이 명령 하나라고 생각함 |
| `collect` | 8바이트가 모일 때까지 되풀이해 받음 |
| `resync` | 8바이트를 모으고, 틀리면 다음 `0xA5`를 찾아 거기서부터 다시 모음 |
| `message` | 인터럽트 쪽에서 8바이트를 모아 message buffer에 넣음 |

PC에서 FreeRTOS의 POSIX 포트로 돌렸습니다. 수신 인터럽트의 자리에는 우선순위가 가장 높은 송신 task를 썼습니다. `good` 뒤가 제대로 받은 번호이고, `rejected`는 체크섬이나 길이가 틀려 버린 횟수입니다.

```text
once     good 2 7 12 17 22
         lost 0 bytes 0 frames, rejected 30
collect  good 1 2 3 4 5 6 7 8 9 10
         lost 17 bytes 0 frames, rejected 11
resync   good 1 2 3 4 5 6 7 8 9 10 14 15 16 17 18 19 20 21 22 23 24
         lost 17 bytes 0 frames, rejected 1
message  good 1 2 3 4 5 6 7 8 13 14 15 16 17 18 19 20 21 22 23 24
         lost 0 bytes 4 frames, rejected 0
```

**`once`는 하나도 잃지 않았는데 대부분을 버렸습니다.** stream buffer는 receive를 부른 때에 있는 만큼을 돌려줍니다. 묶음이 우연히 8바이트 경계와 맞은 다섯 개만 살았습니다. 책상에서 명령을 하나씩 천천히 보내면 늘 8바이트가 한 번에 오므로 이 실수가 보이지 않습니다.

**`collect`가 처음의 장비입니다.** 10번까지 받고 17바이트를 잃은 뒤로는 하나도 맞지 않습니다. 17은 명령 두 개와 1바이트입니다. 13번 명령이 첫 바이트 없이 들어왔고, 그때부터 8바이트씩 자르는 자리가 한 칸씩 밀렸습니다.

![버퍼에 13번 프레임의 7바이트 뒤로 14번과 15번이 이어진 모습. collect는 앞에서부터 8바이트씩 잘라 두 번 모두 틀리고 계속 어긋남. resync는 첫 8바이트가 틀리자 14번의 A5부터 다시 잘라 14번과 15번을 맞게 받음](/images/blog/rtos/diagrams/part3-11-shifted-frames.svg)

"어떤 날은 멀쩡한" 까닭도 여기 있습니다. 잃은 바이트가 마침 8의 배수이면 경계가 밀리지 않습니다. 해석 task가 밀린 동안의 묶음을 11개에서 12개로 바꾸자 24바이트를 잃었고, `collect`도 14번부터 정상으로 돌아왔습니다. 넘치는 시험을 한 번 해서 통과했다고 안심할 수 없습니다.

## 고치는 방법은 둘입니다

### 받는 쪽이 시작을 다시 찾기

`resync`는 명령이 틀리면 8바이트를 다 버리지 않습니다. 한 바이트만 버리고, 남은 것에서 다음 `0xA5`를 찾습니다.

```c
while (n < FRAME) n += xStreamBufferReceive(sb, f + n, FRAME - n, portMAX_DELAY);
if (valid(f)) { check(f); n = 0; return; }
rejected++;
do memmove(f, f + 1, --n); while (n > 0 && f[0] != START);
```

이 방법에는 **시작 표시와 체크섬이 모두** 필요합니다. 데이터에도 `0xA5`가 나올 수 있으므로 시작 표시만으로는 가짜 시작을 거르지 못합니다. 8비트 합은 어긋난 자리에서도 우연히 맞을 수 있으니, 잘못 받으면 위험한 명령이라면 CRC(Cyclic Redundancy Check)를 씁니다. 길이가 매번 다른 프로토콜은 길이 값이 깨지면 없는 바이트를 오래 기다리게 됩니다. 길이에 상한을 두고, 정한 시간 안에 다 오지 않으면 처음부터 다시 찾습니다.

프로토콜을 바꿀 수 있다면 경계 바이트가 데이터에 나오지 않게 바꿔 보내는 방법이 더 간단합니다. [SLIP(Serial Line IP)](https://www.rfc-editor.org/rfc/rfc1055)은 메시지 끝에 `0xC0`을 보내고, 데이터에 `0xC0`이 있으면 `0xDB`로 시작하는 두 바이트로 바꿔 보냅니다. 데이터에 있는 `0xDB`도 같은 방법으로 두 바이트가 됩니다. 받는 쪽은 다음 `0xC0`까지만 버리면 다시 맞습니다. 메시지 안의 바이트를 잃은 것은 알 수 없으므로 체크섬은 그대로 필요합니다.

### 경계를 아는 쪽이 통째로 넣기

`message`는 메시지를 넣거나 못 넣거나 둘 중 하나입니다. 네 개를 잃었지만 나머지는 저절로 맞습니다. 해석하는 쪽도 receive 한 번으로 끝납니다. 대신 두 가지를 봐야 합니다.

- **보내는 쪽이 경계를 정말 아는가.** 무선 칩이 패킷 단위로 주거나, UART의 idle 인터럽트로 명령 사이의 빈틈을 알 수 있을 때 맞습니다. 위의 실험은 인터럽트까지는 한 바이트도 잃지 않는다고 두고 8개씩 셌습니다. 수신 레지스터에서 바이트를 잃는다면([1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)) 이번에는 인터럽트 쪽에서 똑같이 밀립니다.
- **메모리가 더 듭니다.** 8바이트 명령마다 길이 4바이트가 붙어 40바이트에 다섯 개가 아니라 세 개가 들어갑니다. 그래서 `resync`보다 하나를 더 잃었습니다. 메시지가 짧을수록 손해가 큽니다.

경계가 맞아도 **내용이 맞는 것은 아닙니다.** message buffer가 아는 길이는 보내는 쪽이 넣은 바이트 수뿐입니다. 메시지 안에 길이 값이 따로 있다면 받은 길이와 비교합니다. 받은 배열을 구조체 포인터로 바꿔 읽으면 정렬, 빈칸(padding), 바이트 순서가 상대와 같다고 가정하게 되므로 한 바이트씩 읽습니다. 다음은 번호 2바이트, 길이 2바이트를 큰 자리부터 보내는 형식의 머리말을 읽는 함수입니다.

```c title="command-header.c"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
bool command_header(const uint8_t *p, size_t n,
                    uint16_t *id, size_t *payload_size) {
    if (p == NULL || id == NULL || payload_size == NULL || n < 4)
        return false;
    size_t length = ((size_t)p[2] << 8) | p[3];
    if (length != n - 4) return false;
    *id = (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
    *payload_size = length;
    return true;
}
```

정상 메시지, 길이 값이 실제보다 큰 메시지, 머리말보다 짧은 메시지를 넣으면 이렇게 나옵니다.

```text
command_header(valid 6 bytes) -> 1 id=0x1234 payload=2
command_header(len field 5, only 1 byte payload) -> 0
command_header(3 bytes) -> 0
```

## 0을 돌려주는 receive

`portMAX_DELAY`로 기다렸으니 돌아왔다면 데이터가 있다고 생각하기 쉽습니다. 이 두 버퍼에서는 아닙니다. 다음은 64바이트 message buffer로 확인한 결과입니다. 길이 값을 4바이트로 맞춰 빌드했습니다.

```text
room 64, one 8-byte message: free 52
receive into 4 bytes, wait forever: 0 0 0, at once
next message is 8 bytes
receive into 70 bytes: 8
send 61 bytes, wait forever: 0; send 60 bytes: 60
```

둘째 줄이 위험합니다. 8바이트 메시지를 4바이트 버퍼로 받으려 하자 기다리지 않고 0이 돌아왔고, 메시지는 그대로 남았습니다. 이것을 `for (;;)` 안에서 부르면 **해석 task가 한 번도 자지 않고 돌아** 우선순위가 낮은 task가 모두 멈춥니다. 버퍼는 곧 가득 차고 새 메시지도 못 들어옵니다. 받는 버퍼는 가장 긴 메시지에 맞추고, 0이 돌아오면 `xMessageBufferNextLengthBytes()`로 다음 메시지의 길이를 확인합니다.

보낼 때도 같습니다. 61바이트에 길이 4바이트를 더하면 빈 버퍼에도 들어가지 않습니다. 커널은 이때 기다려도 소용없다고 보고 곧바로 0을 돌려줍니다. `portMAX_DELAY`를 줬으니 반드시 들어갔다고 여기면 큰 메시지만 조용히 사라집니다.

## trigger는 깨우는 양입니다

stream buffer를 만들 때 두 번째 인자가 trigger입니다. **비어 있는 버퍼를 기다리며 자는 task를, 몇 바이트가 모였을 때 깨울지**를 정합니다. 10 tick마다 한 바이트씩 다섯 개를 보내며 해석 task가 언제 몇 바이트를 받는지 적었습니다.

```text
trigger 1, wait 1000
    1 bytes at 10 1 bytes at 20 1 bytes at 30 1 bytes at 40 1 bytes at 50
trigger 4, wait 1000
    4 bytes at 40
trigger 4, wait 23
    2 bytes at 23 2 bytes at 46 1 bytes at 69 0 bytes at 92
trigger 4, wait 1000, someone notifies the reader at 5
    0 bytes at 5 4 bytes at 40
batching, trigger 4, wait 1000
    0 bytes at 40 5 bytes at 50
```

trigger를 4로 올리자 깨어나는 횟수가 다섯 번에서 한 번으로 줄었습니다. 그런데 **마지막 다섯 번째 바이트는 받지 못했습니다.** 네 바이트가 모이지 않았기 때문입니다. 1000 tick이 지나야 나옵니다. 명령의 끝이 trigger의 배수가 아니면 마지막 조각이 이렇게 남습니다. 셋째 결과처럼 기다리는 시간을 짧게 주면 trigger에 못 미쳐도 그때까지 온 것을 받습니다. 그래서 기다리는 시간은 "마지막 조각이 늦어도 되는 시간"으로 정합니다.

trigger는 최소로 받는 양이 아닙니다. 버퍼에 이미 한 바이트라도 있으면 바로 돌아옵니다. 모자라면 더 받는 반복문은 trigger와 상관없이 필요합니다.

마지막은 V11.1.0에서 더해진 **stream batching buffer**(`xStreamBatchingBufferCreate()`)입니다. 데이터가 있어도 trigger를 넘을 때까지 기다리는 종류입니다. 네 바이트가 모이자 깨어났지만 0을 받았습니다. 깨우는 조건은 trigger **이상**이고([`stream_buffer.c` 922행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/stream_buffer.c#L922), 아래 줄 번호도 같은 파일) 읽는 조건은 trigger **초과**이기(1142행) 때문입니다. 네 바이트는 남아 있다가 다섯 번째가 온 뒤 함께 나왔습니다. 여기서도 0을 처리해야 합니다.

## 넣는 쪽도 꺼내는 쪽도 하나여야 합니다

큐는 복사하는 동안 인터럽트를 막습니다. stream buffer는 막지 않습니다. 넣는 쪽은 `xHead`만, 꺼내는 쪽은 `xTail`만 고치므로 둘이 동시에 움직여도 서로의 값을 망가뜨리지 않습니다. 그래서 큰 덩어리를 넘겨도 다른 인터럽트가 늦어지지 않습니다. 잠드는 순간과 깨우는 순간에만 짧게 막습니다.

이렇게 넣는 쪽과 꺼내는 쪽이 하나씩이라고 정한 구조를 SPSC(Single-Producer, Single-Consumer)라고 부릅니다. 그 대신 넣는 쪽이 둘이면 깨집니다. 넣는 함수는 `xHead`를 읽고, 복사하고, 다 끝난 뒤 `xHead`를 고칩니다(1046행). 로그 task가 복사하는 도중에 인터럽트가 같은 버퍼에 넣으면 둘 다 같은 자리에 쓰고, 나중에 끝난 쪽의 값으로 `xHead`가 덮입니다. 헤더의 [설명](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/stream_buffer.h#L36-L49)은 넣는 쪽이 여럿이면 호출을 하나씩 하라고 적고, 한 방법으로 critical section 안에서 기다리는 시간 0으로 부르기를 듭니다. 인터럽트도 넣는 쪽이라면 mutex로는 막을 수 없으므로 이 방법을 쓰거나, 넣는 쪽마다 버퍼를 따로 둡니다. 여럿이 보내야 하고 항목의 크기가 일정하다면 큐가 낫습니다.

기다리는 task를 적는 자리도 하나뿐입니다. 두 번째 task가 같은 버퍼를 기다리면 `configASSERT`에 걸리고(1107행), assert를 끄면 먼저 기다리던 task의 자리를 덮어써 깨어나지 못할 수 있습니다.

깨울 때는 큐의 대기 목록 대신 **task notification**을 씁니다. task마다 있는 알림 칸 가운데 0번이 기본값입니다. 앞의 넷째 결과가 그 부작용입니다. 해석 task가 버퍼를 기다리는데 다른 코드가 `xTaskNotifyGive()`로 같은 칸에 알리자, 버퍼에 아무것도 없는데 5 tick에 깨어나 0을 받았습니다. 이때 몇 바이트라도 있었다면 trigger에 못 미쳐도 그만큼을 받습니다. 한 task가 두 가지를 다 쓰려면 알림 칸을 나눕니다. `configTASK_NOTIFICATION_ARRAY_ENTRIES`를 2 이상으로 하고, 만든 직후 `vStreamBufferSetStreamBufferNotificationIndex()`로 버퍼가 쓸 칸을 바꿉니다. 이 함수는 V11.1.0부터 있습니다.

## 인터럽트에서 넣기

인터럽트에서는 `FromISR`이 붙은 함수를 씁니다. 돌려받은 바이트 수가 보낸 수보다 작으면 나머지는 들어가지 않은 것이므로 셉니다. 이 수가 0이 아닌 날이 경계가 밀렸을 수 있는 날입니다.

```c
BaseType_t woken = pdFALSE;
lost_bytes += n - xStreamBufferSendFromISR(sb, p, n, &woken);
portYIELD_FROM_ISR(woken);
```

함수가 돌아왔을 때 복사는 끝나 있습니다. DMA가 채운 버퍼를 넘겼다면 그 뒤에 다시 써도 됩니다.

버퍼의 크기는 [1-09의 계산](/blog/embedded/rtos/practical-internals/part1-09-queues#길이는-받는-쪽이-쉬는-가장-긴-시간으로-정합니다)과 같습니다. 해석 task가 가장 오래 못 도는 시간에 들어올 바이트 수입니다. 115200 baud라면 1 ms에 11.5바이트이므로 20 ms를 버티려면 231바이트가 필요합니다. message buffer라면 그 시간에 올 메시지 수마다 4바이트를 더합니다.

## 무엇을 고를까

| 상황 | 고를 것 |
|---|---|
| 넣는 쪽이 메시지의 끝을 알고, 길이가 매번 다름 | message buffer |
| 넣는 쪽은 바이트만 알고, 해석은 task가 함 | stream buffer와 다시 맞추기 |
| 크기가 같은 작은 항목 | [큐](/blog/embedded/rtos/practical-internals/part1-09-queues) |
| 넣는 task나 인터럽트가 여럿 | 큐. 또는 넣는 쪽마다 버퍼 하나 |
| 한 덩어리가 수백 바이트 이상 | 버퍼 풀과 포인터 큐([4-05](/blog/embedded/rtos/practical-internals/part4-05-memory-pool)) |

고장이 났을 때는 증상에서 거꾸로 찾습니다.

| 증상 | 볼 것 | 고칠 것 |
|---|---|---|
| 처음부터 가끔만 맞음. 잃은 바이트 0 | receive가 돌려준 길이 | 필요한 만큼 모일 때까지 받기 |
| 한 번 넘친 뒤 계속 틀림 | 잃은 바이트 수, 첫 바이트가 시작 표시인지 | 다시 맞추기. 넘친 원인은 크기 계산으로 |
| 해석 task가 CPU를 다 씀 | receive가 0을 되풀이하는지, 다음 메시지의 길이 | 받는 버퍼를 가장 긴 메시지에 맞춤 |
| 긴 메시지만 안 옴 | send의 반환값. 길이에 4를 더한 값과 버퍼의 크기 | 버퍼를 키움 |
| 마지막 몇 바이트가 늦게 옴 | trigger와 기다리는 시간 | 기다리는 시간을 줄이거나 trigger를 1로 |
| 이유 없이 깨어나 0을 받음 | 같은 task에 알림을 보내는 코드, batching buffer인지 | 알림 칸을 나눔. 0이면 다시 받기 |

둘째 줄에서 잃은 바이트가 0인데도 틀리기 시작했다면 버퍼 앞을 봅니다. UART의 overrun 표시가 켜졌는지 확인합니다. 넣는 쪽이 둘이 되지 않았는지도 봅니다.

## 정리

- 처음의 장비는 17바이트를 잃고 한 바이트가 밀렸습니다. 잃은 양이 명령 길이의 배수이면 티가 나지 않으므로, 넘치는 시험은 잃는 양을 바꿔 가며 합니다.
- 경계를 아는 쪽이 있으면 그쪽이 메시지로 넣습니다. 없으면 시작 표시와 체크섬으로 받는 쪽이 찾습니다.
- 받은 길이와 넣은 길이를 늘 확인합니다. `portMAX_DELAY`를 줘도 0이 돌아오는 경우가 넷 있었습니다. 받는 버퍼가 작을 때, 메시지가 버퍼보다 클 때, 다른 알림이 왔을 때, batching buffer가 trigger와 같은 양에서 깨어났을 때입니다.

다음 [4-01 실시간 메모리 요구사항](/blog/embedded/rtos/practical-internals/part4-01-realtime-memory)부터는 이런 버퍼를 어디서 잡을지, 곧 메모리를 다룹니다.

## 직접 돌려 보기

새 폴더에 `frames.c`와 `edges.c`, [1-06의 `build.sh`와 커널 소스](/blog/embedded/rtos/practical-internals/part1-06-sync-basics#직접-돌려-보기), [3-07의 `FreeRTOSConfig.h`](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)를 둡니다. PC의 `size_t`는 8바이트라서 길이 값을 MCU와 같은 4바이트로 맞춥니다. `STALL=12`가 우연히 맞는 경우입니다.

```bash
OPT="-DINCLUDE_xTaskDelayUntil=1"
LEN4="-DconfigMESSAGE_BUFFER_LENGTH_TYPE=uint32_t"
sh build.sh $OPT $LEN4 frames.c k/stream_buffer.c -o frames
for how in once collect resync message; do ./frames $how; done

sh build.sh $OPT $LEN4 -DSTALL=12 frames.c k/stream_buffer.c -o frames
./frames collect

sh build.sh $OPT $LEN4 edges.c k/stream_buffer.c -o edges && ./edges
```

<details>
<summary>frames.c 전체</summary>

```c title="frames.c"
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "stream_buffer.h"
#include "message_buffer.h"

#ifndef STALL
#define STALL 11                                   /* pieces that arrive while the parser cannot run */
#endif

enum { FRAME = 8, FRAMES = 24, ROOM = 40, START = 0xA5 };
/* START, sequence number, five data bytes, sum of the first seven */

static const char *how;
static StreamBufferHandle_t sb;
static MessageBufferHandle_t mb;
static unsigned lost_bytes, lost_frames, rejected, count;
static uint8_t good[FRAMES];
static volatile unsigned pieces;

static void make(uint8_t *f, uint8_t seq)
{
    f[0] = START; f[1] = seq; f[7] = 0;
    memset(f + 2, 0x10, 5);
    for (int i = 0; i < 7; i++) f[7] += f[i];
}
static bool valid(const uint8_t *f)
{
    uint8_t sum = 0;
    for (int i = 0; i < 7; i++) sum += f[i];
    return f[0] == START && f[7] == sum;
}
static void check(const uint8_t *f)
{
    if (valid(f)) good[count++] = f[1]; else rejected++;
}

/* ---- the UART side: bytes come in pieces that ignore the frame edges ---- */
static void bytes_arrived(const uint8_t *p, size_t n)
{
    static uint8_t frame[FRAME];
    static size_t have;
    if (strcmp(how, "message")) {
        lost_bytes += n - xStreamBufferSend(sb, p, n, 0);
        return;
    }
    for (size_t i = 0; i < n; i++) {               /* nothing is lost up to here */
        frame[have++] = p[i];
        if (have == FRAME) {
            have = 0;
            if (xMessageBufferSend(mb, frame, FRAME, 0) != FRAME) lost_frames++;
        }
    }
}
static void uart(void *arg)                        /* priority 3, stands in for the interrupt */
{
    static const uint8_t piece[] = { 3, 5, 8, 1, 7, 6, 10 };
    static uint8_t wire[FRAMES * FRAME];
    size_t at = 0;
    TickType_t next = xTaskGetTickCount();
    (void)arg;
    for (int i = 0; i < FRAMES; i++) make(wire + i * FRAME, (uint8_t)(i + 1));
    for (int i = 0; at < sizeof wire; i++) {
        size_t n = piece[i % sizeof piece];
        if (n > sizeof wire - at) n = sizeof wire - at;
        bytes_arrived(wire + at, n);
        pieces++;
        at += n;
        vTaskDelayUntil(&next, 4);
    }
    vTaskSuspend(NULL);
}

/* ---- the task side ---- */
static void once(void)                             /* one receive is taken for one frame */
{
    uint8_t f[FRAME] = { 0 };
    if (xStreamBufferReceive(sb, f, FRAME, portMAX_DELAY) == FRAME) check(f); else rejected++;
}
static void collect(void)                          /* wait until eight bytes are here */
{
    uint8_t f[FRAME];
    size_t n = 0;
    while (n < FRAME) n += xStreamBufferReceive(sb, f + n, FRAME - n, portMAX_DELAY);
    check(f);
}
static void resync(void)                           /* on a bad frame, move by one byte */
{
    static uint8_t f[FRAME];
    static size_t n;
    while (n < FRAME) n += xStreamBufferReceive(sb, f + n, FRAME - n, portMAX_DELAY);
    if (valid(f)) { check(f); n = 0; return; }
    rejected++;
    do memmove(f, f + 1, --n); while (n > 0 && f[0] != START);
}
static void message(void)
{
    uint8_t f[FRAME];
    if (xMessageBufferReceive(mb, f, sizeof f, portMAX_DELAY) == FRAME) check(f); else rejected++;
}
static void parser(void *arg)                      /* priority 2 */
{
    void (*step)(void) = !strcmp(how, "once") ? once : !strcmp(how, "collect") ? collect
                       : !strcmp(how, "resync") ? resync : message;
    bool stalled = false;              /* it is kept away once, after five good frames */
    (void)arg;
    for (;;) {
        step();
        if (count == 5 && !stalled) {
            stalled = true;
            for (unsigned until = pieces + STALL; pieces < until; ) vTaskDelay(1);
        }
    }
}

static void report(void *arg)                      /* priority 4 */
{
    (void)arg;
    vTaskDelay(300);
    taskENTER_CRITICAL();
    printf("%-8s good", how);
    for (unsigned i = 0; i < count; i++) printf(" %u", good[i]);
    printf("\n         lost %u bytes %u frames, rejected %u\n", lost_bytes, lost_frames, rejected);
    fflush(stdout);
    _Exit(0);
}
int main(int argc, char **argv)
{
    how = argc > 1 ? argv[1] : "resync";
    sb = xStreamBufferCreate(ROOM, 1);
    mb = xMessageBufferCreate(ROOM);
    configASSERT(sb != NULL && mb != NULL);
    BaseType_t ok = xTaskCreate(uart, "uart", 1024, NULL, 3, NULL);
    ok &= xTaskCreate(parser, "parser", 1024, NULL, 2, NULL);
    ok &= xTaskCreate(report, "report", 1024, NULL, 4, NULL);
    configASSERT(ok == pdPASS);
    vTaskStartScheduler();
    return 1;
}
```

</details>

<details>
<summary>edges.c 전체</summary>

```c title="edges.c"
#include <stdio.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"
#include "stream_buffer.h"
#include "message_buffer.h"

static volatile StreamBufferHandle_t sb;           /* the buffer of the current run */
static volatile TickType_t limit;                  /* how long the reader waits */
static struct { unsigned at, n; } wake[32];
static volatile unsigned wakes;
static TickType_t start;

static void reader(void *arg)                      /* priority 3, one per run */
{
    StreamBufferHandle_t mine = arg;
    uint8_t buf[32];
    for (;;) {
        size_t n = xStreamBufferReceive(mine, buf, sizeof buf, limit);
        if (sb != mine) vTaskSuspend(NULL);        /* this run is over */
        if (wakes < 32) {
            wake[wakes].at = (unsigned)(xTaskGetTickCount() - start);
            wake[wakes].n = (unsigned)n;
        }
        wakes++;
    }
}
static void show(const char *what)
{
    unsigned n = wakes < 32 ? wakes : 32;
    taskENTER_CRITICAL();                          /* one task prints, nothing interrupts it */
    printf("%s\n   ", what);
    for (unsigned i = 0; i < n; i++) printf(" %u bytes at %u", wake[i].n, wake[i].at);
    printf("\n");
    taskEXIT_CRITICAL();
}
static void run(const char *what, StreamBufferHandle_t b, TickType_t wait, int stray)
{
    TaskHandle_t task = NULL;
    TickType_t next = xTaskGetTickCount();
    configASSERT(b != NULL);
    sb = b; limit = wait; wakes = 0; start = next;
    xTaskCreate(reader, "reader", 1024, b, 3, &task);     /* runs now, waits on the empty buffer */
    configASSERT(task != NULL);
    for (int i = 0; i < 5; i++) {                  /* one byte every 10 ticks, from tick 10 */
        uint8_t c = (uint8_t)i;
        if (stray && i == 0) { vTaskDelay(5); xTaskNotifyGive(task); }
        vTaskDelayUntil(&next, 10);
        xStreamBufferSend(b, &c, 1, 0);
    }
    vTaskDelayUntil(&next, 45);
    sb = NULL;
    show(what);
}
static void demo(void *arg)                        /* priority 2 */
{
    uint8_t f[70] = { 0 };
    size_t r[3];
    TickType_t t0;
    (void)arg;

    MessageBufferHandle_t m = xMessageBufferCreate(64);
    configASSERT(m != NULL);
    xMessageBufferSend(m, f, 8, 0);
    printf("room 64, one 8-byte message: free %u\n", (unsigned)xMessageBufferSpacesAvailable(m));
    t0 = xTaskGetTickCount();
    for (int i = 0; i < 3; i++) r[i] = xMessageBufferReceive(m, f, 4, portMAX_DELAY);
    printf("receive into 4 bytes, wait forever: %u %u %u, %s\n", (unsigned)r[0], (unsigned)r[1],
           (unsigned)r[2], xTaskGetTickCount() - t0 > 2 ? "it waited" : "at once");
    printf("next message is %u bytes\n", (unsigned)xMessageBufferNextLengthBytes(m));
    printf("receive into 70 bytes: %u\n", (unsigned)xMessageBufferReceive(m, f, sizeof f, 0));
    r[0] = xMessageBufferSend(m, f, 61, portMAX_DELAY);
    r[1] = xMessageBufferSend(m, f, 60, portMAX_DELAY);
    printf("send 61 bytes, wait forever: %u; send 60 bytes: %u\n", (unsigned)r[0], (unsigned)r[1]);

    run("trigger 1, wait 1000", xStreamBufferCreate(32, 1), 1000, 0);
    run("trigger 4, wait 1000", xStreamBufferCreate(32, 4), 1000, 0);
    run("trigger 4, wait 23", xStreamBufferCreate(32, 4), 23, 0);
    run("trigger 4, wait 1000, someone notifies the reader at 5", xStreamBufferCreate(32, 4), 1000, 1);
    run("batching, trigger 4, wait 1000", xStreamBatchingBufferCreate(32, 4), 1000, 0);
    fflush(stdout);
    taskENTER_CRITICAL();
    _Exit(0);
}

int main(void)
{
    BaseType_t ok = xTaskCreate(demo, "demo", 1024, NULL, 2, NULL);
    configASSERT(ok == pdPASS);
    vTaskStartScheduler();
    return 1;
}
```

</details>

macOS 27.2.1, Apple clang 21.0.0에서 돌렸습니다. `frames`는 네 방법을 15번씩 되풀이해 같은 결과를 얻었습니다. `edges`의 시각은 PC가 바쁘면 1~2 tick 달라집니다. 넣는 쪽이 둘일 때 깨지는 것은 소스를 따라간 설명이고 재현하지는 않았습니다. 진짜 UART와 인터럽트로는 돌리지 않았습니다.

## 근거 자료

- FreeRTOS V11.2.0 [`stream_buffer.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/stream_buffer.c): 복사, trigger, 깨우는 방법
- FreeRTOS V11.2.0 [`stream_buffer.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/stream_buffer.h), [`message_buffer.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/message_buffer.h): 넣는 쪽과 꺼내는 쪽의 수, 돌려주는 값
- FreeRTOS V11.2.0 [`History.txt`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/History.txt): batching buffer와 알림 칸 변경이 들어온 버전

## 관련 항목

- [1-09: 큐와 메시지 패싱](/blog/embedded/rtos/practical-internals/part1-09-queues) — 크기가 같은 항목을 넘길 때와 길이 계산
- [3-07: Queue 내부 구현](/blog/embedded/rtos/practical-internals/part3-07-queue-impl) — 여러 task가 기다릴 수 있는 대기 목록
- [3-09: ISR-Safe API](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api) — `FromISR` 함수와 `woken`
- [Embedded C++ 4-04: Lock-free Container](/blog/embedded/embedded-cpp/part4-04-lock-free-container) — RTOS 없이 넣는 쪽 하나, 꺼내는 쪽 하나인 버퍼를 직접 만들기
