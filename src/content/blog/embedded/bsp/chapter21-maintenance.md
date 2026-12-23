---
title: "BSP 유지보수 — 업스트림 기여·커널 버전업·LTS 전략"
slug: "embedded/bsp/chapter21-maintenance"
date: 2026-05-18T09:21:00
description: "출하한 BSP의 커널을 6.12.119에서 6.12.123, 다시 6.18.70으로 올리며 패치 다섯 개를 버릴지, 들고 갈지, 업스트림에 보낼지 정합니다. 깨끗하게 붙은 패치가 조용히 틀리는 경우를 부팅으로 찾아냅니다."
series: "BSP Development"
seriesOrder: 21
tags: [embedded, bsp, upstream, lts, maintenance]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"커널을 올리는 일은 들고 다니던 패치를 하나씩 다시 심사하는 일입니다."** 버릴 것, 들고 갈 것, 업스트림에 보낼 것을 나누고, 남긴 것은 빌드하고 부팅해서 확인합니다. 패치가 깨끗하게 붙었다는 사실은 그 패치가 아직 맞다는 증거가 아닙니다.

## 어떤 상황에서 쓰나

MyBoard를 출하하고 한 달이 지났습니다. 제품에는 Linux 6.12.119가 들어 있고, 그 위에 우리가 들고 다니는 패치 다섯 개가 얹혀 있습니다. 그사이 커널은 6.12.123까지 나왔고, 다음 LTS(Long Term Support, 장기 지원) 커널인 6.18도 있습니다. 커널을 맡은 사람은 다음 질문에 답해야 합니다.

**커널을 올릴 때, 들고 다니던 패치 가운데 무엇을 버리고, 무엇을 들고 가고, 무엇을 업스트림에 보내야 하나?**

업스트림(upstream)은 우리가 가져다 쓰는 코드의 원래 프로젝트이고, 여기서는 Linux 커널입니다. 그중 Linus Torvalds가 관리하는 본류 저장소를 메인라인(mainline)이라고 부릅니다. 메인라인에 없는 채로 따로 들고 다니는 변경이 out-of-tree 패치입니다. 새 커널의 고침을 옛 커널로 옮긴 패치는 백포트(backport)라고 합니다.

이 글에서 옮길 패치 묶음은 다음과 같습니다.

| 번호 | 패치 | 들고 다니는 이유 |
|---|---|---|
| 1 | 팬 컨트롤러 `emc2305`의 0으로 나누기 고침 | 메인라인의 고침을 먼저 가져온 백포트 |
| 2 | 부팅할 때 보드 이름을 출력하는 드라이버 | [Ch 16](/blog/embedded/bsp/chapter16-rootfs)에서 만든 MyBoard 전용 코드 |
| 3 | 보드 이름을 한 시간마다 다시 출력 | 긴 시험의 로그에서 보드를 구분하려고 |
| 4 | 온도 센서 TMP112의 알람을 sysfs에 표시 | 드라이버에 없던 기능 |
| 5 | TMP112가 과열을 알리는 ALERT 핀을 active-high로 설정 | MyBoard의 회로가 high일 때 동작해서 |

6.12의 `emc2305`에는 DT용 표가 없어 모듈로 빌드하면 저절로 올라오지 않습니다. 빌트인으로 두거나 `/etc/modules-load.d/`에 이름을 적습니다. 이유는 [Ch 12](/blog/embedded/bsp/chapter12-driver-add#4단계-드라이버가-노드를-알아보나)에 있습니다.

패치마다 묻는 순서는 그림과 같습니다. 위에서부터 물어 처음 "예"가 나온 곳이 그 패치의 처분이고, 셋 다 "아니오"면 메인라인에 보냅니다. 둘째 질문은 이유가 아니라 기능을 두고 묻습니다. 5번은 MyBoard의 회로 때문에 만들었지만, ALERT 핀의 극성을 고르는 기능은 TMP112를 쓰는 다른 보드에도 필요하므로 답이 "아니오"입니다.

![패치 하나를 버릴지, 들고 갈지, 백포트로 바꿀지, 메인라인에 보낼지 정하는 세 질문과 마지막의 빌드·부팅 확인](/images/blog/bsp/diagrams/ch21-disposition.svg)

실험은 arm64 Debian 13(git 2.47.3, gcc 14.2, QEMU 10.0)에서 했습니다. 커널은 QEMU의 `virt` 보드에서 부팅하고, TMP112는 레지스터만 흉내 내는 커널 모듈 `i2c-stub`으로 대신합니다. 그래서 설정 레지스터의 값은 확인할 수 있지만 핀의 전압과 실제 온도는 이 실험의 대상이 아닙니다. 준비 명령과 긴 파일은 [글 끝](#전체-코드로-재현하기)에 있습니다.

## 어느 커널로 올리나

목적지부터 정합니다. 커널 버전의 끝자리만 오르는 갱신(6.12.119 → 6.12.123)은 stable 갱신이라고 부르며, 같은 6.12에 고침만 모아 넣은 것입니다. 이렇게 이어지는 6.12.1, 6.12.2 같은 버전을 묶어 6.12.y라고 적습니다. 6.12에서 6.18로 가는 것은 LTS를 바꾸는 일이고, 그 사이 여섯 버전의 새 기능과 내부 구조 변경을 모두 받습니다.

### LTS와 EOL은 kernel.org에서 읽는다

EOL(End of Life)은 고침이 더 나오지 않는 시점입니다. [kernel.org의 릴리스 페이지](https://www.kernel.org/category/releases.html)는 2026년 12월 22일 갱신에서 다섯 버전을 longterm으로 싣고 있습니다. longterm은 LTS 커널을 부르는 kernel.org의 이름입니다.

| 버전 | 첫 릴리스 | 예상 EOL |
|---|---|---|
| 7.3 | 2026-10-18 | 2028년 10월 |
| 6.18 | 2025-11-30 | 2028년 12월 |
| 6.12 | 2024-11-17 | 2028년 12월 |
| 6.6 | 2023-10-29 | 2027년 12월 |
| 6.1 | 2022-12-11 | 2027년 12월 |

같은 페이지는 이 날짜가 확정된 것이 아니라고 적습니다. 새 longterm은 보통 2년짜리 예상 EOL로 시작하고, 쓰는 곳과 돕는 곳이 충분하면 늘어납니다. 그러니 표를 외우지 말고 결정하는 날 다시 읽어야 합니다. 현재 버전과 EOL 여부는 JSON으로도 나옵니다. JSON의 `moniker`는 이 표보다 늦을 수 있습니다. 아래에서 7.3은 표에는 longterm인데 JSON에는 아직 `stable`입니다.

```bash
curl -s https://www.kernel.org/releases.json | python3 -c '
import json, sys
for r in json.load(sys.stdin)["releases"]:
    print(r["moniker"], r["version"], "EOL" if r["iseol"] else "")'
```

아래 출력에서 5.15와 5.10은 목록에 남아 있지만 이미 EOL입니다. 이 둘을 쓰는 제품은 새 커널로 옮길 때가 지났습니다.

```text
mainline 7.4 
stable 7.3.10 
longterm 6.18.70 
longterm 6.12.123 
longterm 6.6.166 
longterm 6.1.196 
longterm 5.15.227 EOL
longterm 5.10.276 EOL
linux-next next-20261221 
```

### 고르는 기준

표에서 6.12와 6.18의 예상 EOL이 같고, 가장 새로운 7.3은 오히려 두 달 이릅니다. 지금 6.12를 쓰는 제품이 6.18이나 7.3으로 옮겨도, 이 표의 예상대로라면 지원 기간은 늘지 않습니다. 두 버전에만 있는 기능이 필요하지 않다면, 제품은 6.12.y에 두고 stable 갱신을 계속 받는 편이 낫습니다. 반대로 6.6이나 6.1을 쓰는데 제품을 2028년까지 지원해야 한다면 옮길 준비를 시작해야 합니다.

목적지를 고를 때는 세 가지를 함께 봅니다.

- **제품의 지원 기간**이 커널의 EOL보다 먼저 끝나야 합니다. 모자라면 제품이 팔리는 중에 LTS를 한 번 더 바꾸는 비용을 계획에 넣습니다.
- **SoC 공급자의 커널**을 쓴다면 공급자가 그 버전을 내는지 확인합니다. kernel.org의 EOL은 공급자 커널에 적용되지 않습니다. 버전 뒤에 `-ti-r13` 같은 꼬리가 붙은 커널은 공급자가 지원하고, 고침도 공급자가 합쳐야 도착합니다. 두 커널의 선택은 [Ch 8](/blog/embedded/bsp/chapter08-kernel-config#vendor-커널-vs-mainline-커널)에서 다뤘습니다.
- **빌드 시스템의 LTS**도 따로 끝납니다. Buildroot는 홀수 해의 `.02` 릴리스를 3년, Yocto는 2년마다 나오는 LTS를 4년 지원합니다([Buildroot Ch 20](/blog/embedded/buildroot/chapter20-yocto-migration)).

그래도 6.18로 가는 예행연습은 일찍 해 볼 가치가 있습니다. 옮길 날이 왔을 때 걸릴 일이 무엇인지, 어떤 패치를 미리 업스트림에 보내야 하는지 알려 주기 때문입니다. 이 글도 stable 갱신을 먼저 끝내고 LTS 변경을 이어서 해 봅니다.

## stable 갱신: 6.12.119에서 6.12.123으로

준비 스크립트 `setup.sh`는 커널의 전체 이력 대신 비교에 필요한 커밋과 빌드할 파일만 받습니다. 끝나면 `linux/`에 커널이, `queue-6.12/`에 패치 다섯 개가 생깁니다.

### 처분표를 만든다

처음 할 일은 패치마다 새 커널에서 어떤 상태인지 표로 만드는 것입니다. 그 일을 하는 도구가 이 글의 `triage.py`이고, 저장소, 옛 버전, 새 버전, 패치 디렉터리를 차례로 받습니다. 동작은 [뒤에서](#처분표-도구-triagepy) 설명합니다.

```text
$ cd ~/lab/linux
$ python3 ../triage.py . v6.12.119 v6.12.123 ../queue-6.12
drop     0001-hwmon-emc2305-fix-division-by-zero-for-a-small-  [Backport]
         - every line is already in v6.12.123
carry    0002-misc-add-MyBoard-identification-driver.patch  [Inappropriate]
carry    0003-misc-mybsp-id-repeat-the-board-name-every-hour.  [Inappropriate]
carry    0004-hwmon-lm75-report-the-TMP112-alarm.patch  [Pending]
carry    0005-hwmon-lm75-drive-the-TMP112-ALERT-pin-active-hi  [Pending]
drop=1 carry=4 fix=0 read=0 conflict=0
'carry' means nothing suspicious was found. Build and boot decide.
```

1번은 버려도 됩니다. 메인라인에서 미리 가져온 고침이 그동안 6.12.y에도 들어왔습니다. 대괄호 안은 패치 머리말의 `Upstream-Status`입니다. Yocto가 쓰는 표시로, 이 패치를 업스트림에 보냈는지, 보내지 않는다면 왜인지 적습니다. `Backport`는 업스트림에서 가져온 것, `Pending`은 아직 보내지 않은 것, `Inappropriate`는 보낼 수 없는 것입니다.

같은 답을 git만으로도 얻을 수 있습니다. `git cherry`는 공백과 줄 번호를 뺀 diff를 비교해, 같은 변경이 상대편에도 있으면 `-`, 없으면 `+`를 붙입니다.

```text
$ git cherry -v v6.12.123 myboard-6.12 v6.12.119
- fd0a24767c59f93aea2427169ae15670108cfda0 hwmon: (emc2305) fix division by zero for a small tach reading
+ 195a7701f3e45124071fa90a7944a25715d2a3ad misc: add MyBoard identification driver
+ 54af9f177fae7131b7e8d267ae060d48123e7603 misc: mybsp-id: repeat the board name every hour
+ d1e84b7bebabe5aa1799f52eb0f72f794d98c76d hwmon: (lm75) report the TMP112 alarm
+ 3f1338c3a5431033bb45dfd4e5f9321ffdc17142 hwmon: (lm75) drive the TMP112 ALERT pin active high
```

커밋 ID는 실행할 때마다 달라집니다. 이후 출력에서도 우리 커밋의 ID는 비교하지 않아도 됩니다.

### 옮기고, 무엇이 바뀌었는지 본다

`git rebase --onto 새버전 옛버전`은 옛 버전 뒤에 쌓은 커밋을 새 버전 위에 차례로 다시 만듭니다. 돌아갈 곳을 남기려고 새 브랜치에서 합니다.

```bash
git switch -c myboard-6.12.123
git rebase --onto v6.12.123 v6.12.119
git range-diff v6.12.119..myboard-6.12 v6.12.123..
```

rebase는 1번을 `patch contents already upstream`이라며 스스로 뺍니다. 이어서 `git range-diff`가 옮기기 전과 후의 패치를 짝지어 보여 줍니다.

```text
1:  fd0a24767c < -:  ---------- hwmon: (emc2305) fix division by zero for a small tach reading
2:  195a7701f3 = 1:  2d353b9fbb misc: add MyBoard identification driver
3:  54af9f177f = 2:  f8d068eb86 misc: mybsp-id: repeat the board name every hour
4:  d1e84b7beb = 3:  683dc3e81a hwmon: (lm75) report the TMP112 alarm
5:  3f1338c3a5 = 4:  5b9efa55c2 hwmon: (lm75) drive the TMP112 ALERT pin active high
```

`<`는 새 쪽에서 사라진 패치, `=`는 그대로인 패치입니다. 내용이 달라졌으면 `!`가 붙고 달라진 부분이 나옵니다. 사라진 것이 1번뿐이고 나머지가 `=`이므로 옮기는 과정에서 잃은 것은 없습니다.

### 빌드하고 부팅한다

`build.sh`는 커널을 빌드하고, `boot.sh`는 QEMU에서 부팅해 세 가지를 검사합니다. TMP112의 설정 레지스터에서 ALERT 핀의 극성(polarity)을 정하는 POL 비트가 1인지(5번 패치의 목적), 측정 속도(conversion rate)를 정하는 CR 두 비트가 드라이버가 sysfs에 알린 값과 맞는지, 그리고 4번 패치가 만든 `temp1_alarm`이 맞게 따라오는지입니다. 알람은 가짜 센서의 알람 비트(AL)를 0과 1로 바꿔 쓰며 읽습니다. `ALARM=01`은 AL이 0일 때 0, 1일 때 1을 읽었다는 뜻입니다. 하나라도 틀리면 종료 코드가 1입니다.

```text
$ bash ../build.sh ../out-6.12
$ bash ../boot.sh ../out-6.12
kernel  6.12.123-mybsp
mybsp-id: linux,dummy-virt
sysfs   temp1_input=25000 update_interval=125
chip    configuration bytes 0x64 0xe0
ok      POL=1
ok      CR=3
ok      ALARM=01
reboot: Power down
```

`update_interval=125`는 125 ms마다, 곧 초당 8번 측정한다는 뜻이고, 데이터시트에서 8 Hz에 해당하는 CR 값이 3입니다. 세 검사를 통과했으니 이 네 패치를 얹은 6.12.123을 제품 시험으로 넘길 수 있습니다. 4번과 5번은 그림의 셋째 질문까지 물으면 백포트로 바꿀 후보입니다. 여기서는 고침만 받는 갱신에 드라이버 교체를 섞지 않으려고 그대로 두고, LTS를 바꿀 때 묻습니다. 두 버전 사이의 커밋은 2,707개지만 사람이 결정한 것은 1번을 버리는 일 하나였습니다. 이번 stable 갱신에서는 커밋 2,707개를 이만한 수고로 받았으므로, 미룰 이유가 없습니다.

## LTS 변경: 6.18.70으로

같은 도구에 목적지만 바꿔 넣습니다. 6.12.123에는 없고 6.18.70에만 있는 커밋은 113,828개입니다([GitHub 비교](https://github.com/gregkh/linux/compare/v6.12.123...v6.18.70)). 이 글의 저장소에는 이력의 일부만 있어서 직접 세면 더 적게 나옵니다.

```text
$ python3 ../triage.py . v6.12.119 v6.18.70 ../queue-6.12
drop     0001-hwmon-emc2305-fix-division-by-zero-for-a-small-  [Backport]
         - every line is already in v6.18.70
conflict 0002-misc-add-MyBoard-identification-driver.patch  [Inappropriate]
         - drivers/misc/Kconfig does not fit
         - drivers/misc/Makefile does not fit
fix      0003-misc-mybsp-id-repeat-the-board-name-every-hour.  [Inappropriate]
         - from_timer() is gone from include/
conflict 0004-hwmon-lm75-report-the-TMP112-alarm.patch  [Pending]
         - drivers/hwmon/lm75.c does not fit
         - 2 of its 2 new lines came from upstream too; compare before merging
read     0005-hwmon-lm75-drive-the-TMP112-ALERT-pin-active-hi  [Pending]
         - fits, but drivers/hwmon/lm75.c changed around it (+232 -120)
drop=1 carry=0 fix=1 read=1 conflict=2
'carry' means nothing suspicious was found. Build and boot decide.
```

이번에는 그냥 들고 갈 패치가 하나도 없습니다. 하나씩 확인합니다.

```bash
git switch -c myboard-6.18
git rebase --onto v6.18.70 v6.12.123
```

### 2번: 자리만 겹친 충돌

rebase가 2번에서 멈춥니다. [Ch 16](/blog/embedded/bsp/chapter16-rootfs#커널-올리기--시끄러운-실패)에서 커널을 올릴 때 `Kconfig`와 `Makefile`의 `Hunk FAILED`로 멈춘 바로 그 패치입니다. 이번에는 git이 양쪽의 줄을 나란히 보여 줍니다. `git diff`로 `Makefile`의 충돌을 보면 아래와 같습니다.

```text
++<<<<<<< HEAD
 +obj-y				+= amd-sbi/
 +obj-$(CONFIG_MISC_RP1)		+= rp1/
++||||||| parent of 2d353b9fbb (misc: add MyBoard identification driver)
++=======
+ obj-$(CONFIG_MYBSP_ID)		+= mybsp-id.o
++>>>>>>> 2d353b9fbb (misc: add MyBoard identification driver)
```

`<<<<<<<` 아래는 새 커널, `|||||||` 아래는 공통 조상, `=======` 아래는 우리 패치입니다. 조상에는 아무것도 없었고 양쪽이 같은 자리에 줄을 더했습니다. 서로 상관없는 줄이므로 둘 다 남기고 표시 줄만 지웁니다.

```bash
sed -i '/^<<<<<<< /d;/^||||||| /d;/^=======$/d;/^>>>>>>> /d' \
  drivers/misc/Kconfig drivers/misc/Makefile
git add drivers/misc
GIT_EDITOR=true git rebase --continue    # keep the commit message as it is
```

이 `sed`는 양쪽을 다 남겨도 되는 충돌에만 씁니다. 다음 충돌에 그대로 썼다면 같은 `case`가 두 번 들어갔을 것입니다.

### 4번: 업스트림에 이미 있는 기능

rebase는 4번에서 다시 멈춥니다. 충돌한 곳은 알람 비트를 읽는 코드입니다.

```text
  			case as6200:
++<<<<<<< HEAD
 +			case tmp112:
 +				*val = (regval >> 13) & 0x1;
++||||||| parent of 683dc3e81a (hwmon: (lm75) report the TMP112 alarm)
++				*val = (regval >> 5) & 0x1;
++=======
+ 			case tmp112:
+ 				*val = (regval >> 5) & 0x1;
++>>>>>>> 683dc3e81a (hwmon: (lm75) report the TMP112 alarm)
  				break;
```

새 커널에도 `case tmp112:`가 있습니다. 우리가 들고 다니던 기능을 업스트림도 만든 것이므로 4번은 버릴 후보입니다. 이름이 같다고 값까지 맞는 것은 아니므로, 알람이 맞게 나오는지는 뒤에서 부팅으로 확인합니다. 앞에서 `git cherry`가 1번만 찾아낸 까닭도 보입니다. `git cherry`는 같은 diff만 찾기 때문에, 같은 일을 다르게 쓴 코드는 `+`로 남습니다. 이런 패치는 이 글에서처럼 충돌로 나타나거나, 충돌 없이 기능이 두 번 들어갑니다.

버리기 전에 볼 것이 하나 더 있습니다. 알람 비트의 자리가 5에서 13으로 바뀌었습니다. 센서 칩은 그대로인데 비트 번호가 달라졌다면 드라이버가 레지스터를 읽는 방식이 바뀐 것이고, 같은 레지스터를 만지는 5번도 의심해야 합니다. 여기서는 일단 4번을 건너뛰고 계속합니다.

```bash
GIT_EDITOR=true git rebase --skip
```

### 3번: 깨끗하게 붙었지만 빌드되지 않는다

5번까지 붙고 rebase가 끝납니다. `git range-diff v6.12.123..myboard-6.12.123 v6.18.70..`에서 3번은 바뀐 것이 없다는 `=`입니다. 그런데 빌드가 실패합니다. 출력은 첫 오류까지만 옮겼습니다.

```text
$ bash ../build.sh ../out-6.18
/home/dev/lab/linux/drivers/misc/mybsp-id.c: In function ‘mybsp_id_print’:
/home/dev/lab/linux/drivers/misc/mybsp-id.c:17:31: error: implicit declaration of function ‘from_timer’; did you mean ‘mod_timer’? [-Wimplicit-function-declaration]
```

패치가 새로 만드는 파일은 새 커널의 어떤 줄과도 부딪치지 않습니다. 그래서 git은 문제를 볼 수 없습니다. 커널은 내부 함수의 이름과 인자를 언제든 바꾸고, 그때 메인라인에 있는 코드는 함께 고치지만 우리 패치는 고쳐 주지 않습니다. 사라진 이름을 지운 커밋은 `git log -S`로 찾습니다.

```text
$ git log -1 --format=%s -S'define from_timer(' v6.18.70 -- include/linux/timer.h
treewide, timers: Rename from_timer() to timer_container_of()
```

이름만 바뀌었으므로 따라 바꿉니다. `--fixup`과 `--autosquash`는 이 고침을 별도 커밋으로 남기지 않고 3번 패치에 합칩니다. 패치 묶음이 "변경 하나에 패치 하나"로 유지되어야 다음에 옮길 때도 하나씩 심사할 수 있습니다.

```bash
sed -i 's/from_timer(/timer_container_of(/' drivers/misc/mybsp-id.c
git commit -a --fixup=":/^misc: mybsp-id: repeat"
GIT_EDITOR=true git rebase --autosquash v6.18.70
```

### 5번: 빌드되지만 동작하지 않는다

이제 경고 없이 빌드됩니다. 부팅 결과는 다릅니다.

```text
$ bash ../build.sh ../out-6.18 && bash ../boot.sh ../out-6.18
kernel  6.18.70-mybsp
mybsp-id: linux,dummy-virt
sysfs   temp1_input=25000 update_interval=125
chip    configuration bytes 0x60 0x24
FAIL    POL=0, want 1
FAIL    CR=0, want 3
FAIL    ALARM=01, want 10
reboot: Power down
```

온도와 측정 간격은 6.12와 같은 값으로 읽힙니다. sysfs만 봤다면 정상으로 판단했을 상황입니다. 칩의 첫 바이트 `0x60`은 POL 자리인 비트 2가 0입니다. 대신 두 번째 바이트가 `0x24`입니다. 이 가운데 `0x04`가 우리가 켠 비트이고, 가야 할 바이트가 아닌 곳에 들어갔습니다.

5번 패치는 "POL은 레지스터의 비트 10"이라고 믿고 `BIT(10)`을 켭니다. TMP112의 설정 레지스터는 두 바이트이고, 6.12의 드라이버는 먼저 오는 바이트를 위쪽 8비트에 놓았습니다. v6.14의 드라이버는 이 순서를 뒤집었습니다.

![TMP112 설정 레지스터의 16비트 배치. 6.12에서는 비트 10이 POL이고, 6.14부터는 비트 10이 예약 비트이며 POL은 비트 2로 옮겨 갔다](/images/blog/bsp/diagrams/ch21-config-bits.svg)

패치가 고치는 줄의 앞뒤는 그대로여서 git은 문제없이 붙였고, `BIT(10)`도 올바른 C 코드여서 컴파일러도 말이 없었습니다. 바뀐 것은 숫자의 뜻입니다. 실제 보드라면 과열 때 ALERT 핀이 반대로 움직이는 결함으로 나타납니다.

### CR과 알람의 실패는 누구 탓인가

`CR=0`과 `ALARM=01` 실패는 5번으로 설명되지 않습니다. 5번은 POL만 켭니다. 우리 패치를 모두 뺀 6.18.70을 같은 검사로 돌리면 범인을 좁힐 수 있습니다.

```text
$ git switch -q --detach v6.18.70
$ bash ../build.sh ../out-6.18; bash ../boot.sh ../out-6.18
kernel  6.18.70-mybsp
sysfs   temp1_input=25000 update_interval=125
chip    configuration bytes 0x60 0x20
FAIL    POL=0, want 1
FAIL    CR=0, want 3
FAIL    ALARM=01, want 10
reboot: Power down
```

5번이 없으니 POL이 0인 것은 당연합니다. CR은 순정 커널에서도 0입니다. 드라이버는 초당 8번 측정한다고 알리지만 칩은 4초에 한 번(0.25 Hz) 측정하도록 설정됩니다. 전에 되던 것이 새 버전에서 안 되는 결함을 회귀(regression)라고 하는데, 이것은 업스트림의 회귀입니다. 알람도 업스트림의 결함입니다. TMP112의 알람 비트는 POL이 0이면 과열일 때 0, POL이 1이면 과열일 때 1입니다. 6.18.70은 이 비트를 그대로 돌려주므로, POL이 0인 센서에서는 `temp1_alarm`이 거꾸로 나옵니다.

원인 커밋은 `git bisect`가 찾습니다. 아래에서 `good`은 받아 둔 이력에서 `lm75.c`를 고친 가장 오래된 커밋입니다. CR이 맞았던 6.12에 가장 가까워서 좋은 쪽 끝으로 삼습니다. `--no-checkout`은 작업 트리를 바꾸지 않고, 시험할 커밋을 `BISECT_HEAD`라는 이름으로만 알려 줍니다. 좋은 버전과 나쁜 버전 사이를 반씩 잘라 가며 검사 스크립트를 돌립니다. 여기서는 의심하는 파일이 `lm75.c` 하나라서, 커널은 6.18.70에 두고 이 파일만 옛 버전으로 바꿔 가며 부팅하게 했습니다.

```bash
f=drivers/hwmon/lm75.c
good=$(git log --topo-order --format=%h v6.18.70 -- $f | tail -1)
git bisect start --no-checkout v6.18.70 $good -- $f
git bisect run bash ../bisect-step.sh
git bisect reset; git restore $f
```

세 번 부팅하고 답이 나옵니다. 출력에서 결론 부분만 옮겼습니다.

```text
6da24a25f766e02fbfc07570b5560154818ba59d is the first bad commit
    hwmon: (lm75) Hide register size differences in regmap access functions
```

바이트 순서를 뒤집은 바로 그 커밋입니다. `bisect-step.sh`는 빌드에 실패하거나 부팅이 CR 값을 내지 못하면 종료 코드 125를 돌려줍니다. bisect는 125를 "판단할 수 없으니 건너뛰라"는 뜻으로 받습니다. 빌드 실패를 1로 돌려주면 엉뚱한 커밋이 범인이 됩니다.

### 고쳐 쓰지 않고 업스트림의 고침을 가져온다

5번의 `BIT(10)`을 `BIT(2)`로 바꾸면 POL은 켜집니다. 그 전에 더 새로운 메인라인을 봅니다. [`drivers/hwmon/lm75.c`의 이력](https://github.com/gregkh/linux/commits/v7.4/drivers/hwmon/lm75.c)에서 6.18 뒤에 들어온 것을 제목부터 훑으면, 이 문제와 관련된 커밋은 넷입니다.

| 들어간 버전 | 커밋 | 하는 일 |
|---|---|---|
| v7.1 | Fix AS6200 and TMP112 setup and alarm handling | 바이트 순서에 맞춰 설정값을 고치고, 알람 비트를 POL과 비교해 읽음 |
| v7.1 | Fix configuration register writes | CR이 써지지 않던 문제를 고침 |
| v7.2 | Support active-high alert polarity | 디바이스 트리 속성 `ti,alert-polarity-active-high`로 POL을 켬 |
| v7.4 | Fix setting polarity mask for chips with 16-bit config register | 앞 커밋이 비트 10을 켜던 것을 비트 2로 고침 |

마지막 줄이 눈에 띕니다. 업스트림도 우리 5번과 똑같이 비트 10을 켰다가 나중에 고쳤습니다. 실제로 v7.2까지의 세 커밋만 가져와 부팅하면 CR과 알람은 맞지만 POL은 여전히 0입니다. 백포트할 커밋을 찾으면 그 뒤에 `Fixes:`로 이 커밋을 가리키는 고침이 있는지도 찾아야 합니다.

첫 커밋은 4번을 버려도 되는 근거이기도 합니다. 6.18.70에서 4번만 버리고 말았다면 알람이 거꾸로 나왔을 것입니다. 4번 자신도 5번이 POL을 켠다는 전제에서만 맞는 코드였습니다.

5번을 버리고 네 커밋을 가져옵니다. `cherry-pick -x`는 원본 커밋 ID를 메시지에 남기고, `Upstream-Status`에는 이 패치를 버릴 버전을 적습니다. 마지막 고침이 7.3.y에는 7.3.5부터 들어 있어 두 버전을 적었습니다.

```bash
git switch myboard-6.18
git reset --hard HEAD~1        # drop patch 5, the last one
git fetch -q --filter=blob:none --depth=2 origin $(cut -d' ' -f1 ../backports.txt)
while read -r id title; do
  git cherry-pick -x "$id" > /dev/null &&
  git commit -q --amend --no-edit -s --trailer "Upstream-Status: Backport [drop at v7.3.5 or v7.4]"
done < ../backports.txt
git format-patch -q -o ../queue-6.18 v6.18.70
```

`git reset --hard`는 커밋하지 않은 변경도 지우므로 `git status`가 깨끗할 때만 실행합니다. 다시 빌드하고 부팅하면 세 검사를 모두 통과합니다.

```text
$ bash ../build.sh ../out-6.18; bash ../boot.sh ../out-6.18
kernel  6.18.70-mybsp
mybsp-id: linux,dummy-virt
sysfs   temp1_input=25000 update_interval=125
chip    configuration bytes 0x64 0xe0
ok      POL=1
ok      CR=3
ok      ALARM=01
reboot: Power down
```

POL을 켜는 정보는 커널 코드에서 MyBoard의 디바이스 트리로 옮겨 갔습니다. 실험에서는 시험용 모듈 `mybsp-test.c`가 그 속성을 대신 넣습니다. 속성을 설명하는 binding 문서는 v7.2에 들어갔으므로, 6.18의 디바이스 트리를 `dtbs_check`로 검사한다면 그 커밋([01dd3f682d86](https://github.com/gregkh/linux/commit/01dd3f682d86))도 함께 가져옵니다.

### 다섯 패치의 처분

처음 질문의 답을 표로 정리하면 다음과 같습니다.

| 패치 | 6.12.123 | 6.18.70 | 다음에 할 일 |
|---|---|---|---|
| 1 `emc2305` 고침 | 버림 | 버림 | 없음 |
| 2 보드 이름 | 들고 감 | 충돌을 풀고 들고 감 | 제품이 끝날 때까지 유지 |
| 3 한 시간마다 출력 | 들고 감 | 함수 이름을 바꿔 들고 감 | 꼭 필요한지 다시 묻기 |
| 4 TMP112 알람 | 들고 감 | 버림 | 없음. 첫 백포트가 알람을 맞게 읽음 |
| 5 ALERT 극성 | 들고 감 | 백포트 네 개로 교체 | 7.3.5 이후의 7.3.y나 7.4 이후로 옮기면 넷 다 버림 |

패치 수는 다섯에서 여섯으로 늘었습니다. 그래도 짐은 줄었습니다. 우리만 책임지는 패치가 넷에서 둘이 되었고, 백포트 넷은 버릴 날이 정해져 있습니다.

여기까지는 패치의 심사입니다. 출하하기 전에는 실제 보드에서 [Ch 19](/blog/embedded/bsp/chapter19-stability-testing)의 부하 시험을 돌리고, 부팅 시간을 옛 커널과 비교합니다([Ch 15](/blog/embedded/bsp/chapter15-boot-time-optimization)). 그다음 시험용 보드 몇 대에 먼저 보내고, 실패하면 옛 슬롯으로 돌아가는지 확인한 뒤 현장에 배포합니다([Ch 18](/blog/embedded/bsp/chapter18-ota-recovery)).

## 도구가 말하는 것과 놓치는 것

지금까지 본 신호에, 패치의 형식을 검사하는 `checkpatch.pl`([뒤에서](#메인라인에-보낼-패치) 실행합니다)을 더해 모았습니다. 오른쪽 칸은 이 글의 실험에서 놓친 것이고, 마지막 행은 이 실험이 재지 않은 것입니다. `range-diff`에서 5번에는 `!`가 붙었지만, 달라진 것은 고칠 자리를 알려 주는 `@@` 줄의 함수 이름뿐이었습니다.

| 확인 방법 | 알려 주는 것 | 놓친 것 |
|---|---|---|
| `git cherry` | 똑같은 변경이 새 커널에 있는지 | 4번: 같은 기능이지만 다르게 쓴 코드 |
| 충돌 없는 `git rebase` | 고칠 자리를 찾았는지 | 3번의 빌드 실패, 5번의 오동작 |
| `git range-diff` | 옮기면서 패치가 달라졌는지 | 3번은 `=`, 5번은 함수 이름만 다른 `!` |
| `checkpatch.pl` | 커널의 코딩 스타일과 형식 | 5번: 경고 0개 |
| 빌드 | 이름과 타입이 맞는지 | 5번: `BIT(10)`의 뜻 |
| 부팅과 온도 읽기 | 드라이버가 붙었는지 | 5번, CR, 알람: 온도는 정상으로 보임 |
| 칩의 레지스터 읽고 쓰기 | 설정이 칩에 도착했는지, 알람이 따라오는지 | 핀의 전압, 실제 온도 |

아래로 갈수록 준비에 손이 많이 가고, 놓치는 것은 줄어듭니다. 그래서 패치마다 "이것이 살아 있다는 것을 무엇으로 확인하나"를 하나씩 정해 두어야 합니다. 5번의 확인 방법이 `temp1_input` 읽기였다면 이 결함은 고객이 찾았을 것입니다. 이런 검사를 모아 돌리는 방법은 [Ch 19](/blog/embedded/bsp/chapter19-stability-testing), 빌드할 때마다 자동으로 돌리는 파이프라인은 [Ch 20](/blog/embedded/bsp/chapter20-production)에 있습니다.

## 처분표 도구 triage.py

앞에서 쓴 `triage.py`는 자기 패치 디렉터리에도 쓸 수 있습니다. 작업 트리는 건드리지 않고, 임시 index 위에서 패치를 붙여 보며 다음을 묻습니다.

1. 패치를 새 버전에서 거꾸로 떼어 낼 수 있나? 떼어 낼 수 있고 같은 자리에 같은 변경이 있으면 `drop`입니다. 줄은 있는데 자리나 파일 모드가 다르면 `read`입니다.
2. 새 버전에 붙나? 붙지 않으면 `conflict`이고, 우리가 더한 줄이 업스트림에서도 늘었는지 셉니다.
3. 붙는다면, 패치가 부르는 함수와 매크로 가운데 옛 버전의 `include/`에는 있고 새 버전에는 없는 이름이 있나? 있으면 `fix`입니다.
4. 고치는 파일이 두 버전 사이에 바뀌었나? 바뀌었으면 `read`이고, 아니면 `carry`입니다. 업스트림이 같은 제목의 패치를 받았다가 되돌린 기록이 있어도 `read`입니다.

종료 코드는 셋입니다. 0은 모든 패치가 `drop`이나 `carry`임, 1은 먼저 읽어야 할 패치가 있음, 2는 입력을 판단할 수 없음입니다. 0이어도 빌드와 부팅은 해야 합니다. 패치가 없는 디렉터리, 없는 태그, diff가 없는 파일, `.diff`처럼 읽지 않는 파일, 옛 버전에 붙지 않는 패치는 모두 2로 끝납니다. 예를 들어 옛 버전을 잘못 적으면 이렇게 됩니다.

```text
$ python3 ../triage.py . v6.18.70 v6.12.123 ../queue-6.12
triage: 0001-hwmon-emc2305-fix-division-by-zero-for-a-small-tach-.patch: does not fit v6.18.70 after the patches before it; wrong OLD or a broken queue
```

`Upstream-Status`가 없는 패치도 `carry`로 넘기지 않고 `read`로 돌립니다. 왜 들고 다니는지 아무도 적지 않은 패치이기 때문입니다.

`carry`를 "괜찮다"로 읽으면 안 됩니다. 내부 함수가 바뀌었는지 볼 때 도구가 비교하는 것은 이름뿐이고, 인자와 반환값의 타입은 보지 않습니다. 예를 들어 6.12에서 `void`였던 `struct gpio_chip`의 `set` 콜백은 6.18에서 `int`를 돌려줍니다. 옛 모양의 콜백을 담은 새 드라이버 파일을 넣어 보면 도구는 `carry`라고 답하고, 빌드는 `incompatible pointer type` 오류로 멈춥니다. 도구는 먼저 읽을 패치를 골라 줄 뿐이고, 판정은 빌드와 부팅이 합니다.

## 업스트림 기여 워크플로

패치를 영영 들고 다니지 않는 방법은 업스트림에 넣는 것입니다. 메인라인에 들어간 코드는 `from_timer()` 같은 이름 변경이 있을 때 바꾸는 쪽이 함께 고쳐 줍니다. 이미 출하한 옛 커널에는 여전히 백포트가 필요하지만, 다음 LTS부터는 짐이 아닙니다.

### 메인라인에 보낼 패치

새 기능과 고침은 메인라인이나 해당 서브시스템의 개발 트리를 기준으로 만듭니다. 6.12에서 만든 패치를 그대로 보내면 받는 쪽에서 붙지 않거나, 4번처럼 이미 있는 기능일 수 있습니다. 순서는 다음과 같습니다.

1. 논리적인 변경 하나를 커밋 하나로 만듭니다. 검토하는 사람이 하나씩 판단하고, 문제가 생기면 그 하나만 되돌릴 수 있습니다.
2. 커밋 메시지에 어떤 문제가 있고 왜 이렇게 고치는지 적습니다. 끝에는 이 코드를 낼 권리가 있다고 확인하는 `Signed-off-by:` 줄을 자기 이름으로 붙입니다(`git commit -s`).
3. `scripts/checkpatch.pl --strict`로 형식을 확인합니다.
4. `scripts/get_maintainer.pl`로 받는 사람과 메일링 리스트를 찾습니다.
5. `git format-patch`로 파일을 만들고 `git send-email`로 보냅니다.

5번 패치에 3단계와 4단계를 실행하면 아래와 같습니다. 뒤의 명령은 메일링 리스트만 보이도록 담당자와 검토자를 뺐습니다(`--nom --nor`).

```text
$ ./scripts/checkpatch.pl --strict --no-tree ../queue-6.12/0005*
total: 0 errors, 0 warnings, 0 checks, 13 lines checked

../queue-6.12/0005-hwmon-lm75-drive-the-TMP112-ALERT-pin-active-high.patch has no obvious style problems and is ready for submission.
$ ./scripts/get_maintainer.pl --nom --nor ../queue-6.12/0005*
linux-hwmon@vger.kernel.org (open list:HARDWARE MONITORING)
linux-kernel@vger.kernel.org (open list)
```

`ready for submission`은 형식에 대한 말입니다. 5번은 보내면 안 되는 패치입니다. 모든 TMP112의 극성을 바꾸므로 다른 회로를 쓰는 보드를 망가뜨립니다. 업스트림이 같은 요구를 디바이스 트리 속성으로 푼 것이 올바른 모양입니다. 보드의 사정은 코드가 아니라 디바이스 트리에 적는다는 [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)의 원칙이 여기서도 기준입니다.

담당자 목록은 버전마다 바뀌므로 표로 외우지 말고 보낼 때마다 새 커널의 스크립트로 찾습니다.

### stable에 요청할 고침

이번 실험에서 업스트림에 할 말이 하나 생겼습니다. v7.1의 고침 두 개가 6.18.70에는 없습니다. 이미 메인라인에 있는 고침이므로 새 패치를 쓸 필요가 없고, stable 팀에 가져가 달라고 요청하면 됩니다. 커널 문서의 stable 규칙은 세 가지 방법을 적습니다.

| 상황 | 방법 |
|---|---|
| 고침을 이제 메인라인에 보낸다 | 패치에 `Cc: stable@vger.kernel.org`를 붙인다. 권장하는 방법 |
| 메인라인에 이미 있고 그대로 붙는다 | 제목, 커밋 ID, 이유, 원하는 버전을 메일로 알린다 |
| 메인라인에 있지만 고쳐야 붙는다 | 고친 패치를 보내고 원본 커밋 ID와 달라진 점을 적는다 |

두 고침은 그대로 붙었으니 둘째 방법입니다. 메일에 담을 내용은 다음 정도입니다.

```text
Subject: please apply two lm75 fixes to 6.18.y

3607422cdeeb ("hwmon: (lm75) Fix AS6200 and TMP112 setup and alarm handling")
05aaac8746c5 ("hwmon: (lm75) Fix configuration register writes.")

Since v6.14 the driver leaves the conversion rate of the TMP112 at 0.25 Hz
while update_interval says 125 ms. temp1_alarm is also inverted while the
ALERT polarity is active low, the default. Both commits are in v7.1 and apply
to 6.18.70 without changes. With them the chip gets the 8 Hz setting and the
alarm follows the POL bit.
The rate is right in 6.12.y. Tested by reading the configuration register back
on an emulated bus, not on a real sensor.
```

이 메일은 보내지 않은 초안입니다. 보내기 전에 메일링 리스트 기록에서 같은 요청이 있었는지 찾고, 실제 센서에서도 확인해야 합니다. 요청하는 고침은 그보다 새로운 지원 중인 stable에도 모두 있어야 합니다. 그래야 사용자가 커널을 올릴 때 고쳤던 결함이 돌아오지 않습니다.

### 보내기 전에 dry-run

메일은 한번 나가면 거둘 수 없습니다. `git send-email --dry-run`은 연결하지 않고 받는 사람과 제목을 보여 줍니다. 연습할 때는 `example.com` 주소를 씁니다. 앞의 요청은 커밋 ID를 적은 메일로 충분하고, 아래는 표의 셋째 방법처럼 패치 자체를 보내야 할 때의 연습입니다. 실제로 보낼 때는 우리만 쓰는 `Upstream-Status` 줄을 커밋 메시지에서 뺍니다.

```text
$ git format-patch -q -o ../stable --subject-prefix='PATCH 6.18.y' -1 myboard-6.18~2
$ git send-email --dry-run --confirm=never --suppress-cc=all \
    --to=stable@example.com ../stable/*.patch
../stable/0001-hwmon-lm75-Fix-configuration-register-writes.patch
Dry-OK. Log says:
Server: localhost
MAIL FROM:<bsp@example.com>
RCPT TO:<stable@example.com>
From: BSP Developer <bsp@example.com>
To: stable@example.com
Subject: [PATCH 6.18.y] hwmon: (lm75) Fix configuration register writes.
Date: Tue, 22 Dec 2026 20:49:19 +0000
Message-ID: <20261222204919.138957-1-bsp@example.com>
X-Mailer: git-send-email 2.47.3
MIME-Version: 1.0
Content-Transfer-Encoding: 8bit

Result: OK
```

`--suppress-cc=all`이 없으면 git은 커밋 메시지의 `Signed-off-by`와 `Cc`에 있는 사람들을 받는 사람에 넣습니다. 실제로 보낼 때는 편리하지만 연습에서는 위험한 기본값입니다. 고친 패치를 정말 stable에 보낼 때는 본문 맨 위에 `commit <원본 커밋 ID> upstream.` 줄도 적습니다. `cherry-pick -x`가 끝에 남기는 줄은 그 형식이 아닙니다.

여러 패치를 묶어 보낼 때는 `b4`가 편합니다. `b4 prep`은 표지 글(cover letter)과 버전 번호를 브랜치에 기록하고, `b4 prep --check`는 묶음 전체에 `checkpatch.pl`을 돌립니다. 백포트의 첫 두 커밋으로 묶음을 만들어 확인하면 커밋마다 결과가 나옵니다. 출력은 결과 부분만 옮겼습니다.

```text
$ b4 prep -n lm75-tmp112 -f v6.18.70
$ git cherry-pick -x $(head -2 ../backports.txt | cut -d' ' -f1) > /dev/null
$ b4 prep --check
● 38bafd4ae291: hwmon: (lm75) Fix AS6200 and TMP112 setup and alarm handling
  ● checkpatch.pl: :419: WARNING: 'continous' may be misspelled - perhaps 'continuous'?
  ● checkpatch.pl: :425: WARNING: Unknown commit id '4b6358e1fe46', maybe rebased or not pulled?
● ecb196585c8b: hwmon: (lm75) Fix configuration register writes.
---
Success: 1, Warning: 2, Error: 0
```

두 번째 경고는 커밋이 틀렸다는 뜻이 아닙니다. 이력을 일부만 받은 저장소라서 그 커밋이 없습니다. 도구의 경고도 원인을 읽고 판단해야 합니다.

### 검토에 답하기

답이 오기까지는 보통 2~3주를 봅니다. 재촉하거나 다시 보내는 것은 적어도 1주를 기다린 뒤에 합니다. 지적을 받으면 고치거나, 고치지 않는 이유를 그 메일에 답합니다. 답하지 않은 지적이 남은 채로 새 버전을 보내면 같은 지적을 다시 받습니다.

고친 패치는 제목에 `[PATCH v2]`를 붙이고(`git format-patch -v2`), 무엇이 달라졌는지 `---` 줄 아래에 적습니다. 그 자리는 커밋 메시지에 들어가지 않습니다. `git range-diff`의 출력도 v1과 v2의 차이를 보여 주기에 좋습니다. 여러 패치로 된 묶음의 새 버전은 이전 메일의 답장으로 달지 말고 새 스레드로 보냅니다. 커널 문서가 권하는 방법이며, 옛 버전은 링크로 가리킵니다.

## 보안 고침과 stable 갱신

CVE(Common Vulnerabilities and Exposures)는 공개된 취약점에 붙는 번호입니다. 고객이 "이 CVE가 고쳐졌나"라고 물어 오면 그 고침만 골라 백포트하고 싶어집니다. 커널 개발자들은 반대로 권합니다. 커널 문서에 적힌 이유는 셋입니다.

- 커널의 버그는 대부분 보안 문제가 될 수 있어서, CVE 팀은 고침에 번호를 넉넉하게 붙입니다. 많은 수가 우리 제품과 상관없습니다.
- 반대로 번호가 붙지 않은 고침이 필요할 때도 있습니다. 문제 하나가 여러 고침을 모아야 풀리기도 합니다.
- stable 릴리스는 전체를 함께 시험하지만, 골라 담은 조합은 아무도 시험하지 않았습니다. `lm75`의 네 커밋 중 셋만 가져왔을 때 POL이 0이었던 것이 작은 예입니다.

그래서 기본은 stable 릴리스를 통째로 받는 것이고, CVE 목록은 "언제까지 받아야 하나"를 정하는 데 씁니다. 우리 설정으로 빌드되는 코드인지, 밖에서 닿을 수 있는지를 보고 급한 것을 가립니다. 지원이 끝난 커널에서 발견된 문제에는 CVE 번호를 붙이지 않습니다. EOL이 지난 뒤 목록이 조용해도 안전해진 것이 아닙니다.

커널 밖의 패키지는 빌드 시스템의 도구로 확인합니다. Buildroot의 `make pkg-stats`와 SBOM은 [Buildroot Ch 18](/blog/embedded/buildroot/chapter18-security-cve)에서, 출하한 이미지 가운데 영향을 받는 것을 찾는 방법은 [Ch 20](/blog/embedded/bsp/chapter20-production)에서 다뤘습니다. 고친 이미지를 현장의 보드에 보내고 실패하면 되돌리는 일은 [Ch 18](/blog/embedded/bsp/chapter18-ota-recovery)의 몫입니다.

## 자주 하는 실수

- **충돌 없이 붙으면 끝났다고 본다.** 3번은 충돌 없이 붙고 빌드에 실패했고, 5번은 빌드까지 되고 동작하지 않았습니다. 패치마다 확인 방법을 정하고 부팅해서 봅니다.
- **왜 들고 다니는지 적지 않는다.** 만든 사람이 떠나면 버려도 되는지 아무도 모릅니다. `Upstream-Status`와 이유를 패치에 적고, 백포트에는 버릴 버전을 적습니다.
- **패치 여러 개를 하나로 합친다.** `lm75.c`의 변경 둘이 한 패치였다면 4번만 버릴 수 없었습니다.
- **EOL 날짜를 문서에 옮겨 적고 잊는다.** 날짜는 늘기도 하고, 지나가기도 합니다. 릴리스를 만들 때마다 `releases.json`을 읽습니다.
- **stable 갱신을 모아서 한다.** 간격이 길어질수록 회귀가 생겼을 때 의심할 범위가 넓어집니다.

## 전체 코드로 재현하기

Debian 13(arm64) 가상 머신에 빈 디스크 2 GB, 메모리 2 GB가 있으면 됩니다. 커널에서 받는 양은 약 170 MB입니다. 패키지는 root로 설치합니다.

```bash
apt-get install --no-install-recommends git git-email libmailtools-perl b4 python3 \
  curl ca-certificates gcc libc6-dev make bc bison flex perl cpio kmod xz-utils \
  busybox-static qemu-system-arm
```

일반 사용자로 작업 폴더를 만들고, 아래 펼침 상자의 파일을 제목에 적힌 경로로 저장한 뒤 준비 스크립트를 실행합니다. 이후 본문의 명령을 위에서부터 차례로 실행합니다.

```bash
mkdir -p ~/lab/board ~/lab/patches
cd ~/lab
bash setup.sh
```

<details>
<summary>준비 스크립트와 받을 파일 목록: setup.sh, sparse.txt, backports.txt</summary>

`setup.sh`는 태그 세 개의 커밋을 받고, 1번 패치를 cherry-pick한 뒤 나머지 넷을 얹어 `queue-6.12/`를 만듭니다. `sparse.txt`는 작업 트리에 꺼낼 파일을 고르고, `backports.txt`는 6.18에서 가져올 커밋 목록입니다.

먼저 준비 스크립트입니다.

```bash title="setup.sh"
#!/bin/bash
# usage: bash setup.sh    make ~/lab/linux and the patch queue of MyBoard
set -e
cd "$(dirname "$0")"
git init -q linux && cd linux
git config maintenance.auto false        # a background gc would download what we left out
git config merge.conflictStyle diff3     # show the common ancestor in a conflict
git config user.name "BSP Developer"; git config user.email bsp@example.com
git remote add origin https://github.com/gregkh/linux
git config remote.origin.promisor true
git config remote.origin.partialCloneFilter blob:none
# commits and directories only; file contents arrive when a checkout needs them
get() { git fetch -q --no-tags --filter=blob:none "$@"; }
get --shallow-exclude=v6.12.119 origin tag v6.18.70
get --shallow-exclude=v6.12.119 origin tag v6.12.123
get --depth=1 origin tag v6.12.119
git sparse-checkout set --no-cone --stdin < ../sparse.txt
git -c advice.detachedHead=false checkout -q v6.18.70
git -c advice.detachedHead=false checkout -q v6.12.123
git checkout -q -b myboard-6.12 v6.12.119
# the first patch was picked from the maintainer's tree before stable had it
git cherry-pick "$(git log -1 --format=%H --grep='emc2305) fix division by zero' v6.18.70)" > /dev/null
git commit -q --amend --no-edit --trailer "Upstream-Status: Backport"
git am -q ../patches/*.patch
git format-patch -q -o ../queue-6.12 v6.12.119
ls ../queue-6.12
```

`!`로 시작하는 줄은 꺼내지 않을 경로입니다.

```text title="sparse.txt"
/*
!/Documentation/
!/arch/*/
/arch/arm64/
/arch/x86/entry/syscalls/
!/arch/arm64/boot/dts/
!/drivers/*/
/drivers/amba/
/drivers/base/
/drivers/char/
/drivers/clk/*.[ch]
/drivers/clocksource/
/drivers/firmware/*.[ch]
/drivers/firmware/psci/
/drivers/firmware/smccc/
/drivers/hwmon/
/drivers/i2c/
/drivers/irqchip/
/drivers/misc/*.[ch]
/drivers/of/
/drivers/perf/
/drivers/tty/
!/fs/*/
/fs/debugfs/
/fs/exportfs/
/fs/devpts/
/fs/iomap/
/fs/kernfs/
/fs/nls/
/fs/notify/
/fs/proc/
/fs/ramfs/
/fs/sysfs/
!/net/
!/samples/
!/sound/
!/tools/*/
/tools/include/
!/rust/
/drivers/bus/
/drivers/pci/
/drivers/video/console/
/drivers/input/
/drivers/power/supply/
Kconfig*
Makefile*
Kbuild*
```

업스트림 커밋 ID와 제목이 한 줄에 하나씩 있습니다.

```text title="backports.txt"
3607422cdeebd1f0c259964bf33aaa9792e21930 hwmon: (lm75) Fix AS6200 and TMP112 setup and alarm handling
05aaac8746c5786eaa779b163fae4ddcd5172707 hwmon: (lm75) Fix configuration register writes.
1be4001d9b9b0cd083ed1e3c7817ad01f29d120a hwmon: (lm75) Support active-high alert polarity
3897309ede38d7f3ff34c4c4583b1dd345666988 hwmon: (lm75) Fix setting polarity mask for chips with 16-bit config register
```

</details>

<details>
<summary>들고 다니는 패치 2~5번</summary>

2번과 3번은 MyBoard 전용 드라이버입니다. 탭과 빈 줄까지 그대로 저장해야 `git am`이 받습니다.

2번은 새 파일과 `Kconfig`, `Makefile` 한 자리씩을 더합니다.

```diff title="patches/0002-misc-add-MyBoard-identification-driver.patch"
From: BSP Developer <bsp@example.com>
Date: Mon, 30 Nov 2026 09:00:00 +0900
Subject: [PATCH] misc: add MyBoard identification driver

Upstream-Status: Inappropriate [board specific]
Signed-off-by: BSP Developer <bsp@example.com>
---
diff --git a/drivers/misc/Kconfig b/drivers/misc/Kconfig
--- a/drivers/misc/Kconfig
+++ b/drivers/misc/Kconfig
@@ -628,4 +628,11 @@ source "drivers/misc/uacce/Kconfig"
 source "drivers/misc/pvpanic/Kconfig"
 source "drivers/misc/mchp_pci1xxxx/Kconfig"
 source "drivers/misc/keba/Kconfig"
+
+config MYBSP_ID
+	bool "MyBoard identification"
+	depends on OF
+	help
+	  Print the device tree model name at boot.
+
 endmenu
diff --git a/drivers/misc/Makefile b/drivers/misc/Makefile
--- a/drivers/misc/Makefile
+++ b/drivers/misc/Makefile
@@ -72,3 +72,4 @@ obj-$(CONFIG_TPS6594_PFSM)	+= tps6594-pfsm.o
 obj-$(CONFIG_NSM)		+= nsm.o
 obj-$(CONFIG_MARVELL_CN10K_DPI)	+= mrvl_cn10k_dpi.o
 obj-y				+= keba/
+obj-$(CONFIG_MYBSP_ID)		+= mybsp-id.o
diff --git a/drivers/misc/mybsp-id.c b/drivers/misc/mybsp-id.c
new file mode 100644
--- /dev/null
+++ b/drivers/misc/mybsp-id.c
@@ -0,0 +1,14 @@
+// SPDX-License-Identifier: GPL-2.0
+#include <linux/init.h>
+#include <linux/of.h>
+#include <linux/printk.h>
+
+static int __init mybsp_id_init(void)
+{
+	const char *model = "unknown";
+
+	of_property_read_string(of_root, "model", &model);
+	pr_info("mybsp-id: %s\n", model);
+	return 0;
+}
+device_initcall(mybsp_id_init);
```

3번은 2번의 드라이버에 타이머를 넣습니다.

```diff title="patches/0003-misc-mybsp-id-repeat-the-board-name-every-hour.patch"
From: BSP Developer <bsp@example.com>
Date: Mon, 30 Nov 2026 09:00:00 +0900
Subject: [PATCH] misc: mybsp-id: repeat the board name every hour

Logs from long tests are rotated, so the line printed at boot is gone when
somebody reads them.

Upstream-Status: Inappropriate [board specific]
Signed-off-by: BSP Developer <bsp@example.com>
---
diff --git a/drivers/misc/mybsp-id.c b/drivers/misc/mybsp-id.c
--- a/drivers/misc/mybsp-id.c
+++ b/drivers/misc/mybsp-id.c
@@ -1,14 +1,30 @@
 // SPDX-License-Identifier: GPL-2.0
 #include <linux/init.h>
+#include <linux/jiffies.h>
 #include <linux/of.h>
 #include <linux/printk.h>
+#include <linux/timer.h>
 
-static int __init mybsp_id_init(void)
+struct mybsp_id {
+	struct timer_list timer;
+	const char *model;
+};
+
+static struct mybsp_id board = { .model = "unknown" };
+
+static void mybsp_id_print(struct timer_list *t)
 {
-	const char *model = "unknown";
+	struct mybsp_id *id = from_timer(id, t, timer);
 
-	of_property_read_string(of_root, "model", &model);
-	pr_info("mybsp-id: %s\n", model);
+	pr_info("mybsp-id: %s\n", id->model);
+	mod_timer(&id->timer, jiffies + 3600 * HZ);
+}
+
+static int __init mybsp_id_init(void)
+{
+	of_property_read_string(of_root, "model", &board.model);
+	timer_setup(&board.timer, mybsp_id_print, 0);
+	mybsp_id_print(&board.timer);
 	return 0;
 }
 device_initcall(mybsp_id_init);
```

4번은 TMP112에도 AS6200의 알람 코드를 쓰게 합니다.

```diff title="patches/0004-hwmon-lm75-report-the-TMP112-alarm.patch"
From: BSP Developer <bsp@example.com>
Date: Mon, 30 Nov 2026 09:00:00 +0900
Subject: [PATCH] hwmon: (lm75) report the TMP112 alarm

TMP112 has the same alert bit as AS6200. Show it as temp1_alarm.

Upstream-Status: Pending
Signed-off-by: BSP Developer <bsp@example.com>
---
diff --git a/drivers/hwmon/lm75.c b/drivers/hwmon/lm75.c
--- a/drivers/hwmon/lm75.c
+++ b/drivers/hwmon/lm75.c
@@ -276,6 +276,7 @@ static const struct lm75_params device_params[] = {
 		.default_sample_time = 125,
 		.num_sample_times = 4,
 		.sample_times = (unsigned int []){ 125, 250, 1000, 4000 },
+		.alarm = true,
 	},
 	[tmp175] = {
 		.set_mask = 3 << 5,	/* 12-bit mode */
@@ -418,6 +419,7 @@ static int lm75_read(struct device *dev, enum hwmon_sensor_types type,
 		if (attr == hwmon_temp_alarm) {
 			switch (data->kind) {
 			case as6200:
+			case tmp112:
 				*val = (regval >> 5) & 0x1;
 				break;
 			default:
```

5번은 probe가 끝나기 전에 비트 10을 켭니다.

```diff title="patches/0005-hwmon-lm75-drive-the-TMP112-ALERT-pin-active-high.patch"
From: BSP Developer <bsp@example.com>
Date: Mon, 30 Nov 2026 09:00:00 +0900
Subject: [PATCH] hwmon: (lm75) drive the TMP112 ALERT pin active high

The alert output of the sensor on MyBoard goes to an active-high input.
POL is bit 2 of the first configuration byte, bit 10 of the register.

Upstream-Status: Pending
Signed-off-by: BSP Developer <bsp@example.com>
---
diff --git a/drivers/hwmon/lm75.c b/drivers/hwmon/lm75.c
--- a/drivers/hwmon/lm75.c
+++ b/drivers/hwmon/lm75.c
@@ -688,6 +688,13 @@ static int lm75_probe(struct i2c_client *client)
 	if (err)
 		return err;
 
+	/* MyBoard: ALERT drives an active-high input, so set POL */
+	if (data->kind == tmp112) {
+		err = regmap_set_bits(data->regmap, LM75_REG_CONF, BIT(10));
+		if (err)
+			return err;
+	}
+
 	err = devm_add_action_or_reset(dev, lm75_remove, data);
 	if (err)
 		return err;
```

</details>

<details>
<summary>빌드와 부팅 검사: test.config, build.sh, boot.sh, board/</summary>

`board/init`이 PID 1로 실행되어 가짜 센서를 만들고 드라이버를 붙인 뒤 레지스터를 읽습니다.

커널 설정은 `allnoconfig`에 다음 항목만 더한 것입니다.

```text title="test.config"
CONFIG_64BIT=y
CONFIG_PRINTK=y
CONFIG_BLK_DEV_INITRD=y
CONFIG_RD_GZIP=y
CONFIG_BINFMT_ELF=y
CONFIG_BINFMT_SCRIPT=y
CONFIG_MULTIUSER=y
CONFIG_FUTEX=y
CONFIG_POSIX_TIMERS=y
CONFIG_TTY=y
CONFIG_SERIAL_AMBA_PL011=y
CONFIG_SERIAL_AMBA_PL011_CONSOLE=y
CONFIG_PROC_FS=y
CONFIG_SYSFS=y
CONFIG_DEVTMPFS=y
CONFIG_MODULES=y
CONFIG_I2C=y
CONFIG_I2C_CHARDEV=y
CONFIG_I2C_STUB=m
CONFIG_HWMON=y
CONFIG_SENSORS_LM75=y
CONFIG_SENSORS_EMC2305=y
CONFIG_MYBSP_ID=y
CONFIG_LOCALVERSION="-mybsp"
```

빌드 스크립트는 이 설정으로 커널 이미지와 모듈을 만듭니다.

```bash title="build.sh"
#!/bin/bash
# usage: build.sh OUT    build Image and the modules from ~/lab/linux
set -e
OUT=$(realpath -m "$1"); mkdir -p "$OUT"
cd "$(dirname "$0")/linux"
make -s O="$OUT" KCONFIG_ALLCONFIG="$PWD/../test.config" allnoconfig
make -s -j3 LOCALVERSION= O="$OUT" Image modules
```

부팅 스크립트는 작은 initramfs를 묶어 QEMU로 띄우고, `ok`가 세 줄이고 `FAIL`이 없을 때만 0으로 끝납니다.

```bash title="boot.sh"
#!/bin/bash
# usage: boot.sh OUT    boot OUT with the pretend sensor; exit 1 when a check fails
set -e
OUT=$(realpath "$1"); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
cp -r "$(dirname "$0")/board" "$T/mod"
make -s -C "$OUT" M="$T/mod" modules
mkdir -p "$T/root/bin"; cp /bin/busybox "$T/root/bin/"
install -m 755 "$T/mod/init" "$T/root/init"
cp "$OUT"/drivers/i2c/i2c-stub.ko "$T/mod/mybsp-test.ko" "$T/root/"
(cd "$T/root" && find . | cpio -o -H newc --quiet | gzip -1) > "$T/initrd"
timeout 60 qemu-system-aarch64 -M virt -cpu cortex-a57 -m 256 -nographic -nic none -no-reboot \
  -kernel "$OUT/arch/arm64/boot/Image" -initrd "$T/initrd" \
  -append "console=ttyAMA0 quiet" < /dev/null | tr -d '\r' | tee "$T/log"
[ "$(grep -c '^ok ' "$T/log")" = 3 ] && ! grep -q '^FAIL' "$T/log"
```

시험용 모듈의 빌드 파일은 한 줄입니다.

```makefile title="board/Kbuild"
obj-m += mybsp-test.o
```

보드 안에서 실행되는 검사는 다음과 같습니다.

```bash title="board/init"
#!/bin/busybox sh
# runs as PID 1: put a pretend TMP112 on the bus, load the driver, read the chip back
/bin/busybox mkdir -p /proc /sys /dev /usr/bin /usr/sbin /sbin
/bin/busybox --install -s
mount -t proc proc /proc; mount -t sysfs sysfs /sys; mount -t devtmpfs dev /dev
echo 1 > /proc/sys/kernel/printk
echo "kernel  $(uname -r)"
dmesg | grep -o 'mybsp-id: .*'
insmod /i2c-stub.ko chip_addr=0x48
i2cset -y 0 0x48 0 0x0019 w     # 25 degrees C, first byte in the low half
i2cset -y 0 0x48 1 0xa060 w     # configuration at power-up: 0x60 0xa0
insmod /mybsp-test.ko
cd /sys/class/hwmon/hwmon0
echo "sysfs   temp1_input=$(cat temp1_input) update_interval=$(cat update_interval)"
word=$(i2cget -f -y 0 0x48 1 w); first=$((word & 255)); second=$((word >> 8))
printf 'chip    configuration bytes 0x%02x 0x%02x\n' $first $second
check() { [ "$2" = "$3" ] && echo "ok      $1=$2" || echo "FAIL    $1=$2, want $3"; }
check POL $((first >> 2 & 1)) 1
check CR $((second >> 6)) 3
pol=$((first >> 2 & 1))
alarm() { i2cset -f -y 0 0x48 1 $((word & ~0x2000 | $1 << 13)) w; cat temp1_alarm; }   # $1: the AL bit
check ALARM "$(alarm 0)$(alarm 1)" "$((1 - pol))$pol"   # hot when AL equals POL
poweroff -f
```

시험용 모듈은 디바이스 트리 대신 센서의 주소와 속성을 커널에 알립니다.

```c title="board/mybsp-test.c"
// SPDX-License-Identifier: GPL-2.0
/* What the device tree of MyBoard says: a TMP112 at 0x48, ALERT active high */
#include <linux/i2c.h>
#include <linux/module.h>
#include <linux/property.h>

static const struct property_entry sensor_props[] = {
	PROPERTY_ENTRY_BOOL("ti,alert-polarity-active-high"),
	{ }
};
static const struct software_node sensor_node = { .properties = sensor_props };
static const struct i2c_board_info sensor_info = {
	I2C_BOARD_INFO("tmp112", 0x48),
	.swnode = &sensor_node,
};
static struct i2c_client *sensor;

static int __init mybsp_test_init(void)
{
	struct i2c_adapter *bus = i2c_get_adapter(0);

	if (!bus)
		return -ENODEV;
	sensor = i2c_new_client_device(bus, &sensor_info);
	i2c_put_adapter(bus);
	return PTR_ERR_OR_ZERO(sensor);
}
module_init(mybsp_test_init);

static void __exit mybsp_test_exit(void)
{
	i2c_unregister_device(sensor);
}
module_exit(mybsp_test_exit);

MODULE_DESCRIPTION("MyBoard sensor test");
MODULE_LICENSE("GPL");
```

</details>

<details>
<summary>bisect 단계 스크립트: bisect-step.sh</summary>

CR 검사만 봅니다. 순정 커널에는 5번 패치가 없어 POL은 늘 실패하고, 알람은 바이트 순서와 상관없는 결함이기 때문입니다.

```bash title="bisect-step.sh"
#!/bin/bash
# called by git bisect run: put one version of lm75.c into the 6.18 tree and boot it
git show BISECT_HEAD:drivers/hwmon/lm75.c > drivers/hwmon/lm75.c
bash ../build.sh ../out-6.18 > /dev/null 2>&1 || exit 125   # this version cannot be judged
log=$(bash ../boot.sh ../out-6.18)
grep -q ' CR=' <<< "$log" || exit 125                       # no answer from this boot
grep '^ok  *CR' <<< "$log"
```

</details>

<details>
<summary>처분표 도구: triage.py</summary>

python3 표준 라이브러리와 git만 씁니다.

```python title="triage.py"
#!/usr/bin/env python3
"""usage: triage.py REPO OLD NEW PATCH_DIR    sort a patch queue before moving it from OLD to NEW

exit 0: nothing left to decide, 1: a person has to look, 2: the input cannot be judged"""
import collections, os, re, subprocess, sys, tempfile

def stop(message):
    print(f"triage: {message}", file=sys.stderr)
    sys.exit(2)

if len(sys.argv) != 5:
    stop(__doc__.splitlines()[0])
repo, old, new, folder = sys.argv[1:]
folder = os.path.abspath(folder)
scratch = tempfile.TemporaryDirectory()

def git(*args, index=None, ok=(0,)):
    env = dict(os.environ, LC_ALL="C", GIT_NO_LAZY_FETCH="1")
    if index:
        env["GIT_INDEX_FILE"] = os.path.join(scratch.name, index)
    r = subprocess.run(["git", "-C", repo, *args], env=env, capture_output=True, text=True, errors="replace")
    if r.returncode not in ok or re.search("unable to read|failed to read|missing blob", r.stderr):
        stop(f"git {args[0]} failed: {r.stderr.strip() or r.returncode}")
    return r

def applies(patch, index, *options):
    """try the patch on an index; only 'does not fit' counts as no"""
    r = git("apply", "--cached", *options, patch, index=index, ok=(0, 1))
    return r.returncode == 0

def entry(index, path):
    """mode, blob ID and content of one file on an index"""
    listed = git("ls-files", "-s", "--", path, index=index).stdout.split()
    return (listed[0], listed[1], git("cat-file", "-p", listed[1]).stdout) if listed else ("", "", "")

def landed(before, mine, theirs):
    """does NEW hold the change of this patch at the same place, file mode included?"""
    if mine[0] not in (before[0], theirs[0]):
        return False
    if mine[1] in (before[1], theirs[1]):
        return True
    sides = []
    for name, (_, _, content) in zip(("theirs", "before", "mine"), (theirs, before, mine)):
        sides.append(os.path.join(scratch.name, name))
        with open(sides[-1], "w", errors="replace") as f:
            f.write(content)
    return git("merge-file", "-p", "-q", *sides, ok=range(256)).stdout == theirs[2]

def count(tree, path, line):
    text = files.setdefault((tree, path), git("show", f"{tree}:{path}", ok=(0, 128)).stdout.splitlines())
    return sum(line == other.strip() for other in text)

def declared(tree, name):
    r = git("grep", "-qwF", name, tree, "--", "include", ok=(0, 1))
    return r.returncode == 0

repo = git("rev-parse", "--show-toplevel").stdout.strip()     # git apply skips files outside a subdirectory
for name in old, new:
    if git("rev-parse", "-q", "--verify", f"{name}^{{commit}}", ok=(0, 1, 128)).returncode:
        stop(f"no such commit: {name}")
if git("rev-parse", f"{old}^{{tree}}").stdout == git("rev-parse", f"{new}^{{tree}}").stdout:
    stop("OLD and NEW are the same tree")
try:
    found = sorted(os.listdir(folder))
except OSError as error:
    stop(error)
names = [n for n in found if n.endswith(".patch")]
if other := [n for n in found if n.endswith((".diff", ".mbox", ".gz", ".xz"))]:
    stop(f"{other[0]}: only *.patch files are read; rename or remove it")
if not names:
    stop(f"no *.patch files in {folder}")

files, blocked, totals = {}, {}, collections.Counter()
subjects = set(git("log", "--format=%s", f"{old}..{new}").stdout.splitlines())
git("read-tree", old, index="old")
git("read-tree", new, index="new")
for name in names:
    patch = os.path.join(folder, name)
    text = open(patch, errors="replace").read()
    pairs = re.findall(r"^diff --git a/(\S+) b/(\S+)$", text, re.M)
    if not pairs or len(pairs) != len(re.findall(r"^diff --", text, re.M)):
        stop(f"{name}: no diff in this file, or one that this tool cannot read")
    paths = sorted({path for pair in pairs for path in pair})
    before = {path: entry("old", path) for path in paths}
    if not applies(patch, "old"):
        stop(f"{name}: does not fit {old} after the patches before it; wrong OLD or a broken queue")
    status = re.search(r"^Upstream-Status: (\w+)", text, re.M)
    added = [l[1:].strip() for l in text.splitlines() if l[:1] == "+" and l[:4] != "+++ "]
    used = sorted(set(re.findall(r"\b([A-Za-z_]\w{3,})\s*\(", "\n".join(added))))
    notes = []
    # question 1: can the patch be taken out of NEW? then NEW may already have it
    if applies(patch, "new", "--check", "-R"):
        verdict = "drop"
        notes.append(f"every line is already in {new}")
        if applies(patch, "new", "--check"):
            verdict = "read"
            notes.append("but it also fits a second time")
        elif not all(landed(before[p], entry("old", p), entry("new", p)) for p in paths):
            verdict = "read"
            notes.append("but at another place, or without the file mode of this patch")
    # question 2: does it fit NEW?
    elif applies(patch, "new"):
        # question 3: did something it calls disappear?   question 4: did its files change?
        gone = [f for f in used if declared(old, f) and not declared(new, f)]
        moved = [l.split("\t") for l in git("diff", "--numstat", old, new, "--", *paths).stdout.splitlines()]
        verdict = "fix" if gone else "read" if moved else "carry"
        notes += [f"{f}() is gone from include/" for f in gone]
        notes += [f"fits, but {p} changed around it (+{a} -{d})" for a, d, p in moved]
    # it does not fit: name the files, and count new lines that upstream added too
    else:
        verdict = "conflict"
        for path in paths:
            if applies(patch, "new", f"--include={path}"):
                continue
            notes.append(f"{path} does not fit" + (f" (see {blocked[path]})" if path in blocked else ""))
            blocked.setdefault(path, name[:4])
            mine = [l for l in re.split(r"^diff --git ", text, flags=re.M) if f" b/{path}\n" in l][0]
            lines = [l[1:].strip() for l in mine.splitlines() if l[:1] == "+" and l[:4] != "+++ "]
            lines = [l for l in lines if len(l) > 8]
            twin = [l for l in lines if count(new, path, l) > count(old, path, l)]
            if twin:
                notes.append(f"{len(twin)} of its {len(lines)} new lines came from upstream too; compare before merging")
    title = re.search(r"^Subject: (?:\[[^]]*\] )?(.*(?:\n[ \t].*)*)", text, re.M)
    if title and f'Revert "{" ".join(title[1].split())}"' in subjects:
        notes.append("upstream took a patch with this title and reverted it")
        verdict = "read" if verdict == "carry" else verdict
    if not status:
        notes.append("no Upstream-Status: nobody wrote down why this is carried")
        verdict = "read" if verdict in ("carry", "drop") else verdict
    totals[verdict] += 1
    print(f"{verdict:9}{name[:52]}  [{status[1] if status else '?'}]")
    for note in notes:
        print(f"{'':9}- {note}")
print(" ".join(f"{k}={totals[k]}" for k in ("drop", "carry", "fix", "read", "conflict")))
print("'carry' means nothing suspicious was found. Build and boot decide.")
sys.exit(1 if totals["fix"] + totals["read"] + totals["conflict"] else 0)
```

</details>

`setup.sh`에서 `maintenance.auto false`는 빼면 안 됩니다. 이력을 일부만 받은 저장소에서 git의 자동 정리가 돌면, 일부러 받지 않은 이력을 조용히 내려받기 시작합니다. 끝난 뒤 정리는 `~/lab`을 지우면 됩니다.

## 정리

- 커널을 올릴 때는 패치마다 묻습니다. 새 커널에 있으면 버리고, 우리 보드만의 것이면 들고 가고, 메인라인에 고침이 있으면 백포트로 바꾸고, 없으면 보냅니다.
- 6.12.119에서 6.12.123으로 갈 때는 하나를 버리는 것으로 끝났습니다. 6.18.70으로 갈 때는 다섯 가운데 그대로 들고 간 패치가 없었습니다.
- 충돌이 없다는 것은 자리를 찾았다는 뜻입니다. 이름은 빌드가, 숫자의 뜻은 칩의 레지스터가 확인해 주었습니다.
- LTS의 EOL은 바뀌므로 결정하는 날 kernel.org에서 읽습니다. 더 새로운 LTS로 옮긴다고 지원 기간이 늘 길어지지는 않습니다.
- 들고 가는 패치에는 이유와 버릴 때를 적고, 보안 고침은 골라 담기보다 stable 릴리스를 통째로 받습니다.

## 시리즈를 마치며

BSP Development는 보드에 전원을 넣기 전의 질문에서 시작해, 출하한 보드를 몇 년 뒤에도 고칠 수 있는가로 끝납니다. 아래 표는 단계마다 답한 질문과 그 장입니다.

| 단계 | 답한 질문 | 장 |
|---|---|---|
| 읽기 | 이 보드에 무엇이 있고 어떻게 적나 | [1](/blog/embedded/bsp/chapter01-what-is-bsp), [2](/blog/embedded/bsp/chapter02-datasheet), [3](/blog/embedded/bsp/chapter03-device-tree-design), [4](/blog/embedded/bsp/chapter04-pinmux-clock) |
| 켜기 | 전원에서 로그인까지 어디서 멈추나 | [5](/blog/embedded/bsp/chapter05-ddr-params), [6](/blog/embedded/bsp/chapter06-u-boot-porting), [7](/blog/embedded/bsp/chapter07-tfa-trustzone), [8](/blog/embedded/bsp/chapter08-kernel-config), [9](/blog/embedded/bsp/chapter09-smp-bringup), [10](/blog/embedded/bsp/chapter10-first-boot), [11](/blog/embedded/bsp/chapter11-bootlog-debugging) |
| 다듬기 | 장치, 전력, 온도, 부팅 시간이 요구에 맞나 | [12](/blog/embedded/bsp/chapter12-driver-add), [13](/blog/embedded/bsp/chapter13-power-management), [14](/blog/embedded/bsp/chapter14-thermal-watchdog), [15](/blog/embedded/bsp/chapter15-boot-time-optimization) |
| 내보내기 | 이미지를 만들고, 고치고, 증명할 수 있나 | [16](/blog/embedded/bsp/chapter16-rootfs), [17](/blog/embedded/bsp/chapter17-image-packaging), [18](/blog/embedded/bsp/chapter18-ota-recovery), [19](/blog/embedded/bsp/chapter19-stability-testing), [20](/blog/embedded/bsp/chapter20-production) |
| 지키기 | 커널이 움직일 때 우리 패치는 어디로 가나 | 21 |

이 장의 결함은 앞 장의 도구로 잡았습니다. 데이터시트의 비트 표([Ch 2](/blog/embedded/bsp/chapter02-datasheet))로 틀린 값을 알아봤고, 디바이스 트리([Ch 3](/blog/embedded/bsp/chapter03-device-tree-design))로 보드의 사정을 코드에서 떼어 냈습니다. 유지보수에서는 커널이 바뀐 자리에 맞는 앞 장으로 돌아가 다시 확인합니다.

다음에 읽을 시리즈는 지금 막힌 곳에 따라 고릅니다.

- 이미지를 만드는 일이 손에 익지 않았다면 [Buildroot](/blog/embedded/buildroot/chapter01-problem)
- 드라이버와 주변장치를 하나씩 직접 다뤄 보고 싶다면 [Modern Embedded Recipes](/blog/embedded/modern-recipes/00-preface)
- secure boot과 키 관리가 다음 요구라면 [Embedded Security](/blog/embedded/embedded-security/chapter01-threat-model)
- Linux가 없는 작은 MCU로 내려간다면 스케줄러와 컨텍스트 스위치를 다루는 [Practical RTOS Internals](/blog/embedded/rtos/practical-internals/00-preface), RISC-V 보드 하나를 끝까지 써 보는 [ESP32-C3 Mastering](/blog/embedded/riscv/esp32-c3-mastering/chapter01-overview)

## 근거 자료

- kernel.org: [릴리스와 longterm 목록](https://www.kernel.org/category/releases.html), [`releases.json`](https://www.kernel.org/releases.json)
- Linux 6.18.70 커널 문서: [`submitting-patches`](https://github.com/gregkh/linux/blob/v6.18.70/Documentation/process/submitting-patches.rst)(검토 대기 시간, 새 버전을 보내는 방법), [`stable-kernel-rules`](https://github.com/gregkh/linux/blob/v6.18.70/Documentation/process/stable-kernel-rules.rst), [`cve`](https://github.com/gregkh/linux/blob/v6.18.70/Documentation/process/cve.rst), [`stable-api-nonsense`](https://github.com/gregkh/linux/blob/v6.18.70/Documentation/process/stable-api-nonsense.rst)(내부 함수가 바뀌는 이유)
- `lm75` 드라이버: [v6.12.119](https://github.com/gregkh/linux/blob/v6.12.119/drivers/hwmon/lm75.c), [v6.18.70](https://github.com/gregkh/linux/blob/v6.18.70/drivers/hwmon/lm75.c), [v7.4](https://github.com/gregkh/linux/blob/v7.4/drivers/hwmon/lm75.c)
- `lm75`의 커밋: [바이트 순서를 바꾼 커밋](https://github.com/torvalds/linux/commit/6da24a25f766e02fbfc07570b5560154818ba59d), 백포트한 [설정과 알람](https://github.com/torvalds/linux/commit/3607422cdeebd1f0c259964bf33aaa9792e21930), [레지스터 쓰기](https://github.com/torvalds/linux/commit/05aaac8746c5786eaa779b163fae4ddcd5172707), [극성 속성](https://github.com/torvalds/linux/commit/1be4001d9b9b0cd083ed1e3c7817ad01f29d120a), [극성 비트](https://github.com/torvalds/linux/commit/3897309ede38d7f3ff34c4c4583b1dd345666988)
- `gpio_chip`의 `set` 콜백: [v6.12.119](https://github.com/gregkh/linux/blob/v6.12.119/include/linux/gpio/driver.h#L443), [v6.18.70](https://github.com/gregkh/linux/blob/v6.18.70/include/linux/gpio/driver.h#L424)
- TI [TMP112 데이터시트](https://www.ti.com/lit/ds/symlink/tmp112.pdf)(SBOS473L): 변환 속도는 Table 7-5, 설정 레지스터는 Table 7-10, POL과 알람 비트의 관계는 7.5.3.8절
- Git 문서: [`git cherry`](https://git-scm.com/docs/git-cherry), [`git rebase`](https://git-scm.com/docs/git-rebase), [`git range-diff`](https://git-scm.com/docs/git-range-diff), [`git bisect`](https://git-scm.com/docs/git-bisect)
- Yocto Project 6.0.5: [`Upstream-Status`의 값](https://docs.yoctoproject.org/6.0.5/contributor-guide/recipe-style-guide.html#patch-upstream-status)
- b4 문서: [기여자용 `b4 prep`](https://b4.docs.kernel.org/en/latest/contributor/prep.html)

## 관련 항목

- [Ch 20: 양산 환경 구축](/blog/embedded/bsp/chapter20-production) — 갱신한 커널을 재현 가능하게 빌드하고 서명해 내보낼 때
- [Ch 2: SoC 데이터시트 읽기](/blog/embedded/bsp/chapter02-datasheet) — 메인라인에 들어간 erratum 대응이 우리 커널에도 있는지 확인할 때
- [Ch 12: BSP 드라이버 추가](/blog/embedded/bsp/chapter12-driver-add) — 들고 다닐 드라이버를 처음 만들 때
- [Buildroot Ch 12: 커널 Customize](/blog/embedded/buildroot/chapter12-kernel-customize) — 이 패치 디렉터리를 Buildroot의 커널 빌드에 넣을 때
