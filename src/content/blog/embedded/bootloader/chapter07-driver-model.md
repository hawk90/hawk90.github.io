---
title: "U-Boot Driver Model 내부 — uclass·driver·device 추상화 구조"
slug: "embedded/bootloader/chapter07-driver-model"
date: 2026-05-09T09:07:00
description: "U-Boot DT에 추가한 장치가 동작하지 않을 때 dm tree의 한 줄로 원인을 좁힙니다. 줄이 없는 경우, 빈 칸인 경우, +인데 응답이 없는 경우를 bind·probe 순서와 드라이버 선언으로 설명합니다."
series: "Bootloader Internals"
seriesOrder: 7
tags: [embedded, bootloader, u-boot, driver-model]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> 장치가 동작하지 않으면 `dm tree`에서 그 장치의 줄부터 찾습니다. 줄이 없으면 bind 문제이고, `[   ]`이면 아직 쓰지 않았거나 probe에 실패한 것이며, `[ + ]`이면 드라이버의 probe까지는 성공한 것입니다.

보드에 실시간 시계(RTC, Real Time Clock) 칩을 달고 U-Boot의 디바이스 트리(DT, Device Tree)에 노드를 추가했다고 해 봅시다. 그런데 `date` 명령이 시각을 보여 주지 않습니다. DT를 잘못 썼는지, 드라이버가 빌드에 빠졌는지, 칩이 응답하지 않는지에 따라 고칠 곳이 다릅니다.

U-Boot Driver Model은 장치를 만드는 단계(bind)와 하드웨어를 초기화하는 단계(probe)를 나눕니다. 두 단계 가운데 어디까지 갔는지가 `dm tree`에 나타나므로 원인도 거기서부터 좁힐 수 있습니다. 이 장은 U-Boot v2024.04를 기준으로 하고, 출력은 QEMU의 `qemu_arm64` 빌드에 NVMe 장치 하나를 붙여 얻었습니다.

![DT 노드가 부팅할 때 bind되고 처음 쓸 때 probe되는 순서. 아래에는 각 단계에서 dm tree에 보이는 것: 짝을 못 찾으면 줄이 없고, bind만 됐거나 probe에 실패하면 빈 칸, probe에 성공하면 더하기 표시](/images/blog/bootloader/diagrams/chapter07-driver-model.svg)

그림의 윗줄이 장치가 거치는 단계이고 아랫줄이 `dm tree`에 보이는 결과입니다. probe 실패가 `[ + ]`가 아니라 가운데 칸으로 돌아간다는 점을 눈여겨봅니다.

## uclass, 드라이버, 장치

`date` 명령은 RTC 칩이 DS1339인지 PL031인지 모릅니다. 칩마다 명령을 따로 만들지 않으려면 "시각을 읽는다"는 공통 함수와 칩별 코드를 이어 주는 층이 필요합니다. Driver Model은 이를 세 요소로 나눕니다.

| 요소 | 하는 일 | RTC의 예 |
| --- | --- | --- |
| uclass | 같은 방식으로 다루는 장치의 묶음과 공통 함수 | `UCLASS_RTC`, `dm_rtc_get()` |
| 드라이버 | 특정 하드웨어를 다루는 코드 | `rtc-ds1307`, `rtc-pl031` |
| 장치(`struct udevice`) | 드라이버를 주소·버스에 연결한 인스턴스 | `pl031@9010000` |

uclass의 공통 함수는 장치에 연결된 드라이버의 함수 표(`ops`)를 찾아 부릅니다. `drivers/rtc/rtc-uclass.c`의 시각 읽기 함수가 그 전부를 보여 줍니다.

```c
int dm_rtc_get(struct udevice *dev, struct rtc_time *time)
{
	struct rtc_ops *ops = rtc_get_ops(dev);

	assert(ops);
	if (!ops->get)
		return -ENOSYS;
	return ops->get(dev, time);
}
```

그래서 새 칩을 지원할 때는 `date`를 고치지 않고 드라이버의 `ops`만 채웁니다. 어떤 uclass에 어떤 장치가 있는지는 `dm uclass`로 봅니다.

```text
=> dm uclass serial
uclass 108: serial
0   * pl011@9000000 @ 7e698d10, seq 0
```

직렬 포트 장치가 하나 있고 순번(seq)은 0입니다. 여기서는 `*`가 probe된 장치라는 표시이고, `@` 뒤는 `struct udevice`가 놓인 RAM 주소입니다.

## bind: DT 노드가 장치가 되는 조건

부팅할 때 U-Boot는 DT 노드를 훑으며 노드의 `compatible` 문자열을 빌드에 들어간 드라이버의 표와 비교합니다. 맞는 드라이버가 있으면 `struct udevice`를 만듭니다. QEMU의 직렬 포트 PL011로 양쪽을 맞대어 보겠습니다. 먼저 U-Boot가 쓰는 DT의 노드입니다.

```text
=> fdt addr $fdtcontroladdr
Working FDT set to 7e596d90
=> fdt print /pl011@9000000
pl011@9000000 {
	clock-names = "uartclk", "apb_pclk";
	clocks = <0x00008000 0x00008000>;
	interrupts = <0x00000000 0x00000001 0x00000004>;
	reg = <0x00000000 0x09000000 0x00000000 0x00001000>;
	compatible = "arm,pl011", "arm,primecell";
};
```

드라이버 쪽의 표는 `drivers/serial/serial_pl01x.c`에 있습니다. `arm,pl011`이 노드의 첫 문자열과 같습니다.

```c
static const struct udevice_id pl01x_serial_id[] ={
	{.compatible = "arm,pl011", .data = TYPE_PL011},
	{.compatible = "arm,pl010", .data = TYPE_PL010},
	{}
};
```

이 표를 드라이버에 연결하는 것이 `U_BOOT_DRIVER` 선언입니다. bind와 probe에서 쓸 함수도 여기에 적습니다.

```c
U_BOOT_DRIVER(serial_pl01x) = {
	.name	= "serial_pl01x",
	.id	= UCLASS_SERIAL,
#if CONFIG_IS_ENABLED(OF_REAL)
	.of_match = of_match_ptr(pl01x_serial_id),
	.of_to_plat = of_match_ptr(pl01x_serial_of_to_plat),
#endif
	.plat_auto	= sizeof(struct pl01x_serial_plat),
	.probe = pl01x_serial_probe,
	.ops	= &pl01x_serial_ops,
	.flags = DM_FLAG_PRE_RELOC,
	.priv_auto	= sizeof(struct pl01x_priv),
};
```

| 필드 | 쓰이는 때 | 뜻 |
| --- | --- | --- |
| `.id` | bind | 소속 uclass |
| `.of_match` | bind | DT `compatible`과 비교할 표. `.data`로 변종을 구분 |
| `.flags` | bind | `DM_FLAG_PRE_RELOC`이면 U-Boot가 DRAM으로 옮겨 가기 전에도 bind([아래](#부팅-초기에만-장치가-없을-때)) |
| `.of_to_plat` | probe 직전 | `reg` 같은 DT 속성을 구조체로 옮김 |
| `.probe` | probe | 하드웨어 초기화 |
| `.ops` | probe 뒤 | uclass가 부르는 함수 표 |
| `*_auto` | bind, probe | Driver Model이 대신 할당할 구조체 크기 |

주소를 잘못 적어도 bind는 됩니다. bind에서 비교하는 것은 `compatible`이고, `reg`는 그 뒤 `.of_to_plat`이 읽기 때문입니다. 다만 I2C처럼 버스가 자식의 주소를 bind 때 확인하는 경우에는 `reg`가 아예 없으면 bind도 실패합니다(`i2c_child_post_bind()`).

드라이버를 직접 쓴다면 이 구분을 지켜야 합니다. 설계 문서는 `.bind` 함수에서 하드웨어를 초기화하거나 메모리를 할당하지 말고, 그런 일은 모두 probe에 두라고 정합니다. bind는 쓰지 않을 장치에도 실행되고, 이때는 클록이나 전원이 아직 준비되지 않았을 수 있습니다.

### DT를 쓰지 않는 bind

PCI(Peripheral Component Interconnect) 장치는 버스를 훑어 찾습니다. NVMe 드라이버에는 `.of_match`가 없고, 대신 PCI class 코드 표가 있습니다.

```c
U_BOOT_DRIVER(nvme) = {
	.name	= "nvme",
	.id	= UCLASS_NVME,
	.bind	= nvme_bind,
	.probe	= nvme_probe,
	.priv_auto	= sizeof(struct nvme_dev),
};

struct pci_device_id nvme_supported[] = {
	{ PCI_DEVICE_CLASS(PCI_CLASS_STORAGE_EXPRESS, ~0) },
	{}
};

U_BOOT_PCI_DEVICE(nvme, nvme_supported);
```

따라서 NVMe가 `dm tree`에 없을 때 DT에서 `nvme` 노드를 찾는 것은 소용이 없습니다. PCI 컨트롤러가 probe됐는지와 `pci` 명령에 장치가 보이는지를 먼저 확인합니다([Ch 34](/blog/embedded/bootloader/chapter34-pcie-enumeration)). 이 밖에 보드 코드가 `U_BOOT_DRVINFO()`로 직접 선언한 장치도 DT 없이 bind됩니다.

## probe: 처음 쓸 때 일어난다

부팅 직후의 `dm tree`입니다. virtio-mmio 32줄과 끝부분 일부를 줄였습니다.

```text
=> dm tree
 Class     Index  Probed  Driver                Name
-----------------------------------------------------------
 root          0  [ + ]   root_driver           root_driver
 rsa_mod_ex    0  [   ]   mod_exp_sw            |-- mod_exp_sw
 firmware      0  [   ]   psci                  |-- psci
 sysreset      0  [   ]   psci-sysreset         |   `-- psci-sysreset
 simple_bus    0  [   ]   simple_bus            |-- platform-bus@c000000
 qfw           0  [ + ]   qfw_mmio              |-- fw-cfg@9020000
 bootdev       0  [   ]   qfw_bootdev           |   `-- fw-cfg@9020000.bootdev
 pci           0  [ + ]   pci_generic_ecam      |-- pcie@10000000
 pci_generi    0  [   ]   pci_generic_drv       |   |-- pci_0:0.0
 nvme          0  [   ]   nvme                  |   `-- nvme#0
 rtc           0  [   ]   rtc-pl031             |-- pl031@9010000
 serial        0  [ + ]   serial_pl01x          |-- pl011@9000000
 mtd           0  [ + ]   cfi_flash             |-- flash@0
 bootstd       0  [   ]   bootstd_drv           `-- bootstd
 ...
```

`[ + ]`인 장치는 부팅 중에 이미 쓰인 것입니다. 콘솔이 PL011을 썼습니다. flash는 환경 변수를 읽기 전에 U-Boot가 flash 크기를 확인하면서 probe했습니다(`common/board_r.c`의 `initr_flash()`). RTC와 NVMe는 `[   ]`이지만 고장이 아니라 아직 아무도 쓰지 않은 상태입니다. NVMe를 쓰는 명령을 실행하면 바뀝니다.

```text
=> nvme scan
=> dm tree
 nvme          0  [ + ]   nvme                  |   `-- nvme#0
 blk           0  [ + ]   nvme-blk              |       |-- nvme#0.blk#1
 bootdev       1  [   ]   nvme_bootdev          |       `-- nvme#0.blk#1.bootdev
```

NVMe가 probe되면서 `[ + ]`가 됐고, 그 과정에서 블록 장치와 부팅 후보(bootdev)가 새로 생겼습니다. 저장장치가 `nvme scan` 전에 블록 장치 목록에 없는 것도 같은 이유입니다. U-Boot 설계 문서는 쓰지 않는 장치까지 probe하면 시간과 메모리가 들기 때문에 필요할 때까지 미룬다고 설명합니다.

모든 장치가 명령을 기다리는 것은 아닙니다. `DM_FLAG_PROBE_AFTER_BIND`가 설정된 장치는 bind를 마친 뒤 부팅 중에 바로 probe합니다.

### 빈 칸만으로는 실패를 알 수 없다

`device_probe()`(`drivers/core/device.c`)는 DT 속성 읽기, 부모 장치 probe, 전원·핀·클록 설정, 드라이버의 `.probe` 순으로 진행합니다. 중간에 오류가 나면 활성 표시를 지우고 오류 값을 반환합니다. 그러면 `dm tree`에는 다시 `[   ]`가 나옵니다. 한 번도 쓰지 않은 장치와 실패한 장치가 같은 모양인 것입니다.

둘을 구별하려면 그 장치를 쓰는 명령을 실행하고 반환된 오류를 본 다음 `dm tree`를 다시 봅니다. 핀 설정 실패는 예외입니다. v2024.04는 이를 디버그 로그로만 남기고 계속 진행하므로, `[ + ]`인데 신호가 나오지 않으면 `pinctrl-0`도 확인해야 합니다.

## 따라가기: 추가한 RTC가 동작하지 않는다

i.MX 8M Mini 평가 보드(EVK, Evaluation Kit)의 확장 커넥터 J1003에 DS1339 모듈을 연결한 경우로 순서를 따라가 보겠습니다. 아래 판단은 v2024.04 소스의 경로를 따른 것이며 이 보드에서 실행한 출력은 아닙니다. J1003에 나온 I2C는 I2C3이므로(NXP UM11612 표 1) U-Boot의 DT에는 `i2c3` 아래에 노드를 더합니다.

```dts
&i2c3 {
	rtc@68 {
		compatible = "dallas,ds1339";
		reg = <0x68>;
	};
};
```

`imx8mm_evk_defconfig`에는 RTC 설정이 없으므로 드라이버도 켜야 합니다. `date` 명령은 `CONFIG_DM_RTC`를 켜면 기본으로 함께 들어갑니다.

```text
CONFIG_DM_RTC=y
CONFIG_RTC_DS1307=y
```

부팅한 뒤 `date`를 실행하고, 이어서 `dm tree`에서 `rtc-ds1307` 줄을 찾습니다.

| `dm tree`의 줄 | `date`의 메시지 | 뜻 | 다음에 볼 곳 |
| --- | --- | --- | --- |
| 없음 | `Unknown command` | `date` 명령이 빌드에 없음 | `.config`의 `CONFIG_DM_RTC`, `CONFIG_CMD_DATE` |
| 없음 | `Cannot find RTC: err=-19` | RTC 장치가 하나도 bind되지 않음 | 아래의 bind 확인 |
| `[   ]` | `Cannot find RTC: err=<값>` | probe 실패 | 부모 `i2c@30a40000`의 줄, 클록, 오류 값 |
| `[ + ]` | `## Get date failed` | probe는 됐지만 읽기 실패 | 아래의 `i2c probe`, 전원, 배선, 핀 설정 |
| `[ + ]` | 날짜 출력 | 읽기 성공 | 시각이 틀리면 `date`로 설정 |

`dm tree`의 이름은 DT의 라벨 `i2c3`가 아니라 노드 이름 `i2c@30a40000`입니다. -19는 `ENODEV`입니다. probe도 같은 값을 반환할 수 있으므로 숫자만 보지 말고 `dm tree`의 줄과 함께 판단합니다. RTC가 둘 이상이면 `date`는 순번 0인 장치를, 그런 장치가 없으면 첫 장치를 씁니다. 다른 RTC의 시각을 읽고 있지 않은지도 확인합니다.

네 번째 줄은 `[ + ]`의 한계를 보여 줍니다. DS1307 계열 드라이버의 probe는 칩과 통신하지 않습니다.

```c
static int ds1307_probe(struct udevice *dev)
{
	i2c_set_chip_flags(dev, DM_I2C_CHIP_RD_ADDRESS |
			   DM_I2C_CHIP_WR_ADDRESS);

	return 0;
}
```

칩을 빼도 이 함수는 0을 반환합니다. 실제 통신은 `date`가 시각을 읽을 때 처음 일어납니다. 칩이 버스에서 응답하는지는 따로 물어봅니다.

```text
=> i2c dev 2
=> i2c probe 68
```

버스 번호는 라벨보다 하나 작습니다. `imx8mm.dtsi`가 `i2c2 = &i2c3;`로 번호를 붙이기 때문입니다. `Valid chip addresses:` 뒤에 `68`이 나오면 칩이 응답한 것입니다. 비어 있으면 드라이버가 아니라 전원, 배선, 핀 설정을 봅니다.

반대로 NVMe의 probe는 컨트롤러에 명령을 보내므로 `[ + ]`가 응답까지 뜻합니다. 어느 쪽인지는 드라이버의 `.probe`를 열어 보면 알 수 있습니다.

### 줄이 없을 때: 노드와 드라이버를 따로 확인한다

먼저 노드가 U-Boot의 DT에 정말 있는지 봅니다. Linux용 DTB만 고쳤다면 여기에는 나오지 않습니다. 두 DTB의 차이는 [Ch 6](/blog/embedded/bootloader/chapter06-device-tree)에서 다뤘습니다.

```text
=> fdt addr $fdtcontroladdr
=> fdt print /soc@0/bus@30800000/i2c@30a40000
```

노드와 부모의 `status`도 함께 봅니다. `status`가 있는데 `okay`가 아니면 그 노드는 메시지 없이 건너뜁니다. 부모가 bind되지 않으면 자식도 훑지 않습니다.

노드가 있으면 `dm compat`에서 드라이버를 찾습니다. 왼쪽은 드라이버 이름이고 오른쪽은 그 드라이버가 받는 `compatible`입니다. 문자열이 여럿이면 다음 줄에 이어집니다. QEMU 빌드의 PL011은 이렇게 나옵니다.

```text
serial_pl01x          arm,pl011
```

RTC라면 `rtc-ds1307` 줄을 찾습니다. 줄이 없으면 드라이버가 빌드에 빠진 것입니다. 줄은 있는데 DT에 적은 문자열이 그 목록에 없으면 DT의 철자를 고칩니다.

`dm drivers`는 드라이버마다 연결된 장치를 보여 줍니다. 다음은 `nvme scan` 전 QEMU 출력의 일부입니다.

```text
nvme                      078 nvme                 nvme#0
nvme-blk                  022 blk                  <none>
serial_pl01x              108 serial               pl011@9000000
```

`<none>`은 드라이버는 있지만 장치가 없다는 뜻입니다. 이 예의 `nvme-blk`처럼 상위 장치가 probe된 뒤에 생기는 장치도 있으므로 `<none>`이 곧 오류는 아닙니다.

둘 다 맞는데도 줄이 없으면 bind 과정의 로그를 켭니다. 짝을 찾지 못했다는 메시지는 디버그 수준이라 보통 빌드에서는 나오지 않습니다. `drivers/core/lists.c`의 첫 줄에 `#define LOG_DEBUG`를 넣고 다시 빌드하면 노드마다 어떤 문자열을 비교했는지 출력됩니다. 확인이 끝나면 지웁니다.

## 부팅 초기에만 장치가 없을 때

U-Boot는 처음에 작은 메모리에서 시작해 DRAM을 준비한 뒤 자신을 DRAM 위쪽으로 옮깁니다. 이를 재배치(relocation)라고 합니다([Ch 8](/blog/embedded/bootloader/chapter08-board-init)). 재배치 전에는 메모리를 아끼려고 표시된 장치만 bind하고, 재배치 뒤에 장치 목록을 처음부터 다시 만듭니다. 그래서 프롬프트의 `dm tree`에는 있는 장치가 `board_init_f()` 단계에서는 없을 수 있습니다.

| 표시 방법 | 적용 범위 | 고를 때 |
| --- | --- | --- |
| DT 노드의 `bootph-all`, `bootph-some-ram` | 그 노드 하나 | DT에 있는 장치라면 이쪽. 필요한 장치만 bind |
| 드라이버의 `DM_FLAG_PRE_RELOC` | 그 드라이버를 쓰는 모든 장치 | 콘솔처럼 늘 필요하거나 `U_BOOT_DRVINFO()`로 선언한 장치 |

SPL(Secondary Program Loader)에서는 필터가 한 번 더 있습니다. 빌드할 때 `bootph-all`이나 `bootph-pre-ram` 같은 표시가 없는 노드를 SPL의 DTB에서 아예 지웁니다. SPL에서만 장치가 없다면 드라이버보다 먼저 `spl/u-boot-spl.dtb`를 `dtc`로 풀어 노드가 남아 있는지 봅니다. 드라이버도 SPL 빌드에 따로 들어가야 합니다. 앞의 RTC라면 `CONFIG_DM_RTC`만으로는 부족하고 `CONFIG_SPL_RTC`와 `CONFIG_SPL_DM_RTC`가 필요합니다.

## 정리

- `dm tree`에 줄이 없으면 하드웨어를 의심하기 전에 U-Boot의 DT와 드라이버 목록을 맞춰 봅니다. 이 단계에서는 칩에 접근한 적이 없습니다.
- `[   ]`이면 그 장치를 쓰는 명령을 실행하고 오류 값을 본 뒤 다시 확인합니다. 빈 칸만으로는 실패인지 알 수 없습니다.
- `[ + ]`는 드라이버의 probe가 0을 반환했다는 뜻입니다. 칩이 응답했는지는 그 probe가 칩과 통신하는지에 달려 있습니다.
- PCI 장치는 DT가 아니라 버스 검색으로 생기므로 상위 컨트롤러부터 봅니다.

## 다음 편

[Ch 8: 보드 초기화](/blog/embedded/bootloader/chapter08-board-init)에서는 재배치 전후에 어떤 초기화가 실행되는지와 보드 코드를 넣을 자리를 봅니다. 장치를 써도 되는 시점이 거기서 정해집니다.

## 근거 자료

- [U-Boot v2024.04 Driver Model design](https://docs.u-boot.org/en/v2024.04/develop/driver-model/design.html): Bind stage, Activation/probe, Pre-Relocation Support
- [U-Boot v2024.04 Debugging driver model](https://docs.u-boot.org/en/v2024.04/develop/driver-model/debugging.html): 장치를 찾지 못할 때의 확인과 `LOG_DEBUG`
- U-Boot v2024.04 소스: `drivers/core/device.c`, `drivers/core/lists.c`, `drivers/core/root.c`, `drivers/core/dump.c`, `common/board_r.c`, `cmd/i2c.c`, `arch/arm/dts/imx8mm.dtsi`, `drivers/rtc/ds1307.c`, `drivers/rtc/rtc-uclass.c`, `cmd/date.c`, `drivers/serial/serial_pl01x.c`, `drivers/nvme/nvme_pci.c`
- NXP UM11612 Rev. 1.0, IMX8MMINI-IARD interposer board: 표 1의 J1003 핀 배치
- 실행 환경: QEMU 11.1.3 `virt`, `qemu_arm64_defconfig`, NVMe 장치 하나

## 관련 항목

- [Ch 6: Device Tree와 부트로더](/blog/embedded/bootloader/chapter06-device-tree): U-Boot가 쓰는 DTB와 커널에 넘기는 DTB를 구분합니다.
- [Ch 21: 보드 포팅](/blog/embedded/bootloader/chapter21-board-porting): 새 보드의 DT와 defconfig를 만드는 전체 순서입니다.
- [Ch 34: PCIe Enumeration](/blog/embedded/bootloader/chapter34-pcie-enumeration): PCI 버스에서 장치를 찾아 bind하는 과정을 다룹니다.
- [BSP Ch 6: U-Boot 보드 포팅](/blog/embedded/bsp/chapter06-u-boot-porting): 보드의 defconfig와 DT를 새로 만들고 첫 부팅을 단계별로 확인합니다.
