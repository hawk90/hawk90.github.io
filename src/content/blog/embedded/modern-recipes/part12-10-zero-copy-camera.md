---
title: "Zero-Copy Camera Pipeline — V4L2·DMA-BUF·GPU Import·NPU 직결"
slug: "embedded/modern-recipes/part12-10-zero-copy-camera"
date: 2026-04-21T09:08:00
description: "카메라 프레임을 CPU로 복사하지 않고 GPU·NPU·디스플레이에 넘기는 방법을 정리합니다. 버퍼를 fd로 내보내 다른 장치가 받는 전체 코드를 가상 카메라에서 실행하고, 버퍼를 너무 일찍 돌려준 프레임이 언제 덮어써지는지 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 146
tags: [recipes, camera, v4l2, dma-buf, zero-copy, isp, libcamera]
topics: ["embedded"]
---

## 한 줄 요약

> **Zero-copy는 버퍼를 넘기는 것만으로 끝나지 않고, 다 쓴 뒤에 돌려줘야 완성됩니다.** 카메라가 채운 버퍼를 fd(파일 디스크립터)로 GPU·NPU·디스플레이에 넘기면 CPU 복사가 사라집니다. 대신 소비 장치가 읽는 동안 카메라가 같은 버퍼를 덮어쓸 수 있습니다. 일찍 돌려주면 평소에는 멀쩡하다가 추론이 느려진 날에만 화면이 섞입니다.

## 어떤 상황에서 쓰나

1080p 60 fps 카메라의 영상을 GPU에서 추론하고 화면에도 띄웁니다. 지금 코드는 카메라 버퍼를 `mmap`한 뒤 `memcpy`로 GPU용 버퍼에 옮깁니다. NV12 한 프레임은 3,110,400바이트이므로, 이 복사 하나가 초당 약 187 MB를 읽고 같은 양을 씁니다(1 MB = 10⁶바이트로 계산). CPU·GPU·디스플레이가 DRAM을 나눠 쓰는 SoC에서는 다른 블록이 쓸 대역폭이 그만큼 줍니다. **이 복사를 없앨 수 있을까요? 없앤 뒤에는 무엇을 조심해야 할까요?**

DMA-BUF는 이럴 때 쓰는 커널의 버퍼 공유 방법입니다. 버퍼를 가진 드라이버가 fd로 내보내고(exporter), 다른 드라이버가 그 fd를 받아 같은 메모리를 씁니다(importer). DMA-BUF 자체의 수명과 오류 정리는 [8-05: Zero-Copy Pipeline](/blog/embedded/modern-recipes/part8-05-zero-copy)에서 다뤘고, 이 글은 카메라에서 각 소비 장치까지 잇는 데 집중합니다.

실행 환경은 Debian 13 arm64 가상 머신(커널 6.12.123, gcc 14.2.0)이고, 카메라는 커널의 가상 V4L2 드라이버 `vivid`로 대신했습니다. 버퍼 공유와 돌려주는 시점은 [글 끝의 `zc.c`](#전체-코드-zcc)를 여기서 실행해 확인했습니다. GPU와 DRM 장치가 없어 EGL·DRM·libcamera 코드는 Debian 13의 헤더(libdrm 2.4.124, libcamera 0.4.0)로 문법과 타입 검사까지만, CUDA 코드는 문서 대조까지만 했습니다.

## 내 카메라에는 어떤 복사가 남나

애플리케이션이 없앨 수 있는 복사와 없앨 수 없는 복사를 먼저 나눕니다. 표의 CSI(Camera Serial Interface)는 카메라 모듈을 SoC에 바로 잇는 연결입니다.

| 카메라 | 프레임이 버퍼에 들어오는 방법 | 없앨 수 있는 CPU 복사 |
| --- | --- | --- |
| MIPI CSI, 드라이버가 DMA로 받음 | 장치가 DRAM에 직접 씁니다. | 그 뒤의 `memcpy` 전부 |
| USB(UVC) | 드라이버가 USB 전송 버퍼에서 비디오 버퍼로 `memcpy` 합니다. | 비디오 버퍼 뒤의 복사만 |
| MJPEG 등 압축 출력 | 압축된 데이터가 들어옵니다. | 디코더의 출력부터 공유합니다. |

USB 카메라의 복사는 리눅스 6.12의 `uvcvideo` 안에 있습니다([`uvc_video_copy_data_work()`](https://github.com/torvalds/linux/blob/v6.12/drivers/media/usb/uvc/uvc_video.c#L1242)). 애플리케이션을 고쳐서는 없어지지 않으므로, 이 복사까지 없애야 하면 카메라를 바꿔야 합니다.

GPU가 NV12를 모델의 RGB 입력으로 바꾸는 일도 남습니다. 새 버퍼에 쓰지만 CPU 복사가 아니라 필요한 계산입니다. 목표는 쓰기 횟수 0이 아니라 **같은 내용을 CPU가 옮겨 적는 일을 없애는 것**입니다.

## 같은 버퍼를 fd로 나눠 씁니다

![카메라 버퍼의 한 바퀴. V4L2가 채운 버퍼를 fd로 GPU, NPU, 디스플레이가 각자 import하고, 모두 다 쓴 뒤 VIDIOC_QBUF로 카메라에 돌려준다](/images/blog/modern-recipes/diagrams/part6-06-zero-copy-camera.svg)

V4L2(Video4Linux2)에서 버퍼를 요청할 때 고르는 방식이 누가 메모리를 할당하는지를 정합니다.

| 방식 | 할당하는 쪽 | 쓸 때 |
| --- | --- | --- |
| `V4L2_MEMORY_MMAP` | 카메라 드라이버 | `VIDIOC_EXPBUF`로 fd를 내보냅니다. |
| `V4L2_MEMORY_DMABUF` | 다른 드라이버나 할당기 | 그쪽이 만든 fd를 카메라가 받아 채웁니다. |
| `V4L2_MEMORY_USERPTR` | 애플리케이션 | 사용자 메모리를 등록합니다. fd로 내보낼 수 없습니다. |

### 카메라가 할당하고 내보내기

`VIDIOC_REQBUFS`로 버퍼를 요청하고, 버퍼마다 `VIDIOC_EXPBUF`로 fd를 한 번씩 얻습니다. fd는 프레임마다 새로 만들지 않고 끝까지 같은 것을 씁니다. `xioctl()`은 `ioctl()`이 실패하면 이름을 찍고 끝내는 함수입니다.

```c
struct v4l2_requestbuffers req = { .count = WANTED, .type = CAP, .memory = V4L2_MEMORY_MMAP };

xioctl(cam, VIDIOC_REQBUFS, &req, "VIDIOC_REQBUFS");
nbuf = req.count;                   /* the driver decides, not WANTED */
for (unsigned i = 0; i < nbuf; i++) {
    struct v4l2_exportbuffer e = { .type = CAP, .index = i, .flags = O_RDWR | O_CLOEXEC };
    xioctl(cam, VIDIOC_EXPBUF, &e, "VIDIOC_EXPBUF");
    fds[i] = e.fd;
    buf_ioctl(cam, CAP, VIDIOC_QBUF, i, -1);
}
```

받는 쪽은 `vivid`의 화면 출력 장치(output 노드)입니다. 카메라가 채운 버퍼의 fd를 output의 입력 큐에 넣고, **output이 그 버퍼를 놓았을 때** 카메라에 돌려줍니다. 프레임이 도는 부분은 이것이 전부이고 `memcpy`는 없습니다.

```c
if (p[0].revents & POLLIN) {        /* the camera filled a buffer */
    struct v4l2_buffer b = buf_ioctl(cam, CAP, VIDIOC_DQBUF, 0, -1);
    buf_ioctl(out, OUT, VIDIOC_QBUF, b.index, fds[b.index]);
}
if (p[1].revents & POLLOUT) {       /* the output device let one go */
    struct v4l2_buffer b = buf_ioctl(out, OUT, VIDIOC_DQBUF, 0, -1);
    buf_ioctl(cam, CAP, VIDIOC_QBUF, b.index, -1);
}
```

`zc.c`를 저장하고 빌드해 실행합니다. `gcc`와 `v4l-utils` 패키지, `vivid` 모듈이 있는 커널(`CONFIG_VIDEO_VIVID`)이 필요합니다. 뒤의 udmabuf 시험은 `/dev/udmabuf`(`CONFIG_UDMABUF`)도 씁니다. Debian 13의 기본 커널에는 둘 다 있습니다. `vivid`의 노드 번호는 `v4l2-ctl --list-devices`로 확인합니다.

```bash
sudo modprobe vivid n_devs=1 multiplanar=2
gcc -std=gnu11 -Wall -O2 zc.c -o zc
sudo ./zc /dev/video0 /dev/video1
```

```text
camera 640x360, stride 640, 345600 bytes, 1/25 s per frame
buffer 0 is fd 4
buffer 1 is fd 5
buffer 2 is fd 6
buffer 3 is fd 7
pipeline: 92 frames given to the output device, 90 buffers returned to the camera
```

fd 네 개로 90프레임이 돌았습니다. 넘긴 수가 두 장 많은 것은 끝날 때 output이 아직 두 장을 갖고 있었기 때문입니다. `vivid`의 output은 다음 버퍼가 와야 앞의 것을 놓으므로 한두 장은 늘 남습니다. `vivid`는 CPU로 그림을 그리므로 가상 머신이 제때 그리도록 640×360, 25 fps로 낮췄습니다. 이 결과가 보여 주는 것은 fd를 주고받는 절차뿐입니다. `vivid`의 output은 버퍼를 받았다가 놓을 뿐 [내용을 읽지 않고](https://github.com/torvalds/linux/blob/v6.12/drivers/media/test-drivers/vivid/vivid-kthread-out.c), 실제 카메라의 DMA나 성능도 보여 주지 않습니다. fd가 카메라 버퍼와 같은 메모리라는 것은 뒤의 [일부러 늦추는 시험](#가상-카메라에서-일부러-늦춰-봅니다)에서 드러납니다. fd로 `mmap`한 내용이 카메라가 다시 채울 때 함께 바뀝니다.

### 다른 곳에서 할당하고 카메라가 채우기

GPU나 디스플레이가 요구하는 메모리 조건이 까다로우면 그쪽에서 할당하고 카메라가 받습니다. 여기서는 일반 메모리를 DMA-BUF로 만들어 주는 `/dev/udmabuf`를 할당기로 썼습니다.

```c
int mem = memfd_create("frame", MFD_CLOEXEC | MFD_ALLOW_SEALING);
int dev = open("/dev/udmabuf", O_RDWR | O_CLOEXEC);
struct udmabuf_create c = { .memfd = mem, .flags = UDMABUF_FLAGS_CLOEXEC, .size = bytes };

ftruncate(mem, bytes);                       /* sizeimage rounded up to the page size */
fcntl(mem, F_ADD_SEALS, F_SEAL_SHRINK);      /* udmabuf requires the shrink seal */
pl.m.fd = ioctl(dev, UDMABUF_CREATE, &c);
pl.length = bytes;
xioctl(cam, VIDIOC_REQBUFS, &req, "VIDIOC_REQBUFS");     /* .memory = V4L2_MEMORY_DMABUF */
xioctl(cam, VIDIOC_QBUF, &b, "VIDIOC_QBUF");             /* .m.planes = &pl */
```

```text
$ sudo ./zc /dev/video0 udmabuf
camera 640x360, stride 640, 345600 bytes, 1/25 s per frame
camera wrote 345600 bytes into udmabuf fd; 345600 non-zero bytes seen through the memfd
```

카메라가 쓴 프레임이 애플리케이션의 `memfd` 메모리에서 바로 보였습니다. 이 결과를 실제 카메라에 그대로 옮기면 실패할 수 있습니다. `vivid`는 CPU로 쓰므로 물리 주소가 흩어져 있어도 되지만, 물리적으로 이어진 메모리만 받는 드라이버는 `contiguous chunk is too small`이라는 커널 로그를 남기고 거절합니다([`videobuf2-dma-contig.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/media/common/videobuf2/videobuf2-dma-contig.c#L713)). **조건이 가장 까다로운 장치에서 할당하고 나머지가 받게** 하면 이런 실패를 줄일 수 있습니다.

### Y와 UV의 위치를 맞춥니다

NV12는 밝기(Y)와 색(UV)이 나뉜 형식입니다. 이름에 `M`이 붙은 NV12M만 두 plane을 서로 다른 버퍼에 둘 수 있습니다. `vivid`에서 두 형식을 차례로 설정하고, 볼 줄만 골랐습니다.

```bash
for f in NV12 NM12; do
  sudo v4l2-ctl -d /dev/video0 --set-fmt-video=width=1920,height=1080,pixelformat=$f
  sudo v4l2-ctl -d /dev/video0 --get-fmt-video | grep -E 'Pixel Format|planes|Size Image'
done
```

```text
Pixel Format      : 'NV12' (Y/UV 4:2:0)
Number of planes  : 1
   Size Image     : 3110400
Pixel Format      : 'NM12' (Y/UV 4:2:0 (N-C))
Number of planes  : 2
   Size Image     : 2073600
   Size Image     : 1036800
```

NV12는 버퍼가 하나이고 UV는 1920 × 1080 = 2,073,600바이트 뒤에서 시작합니다. NV12M은 버퍼가 둘이라 fd도 둘입니다. 실제 드라이버는 줄 끝에 여백을 붙이기도 합니다. 이렇게 한 줄이 차지하는 바이트 수를 V4L2는 `bytesperline`, EGL과 DRM은 pitch라고 부릅니다. 아래 예제의 1920 자리에는 `VIDIOC_S_FMT`가 돌려준 `bytesperline`을, UV 위치에는 `bytesperline × 높이`를 씁니다. 색이 어긋나거나 화면이 비스듬히 밀리면 이 두 값부터 봅니다.

## 소비 장치마다 받는 방법이 다릅니다

내 파이프라인에 있는 장치의 절만 읽고 [버퍼를 돌려주는 때](#버퍼는-언제-돌려줘야-하나)로 넘어가도 됩니다. Jetson Orin에서 CUDA를 쓴다면 EGL 절도 함께 읽습니다.

### GPU에서 그릴 때: EGL

EGLImage는 여러 그래픽 API가 함께 쓰는 이미지 손잡이입니다. NV12는 fd가 하나이므로 두 plane에 같은 fd를 적고 위치만 다르게 줍니다.

```c
GLuint import_nv12(EGLDisplay egl_display, int dma_fd, EGLImageKHR *image_out) {
    /* extension entry points are not exported by libEGL/libGLESv2: look them up */
    PFNEGLCREATEIMAGEKHRPROC eglCreateImageKHR =
        (PFNEGLCREATEIMAGEKHRPROC)eglGetProcAddress("eglCreateImageKHR");
    PFNGLEGLIMAGETARGETTEXTURE2DOESPROC glEGLImageTargetTexture2DOES =
        (PFNGLEGLIMAGETARGETTEXTURE2DOESPROC)eglGetProcAddress("glEGLImageTargetTexture2DOES");
    if (!eglCreateImageKHR || !glEGLImageTargetTexture2DOES) return 0;

    EGLint attrs[] = {
        EGL_WIDTH,                     1920,
        EGL_HEIGHT,                    1080,
        EGL_LINUX_DRM_FOURCC_EXT,      DRM_FORMAT_NV12,
        EGL_DMA_BUF_PLANE0_FD_EXT,     dma_fd,
        EGL_DMA_BUF_PLANE0_OFFSET_EXT, 0,
        EGL_DMA_BUF_PLANE0_PITCH_EXT,  1920,
        EGL_DMA_BUF_PLANE1_FD_EXT,     dma_fd,
        EGL_DMA_BUF_PLANE1_OFFSET_EXT, 1920 * 1080,
        EGL_DMA_BUF_PLANE1_PITCH_EXT,  1920,
        EGL_NONE,
    };
    EGLImageKHR image = eglCreateImageKHR(egl_display, EGL_NO_CONTEXT,
                                          EGL_LINUX_DMA_BUF_EXT, NULL, attrs);
    if (image == EGL_NO_IMAGE_KHR) return 0;
    GLuint tex;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_EXTERNAL_OES, tex);
    glEGLImageTargetTexture2DOES(GL_TEXTURE_EXTERNAL_OES, image);
    *image_out = image;    /* CUDA registers this; eglDestroyImageKHR() when done */
    return tex;
}
```

두 확장 함수는 라이브러리에 직접 링크되지 않습니다. 이름으로 바로 부르면 `undefined reference`가 나서 `eglGetProcAddress()`로 찾습니다. 받은 텍스처는 shader에서 다음처럼 읽습니다.

```glsl
#version 300 es
#extension GL_OES_EGL_image_external_essl3 : require
precision highp float;

uniform samplerExternalOES tex;
in vec2 v_tex;
out vec4 color;

void main() {
    color = texture(tex, v_tex);
}
```

`samplerExternalOES`로 읽으면 YUV가 RGB로 바뀌어 나옵니다(`OES_EGL_image_external` 명세). `sampler2D`로 받으면 이 변환을 쓸 수 없습니다.

### GPU에서 추론할 때: CUDA

CUDA가 DMA-BUF를 직접 받는지는 칩과 버전에 따라 다릅니다.

| 대상 | 방법 |
| --- | --- |
| Jetson Orin, CUDA 12.6 | [외부 메모리 종류](https://docs.nvidia.com/cuda/archive/12.6.0/cuda-driver-api/group__CUDA__TYPES.html)에 DMA-BUF가 없습니다. EGLImage로 만들어 등록합니다. |
| Jetson Thor 이후 | [CUDA 13.5 문서](https://docs.nvidia.com/cuda/cuda-driver-api/group__CUDA__EXTRES__INTEROP.html)의 `CU_EXTERNAL_MEMORY_HANDLE_TYPE_DMABUF_FD`로 직접 가져옵니다. |

Orin에서는 앞의 `import_nv12()`가 `image_out`으로 돌려준 `image`를 등록합니다. 플래그는 0을 넣습니다. 드라이버 API 문서에는 읽기 전용 플래그도 있지만, [CUDA 12.6의 Tegra 문서](https://docs.nvidia.com/cuda/archive/12.6.0/cuda-for-tegra-appnote/index.html)는 같은 일을 하는 런타임 함수 `cudaGraphicsEGLRegisterImage()`가 0만 받는다고 적고, 드라이버 API 예제에서도 0을 씁니다.

```cpp
CUgraphicsResource res;
cuGraphicsEGLRegisterImage(&res, image, 0);

CUeglFrame frame;
cuGraphicsResourceGetMappedEglFrame(&frame, res, 0, 0);
/* frame.frameType == CU_EGL_FRAME_TYPE_PITCH: frame.frame.pPitch[0] is Y, [1] is UV,
   frame.pitch is the first plane's pitch, frame.planeCount the number of planes */
nv12_to_tensor<<<grid, block, 0, stream>>>(
    frame.frame.pPitch[0], frame.frame.pPitch[1], frame.pitch, input_dev);   /* your kernel */

cuStreamSynchronize(stream);         /* wait until the kernel has finished reading */
cuGraphicsUnregisterResource(res);   /* VIDIOC_QBUF is safe only after the wait */
```

등록한 이미지는 따로 map하지 않고 바로 주소를 얻을 수 있습니다. 다만 EGL과 CUDA 사이의 순서는 저절로 맞지 않습니다. 그래서 `cuStreamSynchronize()`로 GPU에서 도는 함수(CUDA kernel, 여기서는 `nv12_to_tensor`)가 끝나기를 기다린 뒤에 등록을 풀고 버퍼를 돌려줍니다.

Jetson에서는 카메라를 여는 방법도 골라야 합니다. [r36.4.3 카메라 문서](https://docs.nvidia.com/jetson/archives/r36.4.3/DeveloperGuide/SD/CameraDevelopment/CameraSoftwareDevelopmentSolution.html)에 따르면 Raw Bayer 센서를 ISP(Image Signal Processor)로 처리하려면 libargus나 `nvarguscamerasrc`를 쓰고, V4L2로 열면 ISP를 거치지 않습니다. YUV를 바로 내는 카메라라면 [`12_v4l2_camera_cuda`](https://docs.nvidia.com/jetson/archives/r36.4.3/ApiReference/l4t_mm_12_v4l2_camera_cuda.html) 예제가 시작점입니다. NVIDIA 쪽에서 할당한 버퍼를 V4L2와 CUDA가 함께 씁니다. GStreamer의 caps에 보이는 `(memory:NVMM)`도 이런 NVIDIA 버퍼를 뜻합니다. DeepStream의 `nvinfer`에 넣을 때는 앞에 `nvstreammux`를 둬야 합니다. `nvinfer`가 요구하는 batch 정보를 이 요소가 붙이기 때문입니다([Gst-nvinfer 문서](https://docs.nvidia.com/metropolis/deepstream/dev-guide/text/DS_plugin_gst-nvinfer.html)).

### NPU: 드라이버와 런타임을 둘 다 확인합니다

커널의 NPU 드라이버 가운데 DRM 방식으로 만든 것은 디스플레이와 같은 ioctl인 `DRM_IOCTL_PRIME_FD_TO_HANDLE`로 fd를 받습니다. 리눅스 6.12에서는 Intel NPU의 [`ivpu`](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/ivpu/ivpu_drv.c#L435)와 Qualcomm Cloud AI의 [`qaic`](https://github.com/torvalds/linux/blob/v6.12/drivers/accel/qaic/qaic_drv.c#L206)이 그렇습니다.

드라이버가 받더라도 추론 런타임이 외부 fd를 입력으로 받는 함수를 내놓지 않으면 쓸 수 없습니다. 런타임 문서에서 `dma-buf`, `external memory`, `import`를 찾아봅니다. 없다면 입력 복사 한 번은 남습니다. 또 카메라의 NV12를 모델이 그대로 받지 못하면 변환이 필요하므로, 변환을 맡은 GPU나 ISP의 **출력 버퍼**를 NPU와 공유하는 편이 현실적입니다.

### 화면에 띄울 때: DRM

리눅스의 디스플레이 드라이버 계층인 DRM(Direct Rendering Manager)은 fd를 자기 손잡이(handle)로 바꾼 뒤 화면용 버퍼로 등록합니다.

```c
int show_dmabuf(int drm_fd, int dma_fd, uint32_t crtc_id, uint32_t conn_id,
                drmModeModeInfo *mode) {
    uint32_t handle;
    if (drmPrimeFDToHandle(drm_fd, dma_fd, &handle)) return -1;   /* DRM_IOCTL_PRIME_FD_TO_HANDLE */
    uint32_t handles[4] = { handle, handle };                      /* Y and UV in the same buffer */
    uint32_t pitches[4] = { 1920, 1920 };
    uint32_t offsets[4] = { 0, 1920 * 1080 };
    uint32_t fb_id;
    if (drmModeAddFB2(drm_fd, 1920, 1080, DRM_FORMAT_NV12,
                      handles, pitches, offsets, &fb_id, 0)) return -1;
    return drmModeSetCrtc(drm_fd, crtc_id, fb_id, 0, 0, &conn_id, 1, mode);
}
```

NV12는 두 plane을 모두 넘깁니다. 디스플레이 컨트롤러가 이 형식과 pitch를 지원해야 하므로, 실패하면 `modetest -p`로 plane이 받는 형식을 확인합니다. 화면에 나가는 버퍼는 다음 프레임으로 바뀔 때까지 계속 읽힙니다. 이 점이 바로 다음 절의 문제가 됩니다.

위 함수는 화면을 처음 켤 때 씁니다. 나머지 카메라 버퍼도 시작할 때 `drmPrimeFDToHandle()`과 `drmModeAddFB2()`로 한 번씩 등록하고, 얻은 `fb_id`를 버퍼 번호별로 보관합니다. fd가 끝까지 같으므로 프레임마다 다시 등록하지 않습니다. 그다음 프레임부터는 꺼낸 버퍼 번호의 `fb_id`를 넘겨 화면을 바꾸고, 바뀌었다는 이벤트를 받습니다.

```c
/* previous buffer is free only after this event arrives on drm_fd */
int flip_to(int drm_fd, uint32_t crtc_id, uint32_t fb_id, void *frame) {
    return drmModePageFlip(drm_fd, crtc_id, fb_id, DRM_MODE_PAGE_FLIP_EVENT, frame);
}
```

이벤트는 `drm_fd`가 읽을 수 있게 됐을 때 `drmHandleEvent()`로 받습니다. atomic commit을 쓰는 프로그램이라면 `drmModeAtomicCommit()`에 같은 플래그를 줍니다. `drmModeSetCrtc()`만 되풀이해서는 이 이벤트가 오지 않습니다.

## 버퍼는 언제 돌려줘야 하나

`VIDIOC_DQBUF`로 꺼낸 버퍼는 `VIDIOC_QBUF`로 돌려줘야 카메라가 다시 채웁니다. V4L2의 버퍼 관리 코드(videobuf2)는 리눅스 6.12에서 GPU가 다 읽었는지 확인하지 않습니다. 돌려주면 끝난 것으로 봅니다.

버퍼 4개, 60 fps에서 소비 장치가 느려지면 어떻게 되는지 계산합니다. `hold`는 꺼낸 뒤 마지막 소비 장치가 다 쓸 때까지의 시간입니다. GPU와 디스플레이가 서로 다른 프레임을 겹쳐 처리한다고 둡니다.

```python title="buffer_return.py"
"""What happens to camera buffers when the consumers get slower?"""
T = 1000 / 60                        # frame period in ms
BUFFERS, FRAMES = 4, 600             # 10 s

def run(hold, early):
    """hold: ms from DQBUF until the last consumer is done with the buffer."""
    queue = [(0.0, b) for b in range(BUFFERS)]   # (time queued, buffer)
    busy = [0.0] * BUFFERS                       # consumers read it until then
    dropped = torn = 0
    for f in range(FRAMES):
        start, done = f * T, (f + 1) * T
        queue.sort()
        if not queue or queue[0][0] > start + 1e-6:
            dropped += 1                         # no buffer for the camera
            continue
        _, b = queue.pop(0)
        torn += busy[b] > start + 1e-6           # camera overwrites a frame in use
        busy[b] = done + hold
        queue.append((done if early else done + hold, b))
    return dropped, torn

for hold in (30, 45, 55, 70):
    print(f"hold {hold} ms", *(f"  {name}: dropped {d:3d} torn {t:3d}"
          for name, (d, t) in (("return after use", run(hold, False)),
                               ("return at once", run(hold, True)))))
```

```text
$ python3 buffer_return.py
hold 30 ms   return after use: dropped   0 torn   0   return at once: dropped   0 torn   0
hold 45 ms   return after use: dropped   0 torn   0   return at once: dropped   0 torn   0
hold 55 ms   return after use: dropped 120 torn   0   return at once: dropped   0 torn 596
hold 70 ms   return after use: dropped 200 torn   0   return at once: dropped   0 torn 596
```

- **50 ms까지는 둘 다 멀쩡합니다.** 바로 돌려줘도 앞에 빈 버퍼 셋이 기다리고 있어, 카메라가 이 버퍼를 다시 채우기 시작할 때까지 세 프레임(50 ms)이 걸립니다. 잘못된 코드가 시험을 통과하는 이유입니다.
- **50 ms를 넘으면 증상이 갈립니다.** 다 쓴 뒤에 돌려주면 프레임이 빠지고(55 ms에서 600장 중 120장), 바로 돌려주면 하나도 안 빠지는 대신 거의 모든 프레임이 읽는 도중에 덮어써집니다.

아래 그림은 55 ms일 때 버퍼 0에 생기는 일입니다. 꺼내자마자 돌려준 버퍼 0은 맨 뒤에 줄을 섭니다. 버퍼 1, 2, 3이 차는 동안은 아무 일도 없고, 그다음 프레임이 읽는 도중에 들어옵니다.

![버퍼 4개로 60 fps를 받을 때, 꺼내자마자 돌려준 버퍼 0은 세 프레임 뒤인 66.7 ms에 다시 채워진다. 소비 장치가 16.7 ms부터 55 ms 동안 읽으면 마지막 부분이 덮어쓰기와 겹친다.](/images/blog/modern-recipes/diagrams/part12-10-early-return.svg)

### 가상 카메라에서 일부러 늦춰 봅니다

계산이 맞는지 `zc.c`로 확인합니다. 느린 소비 장치 대신, 프레임을 꺼낼 때와 `HOLD_MS`가 지난 뒤에 체크섬을 한 번씩 구합니다. 둘이 다르면 쓰는 동안 내용이 바뀐 것입니다. `early`는 꺼내자마자, `after`는 다 쓴 뒤에 돌려줍니다. 버퍼를 만들 때 나오는 줄은 뺐습니다.

```text
$ sudo ./zc /dev/video0 early 140
return at once  , hold 140 ms:  0 of 90 frames changed while in use, 0 skipped
$ sudo ./zc /dev/video0 early 170
return at once  , hold 170 ms: 90 of 90 frames changed while in use, 0 skipped
$ sudo ./zc /dev/video0 after 200
return after use, hold 200 ms:  0 of 90 frames changed while in use, 44 skipped
```

140 ms까지는 틀린 코드도 한 장도 바뀌지 않고, 170 ms에서는 90장이 모두 바뀝니다. 건너뛴 프레임은 0이라 fps만 보면 정상입니다. 다 쓴 뒤에 돌려주면 내용은 그대로이고, 모자란 만큼 44장이 빠집니다. `-DWANTED=6`으로 버퍼를 여섯 개로 늘려 빌드하면 200 ms에서도 빠지는 프레임이 없습니다. 몇 개가 필요한지 계산하는 식은 다음 절에 있습니다. 빠지는 수는 실행할 때마다 한두 장 다릅니다.

경계가 계산과 한 프레임 다릅니다. 25 fps에 버퍼 4개면 계산으로는 3 × 40 = 120 ms인데, 여기서는 4 × 40 = 160 ms입니다. DMA로 받는 카메라는 한 프레임 동안 줄을 차례로 채우지만, `vivid`는 [프레임 간격이 끝날 때 버퍼를 골라 한꺼번에 채우기](https://github.com/torvalds/linux/blob/v6.12/drivers/media/test-drivers/vivid/vivid-kthread-cap.c#L579-L629) 때문입니다. 실제 카메라에서는 120 ms를 경계로 봅니다.

### 돌려주는 때를 정합니다

프레임이 빠지는 것은 fps에 나타나지만, 섞인 프레임은 fps도 정상이고 오류도 없습니다. 그래서 반드시 다 쓴 뒤에 돌려줍니다. 소비 장치가 여럿이면 버퍼마다 남은 수를 세고, 0이 될 때 `VIDIOC_QBUF`를 부릅니다. GPU는 작업을 제출한 때가 아니라 완료를 확인한 때, 화면은 다음 프레임으로 바뀌었다는 page flip 이벤트가 온 때가 끝입니다. 이때 풀려나는 것은 새 버퍼가 아니라 직전에 보이던 버퍼입니다.

필요한 버퍼 수는 `올림(hold ÷ 프레임 간격) + 1`입니다. 마지막 1은 카메라가 지금 채우는 버퍼입니다. 55 ms라면 4 + 1 = 5개이고, 앞의 시험처럼 25 fps에 200 ms라면 5 + 1 = 6개입니다. 200 ms처럼 딱 나누어떨어지면 여유가 없습니다. 위 계산을 25 fps, 6개로 바꿔 돌리면 hold가 0.5 ms만 늘어도 프레임이 빠지고, 7개면 빠지지 않습니다. `hold`에는 평균이 아니라 가장 오래 걸린 값을 넣습니다. `vivid`는 버퍼를 한 프레임 늦게 골라 6개로도 통과했습니다. 드라이버가 여러 개를 미리 요구하면 그만큼 더 둡니다. 한 단계가 16.7 ms보다 오래 걸리면 버퍼를 늘려도 프레임이 빠집니다([PE 6-04의 실험](/blog/embedded/performance-engineering/part6-04-case-dma-tuning)). 그때는 [12-02](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement)처럼 오래된 프레임을 버립니다.

libcamera도 규칙은 같습니다. 완료된 요청을 다시 넣는 `queueRequest()`가 돌려주는 호출입니다. 프레임마다 DMA-BUF fd가 들어 있어 따로 내보낼 필요는 없습니다.

```cpp
static std::mutex m;
static std::condition_variable cv;
static std::deque<Request *> ready;

/* Runs in the CameraManager thread: hand the request over and return at once. */
static void requestComplete(Request *r) {
    if (r->status() == Request::RequestCancelled) return;
    { std::lock_guard<std::mutex> lock(m); ready.push_back(r); }
    cv.notify_one();
}

/* Runs in a thread of the application. */
static void consume() {
    for (;;) {
        std::unique_lock<std::mutex> lock(m);
        cv.wait(lock, [] { return !ready.empty(); });
        Request *r = ready.front();
        ready.pop_front();
        lock.unlock();
        for (auto &[stream, fb] : r->buffers())
            process_dma_fd(fb->planes()[0].fd.get());   // returns when the GPU has finished
        r->reuse(Request::ReuseBuffers);
        camera->queueRequest(r);                        // the camera may fill it again
    }
}
/* ... */
FrameBufferAllocator alloc(camera);
alloc.allocate(stream);
for (auto &fb : alloc.buffers(stream)) {
    auto req = camera->createRequest();
    req->addBuffer(stream, fb.get());
    reqs.push_back(std::move(req));
}
camera->requestCompleted.connect(requestComplete);
std::thread worker(consume);
camera->start();
for (auto &req : reqs) camera->queueRequest(req.get());
```

완료 신호는 libcamera의 `CameraManager` 스레드에서 옵니다. [libcamera 문서](https://github.com/raspberrypi/libcamera/blob/v0.4.0%2Brpt20250213/Documentation/guides/application-developer.rst)는 이 스레드를 오래 붙잡으면 내부 처리가 막힌다고 경고합니다. 그래서 콜백에서는 추론을 기다리지 않고 요청만 넘깁니다. 추론을 기다리고 `queueRequest()`로 돌려주는 일은 `consume()` 스레드가 합니다. 카메라를 멈출 때는 취소된 요청도 완료 신호로 오므로 `RequestCancelled`를 먼저 거릅니다. `consume()`을 끝내는 코드는 생략했습니다.

CPU도 fd를 `mmap`해 읽는다면 `DMA_BUF_IOCTL_SYNC`로 접근 구간을 감쌉니다. 쓰는 순서는 [8-05](/blog/embedded/modern-recipes/part8-05-zero-copy)에 있습니다.

## 복사가 정말 없어졌는지 봅니다

fd를 넘겼다고 복사가 사라졌다고 보지 않습니다. 다음 순서로 확인합니다.

```bash
# While the pipeline is running
sudo cat /sys/kernel/debug/dma_buf/bufinfo
sudo perf record -a -g -- sleep 5
sudo perf report --no-children --sort symbol
```

`bufinfo`는 버퍼마다 크기와 `Attached Devices`를 보여 줍니다. `zc`가 도는 동안 본 버퍼 하나입니다.

```text
size    	flags   	mode    	count   	exp_name	ino     	name
00348160	00000002	00080007	00000003	videobuf2_vmalloc	00000004	<none>
	Attached Devices:
Total 0 devices attached
```

크기는 페이지 단위로 올린 값이고, `exp_name`은 버퍼를 내보낸 쪽입니다. output 노드가 이 버퍼를 받았는데도 `Total 0 devices attached`입니다. `vivid`가 쓰는 videobuf2의 vmalloc 방식은 fd를 받아도 DMA 장치로 붙지 않고(`dma_buf_attach()`를 부르지 않음) CPU 주소만 얻기 때문입니다. 그래서 이 줄은 실제 장치에서만 뜻이 있습니다. 카메라 버퍼에 GPU나 디스플레이의 장치 이름이 없다면 그 장치는 이 버퍼를 직접 읽지 않는 것이고, 어딘가에서 복사할 가능성이 큽니다. 다만 이 방식을 따르지 않는 제조사 드라이버도 0으로 나올 수 있습니다. `perf`에서는 `memcpy` 계열 함수의 비율이 줄었는지 봅니다. `perf`는 실제 카메라가 없어 실행하지 않았습니다.

효과는 같은 카메라와 모델에서 버퍼 경로만 바꿔 비교합니다. V4L2의 `timestamp`부터 화면에 나갈 때까지의 지연, CPU 사용률, SoC 카운터의 메모리 대역폭을 함께 기록합니다.

## 증상으로 찾는 원인

연결한 뒤 이상이 보이면 증상에서 거꾸로 찾아갑니다.

| 증상 | 먼저 볼 것 |
| --- | --- |
| 부하가 높을 때만 화면 위아래가 다른 프레임 | 다 쓰기 전에 `VIDIOC_QBUF`를 불렀는지 |
| `sequence` 번호가 건너뜀 | hold 시간과 버퍼 수. 돌려주지 않은 버퍼가 있는지 |
| import가 실패함 | 커널 로그, 물리 연속성, pitch와 위치의 정렬. 할당하는 쪽을 바꿔 봅니다. |
| 색이 어긋나거나 비스듬히 밀림 | `bytesperline`과 UV 위치 |
| `num_planes`를 2로 줬는데 1로 돌아옴 | NV12는 1개, NV12M이 2개 |
| USB 카메라에서 `memcpy`가 남음 | `uvcvideo` 안의 복사. 없앨 수 없습니다. |

처음의 `memcpy`는 CSI 카메라라면 없앨 수 있습니다. 길은 SoC에 따라 다릅니다.

- **Jetson Orin:** `12_v4l2_camera_cuda` 예제처럼 NVIDIA 쪽에서 할당한 버퍼를 카메라가 채우게 하는 구성부터 시작합니다. ISP가 필요한 센서라면 libargus로 엽니다.
- **다른 SoC:** 카메라 버퍼를 fd로 내보내 EGLImage로 GPU에 넘기고, 같은 fd를 디스플레이에도 넘깁니다.

어느 쪽이든 추론과 화면이 모두 끝난 뒤에 돌려줍니다.

연결은 정상 부하에서 확인해도 되지만 돌려주는 때는 그렇지 않습니다. **추론을 일부러 `(버퍼 수 - 1) × 프레임 간격`보다 길게 늦추고**, 버퍼를 꺼낸 직후와 소비 장치가 끝난 직후에 CPU로 체크섬을 구해 비교합니다. 버퍼 수는 요청한 값이 아니라 `VIDIOC_REQBUFS`가 돌려준 `count`입니다. 4개에 60 fps라면 경계가 50 ms이므로 60 ms면 되지만, 드라이버가 6개를 줬다면 경계가 83 ms라 60 ms로는 드러나지 않습니다. 두 값이 다르면 읽는 동안 카메라가 덮어쓴 것이므로 너무 일찍 돌려주고 있습니다. `zc.c`의 `hold_test()`가 이 검사입니다. 이 검사는 CPU가 프레임을 읽으므로 시험할 때만 켭니다.

다음 [온디바이스 LLM 편](/blog/embedded/modern-recipes/part12-11-on-device-llm)에서는 프레임 버퍼 대신 모델의 가중치와 KV cache가 메모리를 얼마나 쓰는지 계산합니다.

## 전체 코드: zc.c

fd로 내보내기, 다른 장치에 넘기기, 다른 곳의 메모리에 채우기, 일찍 돌려주는 시험이 모두 들어 있습니다. 버퍼 하나에 plane 하나인 NV12를 가정합니다. 내 카메라에서 쓰려면 `camera_open()`의 크기와 형식부터 바꾸고, `VIDIOC_S_FMT`가 돌려준 형식과 plane 수가 요청과 같은지 확인합니다. SoC의 CSI 드라이버에는 `VIDIOC_S_PARM`이 없을 수 있습니다. v6.12의 rkisp1, i.MX8 ISI, Qualcomm CAMSS 드라이버에 없습니다. `VIDIOC_S_PARM: Inappropriate ioctl for device`로 끝나면 그 호출을 지우고 프레임 속도는 센서 쪽에서 정합니다. `driver wants 6 buffers`로 끝나면 드라이버가 요청보다 많이 준 것이므로 `gcc -std=gnu11 -Wall -O2 -DWANTED=6 zc.c -o zc`처럼 그 수로 다시 빌드합니다. 멀티플레인 API를 쓰지 않는 카메라(USB 카메라 등)에는 `CAP`과 plane 배열도 단일 플레인용으로 고쳐야 합니다.

<details>
<summary>zc.c 펼치기</summary>

```c title="zc.c"
/* zc.c: share camera buffers without a copy, and find out when they may go back */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/dma-buf.h>
#include <linux/udmabuf.h>
#include <linux/videodev2.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

#define CAP V4L2_BUF_TYPE_VIDEO_CAPTURE_MPLANE
#define OUT V4L2_BUF_TYPE_VIDEO_OUTPUT_MPLANE
#ifndef WANTED
#define WANTED 4             /* camera buffers to ask for */
#endif
#define FRAMES 90

static int cam, fds[WANTED];            /* fds[i] is camera buffer i as a DMA-BUF */
static unsigned nbuf, size;
static const uint8_t *view[WANTED];     /* fds[i] mapped for the CPU */

static void xioctl(int fd, unsigned long req, void *arg, const char *name)
{
    int r;
    do { r = ioctl(fd, req, arg); } while (r < 0 && errno == EINTR);
    if (r < 0) { fprintf(stderr, "%s: %s\n", name, strerror(errno)); exit(1); }
}

static double now_ms(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}

/* QBUF or DQBUF. fd is used only by a device that imports the buffer. */
static struct v4l2_buffer buf_ioctl(int dev, int type, unsigned long req, int index, int fd)
{
    static struct v4l2_plane pl[VIDEO_MAX_PLANES];
    struct v4l2_buffer b = { .type = type, .index = index, .length = 1, .m.planes = pl };

    memset(pl, 0, sizeof pl);
    b.memory = type == CAP ? V4L2_MEMORY_MMAP : V4L2_MEMORY_DMABUF;
    if (type == OUT) {
        pl[0].m.fd = fd;
        pl[0].length = pl[0].bytesused = size;
    }
    xioctl(dev, req, &b, req == VIDIOC_QBUF ? "VIDIOC_QBUF" : "VIDIOC_DQBUF");
    return b;
}

static void camera_open(const char *path)
{
    struct v4l2_format f = { .type = CAP };
    struct v4l2_streamparm p = { .type = CAP };

    cam = open(path, O_RDWR | O_CLOEXEC);
    if (cam < 0) { perror(path); exit(1); }
    f.fmt.pix_mp.width = 640;
    f.fmt.pix_mp.height = 360;
    f.fmt.pix_mp.pixelformat = V4L2_PIX_FMT_NV12;
    xioctl(cam, VIDIOC_S_FMT, &f, "VIDIOC_S_FMT");
    size = f.fmt.pix_mp.plane_fmt[0].sizeimage;
    p.parm.capture.timeperframe = (struct v4l2_fract){ 1, 25 };
    xioctl(cam, VIDIOC_S_PARM, &p, "VIDIOC_S_PARM");
    printf("camera %ux%u, stride %u, %u bytes, %u/%u s per frame\n",
           f.fmt.pix_mp.width, f.fmt.pix_mp.height, f.fmt.pix_mp.plane_fmt[0].bytesperline, size,
           p.parm.capture.timeperframe.numerator, p.parm.capture.timeperframe.denominator);
}

/* The camera driver allocates; every buffer is exported once and stays exported. */
static void camera_buffers(void)
{
    struct v4l2_requestbuffers req = { .count = WANTED, .type = CAP, .memory = V4L2_MEMORY_MMAP };

    xioctl(cam, VIDIOC_REQBUFS, &req, "VIDIOC_REQBUFS");
    if (req.count > WANTED) { fprintf(stderr, "driver wants %u buffers\n", req.count); exit(1); }
    nbuf = req.count;                   /* the driver decides, not WANTED */
    for (unsigned i = 0; i < nbuf; i++) {
        struct v4l2_exportbuffer e = { .type = CAP, .index = i, .flags = O_RDWR | O_CLOEXEC };
        xioctl(cam, VIDIOC_EXPBUF, &e, "VIDIOC_EXPBUF");
        fds[i] = e.fd;
        view[i] = mmap(NULL, size, PROT_READ, MAP_SHARED, e.fd, 0);
        if (view[i] == MAP_FAILED) { perror("mmap"); exit(1); }
        buf_ioctl(cam, CAP, VIDIOC_QBUF, i, -1);
        printf("buffer %u is fd %d\n", i, e.fd);
    }
}

static void stream(int dev, int type, unsigned long req) { xioctl(dev, req, &type, "stream on/off"); }

static uint32_t checksum(int i)         /* FNV-1a over the frame, read through the DMA-BUF */
{
    struct dma_buf_sync s = { .flags = DMA_BUF_SYNC_START | DMA_BUF_SYNC_READ };
    uint32_t h = 2166136261u;

    xioctl(fds[i], DMA_BUF_IOCTL_SYNC, &s, "sync start");
    for (unsigned k = 0; k < size; k++) h = (h ^ view[i][k]) * 16777619u;
    s.flags = DMA_BUF_SYNC_END | DMA_BUF_SYNC_READ;
    xioctl(fds[i], DMA_BUF_IOCTL_SYNC, &s, "sync end");
    return h;
}

/* camera -> output device: the buffer goes back when the output device releases it */
static void pipeline(const char *path)
{
    struct v4l2_format f = { .type = OUT };
    struct v4l2_requestbuffers req = { .count = nbuf, .type = OUT, .memory = V4L2_MEMORY_DMABUF };
    int out = open(path, O_RDWR | O_CLOEXEC), queued = 0, returned = 0, on = 0;

    if (out < 0) { perror(path); exit(1); }
    f.fmt.pix_mp.width = 640;
    f.fmt.pix_mp.height = 360;
    f.fmt.pix_mp.pixelformat = V4L2_PIX_FMT_NV12;
    xioctl(out, VIDIOC_S_FMT, &f, "VIDIOC_S_FMT(out)");
    if (f.fmt.pix_mp.plane_fmt[0].sizeimage != size) { fprintf(stderr, "layouts differ\n"); exit(1); }
    xioctl(out, VIDIOC_REQBUFS, &req, "VIDIOC_REQBUFS(out)");
    if (req.count < nbuf) { fprintf(stderr, "output took %u buffers\n", req.count); exit(1); }

    stream(cam, CAP, VIDIOC_STREAMON);
    while (returned < FRAMES) {
        struct pollfd p[2] = { { cam, POLLIN, 0 }, { on ? out : -1, POLLOUT, 0 } };
        if (poll(p, 2, 5000) <= 0) { fprintf(stderr, "no frame for 5 s\n"); exit(1); }
        if (p[0].revents & POLLIN) {
            struct v4l2_buffer b = buf_ioctl(cam, CAP, VIDIOC_DQBUF, 0, -1);
            buf_ioctl(out, OUT, VIDIOC_QBUF, b.index, fds[b.index]);
            queued++;
            if (!on) { stream(out, OUT, VIDIOC_STREAMON); on = 1; }
        }
        if (p[1].revents & POLLOUT) {
            struct v4l2_buffer b = buf_ioctl(out, OUT, VIDIOC_DQBUF, 0, -1);
            buf_ioctl(cam, CAP, VIDIOC_QBUF, b.index, -1);
            returned++;
        }
    }
    printf("pipeline: %d frames given to the output device, %d buffers returned to the camera\n",
           queued, returned);
    stream(out, OUT, VIDIOC_STREAMOFF);
    stream(cam, CAP, VIDIOC_STREAMOFF);
}

/* A consumer that needs hold ms per frame. early: give the buffer back at once. */
static void hold_test(int early, double hold)
{
    struct { int index; double due; uint32_t sum; } fifo[FRAMES];
    int head = 0, tail = 0, changed = 0, missing = 0;
    uint32_t last = 0;

    stream(cam, CAP, VIDIOC_STREAMON);
    while (head < FRAMES) {
        double wait = head < tail ? fifo[head].due - now_ms() : 5000;
        struct pollfd p = { cam, tail < FRAMES ? POLLIN : 0, 0 };

        if (wait > 0 && poll(&p, tail < FRAMES && (early || tail - head < (int)nbuf), (int)wait + 1) > 0) {
            struct v4l2_buffer b = buf_ioctl(cam, CAP, VIDIOC_DQBUF, 0, -1);
            if (tail) missing += b.sequence - last - 1;
            last = b.sequence;
            fifo[tail].index = b.index;
            fifo[tail].due = now_ms() + hold;
            fifo[tail++].sum = checksum(b.index);
            if (early) buf_ioctl(cam, CAP, VIDIOC_QBUF, b.index, -1);
        } else if (head == tail) {
            fprintf(stderr, "no frame for 5 s\n");
            exit(1);
        }
        while (head < tail && now_ms() >= fifo[head].due) {
            changed += checksum(fifo[head].index) != fifo[head].sum;
            if (!early) buf_ioctl(cam, CAP, VIDIOC_QBUF, fifo[head].index, -1);
            head++;
        }
    }
    printf("return %s, hold %3.0f ms: %2d of %d frames changed while in use, %d skipped\n",
           early ? "at once  " : "after use", hold, changed, FRAMES, missing);
    stream(cam, CAP, VIDIOC_STREAMOFF);
}

/* Someone else allocates (here /dev/udmabuf) and the camera fills that memory. */
static void fill_elsewhere(void)
{
    long page = sysconf(_SC_PAGESIZE);
    size_t bytes = (size + page - 1) / page * page, seen = 0;
    int mem = memfd_create("frame", MFD_CLOEXEC | MFD_ALLOW_SEALING);
    int dev = open("/dev/udmabuf", O_RDWR | O_CLOEXEC);
    struct udmabuf_create c = { .memfd = mem, .flags = UDMABUF_FLAGS_CLOEXEC, .size = bytes };
    struct v4l2_requestbuffers req = { .count = 1, .type = CAP, .memory = V4L2_MEMORY_DMABUF };
    struct v4l2_plane pl = { 0 };
    struct v4l2_buffer b = { .type = CAP, .memory = V4L2_MEMORY_DMABUF, .length = 1, .m.planes = &pl };
    struct pollfd p = { cam, POLLIN, 0 };

    if (mem < 0 || dev < 0) { perror("memfd or /dev/udmabuf"); exit(1); }
    if (ftruncate(mem, bytes) || fcntl(mem, F_ADD_SEALS, F_SEAL_SHRINK)) { perror("memfd"); exit(1); }
    pl.m.fd = ioctl(dev, UDMABUF_CREATE, &c);
    if (pl.m.fd < 0) { perror("UDMABUF_CREATE"); exit(1); }
    pl.length = bytes;
    xioctl(cam, VIDIOC_REQBUFS, &req, "VIDIOC_REQBUFS");
    xioctl(cam, VIDIOC_QBUF, &b, "VIDIOC_QBUF");
    stream(cam, CAP, VIDIOC_STREAMON);
    if (poll(&p, 1, 5000) <= 0) { fprintf(stderr, "no frame for 5 s\n"); exit(1); }
    xioctl(cam, VIDIOC_DQBUF, &b, "VIDIOC_DQBUF");

    const uint8_t *m = mmap(NULL, bytes, PROT_READ, MAP_SHARED, mem, 0);
    if (m == MAP_FAILED) { perror("mmap"); exit(1); }
    for (unsigned k = 0; k < size; k++) seen += m[k] != 0;
    printf("camera wrote %u bytes into udmabuf fd; %zu non-zero bytes seen through the memfd\n",
           pl.bytesused, seen);
    stream(cam, CAP, VIDIOC_STREAMOFF);
}

int main(int argc, char **argv)
{
    if (argc == 3 && !strcmp(argv[2], "udmabuf")) {
        camera_open(argv[1]);
        fill_elsewhere();
    } else if (argc == 3) {
        camera_open(argv[1]);
        camera_buffers();
        pipeline(argv[2]);
    } else if (argc == 4 && (!strcmp(argv[2], "early") || !strcmp(argv[2], "after"))) {
        camera_open(argv[1]);
        camera_buffers();
        hold_test(argv[2][0] == 'e', atof(argv[3]));
    } else {
        fprintf(stderr, "usage: zc CAMERA OUTPUT | CAMERA early|after HOLD_MS | CAMERA udmabuf\n");
        return 2;
    }
    return 0;
}
```

</details>

## 관련 항목

- [8-05: Zero-Copy Pipeline](/blog/embedded/modern-recipes/part8-05-zero-copy) — DMA-BUF의 수명, 오류 정리, CPU 접근 동기화
- [12-02: Edge 추론 Pipeline 측정](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement) — 프레임을 버리는 정책과 단계별 지연
- [12-09: Jetson](/blog/embedded/modern-recipes/part12-09-jetson) — GPU 말고 다른 블록에 일을 나누기
- [7-03: Device Tree](/blog/embedded/modern-recipes/part7-03-device-tree-basics) — 노드가 장치가 되고 드라이버가 붙는 조건
- [PE 6-04: 카메라 payload와 DMA](/blog/embedded/performance-engineering/part6-04-case-dma-tuning) — 처리가 프레임 간격보다 느리면 버퍼를 늘려도 프레임이 빠지는 실험
