---
title: "Ch 20: Linux SoC를 PCIe 카드로 쓰기 — Endpoint Framework"
slug: "embedded/hardware/pcie/chapter20-endpoint-framework"
date: 2026-12-31T18:00:00
description: "Linux가 도는 SoC를 호스트가 아니라 PCIe 카드로 쓸 때 커널이 주는 것을 v6.12 소스로 읽습니다. ROCK 5B 두 장을 예로 configfs 순서, ln -s가 성공해도 설정이 실패하는 경우, BAR 제약, doorbell이 없는 이유를 따라갑니다."
series: "PCIe Deep Dive"
seriesOrder: 20
tags: [pcie, endpoint, configfs, linux-driver, rk3588]
draft: true
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **"endpoint framework는 카드의 껍데기를 만들어 주고, 카드가 할 일은 내가 씁니다."** 설정 공간, BAR, 인터럽트를 내는 함수까지는 커널에 있습니다. 순서는 하나만 지키면 됩니다. 값을 모두 적고, 컨트롤러에 잇고, 링크를 시작하고, 그다음에 호스트가 버스를 훑게 합니다.

지금까지 이 시리즈의 Linux는 늘 호스트 쪽이었습니다. 이번에는 반대입니다. SoC에 카메라나 NPU(Neural Processing Unit)가 있고, 이 보드를 서버의 PCIe 슬롯에 꽂아 **카드로 보이게** 하고 싶습니다. FPGA를 쓴다면 회로로 카드를 만들겠지만, 우리 보드에서는 Linux가 돌고 있습니다. **커널은 어디까지 해 주고, 무엇을 직접 써야 할까요?**

예로 ROCK 5B 두 장을 잇는 구성을 씁니다. RK3588의 PCIe 컨트롤러는 호스트와 카드 역할을 모두 할 수 있고, v6.12에 카드 쪽 드라이버와 device tree overlay가 함께 들어 있습니다.

**이 글은 Linux v6.12의 소스와 커널 문서를 읽은 것이며 실행하지 않았습니다.** 보드 두 장과 둘을 잇는 케이블이 필요한데 갖추지 못했습니다. 명령은 문서의 절차를 RK3588에 맞게 옮긴 것이고, 출력은 싣지 않았습니다. 보드에서 볼 문장은 소스에 있는 문자열로 적었습니다.

## 누가 무엇을 맡나

카드 쪽 커널에는 드라이버가 둘 있습니다.

| 이름 | 하는 일 | 이 글의 예 |
|---|---|---|
| EPC(Endpoint Controller) 드라이버 | SoC의 PCIe 컨트롤러를 카드 역할로 움직임 | `pcie-dw-rockchip.c` |
| EPF(Endpoint Function) 드라이버 | 카드가 할 일. BAR에 무엇을 두고 명령을 어떻게 처리할지 정함 | `pci-epf-test.c` |

둘을 잇는 것이 configfs입니다. 디렉터리를 만들고 심볼릭 링크를 걸면 커널이 그대로 장치를 구성합니다. 호스트 쪽에는 보통의 PCI 드라이버가 따로 있어야 합니다. 시험용은 `pci_endpoint_test.c`입니다.

v6.12에 들어 있는 EPF 드라이버는 [시험용, NTB 두 가지, Qualcomm의 MHI](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/endpoint/functions/Kconfig)가 전부입니다. NTB(Non-Transparent Bridge)는 두 호스트의 메모리를 잇는 기능이고, MHI(Modem Host Interface)는 모뎀과 말하는 규약입니다. 내 카드의 기능은 여기에 없으니 EPF 드라이버를 직접 써야 합니다. 그래도 `pci-epf-test`를 먼저 돌립니다. 링크, BAR, 인터럽트, 메모리 전송이 되는지 내 코드 없이 알 수 있기 때문입니다.

## 준비: 두 보드의 역할 정하기

커널 설정은 이렇습니다.

```text title="kernel config"
# card side
CONFIG_PCI_ENDPOINT=y
CONFIG_PCI_ENDPOINT_CONFIGFS=y
CONFIG_PCI_EPF_TEST=m
CONFIG_PCIE_ROCKCHIP_DW_EP=y

# host side
CONFIG_PCIE_ROCKCHIP_DW_HOST=y
CONFIG_PCI_ENDPOINT_TEST=m
```

카드 쪽 device tree에서는 같은 컨트롤러의 호스트 노드를 끄고 카드 노드를 켭니다. 커널에 든 [overlay](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/boot/dts/rockchip/rk3588-rock-5b-pcie-ep.dtso)의 내용입니다.

```c title="rk3588-rock-5b-pcie-ep.dtso"
&pcie30phy {
	rockchip,rx-common-refclk-mode = <0 0 0 0>;
};

&pcie3x4 {
	status = "disabled";
};

&pcie3x4_ep {
	vpcie3v3-supply = <&vcc3v3_pcie30>;
	status = "okay";
};
```

첫 노드는 기준 클록 설정입니다. 보통의 카드는 슬롯에서 호스트의 클록을 받지만, 이 구성은 두 보드가 **각자의 클록**을 씁니다. 그래서 호스트 쪽 ROCK 5B에도 짝이 되는 [`rk3588-rock-5b-pcie-srns.dtso`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/boot/dts/rockchip/rk3588-rock-5b-pcie-srns.dtso)를 올려야 합니다. 직접 보드를 만든다면 클록을 누가 내는지가 회로도 단계에서 정할 첫 항목입니다. 케이블도 그냥 이으면 안 됩니다. 두 보드 모두 자기가 전원을 내는 쪽이므로 전원선이 맞닿지 않는지, 송신과 수신이 엇갈려 이어지는지 케이블 자료에서 확인합니다.

## 카드 쪽: 값을 적고, 잇고, 시작한다

```bash
modprobe pci_epf_test
mountpoint -q /sys/kernel/config || mount -t configfs none /sys/kernel/config
cd /sys/kernel/config/pci_ep

EPC=$(ls controllers)                       # one controller only; check it first
echo "$EPC"

mkdir functions/pci_epf_test/func1          # create the function
echo 0x1d87 > functions/pci_epf_test/func1/vendorid
echo 0x3588 > functions/pci_epf_test/func1/deviceid
echo 16     > functions/pci_epf_test/func1/msi_interrupts
echo 8      > functions/pci_epf_test/func1/msix_interrupts

ln -s functions/pci_epf_test/func1 "controllers/$EPC/"   # bind
echo 1 > "controllers/$EPC/start"                        # start the link
```

ID는 호스트의 `pci_endpoint_test`가 [알아보는 목록](https://github.com/torvalds/linux/blob/v6.12/drivers/misc/pci_endpoint_test.c#L1000-L1050)에 있는 RK3588의 값입니다. 목록에 없는 ID를 적으면 `lspci`에는 보여도 드라이버가 붙지 않습니다. 이 ID는 Rockchip의 것이므로 시험에만 씁니다. 제품에는 자기 회사가 받은 Vendor ID가 필요합니다.

### 함정: `ln -s`는 성공했는데 설정은 실패했다

순서가 중요한 이유는 `ln -s`가 파일 하나를 만드는 데서 그치지 않기 때문입니다. RK3588에서 이 명령은 다음을 한꺼번에 합니다.

1. [`bind()`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/endpoint/functions/pci-epf-test.c#L884-L913)가 BAR에 쓸 메모리를 할당합니다.
2. [`epc_init()`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/endpoint/functions/pci-epf-test.c#L730-L783)이 ID, BAR, MSI, MSI-X를 컨트롤러 레지스터에 **그 자리에서** 적습니다.

여기서 두 가지 실수가 생깁니다.

**링크를 건 뒤 ID를 바꾼다.** configfs의 [쓰기 함수](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/endpoint/pci-ep-cfs.c#L351-L363)는 메모리의 값만 바꿉니다. 레지스터에는 이미 옛 값이 들어갔습니다. `cat vendorid`는 새 값을 보여 주는데 호스트의 `lspci`에는 옛 값이 나옵니다.

**`msi_interrupts`를 적지 않는다.** 만들 때 값은 0이고, [`pci_epc_set_msi()`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/endpoint/pci-epc-core.c#L327-L334)는 1보다 작은 수를 `-EINVAL`로 거절합니다. `epc_init()`은 여기서 멈추므로 그 아래 MSI-X 설정도 하지 않습니다. 그런데 이 실패는 사용자에게 돌아오지 않습니다.

```c title="pci-epc-core.c"
if (epc->init_complete) {
	mutex_lock(&epf->lock);
	if (epf->event_ops && epf->event_ops->epc_init)
		epf->event_ops->epc_init(epf);   /* return value dropped */
	mutex_unlock(&epf->lock);
}
```

영어 주석은 제가 붙였습니다. 돌려받은 값을 버리므로 `ln -s`는 성공으로 끝납니다. BAR 설정은 MSI보다 앞에 있어 BAR 시험까지 통과하고, 인터럽트에서야 이상해집니다. 그래서 `ln -s` 다음에는 종료 코드가 아니라 커널 로그를 봅니다.

```bash
dmesg | grep -E 'configuration failed|header write failed|Failed to set BAR|Failed to allocate'
```

걸렸다면 되돌린 뒤 처음부터 다시 합니다.

```bash
echo 0 > "controllers/$EPC/start"     # only if it was started
rm "controllers/$EPC/func1"           # unbind
# fix the values, then ln -s and start again
```

모든 SoC가 `ln -s`에서 레지스터를 적지는 않습니다. `pcie-qcom-ep.c`와 `pcie-tegra194.c`는 호스트가 PERST#(슬롯의 리셋 신호)를 풀어 준 뒤에 초기화를 알리므로, 그때 `epc_init()`이 불립니다. 이런 보드에서는 같은 오류가 호스트를 켠 뒤에야 로그에 나옵니다. 어느 쪽이든 값을 다 적고 잇는 순서는 같습니다.

## 호스트 쪽: 카드가 먼저, 스캔이 나중

`start`에 1을 쓰면 컨트롤러가 [링크 훈련을 시작](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/dwc/pcie-dw-rockchip.c#L187-L207)합니다. 호스트가 부팅하면서 버스를 훑을 때 링크가 없으면 카드는 없는 것입니다. 그러니 **카드를 `start`까지 끝낸 다음 호스트를 켭니다.**

호스트가 이미 켜져 있다면 다시 훑게 해 볼 수 있습니다. 호스트가 ROCK 5B라면 DesignWare 호스트 드라이버가 부팅 때 링크가 없어도 [나중에 올라올 수 있다고 보고 계속 진행](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/dwc/pcie-designware-host.c#L527-L540)하므로 이 방법이 통할 여지가 있습니다.

```bash
echo 1 > /sys/bus/pci/rescan
lspci -nn -d 1d87:3588
```

다른 호스트에서는 부팅 때 링크가 없던 포트를 꺼 버릴 수도 있습니다. 다시 훑어도 보이지 않으면 호스트를 다시 부팅합니다. 제품이라면 이 순서가 설계 문제가 됩니다. 카드의 Linux가 부팅하는 시간보다 서버가 버스를 먼저 훑으면 카드는 매번 보이지 않습니다. 카드의 [부팅 시간](/blog/embedded/bsp/chapter15-boot-time-optimization)을 줄이거나 부트로더에서 링크를 올리는 방법을 찾아야 합니다.

## 시험: 통과가 뜻하는 것

호스트에서 v6.12 소스의 [`tools/pci`](https://github.com/torvalds/linux/tree/v6.12/tools/pci)를 빌드해 돌립니다. 새 커널에서는 이 도구가 `tools/testing/selftests/pci_endpoint`로 옮겨 갔습니다. v6.17 소스에는 `tools/pci`가 없습니다.

```bash
modprobe pci_endpoint_test
make -C tools/pci
cd tools/pci
./pcitest -b 0          # BAR 0
./pcitest -i 1 -m 1     # switch to MSI, then raise MSI 1
./pcitest -r -s 1024    # the card reads host memory
./pcitest -w -s 1024    # the card writes host memory
```

시험마다 증명하는 범위가 다릅니다.

| 시험 | 통과하면 아는 것 | 모르는 것 |
|---|---|---|
| `-b` | 호스트가 쓴 값이 카드의 메모리에 갔다가 돌아옴 | 카드의 소프트웨어가 살아 있는지. 메모리를 읽고 쓸 뿐이라 명령 처리가 멈춰 있어도 통과합니다 |
| `-m` | 카드의 코드가 명령을 읽었고 인터럽트가 호스트에 닿음 | 큰 전송이 되는지 |
| `-r`, `-w` | 카드가 호스트 메모리에 접근하고 CRC가 맞음 | 성능. `-d`를 빼면 DMA가 아니라 CPU가 복사합니다 |

`-r`과 `-w`의 방향은 카드 기준입니다. `-r`은 카드가 호스트 메모리를 읽습니다. 호스트에서 IOMMU가 막고 있거나 [Bus Master](/blog/embedded/modern-recipes/part11-03-pcie-bar)가 꺼져 있을 때 걸리는 곳이 여기입니다.

**RK3588에서 `-b 4`의 `NOT OKAY`는 고장이 아닙니다.** 바로 다음 절의 이유로 BAR 4가 없기 때문입니다.

**`-w`가 끝나지 않으면 인터럽트를 의심합니다.** `-m`은 1초를 기다리고 실패하지만, 전송 시험은 [시간제한 없이 기다립니다](https://github.com/torvalds/linux/blob/v6.12/drivers/misc/pci_endpoint_test.c#L697). 이 상황을 만드는 쉬운 길이 `-i 0`(INTx)입니다. DesignWare 컨트롤러의 v6.12 코드는 [`EP cannot raise INTX IRQs`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/dwc/pcie-designware-ep.c#L466-L474)를 찍고 끝내므로 호스트는 오지 않을 인터럽트를 기다립니다. 전송 시험 앞에 `-i 1 -m 1`이 통과하는지 먼저 봅니다.

## BAR는 내 마음대로 정하지 못한다

FPGA라면 BAR 크기를 고르지만 SoC에서는 컨트롤러가 정한 범위 안에서 씁니다. 그 범위가 `struct pci_epc_features`입니다. [RK3588의 것](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/dwc/pcie-dw-rockchip.c#L284-L302)을 보겠습니다.

```c title="pcie-dw-rockchip.c"
static const struct pci_epc_features rockchip_pcie_epc_features_rk3588 = {
	.linkup_notifier = true,
	.msi_capable = true,
	.msix_capable = true,
	.align = SZ_64K,
	.bar[BAR_0] = { .type = BAR_FIXED, .fixed_size = SZ_1M, },
	.bar[BAR_1] = { .type = BAR_FIXED, .fixed_size = SZ_1M, },
	.bar[BAR_2] = { .type = BAR_FIXED, .fixed_size = SZ_1M, },
	.bar[BAR_3] = { .type = BAR_FIXED, .fixed_size = SZ_1M, },
	.bar[BAR_4] = { .type = BAR_RESERVED, },
	.bar[BAR_5] = { .type = BAR_FIXED, .fixed_size = SZ_1M, },
};
```

- **크기가 1 MB로 고정**입니다. EPF 드라이버가 더 큰 크기를 요청하면 [`pci_epf_alloc_space()`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/endpoint/pci-epf-core.c#L276-L283)가 `requested BAR size is larger than fixed size`를 찍고 거절합니다. 작게 요청하면 1 MB로 커집니다.
- **BAR 4는 쓰면 안 됩니다.** 주석에 따르면 이 BAR로는 컨트롤러의 주소 변환 레지스터가 보여서, 호스트가 쓰면 다른 BAR까지 망가집니다.
- **`align`은 64 KB**입니다. BAR가 가리킬 메모리의 정렬 단위입니다.

컨트롤러마다 많이 다릅니다. 같은 v6.12에서 몇 개만 뽑았습니다.

| 컨트롤러 | 쓸 수 있는 BAR | MSI | MSI-X |
|---|---|---|---|
| RK3588 | 0~3, 5 (각 1 MB 고정) | 있음 | 있음 |
| i.MX8M (`pci-imx6.c`) | 0, 2, 4, 5 | 있음 | 없음 |
| TI AM654 (`pci-keystone.c`) | 2~5. 크기가 1 MB, 64 KB, 256바이트, 1 MB로 고정 | 있음 | 있음 |
| Tegra194 (`pcie-tegra194.c`) | 0 (64비트, 1 MB 고정) | 없음 | 없음 |

그러니 SoC를 고를 때 데이터시트의 "Endpoint 지원" 한 줄만 보면 부족합니다. 드라이버에서 이 구조체를 찾아 필요한 BAR 수와 크기, 인터럽트 종류가 되는지 봅니다. AM654처럼 BAR 0이 막힌 컨트롤러는 레지스터가 BAR 2에 놓이므로 호스트 드라이버도 그것을 알아야 합니다. `pci_endpoint_test`의 ID 목록에 `test_reg_bar`가 따로 있는 이유입니다.

수 GB의 메모리를 창으로 보여 주려는 카드라면 1 MB 창으로는 되지 않습니다. 이때는 호스트가 카드 메모리를 읽는 대신 카드가 호스트 메모리로 DMA하도록 방향을 바꾸는 편이 맞습니다.

## Doorbell: 호스트가 쓴 것을 카드는 어떻게 아나

카드에서 호스트로는 MSI가 있습니다. 반대 방향은 어떨까요? 호스트가 BAR에 명령을 쓰면 그 값은 카드의 RAM에 들어갑니다. RAM에 값이 들어갔다고 카드의 CPU에 인터럽트가 걸리지는 않습니다.

그래서 v6.12의 `pci-epf-test`는 [1 ms마다 들여다봅니다](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/endpoint/functions/pci-epf-test.c#L643-L686).

```c title="pci-epf-test.c"
command = READ_ONCE(reg->command);
if (!command)
	goto reset_handler;
...
reset_handler:
	queue_delayed_work(kpcitest_workqueue, &epf_test->cmd_handler,
			   msecs_to_jiffies(1));
```

시험에는 이걸로 충분하지만 제품에서는 명령마다 최대 1 ms 남짓을 기다리고, 할 일이 없어도 CPU가 계속 깨어납니다. 고를 수 있는 길은 셋입니다.

1. **폴링을 그대로 씁니다.** 명령이 드물고 지연이 문제되지 않으면 가장 간단합니다. 바쁠 때만 간격을 줄이는 방법도 있습니다.
2. **SoC에 있는 doorbell 레지스터를 씁니다.** BAR를 RAM이 아니라 인터럽트를 내는 레지스터에 잇는 방법입니다. SoC 매뉴얼에 그런 레지스터가 있어야 합니다. 받은 뒤의 처리는 [mailbox](/blog/embedded/modern-recipes/part11-06-mailbox)와 같습니다.
3. **더 새 커널의 doorbell API를 씁니다.** v6.12에는 없고 v6.17 소스에는 `pci-ep-msi.c`가 있습니다. BAR를 카드 쪽 인터럽트 컨트롤러의 MSI 주소에 이어서, 호스트의 쓰기가 카드의 인터럽트가 됩니다.

셋째 방법에도 조건이 있습니다. v7.0의 [`pci_epf_alloc_doorbell()`](https://github.com/torvalds/linux/blob/v7.0/drivers/pci/endpoint/pci-ep-msi.c#L38-L90)은 컨트롤러에 MSI 도메인이 있어야 하고, MSI 주소가 중간에 바뀌지 않는 종류여야 하며, function이 여럿인 카드는 지원하지 않습니다. 커널을 올리면 된다고 정하기 전에 내 SoC의 device tree에서 카드 노드에 MSI 컨트롤러가 이어지는지 봅니다.

## 내 EPF 드라이버를 쓸 때

시험이 통과했으면 `pci-epf-test.c`를 복사해 시작합니다. 남길 것과 바꿀 것은 이렇습니다.

- **남깁니다.** `bind()`에서 할당하고 `epc_init()`에서 레지스터를 적는 구조, `link_up`과 `link_down`에서 일을 시작하고 멈추는 부분. 호스트가 재부팅하면 링크가 내려갔다 올라오므로 이 경로는 제품에서 반드시 지나갑니다.
- **바꿉니다.** 레지스터 배치와 명령 처리. `pci-epf-test`는 호스트가 적은 주소와 크기를 믿고 씁니다. 내 드라이버에서는 크기를 먼저 확인합니다.
- **`get_features()`로 묻습니다.** BAR 번호를 상수로 적지 말고 `pci_epc_get_first_free_bar()`로 고르면 다른 SoC로 옮길 때 고칠 곳이 줄어듭니다.
- **상태를 먼저 쓰고 인터럽트를 냅니다.** `pci_epf_test_raise_irq()`가 지키는 순서입니다. 반대로 하면 호스트가 인터럽트를 받고도 옛 상태를 읽습니다.

카드로 만들지 말지도 여기서 다시 따집니다. 보드 둘이 데이터를 주고받기만 하면 되고 속도가 허락한다면 이더넷이 훨씬 간단합니다. PCIe 카드로 만들면 호스트 드라이버, EPF 드라이버, 클록과 리셋 회로, 부팅 순서까지 모두 맡아야 합니다.

## 정리

- 커널은 컨트롤러 드라이버와 틀을 줍니다. 카드의 기능은 EPF 드라이버로, 호스트 쪽은 보통의 PCI 드라이버로 직접 씁니다.
- 값을 모두 적고, `ln -s`, `start`, 호스트 스캔 순서로 합니다. `ln -s`의 성공은 설정의 성공이 아니므로 `dmesg`를 봅니다.
- BAR 시험이 통과해도 카드의 소프트웨어가 돈다는 뜻은 아닙니다. MSI 시험까지 봅니다.
- SoC를 고를 때 `pci_epc_features`에서 BAR와 인터럽트의 한계를 확인합니다.
- v6.12에는 호스트에서 카드로 가는 doorbell API가 없습니다. 폴링하거나 SoC의 레지스터를 씁니다.

## 관련 항목

- [Ch 4: BAR·MMIO](/blog/embedded/hardware/pcie/chapter04-bar-mmio) — 호스트가 BAR 크기를 알아내고 주소를 정하는 과정
- [Ch 5: Interrupts](/blog/embedded/hardware/pcie/chapter05-interrupts) — 카드가 낸 MSI가 호스트의 핸들러에 닿기까지
- [Ch 10: Linux PCI 기초](/blog/embedded/hardware/pcie/chapter10-linux-basics) — 호스트 드라이버의 매칭과 probe, rescan
- [11-03: PCIe BAR](/blog/embedded/modern-recipes/part11-03-pcie-bar) — 카드에 붙일 호스트 드라이버를 처음부터 쓰기
- [11-06: Mailbox](/blog/embedded/modern-recipes/part11-06-mailbox) — 명령과 응답을 레지스터로 주고받는 순서

## 참고 자료

- Linux v6.12: [`pci-endpoint-cfs.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/PCI/endpoint/pci-endpoint-cfs.rst), [`pci-test-howto.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/PCI/endpoint/pci-test-howto.rst) — configfs 구조와 시험 절차
- Linux v6.12: [`pci-epc-core.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/endpoint/pci-epc-core.c#L768-L776), [`pci-ep-cfs.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/endpoint/pci-ep-cfs.c#L219-L245) — `ln -s`가 부르는 함수
- Linux v6.12: [`pci-imx6.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/dwc/pci-imx6.c#L1071-L1078), [`pci-keystone.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/dwc/pci-keystone.c#L952-L963), [`pcie-tegra194.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/dwc/pcie-tegra194.c#L1997-L2009) — 컨트롤러별 제약

## 시리즈 자료 출처 안내

이 글의 소스 인용은 따로 적은 곳을 빼면 Linux v6.12 기준입니다. PCI Express Base Specification 본문은 인용하지 않으며, 자료 정책은 [Ch 1 footer](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
