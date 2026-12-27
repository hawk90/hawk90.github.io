---
title: "SystemC TLM 분석 — Transaction-Level Modeling으로 빠른 검증"
slug: "tools/emulation/driver-cosim/chapter05-systemc-tlm"
date: 2026-05-22T09:05:00
description: "빠른 TLM 모델에서 통과한 드라이버를 어디까지 믿을 수 있는지 봅니다. 멀쩡한 드라이버가 시간 초과로 실패하고, 틀린 드라이버가 통과하는 경우를 SystemC와 RTL로 재현합니다."
series: "Driver-RTL Co-simulation"
seriesOrder: 5
tags: [systemc, tlm, virtual-platform, abstraction, vp]
draft: false
topics: ["tools", "tools/emulation"]
---

드라이버 테스트를 RTL 시뮬레이션에서 돌리니 정확하지만 느립니다. 그래서 장치를 간단한 C++ 모델로 바꿨더니 열 배 빨라졌고 테스트도 모두 통과했습니다. **이 통과를 어디까지 믿어도 될까요?**

[3장](/blog/tools/emulation/driver-cosim/chapter03-verilator)과 [4장](/blog/tools/emulation/driver-cosim/chapter04-cocotb)은 신호와 클록 사이클을 하나하나 계산했습니다. 이 장의 **TLM**(Transaction-Level Modeling)은 읽기나 쓰기 한 건을 함수 호출 한 번으로 끝냅니다. 택배에 견주면 트럭의 신호 대기까지 따라가는 대신 "출발하고 10분 뒤 도착"만 적는 방식입니다. 빠른 대신 적지 않은 것은 알 수 없습니다.

드라이버 하나를 두 모델과 RTL에 차례로 붙여 봅니다. 그러면 모델이 거짓말을 하는 두 가지 경우를 만나게 됩니다. 멀쩡한 드라이버를 틀렸다고 하는 경우와, 틀린 드라이버를 맞다고 하는 경우입니다.

실행 환경은 SystemC 3.0.3, Verilator 5.054, macOS 27.2.1(Apple M2 Pro, clang 21)입니다. 코드는 [전체 코드](#전체-코드)에 모두 있습니다.

## 시험할 장치와 드라이버

장치는 데이터를 처리하는 작은 가속기입니다. 레지스터는 셋입니다.

| 주소 | 이름 | 뜻 |
| --- | --- | --- |
| `0x0` | `LEN` | 처리할 길이. 한 개에 10 ns |
| `0x4` | `CTRL` | 1을 쓰면 시작 |
| `0x8` | `STATUS` | 비트 0은 완료(`DONE`), 비트 1은 설정 중(`CFG_BUSY`) |

드라이버는 길이 500을 쓰고 시작시킨 뒤 `DONE`이 켜질 때까지 상태를 읽습니다. 일은 5 μs 걸리고, 8 μs가 지나면 포기합니다. 레지스터를 한 번 읽거나 쓰는 데는 10 ns가 듭니다.

```cpp
access(tlm::TLM_WRITE_COMMAND, LEN, 500);          // 500 cycles of 10 ns = 5 us
access(tlm::TLM_WRITE_COMMAND, CTRL, START);
const sc_core::sc_time begin = qk.get_current_time();
while (!(access(tlm::TLM_READ_COMMAND, STATUS) & DONE))
  if (qk.get_current_time() - begin > limit) return false;
```

## 읽기 한 번이 함수 호출 한 번

TLM 모델은 **SystemC**로 씁니다. 새 언어가 아니라, 하드웨어처럼 동시에 움직이는 것을 C++로 흉내 내는 라이브러리입니다. IEEE 1666 표준이고, 여기에 TLM-2.0이라는 버스 규약이 함께 들어 있습니다. 이 장에서 쓰는 말은 여섯 개입니다.

| 이름 | 하는 일 |
| --- | --- |
| `SC_MODULE` | 부품 하나. Verilog의 `module`에 해당 |
| `SC_THREAD` | 부품 안에서 도는 일. `wait()`로 시간을 보냄 |
| `sc_event` | 다른 일을 깨우는 신호 |
| socket | 요청을 보내는 쪽(initiator)과 받는 쪽(target)을 잇는 연결 |
| `tlm_generic_payload` | 요청 한 건. 읽기인지 쓰기인지, 주소, 데이터, 결과를 담음 |
| `b_transport` | 요청을 넘기는 함수. 돌아오면 처리가 끝난 것 |

드라이버가 `access()`를 부르면 요청에 주소와 값을 담아 `b_transport`를 부릅니다. 장치 모델은 그 안에서 주소를 보고 처리합니다. AXI의 `VALID`와 `READY`는 나오지 않습니다. **빠른 이유도, 버스 규약의 버그를 찾지 못하는 이유도 이것입니다.**

없는 주소를 읽으면 장치는 `TLM_ADDRESS_ERROR_RESPONSE`를 결과에 적습니다. 부른 쪽이 확인하지 않으면 오류는 조용히 사라지므로, 예제의 `access()`는 매번 결과를 보고 오류면 멈춥니다.

### 걸린 시간은 한 번만 센다

`b_transport`에는 `delay`라는 인자가 하나 더 있습니다. "이 일에 이만큼 걸렸다"를 적는 칸입니다. 장치가 시간을 알리는 방법은 둘입니다. `delay`에 더하거나, 직접 `wait()`로 시간을 보냅니다. 둘 다 하면 어떻게 될까요? 10 ns짜리 접근으로 재 봅니다.

```text
$ ./delay
annotate 10 ns
wait     10 ns
both     20 ns
```

같은 시간을 두 번 셌습니다. 에러는 나지 않고 모든 접근이 두 배로 느려질 뿐입니다. 한 프로젝트에서는 한 가지로 정합니다. 이 장은 **`delay`에 더하는 쪽**을 씁니다. 시간을 언제 보낼지 부른 쪽이 정할 수 있어서 빨라집니다.

## 시간을 모아서 보내면 빨라진다

SystemC에서 `wait()`는 비쌉니다. 하던 일을 멈추고 다른 부품들에 차례를 넘겨야 하기 때문입니다. 접근할 때마다 10 ns씩 기다리는 대신, 드라이버가 **자기 시계만 먼저 돌리고** 어느 정도 쌓이면 한꺼번에 기다립니다. 이 한도를 quantum이라고 합니다. SystemC의 `tlm_quantumkeeper`가 계산을 맡습니다.

`./poll time`으로 일을 만 번 시켜 다섯 번씩 쟀습니다.

| quantum | 일 한 번에 기다린 횟수 | 초당 접근 |
| --- | --- | --- |
| 0(매번 기다림) | 502 | 800만~850만 번 |
| 1 μs | 5 | 2,950만~3,160만 번 |

기다린 횟수가 100분의 1로 줄고 약 3.7배 빨라졌습니다. 다른 작업이 도는 PC에서 잰 값이라 속도는 참고만 합니다. 그러면 quantum을 더 키우면 좋지 않을까요?

## 거짓말 1: 멀쩡한 드라이버가 시간 초과

장치 모델을 가장 자연스럽게 쓰면 이렇습니다. 시작 신호를 받은 스레드가 5 μs를 기다렸다가 `done`을 켭니다.

```cpp
void worker() {
  for (;;) {
    wait(start);
    wait(len * 10.0, sc_core::SC_NS);
    done = true;
  }
}
```

quantum만 바꿔 가며 같은 드라이버를 돌립니다. 정답은 5 μs입니다.

```text
$ for q in 0 1000 3000 10000; do ./poll thread $q; done
quantum      0 ns  done 1  timeout 0  last 5010 ns  syncs/job 503
quantum   1000 ns  done 1  timeout 0  last 5990 ns  syncs/job 6
quantum   3000 ns  done 1  timeout 0  last 5990 ns  syncs/job 2
quantum  10000 ns  done 0  timeout 1  last 0 s  syncs/job 0
```

quantum이 0일 때 10 ns가 더 붙은 것은, 장치가 답을 돌려줄 시각이 아니라 불린 시각의 `done`을 보기 때문입니다. 1 μs로 모으니 5.99 μs로 늦게 알아차립니다. 10 μs에서는 **시간 초과로 실패합니다.** 드라이버도 장치도 고치지 않았는데 결과가 바뀌었습니다.

![quantum이 10 μs일 때의 두 시계. 드라이버의 시계는 상태를 읽을 때마다 앞서가 8 μs에서 시간 초과로 판정한다. 장치는 차례를 받지 못해 0 μs에 멈춰 있어, 5 μs에 켜져야 할 완료 신호가 켜지지 않는다](/images/blog/driver-cosim/diagrams/ch05-quantum.svg)

드라이버는 혼자 8 μs까지 갔고, 장치의 스레드는 한 번도 차례를 받지 못했습니다. 이 실패를 보고 드라이버의 제한 시간을 늘리면 엉뚱한 곳을 고치는 것입니다.

큰 quantum에서 통과했다고 괜찮은 것도 아닙니다. 1 μs씩 바꿔 보면 4 μs에서는 통과하고 5 μs에서는 실패하며, 6~8 μs에서는 다시 통과하고 9 μs와 10 μs에서 또 실패합니다. 차례를 넘기는 때가 완료 시각과 우연히 맞았는지에 달려 있습니다.

### 고치기: 물어본 시각을 기준으로 답한다

장치는 드라이버가 몇 시에 물었는지 알 수 있습니다. 지금 시각에 `delay`를 더하면 됩니다. 스레드가 켜 주기를 기다리지 말고, 끝날 시각을 적어 두었다가 비교합니다.

```cpp
const sc_core::sc_time now = sc_core::sc_time_stamp() + delay;
// on START
done_at = now + sc_core::sc_time(len * 10.0, sc_core::SC_NS);
// on a STATUS read
value = now >= done_at ? DONE : 0;
```

```text
$ for q in 0 1000 3000 10000; do ./poll time $q; done
quantum      0 ns  done 1  timeout 0  last 5 us  syncs/job 502
quantum   1000 ns  done 1  timeout 0  last 5 us  syncs/job 5
quantum   3000 ns  done 1  timeout 0  last 5 us  syncs/job 1
quantum  10000 ns  done 1  timeout 0  last 5 us  syncs/job 0
```

어느 quantum에서도 5 μs입니다. 다만 끝날 시각을 미리 알 수 있는 일에만 통합니다. 미리 알 수 없다면 방법이 둘 더 있습니다.

**상태를 읽을 때만 차례를 넘깁니다.** 장치가 답하기 전에 밀린 시간을 실제로 보내면, 스레드가 그 사이에 `done`을 켤 수 있습니다. `delay`를 0으로 되돌리지 않으면 같은 시간을 두 번 셉니다.

```cpp
case STATUS:
  wait(delay);
  delay = sc_core::SC_ZERO_TIME;
```

스레드 방식의 장치에 이 두 줄을 넣으니 quantum 0, 1, 5, 9, 10 μs에서 모두 5 μs가 나왔습니다. 대신 느립니다. quantum 10 μs에서 초당 약 900만 번으로, 시각을 비교하는 방식의 3분의 1에 못 미쳤습니다.

**quantum을 작게 잡습니다.** 인터럽트처럼 드라이버를 깨우는 일이나 다른 CPU가 바꾸는 값은 서로 차례를 넘겨야 보입니다. 늦게 알아차리는 시간은 quantum 하나를 넘지 않으므로, 드라이버의 제한 시간에서 남는 여유보다 작게 합니다. 여기서는 8 μs에서 5 μs를 뺀 3 μs보다 작아야 합니다.

간단한 확인 방법이 있습니다. **quantum을 0으로 놓고 다시 돌립니다.** 결과가 달라지면 드라이버보다 모델의 시간을 먼저 의심합니다.

## 거짓말 2: 틀린 드라이버가 통과

이번에는 반대입니다. 같은 드라이버를 실제 회로인 RTL에 붙입니다. [3장](/blog/tools/emulation/driver-cosim/chapter03-verilator)처럼 Verilator로 C++ 클래스를 만들고, `b_transport` 안에서 클록을 돌립니다.

```cpp
// Run the clock up to the caller's local time, then spend one cycle on the access.
const sc_core::sc_time now = sc_core::sc_time_stamp() + delay;
const uint64_t target = static_cast<uint64_t>(now / sc_core::sc_time(10, sc_core::SC_NS));
while (cycles < target) tick();
```

드라이버는 자기가 부르는 상대가 모델인지 RTL인지 모릅니다. 연결만 바꿔 돌립니다.

```text
$ ./obj_dir/Vaccel tlm old
old driver on tlm: done 1, timeout 0
$ ./obj_dir/Vaccel rtl old
old driver on rtl: done 0, timeout 1
```

모델에서 통과한 드라이버가 RTL에서는 실패합니다. 이번에는 드라이버가 틀렸습니다. 회로는 `LEN`을 받은 뒤 3사이클 동안 설정을 처리하고, **그동안 온 시작 명령을 버립니다.**

```systemverilog
if (write && addr == 4'h4 && wdata[0] && cfg == 0) begin
  left <= len; busy <= 1; done <= 0;
end
```

드라이버는 `LEN` 바로 다음에 시작을 썼습니다. 모델은 이 규칙을 몰라서 그냥 받아 줬습니다. quantum을 0으로 놓아도 드러나지 않습니다. 시간이 거친 것이 아니라 **동작이 빠져 있기** 때문입니다. `CFG_BUSY`가 꺼지기를 기다리게 고치면 양쪽에서 통과합니다.

```text
$ ./obj_dir/Vaccel tlm fixed
fixed driver on tlm: done 1, timeout 0
$ ./obj_dir/Vaccel rtl fixed
fixed driver on rtl: done 1, timeout 0
```

여기서 끝내면 다음 사람이 같은 실수를 해도 모델은 또 통과시킵니다. 그래서 모델에도 규칙을 넣습니다. 넣을 것은 둘입니다. 설정 중에 온 시작은 버리고, **그동안 `STATUS`에 `CFG_BUSY`를 보여 줍니다.** 버리기만 하면 고친 드라이버도 실패합니다. 기다려야 하는지 알 길이 없어서 바로 시작을 쓰기 때문입니다. `device.h`에 `sc_core::sc_time cfg_until;`을 더하고 세 곳을 고칩니다.

```cpp
// LEN write
len = value;
cfg_until = now + sc_core::sc_time(30, sc_core::SC_NS);
// CTRL write: replaces the old condition
if (trans.is_write() && (value & START) && now > cfg_until) {
// STATUS read: after DONE is computed
if (now <= cfg_until) value |= CFG_BUSY;
```

고친 모델로 다시 빌드한 결과입니다. 이제 틀린 드라이버는 RTL이 없어도 걸립니다.

```text
$ ./obj_dir/Vaccel tlm old
old driver on tlm: done 0, timeout 1
$ ./obj_dir/Vaccel tlm fixed
fixed driver on tlm: done 1, timeout 0
```

[전체 코드](#전체-코드)의 `device.h`는 앞의 결과를 재현할 수 있게 고치기 전의 것입니다.

### 빠른 모델과 RTL을 섞는다

블록마다 따로 고를 수 있다는 점이 TLM의 장점입니다. 지금 의심하는 블록만 RTL로 두고 나머지는 모델로 둡니다. 요청의 주소를 보고 나눠 보내는 부품을 가운데에 놓으면 됩니다. 가속기가 두 개 달린 칩이라고 하고, 앞의 것만 RTL로 둡니다.

```cpp
const uint64_t addr = trans.get_address();
if (addr < 0x10) {
  rtl->b_transport(trans, delay);
} else {
  trans.set_address(addr - 0x10);
  model->b_transport(trans, delay);
  trans.set_address(addr);
}
```

뒤쪽 모델에는 자기 시작점부터 센 주소를 주고, 끝나면 원래 주소로 되돌립니다. 고치기 전의 드라이버를 두 블록에 차례로 돌립니다.

```text
$ ./obj_dir/Vaccel block0 old
old driver on block0: done 0, timeout 1
$ ./obj_dir/Vaccel block1 old
old driver on block1: done 1, timeout 0
```

같은 버스 위에서 RTL 블록만 버그를 잡았습니다. **모델로 둔 블록의 통과는 아직 믿을 수 없다**는 뜻이기도 합니다.

섞으면 얼마나 느려질까요? 한쪽만 쓸 때를 재 보면 짐작할 수 있습니다. 고친 드라이버로 일을 만 번 시키면 비용은 이렇습니다. 세 번씩 쟀고, 다른 작업이 많이 도는 PC라서 절댓값보다 비율을 봅니다.

| 상대 | 초당 처리한 일 |
| --- | --- |
| 모델 | 55,547~58,312번 |
| RTL | 5,727~5,896번 |

약 열 배 차이입니다. 회로가 30줄 남짓이라 이 정도이고, 큰 회로에서는 계산할 것이 늘어 더 벌어질 수 있습니다. RTL 쪽은 드라이버가 쉬는 동안에도 클록을 계산합니다.

섞는 자리에서 주의할 점이 있습니다. `b_transport` 안에서 `CFG_BUSY`가 꺼질 때까지 대신 기다려 주면 드라이버의 버그가 다시 숨습니다. 연결 코드는 **실제 버스가 하는 일만** 합니다.

## CPU까지 모델로: virtual platform

지금까지는 드라이버를 C++ 함수로 불렀습니다. CPU와 메모리, 주변 장치까지 모두 모델로 만들면 실제 운영체제와 드라이버 바이너리를 그대로 올릴 수 있습니다. 이런 환경을 virtual platform이라고 합니다.

![virtual platform의 구성. CPU 모델이 드라이버를 실행하고, 읽기와 쓰기는 TLM 버스를 거쳐 UART와 메모리, 가속기 모델로 간다. 가속기만 RTL로 바꿀 수 있다](/images/blog/driver-cosim/diagrams/ch05-virtual-platform.svg)

공개된 예로 AMD(Xilinx)의 [libsystemctlm-soc](https://github.com/Xilinx/libsystemctlm-soc)가 있습니다. QEMU가 CPU를 맡고, 소켓으로 SystemC 쪽의 장치 모델이나 Verilator로 변환한 RTL과 이어집니다. [데모의 설명서](https://github.com/Xilinx/systemctlm-cosim-demo/blob/master/README)는 QEMU에서 리눅스를 띄워 SystemC로 만든 장치를 찾게 하는 순서를 안내합니다. 이 장에서는 실행하지 않았습니다.

RTL이 나오기 전부터 드라이버를 만드는 프로젝트라면 흐름은 이렇습니다.

1. 레지스터 표가 정해지면 기능 모델을 만들고 드라이버의 뼈대를 돌립니다.
2. 운영체제가 필요해지면 virtual platform에 모델을 붙입니다.
3. RTL이 나오면 그 블록만 바꿔 끼우고 같은 테스트를 다시 돌립니다.
4. 결과가 갈리면 사양을 보고 드라이버, 모델, RTL 가운데 틀린 것을 고칩니다. 모델이 틀렸으면 모델에도 반영합니다.

## 무엇을 어디서 믿을까

| 확인하려는 것 | 기능 모델 | 블록만 RTL | 이유 |
| --- | --- | --- | --- |
| 레지스터 주소와 비트, 초기화 순서의 뼈대 | 됨 | 됨 | 모델이 사양을 옳게 옮겼다는 조건에서 |
| 오류 처리, 재시도 같은 드라이버의 논리 | 됨 | 됨 | 모델은 오류를 마음대로 만들 수 있음 |
| 명령 사이에 기다려야 하는 규칙 | 모델에 넣은 것만 | 됨 | 거짓말 2 |
| 제한 시간이 넉넉한지 | 안 됨 | 그 블록의 사이클 수만 | 지연은 사람이 적은 숫자 |
| 버스 신호의 순서 | 안 됨 | 연결 코드가 신호를 직접 만들면 됨 | 다음 장의 BFM |
| 운영체제를 띄우고 오래 돌리기 | 됨 | 느림 | 속도 |

지연을 요청과 응답의 단계로 나눠 더 자세히 흉내 내는 방식도 있습니다. `b_transport`로 한 번에 끝내는 지금 방식을 LT(Loosely-Timed), 나누는 방식을 AT(Approximately-Timed)라고 합니다. AT는 `nb_transport_fw`와 `nb_transport_bw`를 쓰고, 여러 요청이 버스에서 겹치는 효과를 볼 때 고려합니다. 드라이버의 논리를 보는 데는 LT로 시작하면 됩니다.

### 증상에서 원인으로

| 증상 | 먼저 볼 것 | 확인 방법 |
| --- | --- | --- |
| 모델에서만 시간 초과 | 장치가 차례를 받지 못함 | quantum을 0으로 놓고 비교 |
| quantum을 바꾸면 완료 시각이 달라짐 | 장치가 `delay`를 보지 않고 답함 | 물어본 시각과 비교하거나, 답하기 전에 `delay`만큼 기다리게 고침 |
| 모든 접근이 두 배로 느림 | `delay`와 `wait()`를 함께 씀 | 접근 한 번의 시간을 잼 |
| 모델은 통과, RTL은 실패 | 모델에 빠진 규칙 | RTL이 무시한 쓰기가 있는지 파형으로 확인 |
| 레지스터를 읽어도 장치 코드가 불리지 않음 | DMI(Direct Memory Interface)를 허용함 | 레지스터 영역에서는 끔 |
| 바이트가 뒤집힘 | PC와 장치의 바이트 순서가 다름 | `0x11223344`를 써서 바이트마다 비교 |

DMI는 메모리 모델의 포인터를 드라이버 쪽에 통째로 넘겨, 함수 호출도 없이 읽게 하는 빠른 길입니다. 일반 메모리에는 좋지만 레지스터에는 쓰지 않습니다. 레지스터는 읽거나 쓸 때 **장치의 코드가 실행되어야** 하기 때문입니다.

## 정리

- 모델에서 통과했다는 말은 **모델에 넣은 규칙을 지켰다**는 뜻입니다. 넣지 않은 규칙은 시험되지 않습니다.
- 시간을 모아 보내면 빨라지지만, 스레드로 완료를 알리는 모델은 멀쩡한 드라이버를 시간 초과로 만들 수 있습니다. quantum을 0으로 놓고 비교하면 드러납니다.
- 장치는 물어본 시각(`sc_time_stamp() + delay`)을 기준으로 답하게 합니다.
- RTL이 나오면 의심하는 블록만 바꿔 같은 테스트를 돌립니다. 갈린 결과는 모델에도 넣습니다.

다음 장에서는 드라이버의 쓰기 한 번을 실제 버스 신호로 바꾸는 [BFM(Bus Functional Model)](/blog/tools/emulation/driver-cosim/chapter06-bfm)을 만듭니다. 이 장에서 생략한 `VALID`와 `READY`가 돌아옵니다.

## 전체 코드

아래 파일을 한 폴더에 저장하고 `bash build.sh`로 빌드합니다. zsh에서 `source`로 부르면 옵션이 나뉘지 않아 실패합니다. SystemC 3.0과 Verilator가 필요합니다. 실행하기 전에 다음 줄을 입력하면 SystemC의 시작 문구가 나오지 않습니다.

```bash
export SYSTEMC_DISABLE_COPYRIGHT_MESSAGE=1
```

<details>
<summary>드라이버, 장치 모델, RTL과 빌드 스크립트</summary>

```cpp title="driver.h"
// driver.h - the driver under test; it only sees registers
#pragma once
#include <cstdint>
#include <tlm.h>
#include <tlm_utils/simple_initiator_socket.h>
#include <tlm_utils/simple_target_socket.h>
#include <tlm_utils/tlm_quantumkeeper.h>

enum { LEN = 0x0, CTRL = 0x4, STATUS = 0x8 };
enum { START = 1 };                    // CTRL
enum { DONE = 1, CFG_BUSY = 2 };       // STATUS

SC_MODULE(driver) {
  tlm_utils::simple_initiator_socket<driver> socket;
  tlm_utils::tlm_quantumkeeper qk;
  bool wait_config = false;            // poll CFG_BUSY before START
  uint32_t base = 0;                   // where the block sits on the bus
  int jobs = 1, done = 0, timeouts = 0;
  uint64_t accesses = 0, syncs = 0;
  sc_core::sc_time last;               // how long the last job took

  SC_CTOR(driver) : socket("socket") { SC_THREAD(run); }

  uint32_t access(tlm::tlm_command cmd, uint32_t addr, uint32_t value = 0) {
    tlm::tlm_generic_payload trans;
    trans.set_command(cmd);
    trans.set_address(base + addr);
    trans.set_data_ptr(reinterpret_cast<unsigned char*>(&value));
    trans.set_data_length(4);
    trans.set_streaming_width(4);
    trans.set_response_status(tlm::TLM_INCOMPLETE_RESPONSE);
    sc_core::sc_time delay = qk.get_local_time();
    socket->b_transport(trans, delay);
    if (trans.is_response_error()) SC_REPORT_FATAL("driver", trans.get_response_string().c_str());
    qk.set(delay);
    if (qk.need_sync()) { qk.sync(); ++syncs; }
    ++accesses;
    return value;
  }

  bool run_job() {
    const sc_core::sc_time limit(8, sc_core::SC_US);
    access(tlm::TLM_WRITE_COMMAND, LEN, 500);          // 500 cycles of 10 ns = 5 us
    if (wait_config)
      while (access(tlm::TLM_READ_COMMAND, STATUS) & CFG_BUSY) {}
    access(tlm::TLM_WRITE_COMMAND, CTRL, START);
    const sc_core::sc_time begin = qk.get_current_time();
    while (!(access(tlm::TLM_READ_COMMAND, STATUS) & DONE))
      if (qk.get_current_time() - begin > limit) return false;
    last = qk.get_current_time() - begin;
    return true;
  }

  void run() {
    qk.reset();
    for (int i = 0; i < jobs; ++i) {
      if (run_job()) ++done; else ++timeouts;
      qk.sync();
      wait(20, sc_core::SC_US);                        // let a late job finish
      qk.reset();
    }
    sc_core::sc_stop();
  }
};
```

```cpp title="device.h"
// device.h - two functional models of the same accelerator
#pragma once
#include "driver.h"
#include <cstring>

SC_MODULE(device) {
  tlm_utils::simple_target_socket<device> socket;
  bool use_local_time;                 // false: a thread sets DONE, true: compare times
  uint32_t len = 0;
  bool done = false;
  sc_core::sc_time done_at = sc_core::sc_max_time();   // never started
  sc_core::sc_event start;

  device(sc_core::sc_module_name n, bool local) : sc_module(n), socket("socket"), use_local_time(local) {
    socket.register_b_transport(this, &device::b_transport);
    SC_THREAD(worker);
  }

  void worker() {
    for (;;) {
      wait(start);
      wait(len * 10.0, sc_core::SC_NS);
      done = true;
    }
  }

  void b_transport(tlm::tlm_generic_payload& trans, sc_core::sc_time& delay) {
    uint32_t value;
    std::memcpy(&value, trans.get_data_ptr(), 4);
    delay += sc_core::sc_time(10, sc_core::SC_NS);     // one bus access
    const sc_core::sc_time now = sc_core::sc_time_stamp() + delay;
    switch (trans.get_address()) {
    case LEN:
      if (trans.is_write()) len = value;
      break;
    case CTRL:
      if (trans.is_write() && (value & START)) {
        done = false;
        done_at = now + sc_core::sc_time(len * 10.0, sc_core::SC_NS);
        start.notify(delay);
      }
      break;
    case STATUS:
      value = (use_local_time ? now >= done_at : done) ? DONE : 0;
      std::memcpy(trans.get_data_ptr(), &value, 4);
      break;
    default:
      trans.set_response_status(tlm::TLM_ADDRESS_ERROR_RESPONSE);
      return;
    }
    trans.set_response_status(tlm::TLM_OK_RESPONSE);
  }
};
```

```cpp title="poll.cpp"
// poll.cpp - usage: ./poll thread|time QUANTUM_NS [JOBS]
#include "device.h"
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <string>

int sc_main(int argc, char** argv) {
  if (argc < 3) return 2;
  sc_core::sc_report_handler::set_actions(sc_core::SC_INFO, sc_core::SC_DO_NOTHING);
  tlm::tlm_global_quantum::instance().set(sc_core::sc_time(atof(argv[2]), sc_core::SC_NS));
  driver drv("drv");
  device dev("dev", std::string(argv[1]) == "time");
  drv.socket.bind(dev.socket);
  drv.jobs = argc > 3 ? atoi(argv[3]) : 1;
  const auto t0 = std::chrono::steady_clock::now();
  sc_core::sc_start();
  const double wall = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
  std::printf("quantum %6s ns  done %d  timeout %d  last %s  syncs/job %.0f",
              argv[2], drv.done, drv.timeouts, drv.last.to_string().c_str(), double(drv.syncs) / drv.jobs);
  if (drv.jobs > 1) std::printf("  %.1f M accesses/s", drv.accesses / wall / 1e6);
  std::printf("\n");
  return 0;
}
```

```cpp title="delay.cpp"
// delay.cpp - the same 10 ns access, charged in three ways
#include <cstdio>
#include <tlm.h>
#include <tlm_utils/simple_initiator_socket.h>
#include <tlm_utils/simple_target_socket.h>
using namespace sc_core;

SC_MODULE(target) {
  tlm_utils::simple_target_socket<target> socket;
  bool annotate = false, block = false;
  SC_CTOR(target) : socket("socket") { socket.register_b_transport(this, &target::b_transport); }
  void b_transport(tlm::tlm_generic_payload&, sc_time& delay) {
    if (annotate) delay += sc_time(10, SC_NS);
    if (block) wait(sc_time(10, SC_NS));
  }
};

SC_MODULE(initiator) {
  tlm_utils::simple_initiator_socket<initiator> socket;
  target& dev;
  initiator(sc_module_name n, target& t) : sc_module(n), socket("socket"), dev(t) { SC_THREAD(run); }
  void measure(const char* name, bool annotate, bool block) {
    dev.annotate = annotate;
    dev.block = block;
    tlm::tlm_generic_payload trans;
    sc_time delay = SC_ZERO_TIME, begin = sc_time_stamp();
    socket->b_transport(trans, delay);
    wait(delay);
    std::printf("%-8s %s\n", name, (sc_time_stamp() - begin).to_string().c_str());
  }
  void run() {
    measure("annotate", true, false);
    measure("wait", false, true);
    measure("both", true, true);
  }
};

int sc_main(int, char**) {
  target dev("dev");
  initiator init("init", dev);
  init.socket.bind(dev.socket);
  sc_start();
  return 0;
}
```

```systemverilog title="accel.sv"
// accel.sv - the real block: LEN needs 3 cycles, and START is dropped meanwhile
module accel (
  input  logic        clk, rst,
  input  logic        write,
  input  logic [3:0]  addr,
  input  logic [31:0] wdata,
  output logic [31:0] rdata
);
  logic [31:0] len, left;
  logic [1:0]  cfg;
  logic        busy, done;

  assign rdata = (addr == 4'h8) ? {30'b0, cfg != 0, done} : 32'b0;

  always_ff @(posedge clk) begin
    if (rst) begin
      len <= 0; left <= 0; cfg <= 0; busy <= 0; done <= 0;
    end else begin
      if (cfg != 0) cfg <= cfg - 1;
      if (busy) begin
        left <= left - 1;
        if (left == 1) begin busy <= 0; done <= 1; end
      end
      if (write && addr == 4'h0) begin len <= wdata; cfg <= 3; end
      if (write && addr == 4'h4 && wdata[0] && cfg == 0) begin
        left <= len; busy <= 1; done <= 0;
      end
    end
  end
endmodule
```

```cpp title="rtl.cpp"
// rtl.cpp - usage: ./obj_dir/Vaccel tlm|rtl|block0|block1 old|fixed [JOBS]
#include "Vaccel.h"
#include "device.h"
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <string>

SC_MODULE(rtl_device) {
  tlm_utils::simple_target_socket<rtl_device> socket;
  Vaccel rtl;
  uint64_t cycles = 0;

  SC_CTOR(rtl_device) : socket("socket") {
    socket.register_b_transport(this, &rtl_device::b_transport);
    rtl.rst = 1;
    tick();
    rtl.rst = 0;
  }

  void tick() {
    rtl.clk = 0; rtl.eval();
    rtl.clk = 1; rtl.eval();
    ++cycles;
  }

  void b_transport(tlm::tlm_generic_payload& trans, sc_core::sc_time& delay) {
    // Run the clock up to the caller's local time, then spend one cycle on the access.
    const sc_core::sc_time now = sc_core::sc_time_stamp() + delay;
    const uint64_t target = static_cast<uint64_t>(now / sc_core::sc_time(10, sc_core::SC_NS));
    while (cycles < target) tick();
    uint32_t value;
    std::memcpy(&value, trans.get_data_ptr(), 4);
    rtl.addr = trans.get_address();
    rtl.wdata = value;
    rtl.write = trans.is_write();
    rtl.eval();
    if (trans.is_read()) {
      value = rtl.rdata;
      std::memcpy(trans.get_data_ptr(), &value, 4);
    }
    tick();
    rtl.write = 0;
    delay += sc_core::sc_time(10, sc_core::SC_NS);
    trans.set_response_status(tlm::TLM_OK_RESPONSE);
  }
};

// Two accelerators on one bus: 0x00-0x0f is RTL, 0x10-0x1f is the functional model.
SC_MODULE(router) {
  tlm_utils::simple_target_socket<router> in;
  tlm_utils::simple_initiator_socket<router> rtl, model;

  SC_CTOR(router) : in("in"), rtl("rtl"), model("model") {
    in.register_b_transport(this, &router::b_transport);
  }

  void b_transport(tlm::tlm_generic_payload& trans, sc_core::sc_time& delay) {
    const uint64_t addr = trans.get_address();
    if (addr < 0x10) {
      rtl->b_transport(trans, delay);
    } else {
      trans.set_address(addr - 0x10);
      model->b_transport(trans, delay);
      trans.set_address(addr);
    }
  }
};

int sc_main(int argc, char** argv) {
  if (argc < 3) return 2;
  sc_core::sc_report_handler::set_actions(sc_core::SC_INFO, sc_core::SC_DO_NOTHING);
  tlm::tlm_global_quantum::instance().set(sc_core::sc_time(1, sc_core::SC_US));
  driver drv("drv");
  std::unique_ptr<device> fast;
  std::unique_ptr<rtl_device> real;
  std::unique_ptr<router> bus;
  const std::string where = argv[1];
  if (where != "tlm") real = std::make_unique<rtl_device>("real");
  if (where != "rtl") fast = std::make_unique<device>("fast", true);
  if (real && fast) {
    bus = std::make_unique<router>("bus");
    drv.socket.bind(bus->in);
    bus->rtl.bind(real->socket);
    bus->model.bind(fast->socket);
    if (where == "block1") drv.base = 0x10;
  } else {
    if (real) drv.socket.bind(real->socket); else drv.socket.bind(fast->socket);
  }
  drv.wait_config = std::string(argv[2]) == "fixed";
  drv.jobs = argc > 3 ? atoi(argv[3]) : 1;
  const auto t0 = std::chrono::steady_clock::now();
  sc_core::sc_start();
  const double wall = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
  std::printf("%s driver on %s: done %d, timeout %d", argv[2], argv[1], drv.done, drv.timeouts);
  if (drv.jobs > 1) std::printf(", %.0f jobs/s", drv.jobs / wall);
  std::printf("\n");
  return 0;
}
```

```bash title="build.sh"
SC=$(brew --prefix systemc)          # or the directory where SystemC is installed
FLAGS="-std=c++17 -O2 -I$SC/include"
LIBS="-L$SC/lib -lsystemc -Wl,-rpath,$SC/lib"
c++ $FLAGS poll.cpp $LIBS -o poll
c++ $FLAGS delay.cpp $LIBS -o delay
verilator --cc --exe --build -O3 -CFLAGS "$FLAGS" -LDFLAGS "$LIBS" \
    -MAKEFLAGS "OPT_FAST=-O2 OPT_SLOW=-O2 OPT_GLOBAL=-O2" accel.sv rtl.cpp > verilator.log
```

</details>

## 1차 자료와 실행 환경

- Accellera SystemC 3.0.3의 헤더: `sysc/kernel/sc_ver.h`(IEEE 1666-2023을 따른다고 적음), `tlm_utils/tlm_quantumkeeper.h`, `tlm_core/tlm_2/tlm_generic_payload/tlm_gp.h`, `tlm_phase.h`, `tlm_2_interfaces/tlm_dmi.h`. 소스는 [accellera-official/systemc](https://github.com/accellera-official/systemc)
- [libsystemctlm-soc README](https://github.com/Xilinx/libsystemctlm-soc), [systemctlm-cosim-demo README](https://github.com/Xilinx/systemctlm-cosim-demo/blob/master/README)

AT 방식과 virtual platform에서의 리눅스 부팅은 실행하지 않았습니다.

## 관련 항목

- [Ch 1: Pre-Silicon Driver Verification](/blog/tools/emulation/driver-cosim/chapter01-why-cosim) — 모델과 RTL을 함께 돌려야 하는 이유
- [Ch 3: Verilator](/blog/tools/emulation/driver-cosim/chapter03-verilator) — RTL을 C++ 클래스로 바꾸는 방법
- [Ch 4: cocotb](/blog/tools/emulation/driver-cosim/chapter04-cocotb) — 신호 수준에서 같은 장치를 시험하기
- [Ch 6: Bus Functional Model](/blog/tools/emulation/driver-cosim/chapter06-bfm) — 함수 호출을 버스 신호로 바꾸기
