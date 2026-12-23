---
title: "TrustZone과 TF-M — NSC Veneer·태스크별 Secure Context·PSA"
slug: "embedded/rtos/practical-internals/part4-11-trustzone-tfm"
date: 2026-05-07T09:43:00
description: "Cortex-M33의 TrustZone-M에서 NS 코드가 NSC veneer로 secure 함수를 부르는 과정을 빌드 결과로 확인하고, FreeRTOS가 태스크마다 secure stack을 두는 방식과 TF-M·PSA Crypto의 key 정책을 정리합니다."
series: "Practical RTOS Internals"
seriesOrder: 43
tags: [trustzone, tf-m, cortex-m33, psa, freertos]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **TrustZone-M은 한 CPU 위에 Secure와 Non-Secure(NS) 두 세계를 만들고, NS 코드는 NSC 영역의 veneer를 거쳐서만 secure 함수를 부릅니다.** RTOS는 여기에 한 가지 일을 더 떠안습니다. secure 함수를 부르는 태스크마다 secure 쪽 stack을 따로 두고, 태스크를 바꿀 때 그 stack도 함께 바꿔야 합니다.

## 어떤 문제를 푸는가

[4-10 System Call](/blog/embedded/rtos/practical-internals/part4-10-syscall)에서는 MPU로 user 태스크와 kernel을 나눴습니다. 그 경계는 한 OS 안의 권한 경계라서, privileged kernel은 여전히 모든 메모리를 봅니다. kernel에 버그가 있거나 kernel이 뚫리면 그 안의 비밀도 함께 샙니다.

IoT 장치에 장치마다 다른 서명용 private key가 들어 있다고 합시다. application은 그 key로 서명을 *부탁*할 수만 있어야 하고, key 바이트를 *읽을* 수는 없어야 합니다. application과 RTOS kernel이 통째로 손상되더라도 key는 남아야 합니다. 그러려면 kernel보다 바깥에 있는 경계가 필요합니다.

아파트에 비유하면 MPU는 집마다 달린 현관문이고, TrustZone은 관리사무소의 금고실입니다. 관리인(privileged kernel)도 금고실에는 들어가지 못하고 정해진 창구로만 요청합니다. 이 창구가 NSC(Non-Secure Callable) 영역입니다. 실제 동작에서 창구는 `SG` 명령으로 시작하는 작은 코드 조각이고, 금고실은 Secure 상태에서만 접근할 수 있는 메모리입니다.

이 글은 Cortex-M33을 예로 그 창구가 어떻게 만들어지는지 빌드 결과로 확인합니다. 이어서 RTOS가 태스크마다 secure 쪽 문맥을 어떻게 관리하는지 FreeRTOS 소스로 보고, secure 쪽 펌웨어인 TF-M(Trusted Firmware-M)과 PSA API의 key 정책을 정리합니다. 직접 실행한 것은 컴파일러와 linker까지입니다. NS·S 두 image를 올려 cross-world call을 돌리지는 않았고, 그 실행은 QEMU로 돌려 본 [Modern Recipes 2-09](/blog/embedded/modern-recipes/part2-09-trustzone-m)에 있습니다.

## 두 세계 — Secure와 Non-Secure

Armv8-M의 TrustZone은 security state 두 개를 둡니다. secure 쪽에는 TF-M이나 자체 secure 펌웨어가 crypto·secure storage·attestation 서비스를 두고, NS 쪽에는 FreeRTOS나 Zephyr와 application이 돕니다. CPU·메모리·주변장치는 하나이고, 주소 영역마다 붙은 속성으로 어느 세계에 속하는지 정합니다.

그림은 왼쪽이 Secure, 오른쪽이 Non-Secure이고 가운데가 NSC 영역입니다. NSC는 실제로는 secure 메모리의 일부인데, NS가 부를 수 있는 입구라서 따로 떼어 그렸습니다. 빨간 화살표가 NS 코드가 secure 서비스를 부르는 길이고, 위쪽 점선이 `BXNS`로 돌아오는 길입니다. 예외와 interrupt로 상태가 바뀌는 경로는 그리지 않았습니다.

![TrustZone-M의 두 세계: 왼쪽 Secure World에 TF-M·Secure Flash·Secure SRAM·Secure Peripherals, 오른쪽 Non-Secure World에 FreeRTOS/Zephyr·NS Flash·NS SRAM·NS Peripherals, 가운데 NSC veneer를 거쳐 호출하고 BXNS로 돌아옴](/images/blog/rtos/diagrams/part4-11-trustzone-worlds.svg)

두 세계가 무엇을 나눠 갖는지는 Arm의 C 언어 확장 사양인 ACLE(Arm C Language Extensions)의 CMSE(Cortex-M Security Extensions) 절에 나옵니다. 이 사양(Version 6060ef0, Issue Date 2024-06-21)은 "The stack pointer is banked, resulting in a stack pointer for each combination of security state and exception level"이라고 적습니다. stack pointer는 세계마다 따로 있지만 범용 register는 한 벌입니다. 그래서 secure 함수가 NS로 돌아갈 때 register에 남은 secure 값을 지워야 하고, 이 일을 컴파일러가 해 주는 것이 아래 `cmse_nonsecure_entry`입니다. stack pointer가 세계마다 따로 있다는 사실은 뒤의 RTOS 절에서 다시 씁니다.

## 메모리 구분 — SAU와 IDAU

주소마다 S·NS·NSC 중 무엇인지(security attribution)는 두 장치가 함께 정합니다. SAU(Security Attribution Unit)는 CPU 안에 있고 secure 펌웨어가 register로 설정합니다. IDAU(Implementation Defined Attribution Unit)는 칩 설계가 정하는 기본 속성으로, TF-M v2.1.0의 물리 공격 대응 문서(`docs/design_docs/tfm_physical_attack_mitigation.rst`)는 이것이 고정 설정일 수도, 바꿀 수 있는 설정일 수도 있다고 적습니다. 이 속성은 MPU의 읽기·쓰기 권한과는 다른 축입니다. NSC는 secure 영역 안에서 NS가 부를 수 있는 입구이고, 아래 veneer가 놓이는 곳입니다.

SAU는 CPU 안의 장치입니다. 같은 문서는 CPU 밖에 MPC(Memory Protection Controller)·PPC(Peripheral Protection Controller) 같은 모듈을 두고, 스스로 secure·non-secure를 구분하지 못하는 메모리와 주변장치를 이 모듈이 허가되지 않은 접근으로부터 막는다고 설명합니다. 그래서 SAU와 이 컨트롤러를 함께 설정해야 CPU가 정한 속성이 그 메모리와 주변장치 앞에서도 지켜집니다.

secure와 non-secure가 같은 메모리를 서로 다른 주소로 보는 alias 배치는 칩마다 다릅니다. 어느 주소 bit로 alias를 가르는지는 그 칩의 reference manual이 정하고, `-mcmse` 옵션이 주소를 바꿔 주지는 않습니다. 그래서 이 글의 빌드 예는 특정 칩 주소 대신 임의 주소를 씁니다.

## NSC Veneer — NS가 secure 함수를 부르는 입구

NS 코드가 secure 함수를 부를 때는 NSC 영역의 veneer로 들어갑니다. ACLE CMSE 사양은 veneer를 "an `SG` instruction followed by a `B.W` instruction that targets the entry function it veneers"로 정의하고, veneer들은 "expected to be placed in NSC memory"라고 적습니다. `cmse_nonsecure_entry` 속성은 컴파일러와 linker에게 이 veneer와 entry 함수의 호출 규약을 만들라고 표시합니다.

아래는 NS가 넘긴 정수 하나를 읽어 1을 더해 돌려주는 entry 함수입니다. 보안 서비스가 아니라 veneer와 포인터 검사를 보려는 교육용 예입니다.

```c title="cmse-entry.c"
#include <arm_cmse.h>
#include <stdint.h>
#include <stddef.h>

/* Teaching example: read one public integer, write one public result. */
__attribute__((cmse_nonsecure_entry))
int secure_increment(const uint32_t *input, uint32_t *output)
{
    if (input == NULL || output == NULL ||
        ((uintptr_t)input % _Alignof(uint32_t)) != 0 ||
        ((uintptr_t)output % _Alignof(uint32_t)) != 0) return -1;
    const volatile uint32_t *in = cmse_check_address_range((void *)input,
        sizeof(*input), CMSE_NONSECURE | CMSE_MPU_READ);
    volatile uint32_t *out = cmse_check_address_range(output,
        sizeof(*output), CMSE_NONSECURE | CMSE_MPU_READWRITE);
    if (in == NULL || out == NULL) return -1;
    uint32_t snapshot = *in;
    *out = snapshot + UINT32_C(1); /* unsigned wrap-around is intended */
    return 0;
}
```

`arm-none-eabi-gcc` 16.2.0으로 Cortex-M33용 secure image를 만들었습니다. secure 코드는 `0x10000000`에, veneer section `.gnu.sgstubs`는 `0x10100000`에 두었습니다. `--cmse-implib --out-implib=veneers.o`는 NS image가 link할 import library를 만듭니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m33 -mthumb -mcmse -O2 -ffreestanding \
  -c cmse-entry.c -o cmse-entry.o
arm-none-eabi-gcc -mcpu=cortex-m33 -mthumb -mcmse -nostdlib -nostartfiles \
  -Wl,-Ttext=0x10000000 -Wl,--section-start=.gnu.sgstubs=0x10100000 \
  -Wl,--cmse-implib -Wl,--out-implib=veneers.o -Wl,-e,secure_increment \
  cmse-entry.o -lgcc -o secure.elf
```

이 명령에서 빠지면 안 되는 것이 둘 있습니다. `.gnu.sgstubs` 주소를 주지 않으면 linker가 "no address assigned to the veneers output section .gnu.sgstubs"로 멈추고, `-mcpu=cortex-m3`처럼 Security Extension이 없는 CPU를 고르면 컴파일러가 "target CPU does not support ARMv8-M Security Extensions"로 거절합니다.

veneer section과 import library를 보면 이렇습니다.

```text
$ arm-none-eabi-objdump -d -j .gnu.sgstubs secure.elf
10100000 <secure_increment>:
10100000:	e97f e97f 	sg
10100004:	f6ff bffc 	b.w	10000000 <__acle_se_secure_increment>
$ arm-none-eabi-nm veneers.o
10100000 A secure_increment
```

NS 쪽에서 보이는 `secure_increment`는 `sg`와 `b.w` 두 명령짜리 veneer의 주소이고, 실제 함수는 `__acle_se_secure_increment`라는 이름으로 secure 영역에 있습니다. import library에는 veneer 주소만 절대 심볼로 들어 있어, NS image는 이것을 link해 veneer를 보통 함수처럼 부릅니다. 함수 끝부분은 이렇게 컴파일됐습니다.

```text
1000003e:	4671      	mov	r1, lr
10000040:	4672      	mov	r2, lr
10000042:	4673      	mov	r3, lr
10000044:	46f4      	mov	ip, lr
10000046:	f38e 8c00 	msr	CPSR_fs, lr
1000004a:	4774      	bxns	lr
```

반환값이 든 `r0`를 뺀 caller-saved register(`r1`~`r3`, `ip`)와 flag를 NS 반환 주소 값으로 덮은 뒤 `bxns`로 돌아갑니다. secure 계산의 중간값이 register에 남아 NS로 새지 않게 하는 코드입니다. ACLE 사양은 결과와 반환 주소를 뺀 caller-saved register를 지우라고 하고, "An entry function must use the BXNS instruction"이라고 요구합니다. 위 여섯 줄이 이 두 요구를 옮긴 코드입니다. 진입·복귀를 QEMU에서 돌려 SecureFault까지 확인하는 과정은 [Modern Recipes 2-09](/blog/embedded/modern-recipes/part2-09-trustzone-m)에 있고, 이 글의 예가 다른 점은 포인터 두 개를 받아 아래의 범위 검사를 거친다는 것입니다.

그러니 entry 한 번의 비용은 veneer의 `sg`·`b.w`, 함수 안의 포인터 검사, 끝의 register 정리와 `bxns`입니다. 이 글은 이 비용을 cycle 단위로 재지 않았습니다.

## NS 포인터 검증 — `cmse_check_address_range`

secure 함수가 NS에게서 받은 포인터를 그대로 따라가면, NS가 secure 메모리 주소를 넘겨 secure 데이터를 읽거나 덮어쓰게 만들 수 있습니다. 금고실 창구 직원이 손님이 적어 낸 금고 번호를 확인하지 않고 열어 주는 셈입니다.

ACLE 사양에 따르면 `cmse_check_address_range(p, size, flags)`는 검사에 실패하면 `NULL`, 성공하면 `p`를 돌려주고, 범위가 MPU·SAU·IDAU region 경계에 걸치면 실패합니다. `CMSE_NONSECURE`는 그 범위가 NS에 속하는지 보고, `CMSE_MPU_READ`·`CMSE_MPU_READWRITE`는 MPU 읽기·쓰기 권한이 있는지 봅니다. 위 secure image를 objdump로 보면 libgcc 구현에서 온 `tt`·`ttt`·`tta`·`ttat` 명령이 두 번씩 나옵니다. 이 명령들이 주소의 security attribution과 권한을 hardware에 묻습니다.

같은 사양은 "Non-secure memory can be changed asynchronously to the execution of secure code"라고 경고하고 "Secure code must handle non-secure memory as volatile"이라고 요구합니다. 검사한 뒤에 NS 상태에서 처리되는 interrupt나 debug 인터페이스가 값을 바꿀 수 있기 때문입니다. 위 예가 `*in`을 한 번만 읽어 `snapshot`에 담는 이유가 이것입니다. 길이를 받는 API라면 길이도 먼저 secure 쪽에 복사하고, 그 복사본으로 범위를 검사한 뒤 씁니다.

## RTOS 태스크가 secure 함수를 부를 때 — FreeRTOS의 secure context

여기까지는 함수 하나의 이야기였습니다. RTOS 위에서는 태스크 여러 개가 secure 함수를 부르고, 한 태스크가 secure 코드를 실행하는 중에 다른 태스크로 바뀔 수 있습니다. 앞에서 본 대로 Secure 상태의 stack pointer는 NS의 것과 따로 있습니다. 그러니 NS 태스크마다 stack을 바꿔 끼우는 것처럼, secure 쪽 stack도 태스크마다 따로 두고 함께 바꿔야 합니다. NS 쪽 PendSV가 저장하는 것은 NS 쪽 PSP뿐입니다. 태스크가 secure 코드를 실행하다 선점되면, 그 예외 frame은 secure 쪽 PSP가 가리키는 stack에 쌓입니다. `portasm.c:451-454`는 예외에서 돌아갈 때 쓰는 EXC_RETURN 값([4-10](/blog/embedded/rtos/practical-internals/part4-10-syscall)에서 bit 2로 MSP/PSP를 가린 그 값)의 bit 6을 보고 이 경우를 구분합니다. 그래서 secure 쪽 PSP 하나를 여러 태스크가 같이 쓰면, 다시 실행되는 태스크가 다른 태스크가 남긴 자리에서 frame을 꺼내게 됩니다.

FreeRTOS V11.2.0의 Armv8-M 포트(`configENABLE_TRUSTZONE == 1`)가 이 일을 하는 방식은 다음과 같습니다.

- **태스크가 먼저 요청합니다.** `portable/ARMv8M/non_secure/portmacrocommon.h:452-472`의 주석은 "Tasks are not created with a secure context. Any task that is going to call secure functions must call portALLOCATE_SECURE_CONTEXT()"라고 적습니다. 이 매크로는 `vPortAllocateSecureContext()`를 부르고, 이 함수는 SVC 하나만 냅니다(`portable/GCC/ARM_CM33/non_secure/portasm.c:593-602`).
- **SVC handler가 secure 쪽에 할당을 부탁합니다.** `port.c:1112`의 `portSVC_ALLOCATE_SECURE_CONTEXT` 분기는 `SecureContext_AllocateContext()`를 부르고, 결과가 유효한지 `configASSERT`로 확인한 뒤 바로 `SecureContext_LoadContext()`로 싣습니다. 이 두 함수는 secure image 안에 있는 NSC entry입니다(`secure_port_macros.h`의 `secureportNON_SECURE_CALLABLE`이 `cmse_nonsecure_entry` 속성). 위에서 빌드한 veneer와 같은 길로 들어갑니다.
- **secure 쪽은 정해진 개수의 칸에서 하나를 줍니다.** `portable/ARMv8M/secure/context/secure_context.c:68`의 `secureconfigMAX_SECURE_CONTEXTS`는 기본 8이고, `:217`이 secure heap(`secure_heap.c`, 기본 `secureconfigTOTAL_HEAP_SIZE` 10 KB)에서 stack을 받습니다. 같은 파일 `:208`은 handler mode에서, 그리고 secure context가 실려 있지 않을 때만 할당하므로, 태스크가 thread mode에서 이 함수를 직접 불러서는 아무 일도 일어나지 않습니다.
- **PendSV가 태스크를 바꿀 때 secure stack도 바꿉니다.** 아래는 `portasm.c`의 MPU 없는 `PendSV_Handler`([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)에서 본 context switch handler) 앞부분에서 요점 줄만 남긴 것입니다. 지금 태스크에 secure context가 있으면(`xSecureContext`가 0이 아니면) secure 쪽에 저장을 부탁합니다.

```c title="FreeRTOS V11.2.0 portable/GCC/ARM_CM33/non_secure/portasm.c (excerpt, most comments trimmed)"
" ldr r3, =xSecureContext                         \n"
" ldr r0, [r3]                                    \n"
/* ... */
" cbz r0, save_ns_context                         \n" /* No secure context to save. */
/* ... */
"    bl SecureContext_SaveContext                 \n"
```

`SecureContext_SaveContext()`의 어셈블리 본체(`secure_context_port.c`의 `SecureContext_SaveContextAsm`)는 secure 쪽 PSP를 그 태스크의 칸에 저장하고, PSP와 PSPLIM(PSP가 내려갈 수 있는 하한을 정하는 register)을 "stack 없음" 값으로 바꿉니다. 들어오는 태스크에 secure context가 있으면 같은 handler 뒷부분이 `SecureContext_LoadContext()`로 그 태스크의 PSP·PSPLIM을 싣습니다. 태스크를 지우면 `portCLEAN_UP_TCB()`가 SVC를 거쳐 그 칸과 stack을 돌려줍니다.

이 구조에서 설계할 때 볼 것이 셋 나옵니다.

- secure 함수를 부르는 태스크 수가 `secureconfigMAX_SECURE_CONTEXTS`를 넘으면 할당이 실패하고 `configASSERT`에 걸립니다. 서비스를 부르는 태스크를 몇 개로 묶을지 먼저 정합니다.
- secure stack 크기는 secure 서비스가 쓰는 깊이로 정해야 하는데, 그 코드는 NS 쪽에서 보이지 않습니다. secure 펌웨어 쪽에서 필요한 크기를 알려 줘야 합니다.
- `portALLOCATE_SECURE_CONTEXT()`를 부르지 않은 태스크는 저장할 secure context가 없는 태스크로 취급됩니다. secure 함수를 처음 부르기 전에, 태스크 함수 맨 앞에서 부르는 것이 안전합니다.

## TF-M — secure 쪽 펌웨어

이 글의 기준은 TF-M v2.1.0(2024-05-13 태그)입니다. TF-M은 secure 쪽에서 SPM(Secure Partition Manager)과 crypto·storage·attestation 같은 secure partition을 돌리는 펌웨어입니다. FreeRTOS 같은 NS 쪽 RTOS는 PSA API를 부르고, 그 호출이 위와 같은 NSC entry를 거쳐 SPM으로 들어갑니다. TF-M 용어로 secure 쪽 전체를 SPE(Secure Processing Environment), NS 쪽을 NSPE(Non-secure Processing Environment)라고 부릅니다.

TrustZone은 S와 NS 두 칸만 나누지만, TF-M은 secure 안을 다시 나눕니다. 그 기준은 PSA(Platform Security Architecture)의 펌웨어 규격인 FF-M(Firmware Framework for M)에 있고, `docs/design_docs/ff_isolation.rst:22-45`가 세 단계 isolation level을 정리합니다.

| Level | 누구를 누구에게서 보호하는가 |
|---|---|
| 1 | SPE 전체를 NSPE로부터 |
| 2 | Application RoT를 NSPE로부터, PSA RoT를 NSPE와 Application RoT로부터 |
| 3 | 각 secure partition을 NSPE와 다른 partition으로부터, PSA RoT domain을 NSPE와 모든 secure partition으로부터 |

RoT(Root of Trust)는 장치 보안의 출발점이 되는 코드와 데이터입니다. PSA RoT는 SPM과 핵심 서비스이고, Application RoT는 그 위에 올리는 서비스입니다. level이 높을수록 secure 쪽 서비스 하나에 버그가 있어도 다른 서비스의 비밀까지 번지지 않지만, partition 사이를 오갈 때 SPM이 경계를 바꾸는 일이 늘어납니다.

### PSA Crypto의 key 정책

key를 handle로만 다뤄도, 정책이 허락하면 바이트를 꺼낼 수 있습니다. TF-M v2.1.0의 `interface/include/psa/crypto.h:741`에 `psa_export_key()`가 있고, 그 주석(`:710-714`)은 key 정책에 `PSA_KEY_USAGE_EXPORT` usage flag가 있어야 export된다고 적습니다(공개 key는 예외). 서명용 private key를 만들 때 이 flag를 빼는 것이 "서명은 부탁할 수 있고 key는 읽을 수 없다"를 만드는 방법입니다.

`psa_import_key()`(`crypto.h:646`)는 호출자가 가진 key 바이트를 secure 쪽으로 가져옵니다. import 전에 그 바이트가 NS 메모리에 있었다는 사실은 import로 지워지지 않습니다. 꺼내지 못해야 하는 key는 secure 쪽에서 `psa_generate_key()`로 만듭니다.

AES-GCM을 쓸 때는 nonce(GCM 사양에서는 IV라고 부릅니다)를 다시 쓰지 않아야 합니다. NIST SP 800-38D §8은 같은 key와 같은 IV로 서로 다른 입력을 암호화할 확률이 2^-32을 넘지 않아야 한다고 요구하고, IV가 한 번이라도 반복되면 위조 공격에 취약해질 수 있다고 적습니다. 고정 IV를 쓰는 예제 코드를 그대로 가져오면 이 요구를 어깁니다. 이 절은 API와 사양을 대조한 것이고 TF-M crypto service를 실행하지는 않았습니다.

### Secure boot와 인증 등급

TF-M v2.1.0의 `docs/design_docs/booting/tfm_secure_boot.rst:68-77`은 bootloader(MCUboot 기반 BL2)가 secure와 non-secure image를 따로 서명해 따로 업데이트하거나(multiple image boot), 한 덩어리로 함께 서명하는(single image boot) 두 방식을 설명합니다. RTOS 쪽에서 보면 앞의 방식에서는 NS image(RTOS와 application)만 고쳐 다시 배포할 수 있습니다. PSA Certified 인증 등급은 [Modern Recipes 12-12](/blog/embedded/modern-recipes/part12-12-tfm-trustzone)에 정리했습니다.

## 자주 보는 함정과 안티패턴

- **input 포인터만 검사합니다.** output 포인터, output 길이, 길이 더하기의 overflow도 같은 방식으로 검사해야 합니다.
- **NS가 바꿀 수 있는 값을 검사한 뒤 다시 읽어 씁니다.** 한 번 secure 쪽에 복사하고 그 복사본만 씁니다.
- **SAU만 설정합니다.** SAU는 CPU 안에서 주소 속성을 정할 뿐이고, 스스로 보안 속성을 구분하지 못하는 메모리와 주변장치를 막는 것은 SoC의 MPC·PPC입니다. 이 컨트롤러를 설정하지 않으면 그 보호가 빠집니다.
- **secure 함수를 부르는 태스크에서 `portALLOCATE_SECURE_CONTEXT()`를 빠뜨리거나, 그런 태스크를 `secureconfigMAX_SECURE_CONTEXTS`보다 많이 만듭니다.** 둘 다 FreeRTOS 포트에서 secure stack 관리가 어긋나는 원인입니다.
- **key 정책에 `PSA_KEY_USAGE_EXPORT`를 넣어 두고 "handle만 쓰니 안전하다"고 봅니다.**

## 정리

- security state와 privilege·MPU 권한은 서로 다른 축입니다. TrustZone 경계는 privileged kernel도 넘지 못합니다.
- `cmse_nonsecure_entry`는 `sg`+`b.w` veneer와, 끝에서 register를 지우고 `bxns`로 돌아가는 entry를 만듭니다. objdump로 두 가지를 확인했습니다.
- `cmse_check_address_range()`는 `tt` 계열 명령으로 범위를 묻고, NS 메모리는 volatile로 다뤄 한 번만 읽습니다.
- secure 쪽 stack pointer가 따로 있으므로 RTOS는 secure 함수를 부르는 태스크마다 secure stack을 두고 PendSV에서 함께 바꿉니다. FreeRTOS는 이 칸 수를 `secureconfigMAX_SECURE_CONTEXTS`로 제한합니다.
- TF-M은 secure 안을 isolation level로 다시 나눕니다. key를 꺼내지 못하게 하려면 secure 쪽에서 `psa_generate_key()`로 만들고 `PSA_KEY_USAGE_EXPORT`를 빼야 합니다.

## 근거 자료

- [Arm ACLE CMSE](https://arm-software.github.io/acle/cmse/cmse.html) (Version 6060ef0, Issue Date 2024-06-21): veneer, entry 호출 규약, 범위 검사, NS 데이터 변경, banked SP.
- FreeRTOS-Kernel V11.2.0: [`portmacrocommon.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/ARMv8M/non_secure/portmacrocommon.h), [`portasm.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM33/non_secure/portasm.c), [`port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM33/non_secure/port.c), [`secure_context.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/ARMv8M/secure/context/secure_context.c), [`secure_context_port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/ARMv8M/secure/context/portable/GCC/ARM_CM33/secure_context_port.c).
- TF-M v2.1.0: [secure boot](https://git.trustedfirmware.org/TF-M/trusted-firmware-m.git/tree/docs/design_docs/booting/tfm_secure_boot.rst?h=TF-Mv2.1.0), [isolation](https://git.trustedfirmware.org/TF-M/trusted-firmware-m.git/tree/docs/design_docs/ff_isolation.rst?h=TF-Mv2.1.0), [physical attack mitigation](https://git.trustedfirmware.org/TF-M/trusted-firmware-m.git/tree/docs/design_docs/tfm_physical_attack_mitigation.rst?h=TF-Mv2.1.0), [interface/include/psa/crypto.h](https://git.trustedfirmware.org/TF-M/trusted-firmware-m.git/tree/interface/include/psa/crypto.h?h=TF-Mv2.1.0).
- [NIST SP 800-38D](https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-38d.pdf) §8: GCM IV 유일성 요구.

다음 편 [4-12 AMP와 OpenAMP](/blog/embedded/rtos/practical-internals/part4-12-amp-openamp)는 한 코어를 두 세계로 나누는 대신, 서로 다른 코어가 서로 다른 OS를 돌리는 heterogeneous SoC를 다룹니다.

## 관련 항목

- [4-10: System Call](/blog/embedded/rtos/practical-internals/part4-10-syscall) — 이 글이 넘어서는 MPU 권한 경계와 SVC 경로
- [4-06: Stack Overflow 탐지](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow) — 태스크 stack 크기를 정하는 방법, secure stack 크기를 정할 때도 같은 측정이 필요함
- [4-12: AMP와 OpenAMP](/blog/embedded/rtos/practical-internals/part4-12-amp-openamp) — 격리를 코어 단위로 나누는 다음 단계
- [2-05: Cortex-M Context Switch](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context) — 이 글이 secure stack 전환을 덧붙이는 PendSV·PSP 동작
- [Modern Recipes 2-09: TrustZone-M 기초](/blog/embedded/modern-recipes/part2-09-trustzone-m) — 이 글이 돌리지 않은 S·NS 두 image를 QEMU에서 실행하고 SecureFault를 확인
- [Modern Recipes 12-12: TF-M·TrustZone](/blog/embedded/modern-recipes/part12-12-tfm-trustzone) — TF-M을 빌드해 PSA service regression을 QEMU에서 돌림
- [Embedded Security 4장: ARM TrustZone 분석](/blog/embedded/embedded-security/chapter04-trustzone) — QEMU에서 Non-secure가 Secure 서비스를 속여 키를 빼내는 과정과, 포인터 검사와 DMA 마스터 설정으로 막는 방법
