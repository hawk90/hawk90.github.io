---
title: "Zero-Copy Pipeline — DMA-BUF·sendfile·io_uring·splice"
slug: "embedded/modern-recipes/part8-05-zero-copy"
date: 2026-04-17T09:04:00
description: "sendfile로 바꾼 뒤 순환 로그를 덮어쓰자 보낸 데이터가 바뀌는 까닭을 짧은 프로그램으로 따라가고, sendfile·splice·io_uring·DMA-BUF에서 버퍼를 언제 다시 써도 되는지와 고르는 순서를 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 93
tags: [recipes, zero-copy, dma-buf, sendfile, io_uring, splice]
topics: ["embedded"]
---

## 한 줄 요약

> **복사를 없애면 "함수가 돌아왔으니 버퍼를 다시 써도 된다"는 약속도 함께 없어집니다.** 복사본이 없으므로 받는 쪽은 원본을 봅니다. 그래서 zero-copy를 쓸 때는 어느 복사가 줄었는지와 함께, 원본을 다시 써도 되는 때를 무엇으로 아는지 정합니다.

## 어떤 상황에서 쓰나

게이트웨이가 센서 기록을 크기가 정해진 파일 하나에 돌려 가며 쓴다고 합시다. 끝까지 차면 처음부터 덮어씁니다. 서버가 요청하면 파일의 한 구간을 TCP로 보냅니다. 처음에는 `read()`로 읽어 `write()`로 보냈고, CPU 사용을 줄이려고 이 둘을 `sendfile()` 하나로 바꿨습니다.

그런데 네트워크가 느린 날에 서버가 받은 기록 중간에 더 나중의 기록이 섞입니다. `sendfile()`은 요청한 길이를 모두 보냈다고 돌려줬고 오류도 없었습니다. 바꾸기 전 코드에서는 생기지 않던 일입니다.

이 글은 질문 하나를 따라갑니다. **복사를 없앤 뒤 원본을 언제 다시 써도 되나?** 파일로 먼저 답을 찾고, 같은 질문을 `splice()`, `io_uring`, 카메라 버퍼에 던집니다.

## 왜 나중 기록이 섞이나

`read()`와 `write()`로 보낼 때는 데이터가 두 번 복사됩니다. 커널이 파일 내용을 담아 둔 메모리인 페이지 캐시(page cache)에서 프로그램의 버퍼로 한 번, 버퍼에서 소켓의 송신 큐로 한 번입니다. 송신 큐에 사본이 있으므로 `write()`가 돌아온 뒤에는 버퍼도 파일도 마음대로 고칠 수 있습니다.

`sendfile()`은 두 복사를 모두 건너뜁니다. Linux 6.12에서 `sendfile()`은 페이지 캐시의 페이지를 그대로 소켓에 넘기고, TCP는 네트워크 장치가 흩어진 조각을 모아 보낼 수 있으면 그 페이지를 가리키기만 합니다. 그 기능이 없으면 이때 복사합니다. 소켓이 갖고 있는 것은 내용이 아니라 페이지의 위치입니다.

아래 그림은 두 방법에서 2단계의 덮어쓰기가 어디까지 영향을 주는지 비교합니다. 위쪽에서는 소켓이 A의 사본을 따로 갖고 있습니다. 아래쪽에서는 소켓이 가리키는 페이지의 내용이 B로 바뀝니다.

![read와 write로 보내면 소켓이 A의 사본을 가져 파일을 B로 덮어써도 상대가 A를 받는다. sendfile로 보내면 소켓이 파일의 페이지를 가리키므로, 상대가 읽기 전에 덮어쓰면 B를 받는다.](/images/blog/modern-recipes/diagrams/part8-05-overwrite.svg)

`sendfile(2)` 매뉴얼도 이 조건을 적어 둡니다. 출력이 zero-copy를 지원하는 소켓이나 파이프라면, 받는 쪽이 데이터를 다 읽을 때까지 파일의 그 구간을 고치지 않아야 합니다. 함수가 돌아온 시점이 아니라 **상대가 읽은 시점**이 기준입니다.

### 작은 프로그램으로 줄여 보기

네트워크 없이도 같은 순서를 만들 수 있습니다. 이 프로그램은 파일을 A로 채워 소켓 쌍의 한쪽으로 보내고, 파일을 B로 덮어쓴 다음, 반대쪽에서 읽습니다. 인자로 보내는 방법만 바꿉니다.

```c title="reuse.c"
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/sendfile.h>
#include <sys/socket.h>
#include <unistd.h>

enum { SIZE = 4096 };

int main(int argc, char **argv)
{
    char block[SIZE], got[SIZE];
    int pair[2], use_sendfile = argc > 1 && strcmp(argv[1], "sendfile") == 0;
    int file = open("log.bin", O_RDWR | O_CREAT | O_TRUNC, 0600);
    off_t offset = 0;
    ssize_t sent;

    memset(block, 'A', SIZE);
    if (file < 0 || write(file, block, SIZE) != SIZE ||
        socketpair(AF_UNIX, SOCK_STREAM, 0, pair) != 0)
        return 1;

    if (use_sendfile)
        sent = sendfile(pair[0], file, &offset, SIZE);  /* shares the file's page */
    else
        sent = pread(file, block, SIZE, 0) == SIZE ? write(pair[0], block, SIZE) : -1;
    if (sent != SIZE)
        return 1;

    memset(block, 'B', SIZE);                           /* the log wraps around */
    if (pwrite(file, block, SIZE, 0) != SIZE)
        return 1;

    if (recv(pair[1], got, SIZE, MSG_WAITALL) != SIZE)  /* the receiver reads late */
        return 1;
    printf("%s: receiver got %c\n", use_sendfile ? "sendfile" : "read+write", got[0]);
    return 0;
}
```

이 프로그램은 확인용으로 현재 디렉터리의 `log.bin`을 새로 만듭니다. 같은 이름의 파일이 없는 곳에서 실행합니다.

```bash
gcc -std=gnu11 -Wall reuse.c -o reuse
./reuse copy
./reuse sendfile
```

```text
read+write: receiver got A
sendfile: receiver got B
```

QEMU의 arm64 Linux 6.12.123에서 실행한 출력입니다. ext4와 tmpfs에서 결과가 같았습니다.

`copy`에서는 `write()`가 A를 소켓으로 복사했으므로 받는 쪽은 A를 얻습니다. `sendfile`에서는 덮어쓴 B가 나왔습니다. Linux 6.12의 유닉스 소켓은 `sendfile()`이 넘긴 페이지를 복사하지 않고 송신 데이터에 연결하기 때문입니다. `sendfile()`은 이미 성공을 돌려준 뒤이므로 보내는 쪽에는 오류가 남지 않습니다. 다른 커널이나 파일 시스템에서 A가 나왔다고 해서 덮어써도 안전하다는 뜻은 아닙니다. 커널이나 파일 시스템이 그때 복사했을 뿐이고, 매뉴얼이 요구하는 조건은 그대로입니다.

## 어떻게 고치나

소켓이 데이터를 다 보냈는지 묻는 것으로는 부족합니다. 기준은 상대가 읽은 시점인데, 보내는 쪽의 시스템 호출은 그 시점을 알려 주지 않습니다. TCP 소켓에 `SIOCOUTQ`를 물으면 상대가 아직 확인 응답하지 않은 바이트 수가 나옵니다. 이 값이 0이어도 상대의 커널이 받았다는 뜻일 뿐, 프로그램이 읽거나 저장했다는 뜻은 아닙니다. 그래서 세 가지 중 하나를 고릅니다.

| 방법 | 어떻게 안전해지나 | 대가 |
|---|---|---|
| 덮어쓰지 않기 | 기록을 일정한 크기의 파일로 나눠 새 파일에만 쓰고, 오래된 파일은 이름을 지움 | 파일 하나만큼의 여유 공간 |
| 상대의 응답 기다리기 | 서버가 "여기까지 저장했다"고 답한 위치까지만 덮어씀 | 프로토콜에 응답이 필요하고, 상대가 느리면 기록이 막힘 |
| 복사로 돌아가기 | 곧 덮어쓸 구간만 `read()`와 `write()`로 보냄 | 그 구간의 CPU 복사 |

순환 로그라면 첫 번째가 가장 단순합니다. 파일을 `unlink()`로 지워도 이미 연 파일과 전송 중인 페이지는 남아 있고, 새 기록은 다른 파일의 페이지에 들어갑니다. 반면 같은 파일을 `O_TRUNC`로 다시 여는 것은 고치는 일에 속합니다. 이름을 새로 만들지 않고 내용을 없애기 때문입니다.

두 번째를 고른다면 응답이 오지 않을 때의 처리도 정합니다. 기록을 멈출지, 연결을 끊고 덮어쓸지는 기록이 중요한지 전송이 중요한지에 달렸습니다.

`write()`로 돌아가더라도 `read()`와 덮어쓰기가 겹치는 문제는 따로 남습니다. 읽는 도중에 다른 스레드가 그 구간을 쓰면 버퍼 안에서 이미 섞입니다. 복사가 없애 주는 것은 `write()`가 돌아온 **뒤**의 문제뿐입니다.

## 다른 방법에도 같은 질문을 하기

zero-copy라는 이름이 붙은 기능들은 줄이는 복사가 서로 다르고, 원본을 돌려받았다고 알려 주는 방법도 다릅니다. 새 기능을 만나면 이 표의 마지막 열부터 채웁니다.

| 방법 | 공유하는 것 | 함수가 돌아왔을 때의 뜻 | 원본을 다시 써도 되는 때 |
|---|---|---|---|
| `write()`·`send()` | 없음 | 커널이 사본을 가짐 | 돌아온 직후 |
| `sendfile()`·`splice()` | 파일의 페이지 | 소켓이나 파이프에 넘김 | 상대가 다 읽은 뒤. 커널은 알려 주지 않음 |
| `MSG_ZEROCOPY`·`SEND_ZC` | 프로그램의 버퍼 | 보내기를 시작함 | 커널의 해제 통지를 받은 뒤 |
| AF_XDP 송신 | 등록해 둔 패킷 버퍼 | 송신 ring에 넣음 | completion ring에 그 주소가 돌아온 뒤 |
| DMA-BUF | 장치들이 함께 쓰는 버퍼 | 파일 디스크립터를 전달함 | 그 버퍼를 쓰던 장치의 작업이 모두 끝난 뒤 |

AF_XDP는 네트워크 드라이버가 받은 패킷을 커널의 네트워크 스택을 거치지 않고 프로그램과 주고받는 소켓입니다. 드라이버가 zero-copy를 지원하지 않으면 복사하는 방식으로 붙습니다. 반드시 zero-copy여야 한다면 `XDP_ZEROCOPY`로 `bind()`해 실패를 확인합니다. 장치 레지스터까지 프로그램이 직접 다루는 방식은 [7-11](/blog/embedded/modern-recipes/part7-11-uio-vfio)에서 설명합니다.

`mmap()`은 이 표에 넣지 않았습니다. 파일이나 메모리를 두 프로그램이 함께 보게 할 뿐, 누가 언제 써도 되는지는 정해 주지 않습니다. 그 약속은 lock이나 순번으로 직접 만듭니다. 매핑의 종류와 `SIGBUS` 같은 실패는 [7-09](/blog/embedded/modern-recipes/part7-09-mmap)에서 다룹니다.

## sendfile: 덜 보냈을 때 이어 보내기

수명을 해결했으면 다음은 반환값입니다. `sendfile()`은 요청보다 적게 보내고 성공할 수 있습니다. 소켓이 nonblocking이면 송신 큐가 찼을 때 `EAGAIN`으로 돌아옵니다. 둘 다 처리하려면 어디까지 보냈는지를 호출 사이에 보관해야 합니다.

아래 헤더의 `file_transfer`가 그 상태입니다. 다음 절의 `splice()`도 같은 구조체를 씁니다.

```c title="file-transfer.h"
#ifndef FILE_TRANSFER_H
#define FILE_TRANSFER_H
#include <stddef.h>
#include <sys/types.h>
struct file_transfer { off_t offset; size_t left; };
int sendfile_progress(int out_fd, int in_fd, struct file_transfer *state);
int splice_progress(int out_fd, int in_fd, struct file_transfer *state);
#endif
```

`sendfile()`은 보낸 만큼 `offset`을 직접 옮기므로, 코드는 남은 길이만 줄입니다. 한 번에 보낼 수 있는 최대 길이는 `0x7ffff000` 바이트입니다.

```c title="sendfile-transfer.c"
#include <errno.h>
#include <stddef.h>
#include <sys/types.h>
#include <sys/sendfile.h>
#include "file-transfer.h"
/* 0: done, 1: wait until writable and call again, negative: -errno */
int sendfile_progress(int out_fd, int in_fd, struct file_transfer *state)
{
    if (!state || state->offset < 0) return -EINVAL;
    while (state->left) {
        size_t chunk = state->left < 0x7ffff000U ? state->left : 0x7ffff000U;
        ssize_t n = sendfile(out_fd, in_fd, &state->offset, chunk);
        if (n > 0) { state->left -= (size_t)n; continue; }
        if (n == 0) return -ENODATA;
        if (errno == EINTR) continue;
        if (errno == EAGAIN || errno == EWOULDBLOCK) return 1;
        return -errno;
    }
    return 0;
}
```

반환값 1은 완료가 아닙니다. `poll()`이나 `epoll`로 소켓에 쓸 수 있을 때까지 기다린 뒤 같은 `state`로 다시 부릅니다. `-ENODATA`는 파일이 요청한 길이보다 짧다는 뜻이고, 전송 중에 누군가 파일을 줄였을 때도 나옵니다. 상대가 연결을 끊었을 때 `SIGPIPE`로 프로그램이 끝나지 않게 할지도 호출하는 쪽에서 정합니다.

`sendfile()`이 맞지 않는 때도 있습니다. 보내기 전에 내용을 바꿔야 하는 경우입니다. TLS(Transport Layer Security) 라이브러리가 프로그램 안에서 암호화한다면 보낼 것은 파일이 아니라 새로 만든 암호문이므로, 파일의 페이지를 그대로 넘길 수 없습니다.

## splice: 파일이 아닌 곳에서 보낼 때

`sendfile()`의 입력은 파일이어야 합니다. 입력이 소켓이나 파이프라면 `splice()`를 씁니다. `splice()`는 양쪽 중 하나가 파이프여야 하므로 파일에서 소켓으로 보내려면 파이프를 사이에 두고 두 번 부릅니다. 단계가 둘이라 중간에 실패하면 파이프에 데이터가 남습니다.

아래 코드는 비교하기 쉽도록 같은 파일 전송을 `splice()`로 합니다. 볼 곳은 `state`를 옮기는 위치입니다. 파이프에 넣었을 때가 아니라 소켓으로 나갔을 때만 옮깁니다.

```c title="splice-transfer.c"
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <unistd.h>
#include "file-transfer.h"

int splice_progress(int out_fd, int in_fd, struct file_transfer *state)
{
    int pipe_fd[2], result = 0;
    if (!state || state->offset < 0) return -EINVAL;
    if (!state->left) return 0;
    if (pipe2(pipe_fd, O_CLOEXEC) < 0) return -errno;
    while (state->left) {
        off_t read_offset = state->offset;
        size_t want = state->left < 65536 ? state->left : 65536;
        ssize_t staged;
        do { staged = splice(in_fd, &read_offset, pipe_fd[1], NULL, want, 0); }
        while (staged < 0 && errno == EINTR);
        if (staged <= 0) { result = staged == 0 ? -ENODATA : -errno; break; }
        size_t pending = (size_t)staged;
        while (pending) {
            ssize_t n = splice(pipe_fd[0], NULL, out_fd, NULL, pending, 0);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) { result = n == 0 ? -EIO : -errno; goto done; }
            pending -= (size_t)n;
            state->left -= (size_t)n;
            state->offset += n;
        }
    }
done:
    close(pipe_fd[0]);
    close(pipe_fd[1]);
    return result;
}
```

파이프에 넣는 데 쓴 `read_offset`은 따로 두고 버립니다. 그래서 소켓 쪽이 실패해 파이프에 남은 데이터를 버려도, `state`는 실제로 나간 곳까지만 가리킵니다. 다시 부르면 그 위치부터 파일을 새로 읽습니다. 입력이 소켓이었다면 이미 꺼낸 데이터는 다시 읽을 수 없으므로 파이프를 닫지 말고 보관해야 합니다.

이 함수는 blocking 소켓을 전제로 합니다. nonblocking 소켓에서 송신 큐가 차면 `sendfile_progress()`처럼 1이 아니라 `-EAGAIN`을 돌려줍니다. 이때는 오류로 끝내지 말고, 소켓에 쓸 수 있을 때까지 기다린 뒤 같은 `state`로 다시 부릅니다.

`splice()`에는 `SPLICE_F_MOVE`라는 플래그가 있지만, 매뉴얼에 따르면 Linux 2.6.21부터 아무 일도 하지 않습니다. 이 플래그를 넣었다고 복사가 없다고 판단하지 않습니다.

위의 `sendfile()`과 `splice()` 코드는 QEMU의 arm64 Linux 6.12.116에서 131,101바이트를 보내 내용과 남은 길이를 대조했습니다. 파일이 요청보다 짧은 경우와 `EINTR`, `EAGAIN`도 확인했습니다.

## io_uring: 완료가 두 번 온다

파일이 아니라 프로그램이 만든 버퍼를 복사 없이 보내려면 `io_uring`의 `SEND_ZC`를 쓸 수 있습니다. `io_uring`은 요청을 큐에 넣고 결과를 완료 항목인 CQE(Completion Queue Entry)로 받는 방식입니다. 큐의 구조는 [11-07](/blog/embedded/modern-recipes/part11-07-cq-sq)에서 다룹니다.

보통의 요청은 CQE 하나로 끝납니다. `SEND_ZC`는 두 개가 올 수 있습니다. 첫 CQE는 보낸 바이트 수를 알려 주고, 두 번째는 커널이 버퍼를 놓았다고 알려 줍니다. 첫 CQE만 보고 버퍼를 고치면 앞의 순환 로그와 같은 문제가 생깁니다.

두 번째가 올지는 첫 CQE의 `IORING_CQE_F_MORE` 플래그로 압니다. 결과가 오류여도 이 플래그가 있으면 두 번째를 기다립니다.

아래 `zc_prepare()`는 liburing의 `io_uring_prep_send_zc()`로 요청을 만들고, 요청의 상태를 가리키는 포인터를 붙입니다. 두 CQE에 같은 포인터가 돌아오므로 어느 요청의 완료인지 알 수 있습니다. `zc_on_cqe()`는 CQE를 하나씩 받아 전송 결과와 메모리의 상태를 따로 기록합니다.

```c title="zc-request.h"
#ifndef ZC_REQUEST_H
#define ZC_REQUEST_H
#include <errno.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/socket.h>
#include <liburing.h>

struct zc_request {         /* one per send request, not one per buffer */
    bool sent;              /* the send has a result */
    bool busy;              /* the kernel may still read the memory */
    int  result;            /* bytes sent, or -errno */
};

/* Prepares one request. The caller submits the ring and keeps *req alive. */
static inline int zc_prepare(struct io_uring *ring, int sock, const void *data,
                             size_t len, struct zc_request *req)
{
    struct io_uring_sqe *sqe;

    if (len > UINT32_MAX) return -EINVAL;       /* the request holds a 32-bit length */
    sqe = io_uring_get_sqe(ring);
    if (!sqe) return -EBUSY;                    /* submission queue is full */
    *req = (struct zc_request){ .busy = true };
    io_uring_prep_send_zc(sqe, sock, data, len, MSG_WAITALL, 0);
    io_uring_sqe_set_data(sqe, req);            /* both CQEs return this pointer */
    return 0;
}

/* Call once per CQE. */
static inline void zc_on_cqe(const struct io_uring_cqe *cqe)
{
    struct zc_request *req = io_uring_cqe_get_data(cqe);

    if (cqe->flags & IORING_CQE_F_NOTIF) {      /* second CQE: memory released */
        req->busy = false;
        return;
    }
    req->sent = true;
    req->result = cqe->res;
    if (!(cqe->flags & IORING_CQE_F_MORE))      /* no second CQE will come */
        req->busy = false;
}
#endif
```

TCP 소켓으로 64 KB를 보내 두 CQE를 차례로 받아 봤습니다(liburing 2.9, 같은 VM). 위 헤더로 만든 시험 프로그램의 출력이고, 줄 끝의 `result` 값은 뺐습니다.

```text
cqe 1 flags 0x2 res 65536 -> sent 1 busy 1
cqe 2 flags 0x8 res 0 -> sent 1 busy 0
```

`0x2`가 `IORING_CQE_F_MORE`, `0x8`이 `IORING_CQE_F_NOTIF`입니다. 첫 CQE에서 보낸 바이트 수는 나왔지만 `busy`는 아직 1입니다. 유닉스 소켓으로 바꾸면 첫 CQE의 `res`가 -95(`-EOPNOTSUPP`)인데도 `0x2`가 켜져 있고, 두 번째 CQE가 왔습니다.

`zc_prepare()`는 큐에 적기만 하므로 이어서 `io_uring_submit()`을 불러야 전송이 시작됩니다. `sent`가 참이어도 `busy`가 참이면 버퍼를 건드리지 않습니다. 반대로 `busy`가 거짓이 됐다고 상대가 받았다는 뜻도 아닙니다. 통지는 버퍼의 수명만 알려 줍니다.

`result`는 요청한 길이보다 작을 수 있습니다. `MSG_WAITALL`을 넣으면 커널이 나머지를 이어서 보내려고 하지만, 도중에 연결이 끊기면 여전히 짧습니다. 나머지를 새 요청으로 보낼 때는 **`zc_request`도 새로 씁니다.** 첫 요청의 해제 통지는 두 번째 요청을 낸 뒤에 올 수 있습니다. 상태를 함께 쓰면 그 늦은 통지가 두 번째 요청의 `busy`까지 거짓으로 만듭니다. 버퍼 전체는 그 버퍼를 쓴 모든 요청의 `busy`가 거짓일 때 다시 씁니다.

`SEND_ZC`를 썼다고 항상 복사가 없지는 않습니다. 소켓의 프로토콜이 이 방식을 지원하지 않으면 `-EOPNOTSUPP`로 실패하므로, 그때는 일반 전송으로 바꿉니다. 지원하더라도 커널이 복사로 대신할 수 있습니다. 요청에 `IORING_SEND_ZC_REPORT_USAGE`를 켜면 복사했을 때 두 번째 CQE의 결과에 `IORING_NOTIF_USAGE_ZC_COPIED`가 표시됩니다. 위 코드에서는 `io_uring_prep_send_zc()`의 마지막 인자에 넣습니다.

통지를 받아 처리하는 비용도 있습니다. 비슷한 방식인 `MSG_ZEROCOPY`의 커널 문서는 대략 10 KB를 넘는 쓰기에서만 효과가 있다고 설명합니다. 작은 메시지는 `send()`로 복사하는 편이 단순합니다.

파일을 읽는 일반 `io_uring` 요청은 zero-copy가 아닙니다. 지정한 버퍼로 데이터를 읽어 오고, CQE 하나를 받으면 그 버퍼를 쓸 수 있습니다. 줄어드는 것은 시스템 호출의 횟수입니다. 버퍼를 미리 등록하는 기능(fixed buffer)도 요청마다 메모리를 고정하는 비용을 줄일 뿐, 일반 읽기와 쓰기의 복사를 모두 없애지는 않습니다.

## DMA-BUF: 장치끼리 버퍼를 돌려 쓸 때

카메라가 찍은 프레임을 인코더에 넘길 때도 `memcpy()` 한 번을 줄일 수 있습니다. Linux에서는 버퍼를 DMA-BUF라는 공통 형식으로 감싸 파일 디스크립터로 주고받습니다. 디스크립터는 버퍼를 찾는 열쇠일 뿐, 카메라가 다 썼는지 인코더가 다 읽었는지는 알려 주지 않습니다.

카메라를 다루는 V4L2(Video4Linux2)에서는 완료를 큐로 확인합니다. `VIDIOC_QBUF`는 버퍼를 드라이버에 맡기고, `VIDIOC_DQBUF`는 끝난 버퍼를 돌려받습니다. 두 장치를 이을 때 순서는 다음과 같습니다.

1. 카메라에서 `VIDIOC_DQBUF`로 프레임을 받습니다. 이제 카메라는 이 버퍼에 쓰지 않습니다.
2. 같은 버퍼의 디스크립터를 인코더의 입력 큐에 `VIDIOC_QBUF`로 넣습니다.
3. 인코더의 **입력 큐**에서 `VIDIOC_DQBUF`로 그 버퍼가 돌아올 때까지 기다립니다.
4. 그다음 카메라에 `VIDIOC_QBUF`로 돌려줍니다.

3단계를 압축된 결과가 나온 때로 바꾸면 틀립니다. V4L2 인코더 문서에 따르면 결과가 나온 뒤에도 입력 버퍼가 바로 돌아오지 않을 수 있습니다. 다음 프레임을 압축할 때 이 프레임을 참고하는 경우입니다. 그때 카메라에 돌려주면 인코더가 읽는 프레임 위에 새 프레임이 찍힙니다.

압축된 결과는 다른 버퍼에 있으므로 소켓으로 보낼 때는 그 버퍼의 수명을 따로 셉니다. 카메라 버퍼를 디스크립터로 내보내고 다른 장치가 받는 전체 코드와 실행 결과는 [12-10](/blog/embedded/modern-recipes/part12-10-zero-copy-camera)에 있습니다.

### 드라이버에서 받는 쪽의 정리 순서

인코더 드라이버를 직접 쓴다면 디스크립터를 받아 장치가 읽을 주소로 바꿔야 합니다. 세 단계를 거치고, 중간에 실패하면 한 일만 거꾸로 되돌립니다. `dma_buf_get()`으로 버퍼의 참조를 얻고, `dma_buf_attach()`로 이 장치를 버퍼에 붙이고, `dma_buf_map_attachment_unlocked()`로 장치용 주소 목록(`sg_table`)을 만드는 순서입니다. 방향의 뜻은 [8-04](/blog/embedded/modern-recipes/part8-04-dma-allocator)와 같습니다. 인코더는 메모리를 읽으므로 `DMA_TO_DEVICE`입니다.

```c title="frame-import.h"
#ifndef FRAME_IMPORT_H
#define FRAME_IMPORT_H
#include <linux/dma-buf.h>
#include <linux/err.h>
#include <linux/errno.h>

struct frame_import {
    struct dma_buf *buffer;
    struct dma_buf_attachment *attachment;
    struct sg_table *table;
};
static inline int frame_import_begin(int fd, struct device *dev,
                                      struct frame_import *out)
{
    struct dma_buf *buffer;
    struct dma_buf_attachment *attachment;
    struct sg_table *table;
    int ret;
    if (!dev || !out) return -EINVAL;
    if (out->buffer || out->attachment || out->table) return -EBUSY;
    buffer = dma_buf_get(fd);
    if (IS_ERR(buffer)) return PTR_ERR(buffer);
    attachment = dma_buf_attach(buffer, dev);
    if (IS_ERR(attachment)) { ret = PTR_ERR(attachment); goto put_buffer; }
    table = dma_buf_map_attachment_unlocked(attachment, DMA_TO_DEVICE);
    if (IS_ERR(table)) { ret = PTR_ERR(table); goto detach_buffer; }
    *out = (struct frame_import){ buffer, attachment, table };
    return 0;
detach_buffer:
    dma_buf_detach(buffer, attachment);
put_buffer:
    dma_buf_put(buffer);
    return ret;
}
static inline void frame_import_end(struct frame_import *frame)
{
    if (!frame || !frame->buffer) return;
    dma_buf_unmap_attachment_unlocked(frame->attachment, frame->table, DMA_TO_DEVICE);
    dma_buf_detach(frame->buffer, frame->attachment);
    dma_buf_put(frame->buffer);
    *frame = (struct frame_import){ 0 };
}
#endif
```

이 헤더는 6.12.123 커널의 모듈로 빌드되는 것까지만 확인했습니다. 실제 장치와 버퍼로 부르지는 않았습니다.

`frame_import_begin()`에 넘기는 구조체는 0으로 초기화해 둡니다. 이름이 `_unlocked`로 끝나는 함수는 버퍼의 lock을 안에서 잡았다 놓으므로, 그 lock을 이미 잡은 코드에서 부르지 않습니다. Linux 6.12에서 DMA-BUF 함수들은 `DMA_BUF` 이름 공간(namespace)으로 내보내집니다. 모듈로 빌드한다면 소스에 `MODULE_IMPORT_NS(DMA_BUF);`를 적습니다.

`frame_import_end()`는 장치를 멈추거나 기다리지 않습니다. 인코더가 아직 읽는 중에 부르면 장치가 쓰는 주소가 사라집니다. 완료 인터럽트로 작업이 끝난 것을 확인한 뒤 부릅니다. GPU처럼 완료를 커널의 fence로 알리는 장치와 버퍼를 나눠 쓴다면 그 fence도 기다립니다. fence는 "이 작업이 끝나면 신호가 온다"를 나타내는 객체입니다.

### CPU가 프레임을 읽을 때

인코더로 보내기 전에 CPU가 프레임을 들여다보려면 디스크립터를 `mmap()`한 뒤, 읽는 구간의 앞뒤를 `DMA_BUF_IOCTL_SYNC`로 감쌉니다. 시작할 때 `DMA_BUF_SYNC_START | DMA_BUF_SYNC_READ`, 끝낼 때 `DMA_BUF_SYNC_END | DMA_BUF_SYNC_READ`를 넘깁니다. `EAGAIN`이나 `EINTR`로 실패하면 같은 호출을 다시 합니다.

시작 호출은 캐시를 맞추고, 버퍼에 fence가 붙어 있으면 그 작업이 끝나기를 기다립니다. 그러나 Linux 6.12의 V4L2는 버퍼에 fence를 붙이지 않습니다. 카메라나 인코더가 쓰는 중인지는 이 호출로 알 수 없으므로, 앞의 큐 순서는 그대로 지킵니다. 읽는 동안 다른 장치가 새로 쓰기 시작하는 것도 막지 않습니다.

## 고르는 순서

1. **복사가 정말 문제인지 봅니다.** `perf`에서 사용자 공간과 커널 사이를 복사하는 함수(arm64에서는 `__arch_copy_to_user`와 `__arch_copy_from_user`)의 비중이 작으면 바꿔도 얻을 것이 적고, 수명 관리만 늘어납니다.
2. **내용을 바꿔야 하는지 봅니다.** 암호화나 형식 변환이 있으면 새 데이터가 생기므로, 그 단계의 복사는 이 글의 방법으로 없어지지 않습니다.
3. **출발지를 봅니다.** 파일이면 `sendfile()`, 파이프나 소켓이면 `splice()`, 프로그램의 큰 버퍼면 `SEND_ZC`, 장치의 버퍼면 DMA-BUF입니다.
4. **원본을 다시 써도 되는 신호를 적습니다.** 상대의 응답, 해제 통지, 큐에서 돌아온 버퍼처럼 이름을 댈 수 있어야 합니다. 댈 수 없으면 덮어쓰지 않는 구조로 바꾸거나 복사를 남깁니다.

이미 데이터가 섞이는 증상이 있다면 zero-copy 호출만 `read()`와 `write()`로 되돌려 봅니다. 증상이 사라지면 원본을 너무 일찍 고치는 곳을 의심합니다. 다만 타이밍도 함께 바뀌므로 확정은 아닙니다. 보낸 뒤 원본을 일부러 `0xEE`로 채워, 받는 쪽에 그 값이 나타나는지 확인하면 더 분명합니다.

## 정리

- `write()`가 돌아오면 사본이 있지만, `sendfile()`이 돌아왔을 때는 소켓이 원본 페이지를 가리킬 수 있습니다. 상대가 읽기 전에 덮어쓰면 바뀐 내용이 나갑니다.
- 순환 파일은 새 파일에 쓰고 오래된 파일의 이름을 지우는 구조로 바꾸면 이 문제가 없어집니다.
- `SEND_ZC`는 전송 결과와 버퍼 해제를 다른 CQE로 알립니다. 카메라 버퍼는 인코더의 입력 큐에서 돌아온 뒤에 카메라로 돌려줍니다.
- 다시 써도 되는 신호를 댈 수 없는 곳에는 복사를 남깁니다.

다음 편은 **NUMA 메모리 토폴로지**입니다. 버퍼를 복사하지 않고 함께 쓰더라도, 그 버퍼가 어느 CPU 가까이에 놓였는지에 따라 달라지는 문제를 다룹니다.

## 관련 항목

- [8-04: DMA Allocator](/blog/embedded/modern-recipes/part8-04-dma-allocator) — 장치 하나와 버퍼를 주고받을 때의 주소와 소유권
- [8-06: NUMA Memory Topology](/blog/embedded/modern-recipes/part8-06-numa) — 다음 편. 버퍼가 어느 노드의 메모리에 놓였는지 세고 옮기기
- [12-10: Zero-Copy Camera](/blog/embedded/modern-recipes/part12-10-zero-copy-camera) — 카메라 버퍼를 디스크립터로 내보내 다른 장치가 받는 전체 코드
- [11-07: Submission Queue·Completion Queue](/blog/embedded/modern-recipes/part11-07-cq-sq) — `io_uring`의 제출 큐와 완료 큐가 움직이는 방식
- [7-09: mmap](/blog/embedded/modern-recipes/part7-09-mmap) — 파일과 메모리를 공유하는 매핑의 종류와 실패
- [PE 3-03: DMA Performance](/blog/embedded/performance-engineering/part3-03-dma-performance) — MCU에서 버퍼를 다시 넘겨야 하는 시한을 계산하는 실험

## 1차 자료

- [sendfile(2)](https://man7.org/linux/man-pages/man2/sendfile.2.html), [splice(2)](https://man7.org/linux/man-pages/man2/splice.2.html): 전송 구간을 고치지 않아야 하는 조건, 짧은 전송, `SPLICE_F_MOVE`의 설명입니다.
- Linux v6.12 [fs/splice.c](https://github.com/torvalds/linux/blob/v6.12/fs/splice.c#L799), [net/ipv4/tcp.c](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp.c#L1082), [net/unix/af_unix.c](https://github.com/torvalds/linux/blob/v6.12/net/unix/af_unix.c#L2315): 파일의 페이지를 소켓에 넘기는 경로와 TCP가 복사로 돌아가는 조건입니다.
- [Linux v6.12 MSG_ZEROCOPY](https://docs.kernel.org/6.12/networking/msg_zerocopy.html), [AF_XDP](https://docs.kernel.org/6.12/networking/af_xdp.html): 해제 통지, 10 KB 기준, completion ring의 역할입니다.
- [liburing 2.9 io_uring_enter(2)](https://github.com/axboe/liburing/blob/liburing-2.9/man/io_uring_enter.2): `IORING_OP_SEND_ZC`의 두 CQE와 플래그입니다. 요청을 만드는 함수는 [liburing.h](https://github.com/axboe/liburing/blob/liburing-2.9/src/include/liburing.h#L888), 복사 여부를 알리는 플래그는 Linux v6.12 [io_uring.h](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/io_uring.h#L349)에 있습니다.
- [Linux v6.12 DMA-BUF](https://docs.kernel.org/6.12/driver-api/dma-buf.html), [V4L2 DMABUF import](https://www.kernel.org/doc/html/v6.12/userspace-api/media/v4l/dmabuf.html), [V4L2 stateful encoder](https://www.kernel.org/doc/html/v6.12/userspace-api/media/v4l/dev-encoder.html): 버퍼의 참조와 mapping, 큐로 완료를 확인하는 방법, 입력 버퍼가 늦게 돌아오는 조건입니다.
