---
title: "UVM C Reference Model 통합 — DUT와 황금 모델 비교 검증"
slug: "tools/emulation/driver-cosim/chapter07-uvm-c-model"
date: 2026-05-22T09:07:00
description: "RTL과 C 기준 모델의 결과가 1,000번 모두 같아도 믿을 수 없는 세 가지 경우를 UVM으로 재현합니다. 다르게 나왔을 때 RTL, C 모델, 드라이버 가운데 무엇이 틀렸는지 가리는 방법도 봅니다."
series: "Driver-RTL Co-simulation"
seriesOrder: 7
tags: [uvm, reference-model, dpi-c, scoreboard, single-source]
draft: false
topics: ["tools", "tools/emulation"]
---

RTL이 계산을 옳게 하는지 확인하려고 같은 계산을 C로 한 번 더 만들었습니다. 임의의 입력 1,000개를 양쪽에 넣었더니 결과가 모두 같습니다. **이제 RTL이 맞다고 해도 될까요?** 그리고 하나라도 다르면 어느 쪽을 고쳐야 할까요?

이렇게 정답을 대신 계산해 주는 프로그램을 **기준 모델**(reference model), 또는 황금 모델(golden model)이라고 합니다. 시험에 견주면 모범 답안입니다. 모범 답안이 틀렸거나, 어려운 문제가 빠졌거나, 채점을 아예 하지 않았거나, 엉뚱한 문제를 풀었다면 만점도 의미가 없습니다. 이 장에서는 이 네 경우를 차례로 만들어 보고 하나씩 막습니다.

[5장](/blog/tools/emulation/driver-cosim/chapter05-systemc-tlm)의 가속기를 이어서 씁니다. 6장에서 붙인 AXI4-Lite 포트는 떼고, `write`를 한 사이클 켜면 쓰기가 끝나는 5장의 단순한 포트에 연결합니다. 이 장에서 확인할 것은 버스가 아니라 계산이기 때문입니다. 실행 환경은 Verilator 5.054, UVM 2020.3.1, macOS 27.2.1(Apple M2 Pro, clang 21)입니다. 코드는 [전체 코드](#전체-코드)에 모두 있습니다.

## 시험할 계산

5장의 가속기는 시간만 흉내 냈습니다. 이번에는 실제로 계산을 시킵니다. 숫자 쌍을 받아 곱해서 모두 더하고, 256으로 나눈 값을 돌려줍니다. 레지스터는 하나 늘었습니다.

| 주소 | 이름 | 뜻 |
| --- | --- | --- |
| `0x0` | `LEN` | 숫자 쌍의 개수. 쓰고 나면 3사이클 동안 설정 중 |
| `0x4` | `CTRL` | 1을 쓰면 시작. 설정 중에 쓰면 버려짐 |
| `0x8` | `STATUS` | 비트 0은 완료(`DONE`), 비트 1은 설정 중(`CFG_BUSY`) |
| `0xC` | `DATA`, `RESULT` | 쓰면 숫자 쌍 하나를 넣고, 읽으면 결과를 받음 |

이 예제의 사양은 결과를 이렇게 정합니다.

- 입력은 부호 있는 16비트 정수입니다.
- 256으로 나눈 뒤 가장 가까운 정수로 반올림합니다. **정확히 가운데(.5)이면 0에서 먼 쪽으로** 갑니다. 0.5는 1, -0.5는 -1입니다.
- 16비트에 들어가지 않으면 32767이나 -32768로 자릅니다. 이것을 포화(saturation)라고 합니다.

RTL을 만든 사람과 C 모델을 만든 사람은 반올림을 똑같이 구현했습니다. 128을 더하고 오른쪽으로 8칸 미는, 흔히 쓰는 방법입니다.

```systemverilog
assign rounded = (sum + 128) >>> 8;      // accel.sv
```

```c
return (sum + 128) >> 8;                 // accel_ref.c
```

## UVM이 하는 일

비교를 하려면 입력을 만들고, 버스로 넣고, 결과를 받아 견주는 틀이 필요합니다. **UVM**(Universal Verification Methodology)은 이 틀을 만드는 SystemVerilog 라이브러리입니다. IEEE 1800.2 표준이고, 소스가 공개되어 있습니다. 부품마다 하는 일이 정해져 있어서 하나씩 상속해 채웁니다.

![임의의 입력이 UVM driver와 버스를 거쳐 RTL로 간다. monitor가 버스를 보고 입력과 결과를 scoreboard에 넘기고, scoreboard는 accel_ref.c가 계산한 기댓값과 비교한다. golden.c는 accel_ref.c를 검사하고, 실제 드라이버도 accel_ref.c를 함께 쓴다](/images/blog/driver-cosim/diagrams/ch07-scoreboard.svg)

| 부품 | 이 장의 클래스 | 하는 일 |
| --- | --- | --- |
| sequence | `random_jobs` | 무엇을 시험할지 정함 |
| driver | `accel_driver` | 입력을 레지스터 쓰기로 바꿈 |
| monitor | `accel_monitor` | 버스를 지켜보고 일의 시작과 결과를 알림 |
| scoreboard | `accel_scoreboard` | 기댓값과 결과를 비교 |

표에 없는 이름도 셋 있습니다. sequencer는 sequence가 만든 입력을 driver에 건넵니다. agent는 driver, monitor, sequencer를 한데 묶고, env는 agent와 scoreboard 같은 부품을 담습니다. 이 예제는 부품이 적어 agent와 env 없이 `accel_test`에서 바로 만듭니다.

여기서 driver는 버스에 신호를 넣는 시험 부품입니다. 우리가 만드는 장치 드라이버와 이름만 같습니다. 다만 이 장에서는 장치 드라이버가 할 순서, 곧 `LEN`을 쓰고 기다렸다가 시작시키는 일을 그대로 따라 합니다.

**기준 모델은 UVM에 정해진 부품이 없습니다.** scoreboard가 직접 부르면 됩니다. 둘은 하는 일이 다릅니다.

| | 기준 모델 | scoreboard |
| --- | --- | --- |
| 답하는 질문 | 이 입력의 정답은? | 이 결과가 정답과 같은가? |
| 아는 것 | 계산 규칙 | 작업의 순서와 짝, 비교한 횟수 |
| 이 장의 코드 | `accel_ref.c` | `accel_scoreboard` |

시작할 때 C 모델로 기댓값을 계산해 줄을 세우고, 결과가 오면 맨 앞의 것과 견줍니다.

```systemverilog
function void write_started(job j);
  // ...
  if (accel_ref_dpi(j.a, j.b, sum, y) != 0) `uvm_fatal("REF", "bad argument")
  expected.push_back(y);
  // ...
endfunction

function void write_finished(job j);
  // ...
  want = expected.pop_front();
  if (j.y != want)
    `uvm_error("SB", $sformatf("job %0d: got %0d, expected %0d, previous %0d",
                               compared, j.y, want, previous))
  // ...
endfunction
```

기댓값을 driver가 넘겨준 값이 아니라 **monitor가 버스에서 본 값**으로 계산하는 점이 중요합니다. driver가 숫자를 잘못 넣었다면 그 잘못된 숫자에 맞는 답과 비교해야 RTL을 탓하지 않습니다. 대신 driver의 실수는 가려집니다. 이 문제는 [거짓말 4](#거짓말-4-다른-입력을-시험했다)에서 막습니다.

### C 함수를 부르는 얇은 연결

SystemVerilog에서 C 함수를 부르는 방법은 [2장](/blog/tools/emulation/driver-cosim/chapter02-dpi-c-basics)의 DPI-C입니다. 길이가 정해지지 않은 배열은 포인터가 아니라 핸들(`svOpenArrayHandle`)로 넘어옵니다. 그래서 핸들을 포인터로 바꾸는 함수를 하나 둡니다. 계산하는 C 파일은 SystemVerilog를 몰라도 되고, 드라이버에서도 그대로 쓸 수 있습니다.

```c
int accel_ref_dpi(const svOpenArrayHandle a, const svOpenArrayHandle b,
                  int64_t *sum, int16_t *y) {
    if (svDimensions(a) != 1 || svDimensions(b) != 1 || svSize(a, 1) != svSize(b, 1)) return -1;
    return accel_ref((const int16_t *)svGetArrayPtr(a), (const int16_t *)svGetArrayPtr(b),
                     svSize(a, 1), sum, y);
}
```

`svGetArrayPtr`는 배열이 메모리에 C처럼 이어져 있지 않으면 NULL을 돌려줄 수 있습니다. 이때는 `accel_ref`의 NULL 검사에 걸려 -1이 되고, scoreboard가 `uvm_fatal`로 멈춥니다.

`accel_ref`는 전역 변수나 `static` 변수에 아무것도 남기지 않습니다. 받은 입력만으로 답을 정해야 부르는 순서나 횟수가 바뀌어도 답이 같습니다. 앞 작업의 합이 남는 모델이라면 RTL이 맞아도 비교가 어긋납니다.

다음 두 가지는 빌드에서 막히는 곳입니다.

| 오류 | 원인과 해결 |
| --- | --- |
| `DPI output open array argument 'c' may not be passed a dynamic array or queue` | 크기가 바뀌는 배열을 `output`으로 넘김. 크기를 먼저 잡고 `inout`으로 선언 |
| `Undefined symbols … "_bar"` | Verilator가 `.c`를 C++로 컴파일해 함수 이름이 바뀜. 선언을 `extern "C"`로 감쌈 |

## 첫 실행: 1,000번 모두 같다

`run.sh`는 로그에서 비교 결과만 골라 보여 줍니다.

```text
$ bash build.sh
$ bash run.sh
UVM_INFO tb.sv(158) @ 217296: uvm_test_top.scoreboard [SB] compared 1000, saturated 986, negative ties 0, left over 0
UVM_ERROR :    0
UVM_FATAL :    0
```

`compared`는 비교한 횟수이고, `@` 뒤는 시뮬레이션 시각입니다. 나머지 숫자는 뒤에서 하나씩 봅니다. 1,000번 비교해서 오류가 0입니다. 그런데 이 RTL은 사양과 다릅니다.

## 거짓말 1: 둘이 똑같이 틀렸다

비교는 **두 결과가 같은지**만 봅니다. 맞는지는 보지 않습니다. 그래서 C 모델부터 따로 검사합니다. 사양을 보고 손으로 계산한 입력과 답을 몇 개 적어 두는 방법입니다. 이런 표를 golden vector라고 합니다.

```c
{    1, 128,      1, "0.5 -> 1" },
{   -1, 127,      0, "-0.496 -> 0" },
{   -1, 128,     -1, "-0.5 -> -1" },
```

```text
$ cc -Wall -Wextra golden.c accel_ref.c -o golden && ./golden
ok    768/256 = 3    got 3 want 3
ok    0.496 -> 0     got 0 want 0
ok    0.5 -> 1       got 1 want 1
ok    -0.496 -> 0    got 0 want 0
FAIL  -0.5 -> -1     got 0 want -1
ok    saturate high  got 32767 want 32767
ok    saturate low   got -32768 want -32768
```

128을 더하고 미는 방법은 가운데 값을 언제나 **큰 쪽으로** 올립니다. 양수에서는 사양과 같지만 -0.5는 -1이 아니라 0이 됩니다. 두 사람이 같은 관용구를 썼으니 비교로는 드러날 수 없었습니다. C 모델의 한 줄을 고칩니다.

```c
return sum < 0 ? -((-sum + 128) / 256) : (sum + 128) / 256;
```

golden vector에는 **규칙이 갈리는 자리**를 넣습니다. 가운데 값, 가운데의 바로 옆, 음수, 최댓값과 최솟값입니다. `256 × 3` 같은 평범한 값만 있었다면 이 검사도 통과했습니다. 답을 C 모델로 뽑아서 적어 넣어도 소용없습니다. 틀린 답이 정답으로 굳어집니다.

## 거짓말 2: 어려운 입력이 한 번도 없었다

이제 C 모델은 맞고 RTL은 틀렸습니다. 다시 비교하면 걸릴 것 같습니다.

```text
$ bash build.sh && bash run.sh
UVM_INFO tb.sv(158) @ 217296: uvm_test_top.scoreboard [SB] compared 1000, saturated 986, negative ties 0, left over 0
UVM_ERROR :    0
UVM_FATAL :    0
```

여전히 모두 같습니다. 이유는 같은 줄에 나와 있습니다. 1,000번 가운데 **986번이 포화**했습니다. 16비트 전체에서 고른 두 수를 곱하면 너무 커서, 대부분 32767이나 -32768로 잘립니다. 잘린 뒤에는 반올림이 틀려도 보이지 않습니다. 버그가 드러나는 입력인 음수의 가운데 값(`negative ties`)은 0번 나왔습니다. 난수의 시작값(seed)을 1부터 10까지 바꿔도 모두 0번이었습니다.

두 숫자는 scoreboard가 C 모델의 중간 합을 받아 센 것입니다.

```systemverilog
if (sum >= 32768 * 256 || sum < -32768 * 256) saturated++;
else if (sum < 0 && (-sum) % 256 == 128) negative_ties++;
```

이렇게 **어떤 경우를 시험했는지 세는 것**을 functional coverage라고 합니다. SystemVerilog에는 이 일을 하는 `covergroup` 문법도 있지만, 시작은 숫자 두 개로도 됩니다. 입력을 -128~127로 줄여 다시 돌립니다.

```text
$ bash run.sh +RANGE=128
UVM_ERROR tb.sv(151) @ 27695: uvm_test_top.scoreboard [SB] job 120: got -39, expected -40, previous 110
UVM_ERROR tb.sv(151) @ 51725: uvm_test_top.scoreboard [SB] job 234: got 0, expected -1, previous 17
UVM_ERROR tb.sv(151) @ 58715: uvm_test_top.scoreboard [SB] job 264: got -12, expected -13, previous 27
UVM_ERROR tb.sv(151) @ 192375: uvm_test_top.scoreboard [SB] job 874: got -97, expected -98, previous -82
UVM_INFO tb.sv(158) @ 217296: uvm_test_top.scoreboard [SB] compared 1000, saturated 0, negative ties 4, left over 0
UVM_ERROR :    4
UVM_FATAL :    0
```

음수의 가운데 값이 네 번 나왔고 네 번 모두 걸렸습니다. seed 1~10에서는 한 번에서 여섯 번까지 나왔습니다. 1,000번에 몇 번뿐이니 운에 맡기지 않는 편이 낫습니다. golden vector를 RTL에도 넣습니다. 입력을 만드는 `random_jobs`의 `body()`에서 난수를 돌리기 전에 보내고, 돌아온 결과를 손으로 계산한 답과 견줍니다.

```systemverilog
if ($test$plusargs("GOLDEN")) begin          // the vectors of golden.c
  shortint a[] = '{256, 1, 1, -1, -1, 32767, -32768};
  shortint b[] = '{3, 127, 128, 127, 128, 32767, 32767};
  shortint want[] = '{3, 0, 1, 0, -1, 32767, -32768};   // worked out by hand
  foreach (a[i]) begin
    job j = job::type_id::create("j");
    j.a = '{a[i]}; j.b = '{b[i]};
    start_item(j);
    finish_item(j);                          // returns after RESULT is read
    sent++;
    if (j.y != want[i])
      `uvm_error("GOLD", $sformatf("vector %0d: got %0d, want %0d", i, j.y, want[i]))
  end
end
```

난수 작업은 0개로 하고 이것만 돌립니다.

```text
$ bash run.sh +GOLDEN +JOBS=0
UVM_ERROR tb.sv(151) @ 475: uvm_test_top.scoreboard [SB] job 4: got 0, expected -1, previous 0
UVM_ERROR tb.sv(43) @ 476: uvm_test_top.sequencer@@jobs [GOLD] vector 4: got 0, want -1
UVM_INFO tb.sv(158) @ 656: uvm_test_top.scoreboard [SB] compared 7, saturated 2, negative ties 1, left over 0
UVM_ERROR :    2
UVM_FATAL :    0
```

번호는 0부터 세므로 4번은 다섯 번째 입력, 곧 -0.5입니다. 첫 줄은 C 모델과, 둘째 줄은 손으로 계산한 답과 비교한 것입니다. 이제 이 버그는 운과 상관없이 매번 걸립니다.

난수의 범위도 하나로는 모자랍니다. 작은 입력만 써도 안 됩니다. 이번에는 포화가 0번이었습니다. **두 범위를 모두 돌립니다.**

크기뿐 아니라 길이도 넓혀야 합니다. 지금까지는 숫자 쌍을 1~16개만 넣었습니다. 17번째 쌍부터 앞자리를 덮어쓰게 RTL을 망가뜨려도 두 범위가 모두 오류 0입니다. `+MAXLEN=512 +JOBS=50 +RANGE=128`로 길게 넣으면 50번 가운데 48번 걸립니다.

RTL도 고칩니다. 음수일 때는 128 대신 127을 더하면 가운데 값이 아래로 내려갑니다. 고친 뒤에는 golden vector와 두 범위 모두 오류가 0입니다.

```systemverilog
assign rounded = (sum + (sum < 0 ? 127 : 128)) >>> 8;
```

## 거짓말 3: 비교를 한 번도 하지 않았다

이번에는 UVM driver가 5장의 틀린 드라이버처럼 `CFG_BUSY`를 기다리지 않고 바로 시작을 쓰게 합니다. 숫자 쌍은 한두 개만 넣습니다.

```text
$ bash run.sh +WAIT_CFG=0 +MAXLEN=2
UVM_INFO tb.sv(158) @ 8035006: uvm_test_top.scoreboard [SB] compared 0, saturated 981, negative ties 0, left over 1000
UVM_ERROR :    0
UVM_FATAL :    0
```

오류가 0이니 통과입니다. 그런데 비교한 횟수도 0입니다. 설정이 끝나기 전에 쓴 시작 명령을 RTL이 모두 버렸고, driver는 `DONE`을 기다리다 포기했습니다. 결과를 읽지 않으니 scoreboard의 비교 코드는 한 번도 불리지 않았습니다. 기댓값 1,000개만 줄에 남았습니다(`left over`).

**오류가 없다는 것과 비교를 했다는 것은 다릅니다.** 시험이 끝날 때 불리는 `check_phase`를 `report_phase` 앞에 넣어 둘 다 확인합니다. `asked`는 sequence가 보낸 작업 수입니다. 비교가 0번인지만 보면 1,000번 가운데 1번만 비교해도 통과하므로, 보낸 수와 같은지 봅니다.

```systemverilog
function void check_phase(uvm_phase phase);
  if (compared == 0 || compared != asked)
    `uvm_error("SB", $sformatf("compared %0d of %0d jobs", compared, asked))
  if (expected.size() != 0)
    `uvm_error("SB", $sformatf("%0d jobs started but never finished", expected.size()))
endfunction
```

```text
$ bash build.sh && bash run.sh +WAIT_CFG=0 +MAXLEN=2
UVM_ERROR tb.sv(158) @ 8035006: uvm_test_top.scoreboard [SB] compared 0 of 1000 jobs
UVM_ERROR tb.sv(160) @ 8035006: uvm_test_top.scoreboard [SB] 1000 jobs started but never finished
UVM_INFO tb.sv(165) @ 8035006: uvm_test_top.scoreboard [SB] compared 0, saturated 981, negative ties 0, left over 1000
UVM_ERROR :    2
UVM_FATAL :    0
```

### 종료 코드도 믿지 않는다

CI는 프로그램의 종료 코드로 성공과 실패를 가립니다. 그런데 위의 실행을 직접 부르면 오류가 있어도 0이 나옵니다.

```text
$ ./obj_dir/Vtb +WAIT_CFG=0 +MAXLEN=2 > run.log; echo $?
0
```

UVM은 오류를 세기만 하고 `$finish`로 정상 종료하기 때문입니다. `uvm_fatal`로 멈춘 실행도 이 환경에서는 0이었습니다. 그래서 `run.sh`의 마지막 줄은 로그에 적힌 오류 수가 0인지 확인합니다. 중간에 죽어서 그 줄이 없는 경우도 실패가 됩니다.

```bash
grep -q '^UVM_ERROR : *0$' run.log && grep -q '^UVM_FATAL : *0$' run.log
```

## 거짓말 4: 다른 입력을 시험했다

scoreboard는 monitor가 본 값으로 기댓값을 만듭니다. driver가 값을 잘못 넣으면 RTL도 C 모델도 그 잘못된 값으로 계산하니 결과는 같습니다. driver가 숫자의 아래 8비트만 쓰도록 망가뜨려 봤습니다. RTL과 C 모델은 모두 고친 상태입니다.

```systemverilog
foreach (req.a[i]) access(1, 4'hc, {8'b0, req.b[i][7:0], 8'b0, req.a[i][7:0]}, v);
```

```text
$ bash build.sh && bash run.sh
UVM_INFO tb.sv(165) @ 217296: uvm_test_top.scoreboard [SB] compared 1000, saturated 0, negative ties 0, left over 0
UVM_ERROR :    0
UVM_FATAL :    0
```

난수 1,000번은 모두 같다고 나옵니다. 포화가 986번에서 0번으로 줄어든 것만 이상합니다. 실제로 256이나 -1 같은 입력은 한 번도 RTL에 들어가지 않았습니다. 앞에서 만든 `+GOLDEN`이 이것을 찾습니다.

```text
$ bash run.sh +GOLDEN +JOBS=0
UVM_ERROR tb.sv(43) @ 116: uvm_test_top.sequencer@@jobs [GOLD] vector 0: got 0, want 3
UVM_ERROR tb.sv(43) @ 386: uvm_test_top.sequencer@@jobs [GOLD] vector 3: got 127, want 0
UVM_ERROR tb.sv(43) @ 476: uvm_test_top.sequencer@@jobs [GOLD] vector 4: got 128, want -1
UVM_ERROR tb.sv(43) @ 566: uvm_test_top.sequencer@@jobs [GOLD] vector 5: got 254, want 32767
UVM_ERROR tb.sv(43) @ 656: uvm_test_top.sequencer@@jobs [GOLD] vector 6: got 0, want -32768
UVM_INFO tb.sv(165) @ 656: uvm_test_top.scoreboard [SB] compared 7, saturated 0, negative ties 0, left over 0
UVM_ERROR :    5
UVM_FATAL :    0
```

scoreboard(`[SB]`)는 여전히 조용하고, 손으로 계산한 답과 견준 줄만 걸립니다. **내가 요청한 입력**에서 답까지를 monitor를 거치지 않고 비교하기 때문입니다. 이 방법은 golden vector의 7개만 봅니다. 난수 작업까지 보려면 요청한 입력도 scoreboard에 넘겨 버스에서 본 값과 견줍니다. 확인이 끝나면 driver를 되돌립니다.

## 다르게 나왔을 때 누가 틀렸나

결과가 다르면 의심할 곳은 RTL만이 아닙니다. C 모델일 수도 있고, 둘 다 맞는데 장치를 쓰는 순서가 틀렸을 수도 있습니다. 어긋난 값의 모양이 첫 단서입니다. 이번에는 `CFG_BUSY`를 기다리지 않으면서 숫자 쌍을 1~16개로 섞어 넣습니다. RTL과 C 모델은 모두 고친 상태입니다.

```text
$ bash run.sh +WAIT_CFG=0 +RANGE=128 | head -3
UVM_ERROR tb.sv(151) @ 8475: uvm_test_top.scoreboard [SB] job 40: got 7, expected -21, previous 7
UVM_ERROR tb.sv(151) @ 14515: uvm_test_top.scoreboard [SB] job 63: got 79, expected -56, previous 79
UVM_ERROR tb.sv(151) @ 17745: uvm_test_top.scoreboard [SB] job 76: got -181, expected -41, previous -181
```

받은 값(`got`)이 **바로 앞 작업의 기댓값(`previous`)과 같습니다.** 계산이 틀린 것이 아니라 새 일이 시작되지 않았고, 앞 작업이 켜 둔 `DONE`을 보고 옛 결과를 읽은 것입니다. 시작 명령이 두 번 이어서 버려지면 `got`은 그보다 더 앞 작업의 답이라 `previous`와는 다르고, 바로 앞 오류의 `got`과 같습니다. 숫자를 세 쌍 이상 넣으면 그 사이에 설정이 끝나므로, 짧은 작업에서만 생깁니다.

C 모델은 이 규칙을 모릅니다. 입력과 답만 알고 **시간과 순서는 모르기** 때문입니다. 그래서 어긋난 것 자체는 옳은 경고이지만, 산술을 들여다봐서는 답이 나오지 않습니다.

| 받은 값의 모양 | 먼저 볼 것 | 확인 방법 |
| --- | --- | --- |
| 바로 앞의 기댓값과 같음, 또는 바로 앞 오류의 `got`과 같음 | 옛 결과를 읽음 | 파형에서 `CTRL`을 쓸 때를 봄. `CFG_BUSY`가 켜져 있었으면 드라이버. 꺼져 있었으면 RTL이 `DONE`을 제때 껐는지. 둘 다 아니면 우연이므로 계산을 확인 |
| 다음 작업의 기댓값과 같고, 뒤로 계속 어긋남 | 앞에서 결과 하나가 오지 않아 짝이 밀림 | 처음 어긋난 작업과 `never finished` 확인 |
| 드물게 1 차이가 남 | 반올림 규칙 | 그 입력을 사양대로 손으로 계산 |

두 번째 모양은 첫 작업이 버려졌을 때 나옵니다. 앞선 `DONE`이 없어 결과를 읽지 못하고, 그다음부터 기댓값이 하나씩 밀립니다. 이때는 **첫 오류만** 봅니다. 나머지는 거기서 따라온 것입니다.

값의 모양은 단서일 뿐 증거는 아닙니다. 앞의 `+GOLDEN` 출력에서도 `got 0`이 `previous 0`과 같았지만, 원인은 옛 결과가 아니라 반올림이었습니다. 앞의 실행은 세 줄만 옮겼지만 오류가 모두 133개였습니다. 같은 실행을 `+RANGE` 없이 넓은 범위로 돌리면 74개로 줄어드는데, 버려진 작업이 줄어든 것이 아닙니다. 답이 32767과 -32768에 몰려 옛 결과와 새 기댓값이 우연히 같아진 것입니다. 마지막 판단은 항상 **사양**으로 합니다. C 모델이 먼저 있었다거나 RTL을 고치기 어렵다는 것은 어느 쪽이 맞는지와 상관이 없습니다.

## 드라이버와 C 모델을 함께 쓸 때

`accel_ref.c`는 평범한 C 파일이라 장치 드라이버에도 넣을 수 있습니다. 장치가 응답하지 않을 때 CPU로 대신 계산하는 경우입니다. 같은 계산을 두 번 만들지 않아도 되고, 규칙이 바뀌면 한 곳만 고칩니다.

```c
int accel_run(struct accel *dev, const int16_t *a, const int16_t *b, int n, int16_t *y) {
    int rc = dev->hw(a, b, n, y);
    if (rc != -ETIMEDOUT) return rc;
    int64_t sum;
    dev->fallbacks++;                       /* tests must be able to see this */
    return accel_ref(a, b, n, &sum, y);     /* -1 is passed up, not turned into success */
}
```

대신 함정이 생깁니다. `hw`를 항상 시간 초과로 실패하는 함수로 바꾸고, 받은 값을 `accel_ref`의 답과 비교했습니다.

```text
$ cc -Wall -Wextra fallback.c accel_ref.c -o fallback && ./fallback
rc 0, got 11, expected 11, fallbacks 1
```

장치가 완전히 죽었는데 비교는 통과합니다. **C 모델을 C 모델과 비교했기 때문입니다.** 그래서 대신 계산한 횟수를 밖에서 볼 수 있게 하고, 장치를 시험할 때는 이 값이 0인지 함께 확인합니다.

함께 쓰면 C 모델의 버그도 함께 퍼집니다. 거짓말 1의 반올림 버그가 남아 있었다면 드라이버의 대체 계산도 똑같이 틀리고, 둘을 비교해서는 알 수 없습니다. 공유할수록 golden vector가 더 필요합니다.

## 언제 C 기준 모델을 둘까

입력이 같으면 답이 하나로 정해지는 계산일수록 잘 맞습니다. 시간이나 순서가 답인 것은 다른 방법으로 확인합니다.

| 확인하려는 것 | C 기준 모델 | 이유 |
| --- | --- | --- |
| 정수 계산처럼 비트까지 같아야 하는 결과 | 잘 맞음 | 답이 하나로 정해짐 |
| 부동소수점 누적 | 조건부 | 더하는 순서까지 같아야 비트가 같음 |
| 기다려야 하는 규칙, 버스 신호의 순서 | 맞지 않음 | 모델에 시간이 없음. 5장의 RTL 비교나 [6장](/blog/tools/emulation/driver-cosim/chapter06-bfm)의 monitor로 확인 |
| 값을 저장했다가 돌려주는 단순한 레지스터 | 대개 필요 없음 | 쓴 값을 읽어 비교하면 됨 |

부동소수점은 더하는 순서에 따라 답이 달라집니다. `float` 값 1e8, 1, -1e8, 1을 차례로 더하면 1이고, 큰 값끼리 먼저 묶으면 2였습니다. RTL이 여러 개를 나눠 더한다면 C 모델도 같은 순서로 더하거나, 허용할 오차를 사양에 정해 두고 비교합니다.

## 정리

비교 결과를 믿기 전에 다섯 가지를 봅니다.

1. C 모델이 **손으로 계산한 답**과 맞는가. 규칙이 갈리는 값이 들어 있는가.
2. 버그가 드러날 만한 입력이 **몇 번** 나왔는가. 크기와 길이를 모두 넓혔는가.
3. 비교한 횟수가 보낸 작업 수와 같고, 끝나지 않은 작업은 없는가.
4. 비교한 값이 정말 RTL에서 왔는가.
5. 버스에 들어간 입력이 **요청한 입력**과 같은가.

그래도 다르게 나오면 받은 값이 앞뒤 작업의 답과 같은지부터 보고, 판단은 사양으로 합니다. 이 다섯 가지를 모두 지켜도 시험하지 않은 입력까지 맞다는 증명은 아닙니다. 무엇을 시험했는지 말할 수 있게 될 뿐입니다.

다음 장 [End-to-End 통합](/blog/tools/emulation/driver-cosim/chapter08-end-to-end)에서는 드라이버와 RTL을 한 프로그램으로 묶어 pytest로 돌립니다.

## 전체 코드

아래 파일을 한 폴더에 저장하고 그 폴더에서 UVM 소스를 받아 빌드합니다. 이 PC에서는 빌드에 30~50초 걸렸습니다. Verilator는 [변경 기록](https://github.com/verilator/verilator/blob/v5.054/Changes)에 UVM 지원이 적힌 5.052부터 씁니다. 빌드할 때 `.c`를 C++로 취급한다는 경고가 두 줄 나오는데, 헤더에 `extern "C"`가 있으므로 그대로 두어도 됩니다.

```bash
curl -L -o uvm.tar.gz https://github.com/accellera-official/uvm-core/archive/refs/tags/2020.3.1.tar.gz
tar xzf uvm.tar.gz
bash build.sh
bash run.sh
```

파일은 모두 **고치기 전**의 것입니다. 본문의 순서대로 `accel_ref.c`, `accel.sv`, `tb.sv`를 고치면 같은 결과가 나옵니다. `run.sh`에 줄 수 있는 값은 작업 수 `+JOBS`, 숫자 쌍의 최대 개수 `+MAXLEN`(512까지), 입력 범위 `+RANGE`, golden vector를 먼저 넣는 `+GOLDEN`, `CFG_BUSY`를 기다릴지 정하는 `+WAIT_CFG`입니다. seed는 `+verilator+seed+3`처럼 바꿉니다.

<details>
<summary>C 모델, RTL, UVM 시험 환경과 스크립트</summary>

```c title="accel_ref.h"
// accel_ref.h - the only description of the arithmetic; shared by testbench and driver
#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
// y = round(sum(a[i] * b[i]) / 256), saturated to int16. Returns 0, or -1 for a bad argument.
int accel_ref(const int16_t *a, const int16_t *b, int n, int64_t *sum, int16_t *y);
#ifdef __cplusplus
}
#endif
```
```c title="accel_ref.c"
#include "accel_ref.h"

static int64_t round_div256(int64_t sum) {
    return (sum + 128) >> 8;
}

int accel_ref(const int16_t *a, const int16_t *b, int n, int64_t *sum, int16_t *y) {
    if (!a || !b || !sum || !y || n < 1 || n > 512) return -1;
    int64_t acc = 0;
    for (int i = 0; i < n; i++) acc += (int64_t)a[i] * b[i];
    int64_t r = round_div256(acc);
    *sum = acc;
    *y = r > INT16_MAX ? INT16_MAX : r < INT16_MIN ? INT16_MIN : (int16_t)r;
    return 0;
}
```
```c title="golden.c"
// golden.c - expected values worked out by hand from the specification
#include "accel_ref.h"
#include <stdio.h>

int main(void) {
    static const struct { int16_t a, b, want; const char *why; } v[] = {
        {  256,   3,      3, "768/256 = 3" },
        {    1, 127,      0, "0.496 -> 0" },
        {    1, 128,      1, "0.5 -> 1" },
        {   -1, 127,      0, "-0.496 -> 0" },
        {   -1, 128,     -1, "-0.5 -> -1" },
        { 32767, 32767, 32767, "saturate high" },
        { -32768, 32767, -32768, "saturate low" },
    };
    int bad = 0;
    for (unsigned i = 0; i < sizeof v / sizeof v[0]; i++) {
        int64_t sum; int16_t y;
        int rc = accel_ref(&v[i].a, &v[i].b, 1, &sum, &y);
        int ok = rc == 0 && y == v[i].want;
        printf("%s  %-14s got %d want %d\n", ok ? "ok  " : "FAIL", v[i].why, y, v[i].want);
        bad += !ok;
    }
    return bad != 0;
}
```
```c title="accel_ref_dpi.c"
// accel_ref_dpi.c - turns SystemVerilog open arrays into C pointers
#include "accel_ref.h"
#include "svdpi.h"
#ifdef __cplusplus
extern "C"
#endif
int accel_ref_dpi(const svOpenArrayHandle a, const svOpenArrayHandle b,
                  int64_t *sum, int16_t *y) {
    if (svDimensions(a) != 1 || svDimensions(b) != 1 || svSize(a, 1) != svSize(b, 1)) return -1;
    return accel_ref((const int16_t *)svGetArrayPtr(a), (const int16_t *)svGetArrayPtr(b),
                     svSize(a, 1), sum, y);
}
```
```systemverilog title="accel.sv"
// accel.sv - the block from chapter 5 with a data path
// RESULT = round(sum(a[i] * b[i]) / 256), saturated to int16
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
  logic [31:0] pairs [512];                 // {b, a}
  logic [8:0]  wr, rd;
  logic signed [47:0] acc, sum, rounded;
  logic signed [15:0] a, b, result;

  assign {b, a}  = pairs[rd];
  assign sum     = acc + a * b;
  assign rounded = (sum + 128) >>> 8;

  always_comb
    case (addr)
      4'h8:    rdata = {30'b0, cfg != 0, done};
      4'hc:    rdata = 32'(result);
      default: rdata = 0;
    endcase

  always_ff @(posedge clk) begin
    if (rst) begin
      len <= 0; left <= 0; cfg <= 0; busy <= 0; done <= 0;
      wr <= 0; rd <= 0; acc <= 0; result <= 0;
    end else begin
      if (cfg != 0) cfg <= cfg - 1;
      if (busy) begin
        left <= left - 1; rd <= rd + 1; acc <= sum;
        if (left == 1) begin
          busy <= 0; done <= 1;
          result <= rounded > 32767 ? 16'sh7fff : rounded < -32768 ? 16'sh8000 : 16'(rounded);
        end
      end
      if (write && addr == 4'h0) begin len <= wdata; cfg <= 3; wr <= 0; end
      if (write && addr == 4'hc) begin pairs[wr] <= wdata; wr <= wr + 1; end
      if (write && addr == 4'h4 && wdata[0] && cfg == 0) begin
        left <= len; busy <= 1; done <= 0; rd <= 0; acc <= 0;
      end
    end
  end
endmodule
```
```systemverilog title="tb.sv"
// tb.sv - UVM testbench. Plusargs: +JOBS=n +MAXLEN=n +RANGE=n +WAIT_CFG=0|1 +GOLDEN
`include "uvm_macros.svh"
import uvm_pkg::*;
import "DPI-C" function int accel_ref_dpi(input shortint a[], input shortint b[],
                                          output longint sum, output shortint y);

interface bus_if(input logic clk);
  logic rst, write, read;                      // read is seen by the monitor only
  logic [3:0]  addr;
  logic [31:0] wdata, rdata;
endinterface

class job extends uvm_sequence_item;
  shortint a[], b[];
  shortint y;                                  // the result, filled in when RESULT is read
  `uvm_object_utils(job)
  function new(string name = "job"); super.new(name); endfunction
endclass

class random_jobs extends uvm_sequence #(job);
  int jobs = 1000, max_len = 16, range = 32768;
  int sent;                                    // jobs given to the driver
  `uvm_object_utils(random_jobs)
  function new(string name = "random_jobs"); super.new(name); endfunction
  function shortint value();
    return shortint'(int'($urandom_range(2 * range - 1)) - range);
  endfunction
  task body();
    void'($value$plusargs("JOBS=%d", jobs));
    void'($value$plusargs("MAXLEN=%d", max_len));
    void'($value$plusargs("RANGE=%d", range));
    if ($test$plusargs("GOLDEN")) begin          // the vectors of golden.c
      shortint a[] = '{256, 1, 1, -1, -1, 32767, -32768};
      shortint b[] = '{3, 127, 128, 127, 128, 32767, 32767};
      shortint want[] = '{3, 0, 1, 0, -1, 32767, -32768};   // worked out by hand
      foreach (a[i]) begin
        job j = job::type_id::create("j");
        j.a = '{a[i]}; j.b = '{b[i]};
        start_item(j);
        finish_item(j);                          // returns after RESULT is read
        sent++;
        if (j.y != want[i])
          `uvm_error("GOLD", $sformatf("vector %0d: got %0d, want %0d", i, j.y, want[i]))
      end
    end
    repeat (jobs) begin
      job j = job::type_id::create("j");
      int n = $urandom_range(max_len, 1);
      j.a = new[n]; j.b = new[n];
      foreach (j.a[i]) begin j.a[i] = value(); j.b[i] = value(); end
      start_item(j);
      finish_item(j);
      sent++;
    end
  endtask
endclass

class accel_driver extends uvm_driver #(job);
  virtual bus_if bus;
  int wait_cfg = 1;
  `uvm_component_utils(accel_driver)
  function new(string name, uvm_component parent); super.new(name, parent); endfunction

  task access(bit write, bit [3:0] addr, bit [31:0] wdata, output bit [31:0] rdata);
    @(negedge bus.clk);
    bus.write = write; bus.read = !write; bus.addr = addr; bus.wdata = wdata;
    @(posedge bus.clk);
    rdata = bus.rdata;
    #1 bus.write = 0; bus.read = 0;
  endtask

  task run_phase(uvm_phase phase);
    bit [31:0] v;
    void'($value$plusargs("WAIT_CFG=%d", wait_cfg));
    bus.write = 0; bus.read = 0; bus.rst = 1;
    repeat (2) @(negedge bus.clk);
    bus.rst = 0;
    forever begin
      int polls = 0;
      seq_item_port.get_next_item(req);
      access(1, 4'h0, req.a.size(), v);                                // LEN
      foreach (req.a[i]) access(1, 4'hc, {req.b[i], req.a[i]}, v);     // DATA
      if (wait_cfg) do access(0, 4'h8, 0, v); while (v[1]);            // CFG_BUSY
      access(1, 4'h4, 1, v);                                           // START
      do access(0, 4'h8, 0, v); while (!v[0] && ++polls < 800);        // DONE
      if (v[0]) begin access(0, 4'hc, 0, v); req.y = v[15:0]; end      // RESULT
      seq_item_port.item_done();
    end
  endtask
endclass

class accel_monitor extends uvm_monitor;
  virtual bus_if bus;
  uvm_analysis_port #(job) started, finished;
  `uvm_component_utils(accel_monitor)
  function new(string name, uvm_component parent);
    super.new(name, parent);
    started = new("started", this); finished = new("finished", this);
  endfunction
  task run_phase(uvm_phase phase);
    shortint a[$], b[$];
    forever begin
      @(posedge bus.clk);
      if (bus.write && bus.addr == 4'h0) begin a.delete(); b.delete(); end
      if (bus.write && bus.addr == 4'hc) begin
        a.push_back(bus.wdata[15:0]); b.push_back(bus.wdata[31:16]);
      end
      if (bus.write && bus.addr == 4'h4 && bus.wdata[0]) begin
        job j = job::type_id::create("j");
        j.a = a; j.b = b;
        started.write(j);
      end
      if (bus.read && bus.addr == 4'hc) begin
        job j = job::type_id::create("j");
        j.y = bus.rdata[15:0];
        finished.write(j);
      end
    end
  endtask
endclass

`uvm_analysis_imp_decl(_started)
`uvm_analysis_imp_decl(_finished)
class accel_scoreboard extends uvm_scoreboard;
  uvm_analysis_imp_started  #(job, accel_scoreboard) started;
  uvm_analysis_imp_finished #(job, accel_scoreboard) finished;
  shortint expected[$], previous;
  int compared, saturated, negative_ties;
  int asked;                                   // jobs that the sequence sent, for check_phase
  `uvm_component_utils(accel_scoreboard)
  function new(string name, uvm_component parent);
    super.new(name, parent);
    started = new("started", this); finished = new("finished", this);
  endfunction

  function void write_started(job j);
    longint sum;
    shortint y;
    if (accel_ref_dpi(j.a, j.b, sum, y) != 0) `uvm_fatal("REF", "bad argument")
    expected.push_back(y);
    if (sum >= 32768 * 256 || sum < -32768 * 256) saturated++;
    else if (sum < 0 && (-sum) % 256 == 128) negative_ties++;
  endfunction

  function void write_finished(job j);
    shortint want;
    if (expected.size() == 0) begin `uvm_error("SB", "result without a job") return; end
    want = expected.pop_front();
    if (j.y != want)
      `uvm_error("SB", $sformatf("job %0d: got %0d, expected %0d, previous %0d",
                                 compared, j.y, want, previous))
    previous = want;
    compared++;
  endfunction

  function void report_phase(uvm_phase phase);
    `uvm_info("SB", $sformatf("compared %0d, saturated %0d, negative ties %0d, left over %0d",
                              compared, saturated, negative_ties, expected.size()), UVM_NONE)
  endfunction
endclass

class accel_test extends uvm_test;
  virtual bus_if bus;
  uvm_sequencer #(job) sequencer;
  accel_driver driver;
  accel_monitor monitor;
  accel_scoreboard scoreboard;
  `uvm_component_utils(accel_test)
  function new(string name, uvm_component parent); super.new(name, parent); endfunction
  function void build_phase(uvm_phase phase);
    if (!uvm_config_db#(virtual bus_if)::get(this, "", "bus", bus)) `uvm_fatal("TEST", "no bus")
    sequencer  = uvm_sequencer#(job)::type_id::create("sequencer", this);
    driver     = accel_driver::type_id::create("driver", this);
    monitor    = accel_monitor::type_id::create("monitor", this);
    scoreboard = accel_scoreboard::type_id::create("scoreboard", this);
    driver.bus = bus; monitor.bus = bus;
  endfunction
  function void connect_phase(uvm_phase phase);
    driver.seq_item_port.connect(sequencer.seq_item_export);
    monitor.started.connect(scoreboard.started);
    monitor.finished.connect(scoreboard.finished);
  endfunction
  task run_phase(uvm_phase phase);
    random_jobs jobs = random_jobs::type_id::create("jobs");
    phase.raise_objection(this);
    jobs.start(sequencer);
    scoreboard.asked = jobs.sent;
    phase.drop_objection(this);
  endtask
endclass

module tb;
  logic clk = 0;
  always #5 clk = ~clk;
  bus_if bus(clk);
  accel dut(.clk, .rst(bus.rst), .write(bus.write), .addr(bus.addr),
            .wdata(bus.wdata), .rdata(bus.rdata));
  initial begin
    uvm_config_db#(virtual bus_if)::set(null, "*", "bus", bus);
    run_test("accel_test");
  end
endmodule
```
```bash title="build.sh"
UVM=uvm-core-2020.3.1/src
verilator --binary -j 0 -Wno-lint -Wno-style --top-module tb \
    +incdir+$UVM +define+UVM_NO_DPI -CFLAGS "-I$PWD" \
    $UVM/uvm_pkg.sv accel.sv tb.sv accel_ref.c accel_ref_dpi.c > build.log
```
```bash title="run.sh"
# usage: bash run.sh [+PLUSARG=value ...]   exit status 0 only when UVM counted no error
./obj_dir/Vtb +UVM_NO_RELNOTES "$@" > run.log
grep -E '^UVM_[A-Z]+ .*\[(SB|REF|GOLD)\]|^UVM_(ERROR|FATAL) :' run.log
grep -q '^UVM_ERROR : *0$' run.log && grep -q '^UVM_FATAL : *0$' run.log
```
```c title="fallback.c"
#include "accel_ref.h"
#include <errno.h>
#include <stdio.h>

struct accel { int (*hw)(const int16_t *a, const int16_t *b, int n, int16_t *y); unsigned fallbacks; };

int accel_run(struct accel *dev, const int16_t *a, const int16_t *b, int n, int16_t *y) {
    int rc = dev->hw(a, b, n, y);
    if (rc != -ETIMEDOUT) return rc;
    int64_t sum;
    dev->fallbacks++;                       /* tests must be able to see this */
    return accel_ref(a, b, n, &sum, y);     /* -1 is passed up, not turned into success */
}

static int dead_hw(const int16_t *a, const int16_t *b, int n, int16_t *y) {
    (void)a; (void)b; (void)n; (void)y;
    return -ETIMEDOUT;
}

int main(void) {
    struct accel dev = { dead_hw, 0 };
    const int16_t a[] = { 256, 512 }, b[] = { 3, 4 };
    int16_t y = 0, want = 0;
    int64_t sum;
    int rc = accel_run(&dev, a, b, 2, &y);
    accel_ref(a, b, 2, &sum, &want);
    printf("rc %d, got %d, expected %d, fallbacks %u\n", rc, y, want, dev.fallbacks);
    return 0;
}
```
</details>

`UVM_NO_DPI`는 UVM이 자기 C 코드를 쓰지 않게 하는 옵션입니다. 빌드가 간단해지는 대신 경고가 두 줄 나옵니다. 우리가 만든 C 모델과는 상관이 없습니다.

## 1차 자료와 실행 환경

- [accellera-official/uvm-core 2020.3.1](https://github.com/accellera-official/uvm-core/tree/2020.3.1): `src/comps/uvm_scoreboard.svh`, `uvm_monitor.svh`, `uvm_driver.svh`, `src/seq/uvm_sequence.svh`, 종료 처리는 `src/base/uvm_root.svh`
- [Verilator 5.054 Changes](https://github.com/verilator/verilator/blob/v5.054/Changes): 5.052 항목에 UVM 2020-3.2 지원과 남은 제약의 링크

상용 시뮬레이터와 실제 장치 드라이버는 실행하지 않았습니다. 종료 코드와 난수의 결과는 시뮬레이터마다 다를 수 있습니다.

## 관련 항목

- [Ch 2: DPI-C 기초](/blog/tools/emulation/driver-cosim/chapter02-dpi-c-basics) — C와 SystemVerilog 사이의 자료형
- [Ch 5: SystemC TLM](/blog/tools/emulation/driver-cosim/chapter05-systemc-tlm) — 같은 가속기에서 시간과 순서를 확인하기
- [Ch 6: Bus Functional Model](/blog/tools/emulation/driver-cosim/chapter06-bfm) — 버스 신호를 만들고 지켜보기
- [Ch 8: End-to-End](/blog/tools/emulation/driver-cosim/chapter08-end-to-end) — 실제 C 드라이버를 RTL에 붙이기
