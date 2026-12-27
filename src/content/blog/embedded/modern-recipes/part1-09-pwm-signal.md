---
title: "PWM 신호 생성 분석 — Duty·Frequency·Dead Time·Center-Aligned"
slug: "embedded/modern-recipes/part1-09-pwm-signal"
date: 2026-04-10T09:09:00
description: "PWM 주파수를 20 kHz에서 100 kHz로 올린 뒤 낮은 duty에서 모터가 멈추는 이유를 STM32F407 TIM1로 계산합니다. 주파수, duty 단계, 정렬 방식, dead-time이 서로를 어떻게 제한하는지 보고 함께 정하는 순서를 만듭니다."
series: "Modern Embedded Recipes"
seriesOrder: 9
tags: [recipes, pwm, hw-basics]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **주파수, duty 단계, dead-time은 같은 타이머 클록을 나눠 씁니다.** 주파수를 올리면 한 주기의 tick 수는 줄지만 dead-time은 그대로이므로, 낮은 duty의 펄스부터 사라집니다.

## 어떤 상황에서 쓰나

모터의 전류가 PWM 주기마다 출렁이는 것을 줄이려고 PWM 주파수를 20 kHz에서 100 kHz로 올렸습니다. 큰 duty에서는 잘 돌지만 2%로 천천히 돌리려 하면 모터에 힘이 전혀 없습니다. 20 kHz에서는 같은 2%로 돌던 모터입니다. 코드는 주파수에 맞춰 레지스터 값을 다시 계산했고 계산도 맞습니다.

이 글은 이 문제를 숫자로 따라갑니다. 타이머는 STM32F407의 TIM1이고, 두 스위치를 번갈아 켜는 half bridge를 구동합니다. 레지스터의 동작은 ST의 [RM0090 Rev 23](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf)을 따릅니다. 설정 코드는 [5-01](/blog/embedded/modern-recipes/part5-01-pwm-output)에 있고, 여기서는 그 코드에 넣을 숫자를 정합니다.

## Duty와 평균 전압

PWM(Pulse Width Modulation)은 주기가 일정한 사각파입니다. 한 주기에서 켜진 시간의 비율이 duty이고, 출력이 0과 전원 전압(그림의 V_H) 사이를 오가면 평균 전압은 duty × 전원 전압입니다. 모터처럼 전류가 천천히 변하는 부하는 이 평균에 반응합니다.

![duty 50%와 75%의 파형. 켜진 시간이 길수록 점선으로 표시한 평균 전압이 높다.](/images/blog/modern-recipes/diagrams/part1-09-pwm-duty.svg)

파형은 카운터와 비교값으로 만듭니다. 이 글에서 쓰는 레지스터는 다음과 같습니다.

| 이름 | 하는 일 |
| --- | --- |
| CNT(Counter) | 타이머 클록마다 1씩 변하는 값 |
| ARR(Auto-Reload Register) | CNT가 올라가는 한계. 주기를 정함 |
| CCR(Capture/Compare Register) | 출력을 바꾸는 비교값. duty를 정함 |
| PSC(Prescaler) | 타이머 클록을 나누는 값. 이 글은 나누지 않음 |

TIM1은 APB2(Advanced Peripheral Bus 2)에 연결된 타이머입니다. 시스템 클록 168 MHz, APB2 클록 84 MHz로 설정하면 타이머에는 APB2의 두 배인 168 MHz가 들어갑니다(RM0090 7.2절). CNT의 한 칸, 곧 1 tick은 약 5.95 ns입니다. 아래 계산은 모두 이 클록을 씁니다.

## Edge-aligned와 center-aligned

CNT가 움직이는 방식은 두 가지입니다. 같은 ARR이라도 주기가 다르므로 먼저 구별해야 합니다. 그림에서 한 주기의 길이와 펄스의 위치를 비교하세요.

![Edge-aligned는 톱니 모양이고 한 주기가 ARR + 1 tick이다. Center-aligned는 삼각형 모양이고 한 주기가 2 × ARR tick이며 펄스가 카운터의 바닥을 중심으로 대칭이다.](/images/blog/modern-recipes/diagrams/part1-09-pwm-alignment.svg)

- **Edge-aligned**: 0부터 ARR까지 센 뒤 0으로 돌아갑니다.
- **Center-aligned**: 0부터 ARR까지 올라갔다가 다시 내려옵니다.

출력은 PWM mode 1을 씁니다. CNT가 CCR보다 작은 동안 켜지는 방식입니다(17.3.2절, 17.4.7절).

| 방식 | 한 주기 | duty | 100%로 만드는 CCR |
| --- | ---: | ---: | --- |
| Edge-aligned | ARR + 1 tick | CCR / (ARR + 1) | ARR + 1 |
| Center-aligned | 2 × ARR tick | CCR / ARR | ARR |

방식만 바꾸고 ARR을 그대로 두면 주파수가 거의 절반이 됩니다. 정확히 절반도 아닙니다. Edge-aligned에서 40 kHz를 만드는 ARR = 4199를 그대로 쓰면 168 MHz / (2 × 4199) ≈ 20.005 kHz입니다. 20 kHz에는 ARR = 4200이 맞습니다.

Center-aligned에서는 CCR이 달라도 펄스의 중심이 같습니다. 이 글의 모터는 5-01의 half bridge 코드와 같이 center-aligned를 씁니다.

## 주파수와 duty 해상도

한 주기를 몇 tick으로 나누느냐가 duty를 얼마나 잘게 조절할 수 있는지를 정합니다. 타이머 클록이 정해져 있으면 주파수와 단계 수를 함께 올릴 수 없습니다.

| duty 해상도 | 한 주기 | TIM1의 최고 주파수(edge-aligned) |
| --- | ---: | ---: |
| 8-bit | 256 tick | 656.25 kHz |
| 10-bit | 1024 tick | 약 164.1 kHz |
| 12-bit | 4096 tick | 약 41.0 kHz |
| 16-bit | 65536 tick | 약 2.56 kHz |

100 kHz에서 12-bit duty가 필요하다면 409.6 MHz의 타이머 클록이 있어야 하므로 TIM1로는 만들 수 없습니다. Center-aligned는 CCR 한 단계가 펄스 양쪽의 1 tick씩, 합해서 2 tick입니다. 그래서 단계 수가 같은 주파수의 edge-aligned에 비해 절반입니다.

앞의 모터는 100 kHz에서 ARR = 840입니다. Duty 2%는 CCR = 17이고 실제 값은 2.02%입니다. 해상도는 충분하므로 힘이 사라진 원인은 다른 곳에 있습니다.

## Dead-time — complementary 출력

Half bridge는 전원과 GND 사이에 스위치 두 개를 위아래로 놓고 가운데를 모터의 한쪽 단자에 연결한 회로입니다. 여기서는 모터의 다른 쪽 단자를 GND에 연결했다고 봅니다. 위쪽이 켜지면 전류가 모터로 나갑니다. 둘이 동시에 켜지면 전원과 GND가 바로 이어져 큰 전류가 흐릅니다. 스위치는 꺼지라는 신호를 받아도 바로 꺼지지 않으므로, 한쪽을 끄고 다른 쪽을 켜기 전에 둘 다 끄는 시간을 둡니다. 이것이 dead-time입니다.

TIM1은 비교 결과인 OCxREF에서 서로 반대인 두 출력 OCx와 OCxN을 만들고, 켜지는 시점만 dead-time만큼 늦춥니다. 끄는 시점은 늦추지 않습니다(17.3.11절).

![OCxREF에서 만든 OCx와 OCxN은 켜질 때만 dead-time만큼 늦다. 둘 다 꺼진 동안 출력 전압은 전류가 모터로 나가면 낮고, 모터에서 들어오면 높다.](/images/blog/modern-recipes/diagrams/part1-09-pwm-deadtime.svg)

그림의 아래 두 줄이 중요합니다. 두 스위치가 꺼져도 모터의 전류는 바로 멈추지 않고 스위치 옆의 다이오드로 흐릅니다. 그래서 dead-time 동안의 출력 전압은 타이머가 아니라 전류의 방향이 정합니다. 전류가 half bridge에서 모터로 나가고 있으면 아래쪽 다이오드로 흘러 출력이 GND에 붙고, 반대면 전원에 붙습니다([Infineon AN2007-04](https://enexty-assets-public.dxp.nexty-ele.com/infineon/nat/application/automotive_21/Infineon-AN2007_04_Deadtime_calculation_for_IGBT_modules-AN-v01_00-EN.pdf) 1.2절).

### dead-time이 깎는 duty

모터를 미는 방향으로 전류가 나갈 때, 켜진 시간은 2 × CCR tick에서 dead-time만큼 줄어듭니다. 5-01처럼 dead-time을 42 tick(250 ns)으로 두고 앞의 모터를 계산합니다.

| | 20 kHz (ARR = 4200) | 100 kHz (ARR = 840) |
| --- | ---: | ---: |
| 한 주기 | 8400 tick | 1680 tick |
| duty 2%의 CCR | 84 | 17 |
| OCxREF가 켜진 시간 | 168 tick | 34 tick |
| dead-time을 뺀 시간 | 126 tick | 없음 (34 < 42) |
| 실제 duty | 1.5% | 0% |

**100 kHz에서는 켜질 시간이 dead-time보다 짧아 위쪽 스위치가 한 번도 켜지지 않습니다.** RM0090도 지연이 펄스보다 길면 그 펄스가 나오지 않는다고 적습니다. 20 kHz에서도 duty는 줄었지만 펄스는 남았습니다.

낮은 duty만의 문제도 아닙니다. 펄스가 남아 있는 한 줄어드는 양은 duty와 관계없이 `dead-time / 주기`입니다. 100 kHz에서는 42 / 1680 = 2.5%이므로 50%를 명령해도 47.5%가 나옵니다. 전원이 24 V라면 평균 0.6 V가 모자랍니다. 20 kHz에서는 0.5%, 0.12 V입니다.

전류가 모터에서 들어오는 방향이면 부호가 바뀌어 그만큼 늘어납니다. 다만 100%를 넘지는 않습니다. NXP의 [AN1728](https://www.nxp.com/docs/en/application-note/AN1728.pdf)도 출력 펄스가 전류 방향에 따라 dead-time 하나만큼 넓어지거나 좁아진다고 설명합니다. 방향이 바뀌는 AC 모터에서는 이 차이가 전류 파형을 일그러뜨립니다. 전류가 작아 한 주기 안에서도 방향이 바뀌면 출력은 두 경우의 사이가 됩니다.

CCR이 0이나 ARR이면 OCxREF가 바뀌지 않으므로 dead-time도 들어가지 않습니다. 0%와 100%는 그대로 나오고, 그 옆의 좁은 구간에서 펄스가 사라집니다.

경계는 식으로 구합니다. OCx가 켜질 시간 2 × CCR과 OCxN이 켜질 시간 2 × (ARR - CCR)이 각각 42 tick보다 길어야 합니다. 따라서 두 출력이 모두 나오는 범위는 22 ≤ CCR ≤ ARR - 22입니다.

| | OCx가 없음 | 둘 다 나옴 | OCxN이 없음 |
| --- | ---: | ---: | ---: |
| 20 kHz (ARR = 4200) | 1 ~ 21 | 22 ~ 4178 | 4179 ~ 4199 |
| 100 kHz (ARR = 840) | 1 ~ 21 | 22 ~ 818 | 819 ~ 839 |

켜질 시간이 정확히 42 tick인 21과 ARR - 21은 아래 모델의 해석입니다. RM0090은 지연이 펄스보다 긴 경우만 말합니다.

### 모델로 확인하기

위 정의를 옮긴 Verilog 모델을 시뮬레이터 Icarus Verilog 13.0으로 돌려 켜진 tick 수를 세었습니다. 타이머 회로나 모터가 아니라 정의를 계산하는 모델입니다. `out`은 전류가 나갈 때, `in`은 들어올 때의 출력 duty이고, 스위치와 다이오드의 전압 강하는 넣지 않았습니다.

```verilog title="pwm_tb.v"
`timescale 1ns/1ps
// Behavioural model of the RM0090 definitions, not of the TIM1 circuit.
module pwm_tb;
  integer ARR, CCR, DT;
  integer cnt = 0, wait_p = 0, wait_n = 0;
  reg clk = 0, up = 1, oref = 0, oc = 0, ocn = 0;
  integer t = 0, n_oc = 0, n_ocn = 0, n_out = 0, n_in = 0;

  always #1 clk = ~clk;                       // one tick = one 168 MHz clock

  always @(posedge clk) begin
    // center-aligned: 0..ARR-1 up, then ARR..1 down
    if (up) begin
      cnt <= cnt + 1;
      if (cnt == ARR - 1) up <= 0;
    end else begin
      cnt <= cnt - 1;
      if (cnt == 1) up <= 1;
    end
    // PWM mode 1
    oref <= up ? (cnt < CCR) : !(cnt > CCR);
    // dead time: each output turns on only DT ticks after its edge
    if (oref) begin
      wait_n <= 0;
      ocn <= 0;
      if (wait_p < DT) wait_p <= wait_p + 1;
      else             oc <= 1;
    end else begin
      wait_p <= 0;
      oc <= 0;
      if (wait_n < DT) wait_n <= wait_n + 1;
      else             ocn <= 1;
    end
  end

  // count over the 3rd period; both switches off: the diodes decide the output
  always @(negedge clk) begin
    t <= t + 1;
    if (t >= 4 * ARR && t < 6 * ARR) begin
      n_oc  <= n_oc + oc;
      n_ocn <= n_ocn + ocn;
      n_out <= n_out + oc;                    // current flows out: diode to GND
      n_in  <= n_in + !ocn;                   // current flows in: diode to supply
    end
    if (t == 6 * ARR) begin
      $display("ARR=%0d CCR=%0d OCx=%0d OCxN=%0d set=%.2f%% out=%.2f%% in=%.2f%%",
               ARR, CCR, n_oc, n_ocn, 100.0 * CCR / ARR,
               50.0 * n_out / ARR, 50.0 * n_in / ARR);
      $finish(0);
    end
  end

  initial if (!$value$plusargs("ARR=%d", ARR) || !$value$plusargs("CCR=%d", CCR)
              || !$value$plusargs("DT=%d", DT)) $finish;
endmodule
```

```bash
iverilog -g2012 -o pwm pwm_tb.v
for c in "4200 84" "840 17" "840 22" "840 420" "840 38"; do
  set -- $c
  vvp -n pwm +ARR=$1 +CCR=$2 +DT=42
done
```

```text
ARR=4200 CCR=84 OCx=126 OCxN=8190 set=2.00% out=1.50% in=2.50%
ARR=840 CCR=17 OCx=0 OCxN=1604 set=2.02% out=0.00% in=4.52%
ARR=840 CCR=22 OCx=2 OCxN=1594 set=2.62% out=0.12% in=5.12%
ARR=840 CCR=420 OCx=798 OCxN=798 set=50.00% out=47.50% in=52.50%
ARR=840 CCR=38 OCx=34 OCxN=1562 set=4.52% out=2.02% in=7.02%
```

첫 두 줄이 앞의 표입니다. 셋째 줄의 CCR = 22는 100 kHz에서 펄스가 겨우 남는 값이고, 폭은 2 tick, 약 12 ns입니다. 다음 절에서 볼 MOSFET은 켜지기 시작하는 데 6 ns, 다 켜지는 데(데이터시트의 rise time) 9 ns가 더 걸립니다. 실제로 쓸 수 있는 최소 duty는 이보다 큽니다. 넷째 줄은 50%에서도 2.5%가 빠지는 것을 보여 줍니다.

마지막 줄은 고치는 방법 하나입니다. 전류가 나가는 방향임을 알면 CCR에 dead-time의 절반인 21을 미리 더합니다. 17 대신 38을 쓰자 실제 duty가 2.02%로 돌아왔습니다. 같은 값이 반대 방향에서는 7.02%가 되므로, 전류 방향을 모르면 쓸 수 없는 방법입니다.

## dead-time을 얼마로 둘까

그러면 dead-time을 줄이면 됩니다. 얼마나 줄일 수 있는지는 타이머가 아니라 스위치와 게이트 드라이버가 정합니다. AN2007-04는 가장 늦게 꺼지는 경우와 가장 빨리 켜지는 경우의 차이를 구하고 여유로 1.2를 곱합니다.

```text
dead-time = ((스위치 끄기 지연 최대 - 켜기 지연 최소)
           + (드라이버 지연 최대 - 드라이버 지연 최소)) x 1.2
```

TI의 게이트 드라이버 [UCC27211A](https://www.ti.com/lit/ds/symlink/ucc27211a.pdf)와 MOSFET [CSD18540Q5B](https://www.ti.com/lit/ds/symlink/csd18540q5b.pdf)를 쓴다고 하고 데이터시트의 값을 넣어 봅니다.

| 항목 | 값 | 데이터시트의 조건 |
| --- | ---: | --- |
| MOSFET 끄기 지연 | 20 ns | 일반값, 게이트 저항 0 Ω |
| MOSFET 켜기 지연 | 6 ns | 일반값, 게이트 저항 0 Ω |
| 드라이버 지연 최대 (끌 때) | 30 ns | 최댓값 |
| 드라이버 지연 최소 (켤 때) | 10 ns | 최솟값 |

계산하면 (14 + 20) × 1.2 ≈ 41 ns입니다. 250 ns보다 훨씬 짧지만 이 값을 바로 쓰면 안 됩니다. MOSFET의 값은 최댓값이 아니라 일반값이고, 실제 보드에는 게이트 저항이 있어 더 늦게 꺼집니다. AN2007-04도 데이터시트의 일반값에 여유만 곱하는 방법은 정확하지 않으니, 실제 게이트 저항을 단 상태에서 지연을 재라고 합니다.

그래서 이 계산은 목표가 아니라 하한으로 씁니다. 처음에는 계산한 하한의 몇 배에서 시작하고, 실제 보드에서 두 게이트의 전압을 재면서 줄입니다. 250 ns는 이 부품의 하한 41 ns의 약 여섯 배입니다. 더 느리게 꺼지는 스위치라면 250 ns도 짧을 수 있으므로 계산부터 다시 합니다.

위쪽 게이트는 재는 방법부터 다릅니다. 보통의 스코프는 프로브의 접지 클립이 대지에 연결되어 있어, 클립을 모터 쪽 출력에 물리면 그 점을 대지 전위로 끌어내립니다. 회로의 GND가 대지에 이어져 있으면 출력이 단락됩니다. 전압에 맞는 차동 프로브를 씁니다([Keysight의 스코프 연결 안내](https://www.keysight.com/used/us/en/knowledge/guides/how-to-connect-an-oscilloscope-to-a-circuit)).

큰 전류에서만 재면 안 됩니다. AN2007-04가 IGBT(고전압용 스위치 소자)로 잰 결과에서는 전류가 작을수록 끄기 지연이 크게 늘었고, 온도가 높아도 늘었습니다. 작은 전류부터, 차가울 때와 뜨거울 때를 모두 잽니다. 드라이버 칩이 dead-time을 스스로 넣는 경우도 있으니 데이터시트에서 먼저 확인하세요.

### DTG 값으로 바꾸기

정한 시간은 `TIM1_BDTR`의 DTG(Dead-Time Generator) 필드에 넣습니다. 짧은 구간에서는 1 tick씩, 긴 구간에서는 더 크게 늘어납니다. 타이머 클록 168 MHz, `TIM1_CR1`의 CKD(Clock Division)가 0일 때의 범위입니다(17.4.18절).

| DTG[7:5] | tick 수 | 시간 |
| --- | --- | ---: |
| 0xx | DTG[7:0] | 0 ~ 756 ns |
| 10x | (64 + DTG[5:0]) × 2 | 762 ns ~ 1.51 µs |
| 110 | (32 + DTG[4:0]) × 8 | 1.52 ~ 3.00 µs |
| 111 | (32 + DTG[4:0]) × 16 | 3.05 ~ 6.00 µs |

250 ns는 첫 줄이므로 DTG = 42입니다. 첫 줄을 벗어난 값을 tick 수 그대로 쓰면 다른 시간이 됩니다. 1 µs는 168 tick이므로 둘째 줄의 식에서 DTG[5:0] = 20, 곧 DTG = 0x94(0x80 + 20)입니다.

dead-time은 PSC로 나누기 전의 클록을 씁니다. PSC를 바꿔 PWM을 느리게 해도 dead-time은 변하지 않습니다.

## 주파수를 정하는 순서

지금까지의 계산을 dead-time 250 ns로 모으면 다음과 같습니다. 모두 center-aligned이고, 마지막 열은 전류가 나갈 때의 값입니다.

| 주파수 | ARR | duty 한 단계 | 줄어드는 duty |
| ---: | ---: | ---: | ---: |
| 20 kHz | 4200 | 0.024% | 0.5% |
| 40 kHz | 2100 | 0.048% | 1.0% |
| 100 kHz | 840 | 0.119% | 2.5% |

1. 스위치와 드라이버의 데이터시트로 dead-time의 하한을 계산하고, 보드에서 쓸 값을 정합니다.
2. 제어에 필요한 가장 작은 duty를 정합니다. `dead-time / 주기`가 이보다 충분히 작아야 합니다.
3. 그 조건을 만족하는 가장 높은 주파수와, 소음이나 전류의 출렁임 때문에 필요한 가장 낮은 주파수를 비교합니다.
4. 두 조건이 맞으면 ARR을 계산하고 duty 단계가 충분한지 봅니다.
5. 맞지 않으면 dead-time을 줄일 수 있는 부품을 고르거나, 전류를 재서 CCR을 보정합니다.

앞의 모터에 적용하면, CCR을 보정하지 않는 한 dead-time 250 ns와 100 kHz로는 2%를 낼 수 없습니다. 40 kHz에서도 보정하지 않으면 2%의 절반이 사라집니다. 100 kHz가 꼭 필요하지 않다면 20 kHz로 돌아가는 것이 가장 간단합니다. 귀에 들리는 소리를 피하는 데에는 20 kHz면 되기 때문입니다([5-01](/blog/embedded/modern-recipes/part5-01-pwm-output)의 모터 절).

## 자주 보는 함정

> ⚠️ CCR만 보고 출력이 맞다고 판단하기

레지스터에 2%가 들어 있어도 핀에는 펄스가 없을 수 있습니다. 스코프로 OCx와 OCxN을 함께 봅니다. 20 kHz, CCR = 2100, DTG = 42라면 두 핀이 각각 4158 tick, 24.75 µs 동안 켜지고, 둘 다 꺼진 250 ns가 주기마다 두 번 보여야 합니다.

> ⚠️ 정렬 방식을 바꾸고 ARR을 그대로 두기

주파수가 거의 절반이 됩니다. Edge-aligned는 `주기 tick - 1`, center-aligned는 `주기 tick / 2`를 ARR에 씁니다.

> ⚠️ ARR = 65535에서 100%를 만들려 하기

Edge-aligned의 100%에는 CCR = ARR + 1이 필요한데, TIM1의 CCR은 16-bit라 65536을 담을 수 없습니다. ARR을 65534 이하로 둡니다.

> ⚠️ 펄스를 되살리려고 dead-time부터 줄이기

두 스위치가 겹쳐 켜지면 펄스가 이상한 정도가 아니라 부품이 탑니다. 먼저 주파수를 낮춰 원인이 맞는지 확인하고, dead-time은 두 게이트의 전압을 잰 뒤에 줄입니다.

## 정리

- 타이머 클록이 정해지면 주파수와 duty 단계는 함께 올릴 수 없습니다. TIM1에서 12-bit duty는 약 41 kHz까지입니다.
- Center-aligned의 한 주기는 2 × ARR tick, edge-aligned는 ARR + 1 tick입니다.
- dead-time은 전류의 방향에 따라 출력 duty를 `dead-time / 주기`만큼 줄이거나 늘립니다. 주파수를 다섯 배로 올리면 이 오차도 다섯 배입니다.
- 켜질 시간이 dead-time보다 짧으면 펄스가 없습니다. 가장 작은 duty와 dead-time을 먼저 정하고 주파수를 고릅니다.

## 다음 편

[1-10: CAN 버스 전기적 특성](/blog/embedded/modern-recipes/part1-10-can-electrical)에서는 스위치가 모터 대신 통신선을 구동합니다. 선 두 개의 전압 차이로 신호를 보내는 방법을 다룹니다.

## 관련 항목

- [1-08: DAC 동작 원리](/blog/embedded/modern-recipes/part1-08-dac-principles) — PWM 대신 전압을 직접 만드는 방법과 PWM을 필터로 거를 때의 한계
- [5-01: PWM 출력 실전](/blog/embedded/modern-recipes/part5-01-pwm-output) — 여기서 정한 ARR, CCR, DTG를 넣는 TIM1 코드
- [5-02: DC 모터 구동](/blog/embedded/modern-recipes/part5-02-dc-motor) — H-bridge와 모터 전류의 경로
- [ESP32-C3 4장: GPIO와 LEDC PWM](/blog/embedded/riscv/esp32-c3-mastering/chapter04-gpio-ledc-pwm) — 다른 칩에서 만나는 주파수와 해상도의 한계
