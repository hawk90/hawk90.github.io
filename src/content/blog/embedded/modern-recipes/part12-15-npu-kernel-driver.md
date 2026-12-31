---
title: "NPU 커널 드라이버는 무슨 일을 하나 — ivpu에서 추론 한 번을 따라가기"
slug: "embedded/modern-recipes/part12-15-npu-kernel-driver"
date: 2026-12-31T16:20:00
description: "추론 한 번이 커널을 지나는 길을 Linux v6.12의 Intel NPU 드라이버 ivpu로 읽습니다. 버퍼 등록, 명령 제출, fence, 완료 인터럽트, 멈춘 NPU의 리셋을 따라가며, 기다리기가 성공했는데 결과가 틀릴 수 있는 두 자리를 짚습니다."
series: "Modern Embedded Recipes"
seriesOrder: 170
tags: [recipes, edge-ai, npu, linux-driver, dma-fence]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **NPU 커널 드라이버는 모델을 모릅니다.** 메모리를 NPU가 볼 수 있게 붙이고, 이미 만들어진 명령을 줄에 넣고, 끝났다고 알리고, 멈추면 되살립니다. 모델을 명령으로 바꾸는 일은 모두 사용자 공간에서 끝나 있습니다. 그래서 "기다리기 성공"은 "추론 성공"이 아닙니다.

## 어떤 상황에서 쓰나

보드의 NPU(Neural Processing Unit)에서 추론을 돌리는데 가끔 결과가 이상합니다. 런타임은 오류를 내지 않았고, `dmesg`에는 드라이버의 이 두 문장이 찍은 줄이 남아 있습니다.

```c
ivpu_err(vdev, "Recovery triggered by %s\n", reason);
ivpu_err(vdev, "Recovering the NPU (reset #%d)\n", atomic_read(&vdev->pm->reset_counter));
```

드라이버가 NPU를 리셋했다는 뜻입니다. 그때 돌던 내 추론은 어떻게 됐을까요? 답하려면 추론 한 번이 커널에서 어떤 길을 지나는지 알아야 합니다.

대상은 Linux v6.12의 `drivers/accel/ivpu`입니다. 14세대(Meteor Lake) 이후 Intel CPU에 든 NPU의 드라이버이고, 이 디렉터리의 드라이버 셋 가운데 제출과 완료를 한 파일(`ivpu_job.c`)에서 읽을 수 있어 골랐습니다. **이 글은 소스를 읽은 것이며 실행하지 않았습니다.** 해당 NPU가 없어 시간이나 로그를 얻지 못했습니다. 코드 조각의 `...`는 줄인 자리입니다. 임베디드 SoC의 NPU는 드라이버가 다르지만, 여기서 얻은 질문은 그대로 가져갈 수 있습니다.

## 누가 무엇을 맡나

| 사용자 공간(런타임과 컴파일러) | 커널 드라이버 | NPU 안의 펌웨어 |
|---|---|---|
| 모델을 NPU 명령으로 컴파일 | 메모리를 할당하고 NPU 주소를 붙임 | 줄에서 작업을 꺼내 실행 |
| 명령 버퍼를 채움 | 명령 버퍼의 주소를 줄에 넣음 | 끝나면 메시지를 보냄 |
| 입력을 쓰고 출력을 읽음 | 끝을 기다리게 해 주고, 멈추면 리셋 | |

드라이버는 명령 버퍼의 내용을 해석하지 않습니다. 연산이 지원되지 않는다거나 정확도가 떨어지는 문제는 커널에서 찾을 것이 없습니다.

리눅스는 이런 장치를 `/dev/accel/accel0`처럼 보여 줍니다. [accel 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/accel/introduction.rst)에 따르면 GPU 드라이버의 틀인 DRM(Direct Rendering Manager)의 코드를 함께 쓰되, 그래픽 프로그램이 GPU로 착각하지 않게 장치 번호와 이름을 나눴습니다.

## 1. 열기: 프로세스마다 따로 쓰는 주소 공간

장치를 열면 [`ivpu_open()`](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_drv.c#L225-L282)이 번호 하나와 주소 공간 하나를 만듭니다.

```c
ret = xa_alloc_irq(&vdev->context_xa, &ctx_id, file_priv,
		   vdev->context_xa_limit, GFP_KERNEL);
...
ret = ivpu_mmu_user_context_init(vdev, &file_priv->ctx, ctx_id);
```

이것이 컨텍스트(context)입니다. NPU에도 MMU(Memory Management Unit)가 있어서, 명령이 쓰는 주소는 이 컨텍스트 안에서만 뜻이 있습니다. 다른 프로그램의 명령이 잘못된 주소를 적어도 내 버퍼에 닿지 않습니다.

## 2. 버퍼: 주소가 두 개인 메모리

입력, 출력, 가중치, 명령을 담을 메모리는 `BO_CREATE`로 만듭니다. BO(Buffer Object)는 핸들 번호로 가리키는 커널의 버퍼입니다. [돌려받는 값](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_gem.c#L259-L287)은 핸들과 `vpu_addr`입니다.

- CPU는 `BO_INFO`로 받은 오프셋을 `mmap()`해서 얻은 주소로 읽고 씁니다.
- NPU는 `vpu_addr`로 읽고 씁니다. 사용자 공간의 런타임이 이 주소를 명령 안에 적습니다.

만들 때 캐시 방식도 고릅니다. `DRM_IVPU_BO_CACHED`는 CPU 캐시를 쓰고 NPU가 그것을 들여다보는 방식이고, `DRM_IVPU_BO_WC`는 쓰기를 모아서 보내되 [읽기는 캐시하지 않습니다](https://github.com/torvalds/linux/blob/v6.12/include/uapi/drm/ivpu_accel.h#L215-L230). CPU가 출력을 읽어 후처리한다면 WC 버퍼는 느릴 수 있습니다.

실제 메모리 페이지가 NPU의 표에 올라가는 것은 처음 제출할 때입니다. [`ivpu_bo_pin()`](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_gem.c#L41-L73)이 아직 붙지 않은 버퍼를 붙입니다. 첫 추론만 느릴 때 볼 만한 곳 가운데 하나입니다.

## 3. 제출: 줄에 넣고 벨을 누르기

`SUBMIT`에는 핸들 배열을 줍니다. 첫 번째가 명령 버퍼이고, 나머지는 명령이 쓰는 모든 버퍼입니다. 드라이버는 버퍼마다 **fence**를 답니다. fence는 "아직 안 끝났음"에서 "끝났음"으로 한 번만 바뀌는 표지입니다.

그다음 [`ivpu_cmdq_push_job()`](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_job.c#L342-L380)이 NPU와 함께 보는 메모리의 원형 줄에 한 칸을 채웁니다.

```c
if (next_entry == header->head) {
	...
	return -EBUSY;
}

entry = &cmdq->jobq->job[tail];
entry->batch_buf_addr = job->cmd_buf_vpu_addr;
entry->job_id = job->job_id;
...
wmb(); /* Ensure that tail is updated after filling entry */
header->tail = next_entry;
wmb(); /* Flush WC buffer for jobq header */
```

칸을 채우고, 장벽을 두고, `tail`을 옮긴 뒤에야 [doorbell을 울립니다](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_job.c#L558-L567). 순서가 바뀌면 NPU가 덜 채워진 칸을 읽습니다. [mailbox](/blog/embedded/modern-recipes/part11-06-mailbox)에서 본 것과 같은 규칙입니다.

칸에 들어가는 것은 주소와 번호뿐이라 제출 자체는 추론을 기다리지 않습니다. 줄이 꽉 차면 기다리지 않고 `-EBUSY`를 돌려주므로, 다시 시도하는 일은 사용자 공간의 몫입니다.

## 4. 완료: 인터럽트에서 fence까지

추론이 끝나면 NPU의 펌웨어가 메시지를 보내고 인터럽트를 냅니다.

1. [`ivpu_ipc_irq_handler()`](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_ipc.c#L380-L447)가 메시지를 모두 꺼냅니다. 하나라도 남기면 다음 인터럽트가 오지 않는다고 주석에 적혀 있습니다.
2. 나머지는 인터럽트 스레드로 넘어가 [`ivpu_job_done_callback()`](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_job.c#L751-L773)이 불립니다.
3. 작업 번호로 작업을 찾아 [상태를 적고 fence를 끝냅니다](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_job.c#L485-L507).

```c
if (job->file_priv->has_mmu_faults)
	job_status = DRM_IVPU_JOB_STATUS_ABORTED;

job->bos[CMD_BUF_IDX]->job_status = job_status;
dma_fence_signal(job->done_fence);
```

여기가 이 글의 요점입니다. **성공한 작업도 취소된 작업도 fence는 똑같이 끝납니다.** 결과는 명령 버퍼의 `job_status`에만 남습니다.

### 기다리기의 함정 두 가지

사용자 공간은 `BO_WAIT`로 기다립니다. [코드](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_gem.c#L378-L403)는 짧습니다.

```c
ret = dma_resv_wait_timeout(obj->resv, DMA_RESV_USAGE_READ, true, timeout);
if (ret == 0) {
	ret = -ETIMEDOUT;
} else if (ret > 0) {
	ret = 0;
	args->job_status = to_ivpu_bo(obj)->job_status;
}
```

**첫째, 0이 돌아와도 `job_status`를 봐야 합니다.** 취소된 작업이면 ioctl은 0을 돌려주고 `job_status`가 `DRM_IVPU_JOB_STATUS_ABORTED`(256)입니다. 이때 출력 버퍼에는 지난번 결과나 쓰다 만 값이 있을 수 있습니다.

**둘째, 출력 버퍼로 기다리면 기다려지지 않습니다.** 제출할 때 fence를 [이렇게 달았기](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_job.c#L645-L648) 때문입니다.

```c
usage = (i == CMD_BUF_IDX) ? DMA_RESV_USAGE_WRITE : DMA_RESV_USAGE_BOOKKEEP;
```

fence의 쓰임새에는 `KERNEL < WRITE < READ < BOOKKEEP` 순서가 있고, 기다리는 쪽은 [자기와 같거나 낮은 것만](https://github.com/torvalds/linux/blob/v6.12/include/linux/dma-resv.h#L52-L70) 봅니다. `BO_WAIT`는 `READ`로 기다리므로 `BOOKKEEP`으로 달린 입력과 출력의 fence는 보이지 않습니다. 헤더에도 `job_status`는 핸들이 명령 버퍼일 때만 유효하다고 적혀 있습니다. 기다릴 대상은 늘 **명령 버퍼**입니다.

두 가지를 지킨 코드는 이렇습니다.

```c title="run_once.c"
/* run_once.c: submit one prepared command buffer and wait for it.
   Compiled against the v6.12 uapi header, never run: there was no NPU. */
#include <errno.h>
#include <stdint.h>
#include <sys/ioctl.h>
#include <drm/ivpu_accel.h>

/* bos[0] is the command buffer, the rest are all buffers it refers to.
   deadline_ns: absolute CLOCK_MONOTONIC time. 0 = done and good. */
int run_once(int fd, const uint32_t *bos, uint32_t count, int64_t deadline_ns)
{
    struct drm_ivpu_submit s = {
        .buffers_ptr = (uintptr_t)bos,
        .buffer_count = count,
        .engine = DRM_IVPU_ENGINE_COMPUTE,
        .priority = DRM_IVPU_JOB_PRIORITY_DEFAULT,
    };
    if (ioctl(fd, DRM_IOCTL_IVPU_SUBMIT, &s) < 0)
        return -errno;                  /* EBUSY: queue full, EBADFD: open again */

    struct drm_ivpu_bo_wait w = {
        .handle = bos[0],               /* the command buffer, not the output */
        .timeout_ns = deadline_ns,
    };
    int r;
    do r = ioctl(fd, DRM_IOCTL_IVPU_BO_WAIT, &w); while (r < 0 && errno == EINTR);
    if (r < 0)
        return -errno;                  /* ETIMEDOUT: still running */
    return w.job_status == DRM_IVPU_JOB_STATUS_SUCCESS ? 0 : -EIO;
}
```

이 파일은 v6.12의 헤더로 컴파일만 했습니다. 헤더를 커널 소스에서 바로 가져왔기 때문에 커널 안에서만 쓰는 표시 `__user`를 비웠습니다. 배포판에 설치된 헤더라면 이 옵션은 필요 없습니다.

```bash
mkdir inc && ln -s /path/to/linux-6.12/include/uapi/drm inc/drm
cc -Wall -Wextra -D__user= -Iinc -c run_once.c
```

`-ETIMEDOUT`은 작업이 취소됐다는 뜻이 아닙니다. NPU는 계속 돌고 있으므로, 이때 버퍼를 다시 쓰면 안 됩니다. 다시 기다립니다.

## 5. 멈춤: 2초와 모두의 리셋

펌웨어가 답하지 않으면 누가 알아챌까요? 제출할 때 드라이버는 타이머를 겁니다. 실제 칩에서 기본값은 [2,000 ms](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_hw.c#L98-L107)입니다. 이미 걸려 있으면 그대로 두고, 작업 하나가 끝날 때마다 멈췄다가 남은 작업이 있으면 다시 겁니다. 그러니 "작업 하나에 2초"가 아니라 **"아무 작업도 끝나지 않은 채 2초"**입니다.

시간이 다 되면 [`ivpu_pm_recovery_work()`](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_pm.c#L113-L147)가 돕니다.

```c
down_write(&vdev->pm->reset_lock);

ivpu_suspend(vdev);
ivpu_pm_prepare_cold_boot(vdev);
ivpu_jobs_abort_all(vdev);
...
ret = ivpu_resume(vdev);
```

NPU를 끄고, 펌웨어를 다시 올리고, 다시 켭니다. 이름대로 [`ivpu_jobs_abort_all()`](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_job.c#L509-L516)은 **모든 컨텍스트의 작업**을 취소합니다. 다른 프로그램의 명령이 NPU를 멈추게 했어도 내 추론까지 `ABORTED`가 됩니다. 처음 질문의 답이 이것입니다. 리셋이 있었다면 그때 제출돼 있던 추론은 결과가 없고, `job_status`를 보지 않는 코드는 그것을 모릅니다.

오류가 모두 전체 리셋으로 가지는 않습니다. 한 컨텍스트의 명령이 없는 주소를 읽으면 NPU의 MMU가 알리고, 드라이버는 [그 컨텍스트에만 표시](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_mmu_context.c#L594-L605)합니다. 그 뒤로 그 파일 디스크립터의 제출은 [`-EBADFD`](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_job.c#L691-L692)로 거절되므로 장치를 다시 열어야 합니다.

| 돌아온 값 | 뜻 | 할 일 |
|---|---|---|
| `SUBMIT`이 `-EBUSY` | 줄이 찼거나, 명령 버퍼가 아직 실행 중 | 앞 작업을 기다린 뒤 다시 제출 |
| `SUBMIT`이 `-EBADFD` | 이 컨텍스트가 잘못된 주소에 접근했음 | 장치를 다시 열고 버퍼를 새로 만듦. 명령과 버퍼 목록을 점검 |
| `BO_WAIT`가 `-ETIMEDOUT` | 아직 안 끝남 | 버퍼를 건드리지 말고 더 기다림 |
| `BO_WAIT`가 0, `job_status`가 256 | 취소됨 | 출력을 버리고 다시 제출. `dmesg`에서 리셋을 찾음 |
| `BO_WAIT`가 0, `job_status`가 0 | 끝남 | 출력을 읽음 |

`tdr_timeout_ms` 모듈 인자로 시간을 바꿀 수 있습니다. 정말로 2초 넘게 걸리는 모델이면 늘려야 하지만, 진짜로 멈췄을 때 알아채는 시간도 함께 늘어납니다.

## 다른 NPU를 볼 때 물을 것

보드의 NPU가 공개 커널에 없고 제조사 커널에만 있는 경우가 많습니다. 드라이버를 열면 다음을 찾습니다.

- **기다리기의 결과와 작업의 결과가 나뉘어 있나?** 나뉘어 있다면 런타임이 둘 다 보는지 확인합니다.
- **시간 초과는 몇 초이고, 리셋하면 누구의 작업이 취소되나?** 한 NPU를 여러 프로세스가 쓰는 제품이면 중요합니다.
- **컨텍스트마다 주소 공간이 나뉘나?** 아니라면 한 모델의 잘못된 명령이 다른 모델의 버퍼를 덮을 수 있습니다.
- **다른 장치의 버퍼(dma-buf)를 받나?** 카메라 버퍼를 넘기는 길은 [12-10](/blog/embedded/modern-recipes/part12-10-zero-copy-camera)에서 다룹니다.

리셋이 실제로 처리되는지는 보드에서 시험해야 합니다. 드라이버가 시간 초과 값을 바꾸게 해 준다면 아주 짧게 줄여 정상 추론을 일부러 취소시키고, 애플리케이션이 옛 결과를 쓰지 않는지 봅니다. 리셋은 NPU를 쓰는 다른 프로그램에도 미치므로 시험용 장비에서만 합니다.

## 정리

- 커널 드라이버는 메모리, 줄, 완료, 복구를 맡습니다. 모델과 연산은 사용자 공간의 일입니다.
- 제출은 칸을 채우고 `tail`을 옮기고 doorbell을 울리는 것이 전부라 곧 돌아옵니다.
- 명령 버퍼로 기다리고, 0이 돌아와도 `job_status`를 봅니다.
- `ivpu`의 리셋은 모든 프로세스의 작업을 취소합니다.

## 관련 항목

- [12-03: NPU 구성 비교](/blog/embedded/modern-recipes/part12-03-npu-architecture) — 명령을 만드는 컴파일러의 추정치 읽기
- [12-09: Jetson 실행 경로](/blog/embedded/modern-recipes/part12-09-jetson) — GPU와 다른 가속기에 모델을 나눠 맡길 때
- [12-10: Zero-copy 카메라](/blog/embedded/modern-recipes/part12-10-zero-copy-camera) — 카메라 버퍼를 NPU에 넘기는 조건
- [11-06: Mailbox](/blog/embedded/modern-recipes/part11-06-mailbox) — doorbell과 응답 인터럽트를 직접 다루기
