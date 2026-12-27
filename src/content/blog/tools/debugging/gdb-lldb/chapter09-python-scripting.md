---
title: "GDB·LLDB Python 스크립팅 — Pretty-Printer·Custom Command"
slug: "tools/debugging/gdb-lldb/chapter09-python-scripting"
date: 2026-05-24T09:09:00
description: "print를 여러 번 쳐야 보이던 자료구조를 한 줄로 보이게 만들고, 그 코드로 상태가 처음 깨진 호출에서 멈추고, 종료 코드로 판정하는 검사까지 넓힙니다. 스크립트가 조용히 거짓말하는 세 경우와 LLDB판도 다룹니다."
tags: [gdb, lldb, Python, Scripting]
series: "GDB and LLDB"
seriesOrder: 9
draft: false
topics: ["tools", "tools/debugging"]
---

연결 리스트를 볼 때 `p *head`, `p *head->next`, `p *head->next->next`를 차례로 치고 있다면, 그 일은 디버거에게 시킬 수 있습니다. GDB와 LLDB는 Python을 내장하고 있어, 손으로 하던 확인을 스크립트로 옮길 수 있습니다.

그런데 스크립트가 보여 준 값은 **스크립트가 읽은 만큼만** 맞습니다. 대충 만든 스크립트는 버그를 드러내기는커녕 감춥니다. 이 장은 버그 하나를 놓고 스크립트를 세 단계로 키웁니다. 한 줄로 보이게 만들고, 깨지는 순간에 멈추게 하고, 사람 없이 판정하게 합니다. 단계마다 스크립트가 틀린 답을 주는 경우를 함께 봅니다.

## 실습 프로그램

주문을 담는 대기열입니다. `handle()`은 양수를 받으면 주문을 추가하고, 음수를 받으면 그 번호의 주문을 취소합니다.

```c title="orders.c"
// orders.c: a queue whose count must match the linked orders
#include <stddef.h>

struct order { int id; int price; struct order *next; };
struct queue { int count; struct order *head; };

static struct order pool[16];
static int used;
static struct queue pending;

static void push(struct queue *q, struct order *o) {
    o->next = q->head;
    q->head = o;
    q->count++;
}

static void cancel(struct queue *q, int id) {
    struct order **link = &q->head;
    while (*link != NULL && (*link)->id != id)
        link = &(*link)->next;
    if (*link != NULL)
        *link = (*link)->next;
    q->count--;                              // bug: also runs when id is unknown
}

void handle(int request) {                   // > 0: new order, < 0: cancel
    if (request > 0) {
        struct order *o = &pool[used++];
        o->id = request;
        o->price = request * 100;
        push(&pending, o);
    } else {
        cancel(&pending, -request);
    }
}

int total(const struct queue *q) {
    int sum = 0;
    const struct order *o = q->head;
    for (int i = 0; i < q->count; i++, o = o->next)
        sum += o->price;
    return sum;
}

int main(void) {
    static const int requests[] = {1, 2, 3, -2, 4, -7, 5, -5, 6};
    for (size_t i = 0; i < sizeof requests / sizeof requests[0]; i++)
        handle(requests[i]);
    return total(&pending) != 1400;          // orders 1, 3, 4, 6 should remain
}
```

```bash
gcc -g -O0 orders.c -o orders
./orders; echo $?
```

남아야 할 주문은 1, 3, 4, 6이라 합계는 1400이어야 합니다. 그런데 종료 코드가 1입니다. 합계가 틀렸습니다.

아래 GDB 출력은 이 프로그램을 AArch64 에뮬레이터에서 돌리며 GDB 18.1을 붙여 얻었습니다. Linux에서 `gdb ./orders`로 하면 주소와 프로세스 번호가 다르게 나옵니다. LLDB 출력은 macOS의 lldb-2103입니다.

## 1단계: 한 줄로 보이게 한다

`total()`에 멈춰 대기열을 봅니다.

```text
(gdb) break total
(gdb) run
(gdb) print pending
$1 = {count = 3, head = 0x410308 <pool+80>}
(gdb) print *pending.head
$2 = {id = 6, price = 600, next = 0x4102e8 <pool+48>}
(gdb) print *pending.head->next
$3 = {id = 4, price = 400, next = 0x4102d8 <pool+32>}
```

몇 줄 더 쳐야 끝이 나옵니다. 이런 타입에는 **pretty-printer**를 붙입니다. 값을 출력하는 방법을 정한 Python 클래스이고, 등록해 두면 `print`가 알아서 부릅니다.

### 그럴듯한 첫 판

`count`개만큼 따라가며 하나씩 내놓는 printer입니다.

```python title="orders_naive.py"
import gdb
import gdb.printing

class QueuePrinter:
    def __init__(self, val):
        self.val = val

    def to_string(self):
        return f"queue of {int(self.val['count'])}"

    def children(self):
        node = self.val["head"]
        for i in range(int(self.val["count"])):
            yield f"[{i}]", node.dereference()
            node = node["next"]

printers = gdb.printing.RegexpCollectionPrettyPrinter("orders")
printers.add_printer("queue", "^queue$", QueuePrinter)
gdb.printing.register_pretty_printer(None, printers, replace=True)
```

`val`은 `gdb.Value`, 곧 디버깅 중인 프로그램 안의 값입니다. `val["count"]`처럼 멤버를 꺼내고, `dereference()`로 포인터를 따라갑니다. `to_string()`은 머리에 찍을 한 줄을, `children()`은 그 아래 펼칠 원소를 `(이름, 값)`으로 돌려줍니다. 마지막 세 줄은 타입 이름이 `queue`인 값에 이 클래스를 쓰라고 등록합니다.

```text
(gdb) source orders_naive.py
(gdb) print pending
$4 = queue of 3 = {[0] = {id = 6, price = 600, next = 0x4102e8 <pool+48>}, [1] = {id = 4, price = 400, next = 0x4102d8 <pool+32>}, [2] = {id = 3, price = 300, next = 0x4102b8 <pool>}}
```

깔끔합니다. 그리고 틀렸습니다. 주문 1이 없습니다. 마지막 원소의 `next`가 아직 `NULL`이 아니라 `0x4102b8`을 가리키는데, printer가 `count`를 믿고 세 개에서 멈췄기 때문입니다.

![pending의 count는 3이고 주문 6, 4, 3, 1이 차례로 연결되어 NULL로 끝난다. count만큼만 읽으면 앞의 세 주문만 보이고 네 번째인 주문 1은 숨는다](/images/blog/gdb-lldb/diagrams/ch09-count-vs-links.svg)

프로그램의 `total()`도 똑같이 `count`를 믿어서 틀렸습니다. **프로그램과 같은 가정으로 읽는 printer는 프로그램과 같은 실수를 합니다.** 디버거를 쓰는 까닭은 그 가정이 깨졌을 때를 보기 위해서입니다.

### 의심하는 printer

그래서 연결을 끝까지 따라간 뒤 `count`와 비교합니다. 디버깅 중인 메모리는 망가져 있을 수 있으므로, 고리가 생긴 경우와 잘못된 주소도 처리합니다.

```python title="orders.py"
import gdb
import gdb.printing

MAX_ORDERS = 100

def read_queue(queue):
    """Return (orders, problem). problem is None when the queue is sound."""
    orders, seen, node = [], set(), queue["head"]
    while int(node) != 0:
        if int(node) in seen:
            return orders, "the links form a loop"
        if len(orders) == MAX_ORDERS:
            return orders, f"more than {MAX_ORDERS} orders"
        seen.add(int(node))
        try:
            order = node.dereference()
            order.fetch_lazy()               # read target memory now
        except gdb.MemoryError:
            return orders, f"bad link {int(node):#x}"
        orders.append(order)
        node = order["next"]
    count = int(queue["count"])
    if count != len(orders):
        return orders, f"count is {count}, but {len(orders)} linked"
    return orders, None

class QueuePrinter:
    def __init__(self, val):
        self.orders, self.problem = read_queue(val)

    def to_string(self):
        text = f"queue of {len(self.orders)}"
        return f"{text} [BROKEN: {self.problem}]" if self.problem else text

    def children(self):
        for i, order in enumerate(self.orders):
            yield f"[{i}]", order

printers = gdb.printing.RegexpCollectionPrettyPrinter("orders")
printers.add_printer("queue", "^queue$", QueuePrinter)
gdb.printing.register_pretty_printer(None, printers, replace=True)
```

```text
(gdb) source orders.py
(gdb) print pending
$5 = queue of 4 [BROKEN: count is 3, but 4 linked] = {[0] = {id = 6, price = 600, next = 0x4102e8 <pool+48>}, [1] = {id = 4, price = 400, next = 0x4102d8 <pool+32>}, [2] = {id = 3, price = 300, next = 0x4102b8 <pool>}, [3] = {id = 1, price = 100, next = 0x0}}
```

한 줄로 문제가 보입니다. 연결된 주문은 넷인데 `count`는 3입니다. 이제 값을 일부러 망가뜨려 나머지 두 경우도 봅니다.

```text
(gdb) set var pending.head->next->next = pending.head
(gdb) print pending
$6 = queue of 2 [BROKEN: the links form a loop] = {...}
(gdb) set var pending.head->next->next = 0xdeadbeef00
(gdb) print pending
$7 = queue of 2 [BROKEN: bad link 0xdeadbeef00] = {...}
```

`fetch_lazy()`가 필요한 이유가 여기에 있습니다. GDB는 값이 실제로 쓰일 때까지 메모리를 읽지 않습니다. `dereference()`만 부르면 `try`를 무사히 지나가고, 오류는 나중에 화면에 찍는 도중에 터집니다. `fetch_lazy()`로 바로 읽게 해야 `except`에서 잡힙니다.

printer를 믿기 어려우면 `print/r pending`으로 원래 모습을 봅니다. `/r`은 printer를 건너뜁니다. C++의 `std::vector`와 `std::map`에는 이미 만들어진 printer가 있으므로, 직접 만들 것은 내 프로젝트의 타입뿐입니다.

손으로 디버깅하면서 이 한 줄을 멈출 때마다 저절로 보고 싶다면 정지 이벤트에 함수를 연결합니다. `orders.py`에 넣으면 뒤의 자동 검사 출력에도 섞이므로 `watch_queue.py` 같은 다른 파일에 두고, 필요할 때만 `source`로 읽습니다.

```python title="watch_queue.py"
import gdb

def show_queue(event):
    gdb.write(gdb.execute("print pending", to_string=True))

gdb.events.stop.connect(show_queue)
```

## 2단계: 깨지는 순간에 멈춘다

대기열이 깨진 것은 알았는데, `handle()` 아홉 번 가운데 언제 깨졌는지는 모릅니다. `handle`에 breakpoint를 걸고 멈출 때마다 `print pending`을 쳐도 되지만, 아홉 번이 아니라 구천 번이면 못 합니다.

`gdb.Breakpoint`를 상속해 `stop()`을 정의하면 breakpoint에 걸릴 때마다 GDB가 이 함수를 부릅니다. `True`를 돌려주면 멈추고 `False`면 그냥 지나갑니다. 방금 만든 `read_queue()`를 여기서 다시 씁니다.

```python title="check_orders.py"
import gdb

class QueueCheck(gdb.Breakpoint):
    hits = 0                                 # counted per breakpoint
    last_call = "program start"
    problem = None

    def stop(self):
        self.hits += 1
        _, problem = read_queue(gdb.parse_and_eval("pending"))
        if problem:
            QueueCheck.problem = f"{problem} after {QueueCheck.last_call}"
            return True                      # stop here
        if self.location == "handle":
            QueueCheck.last_call = f"handle({gdb.parse_and_eval('request')})"
        return False                         # keep running
```

검사는 함수에 **들어갈 때** 합니다. 그러므로 `handle`의 입구에서 깨져 있다면 범인은 지금 호출이 아니라 **바로 앞의 호출**입니다. 그래서 지난 호출을 `last_call`에 적어 둡니다. 마지막 `handle()`이 깨뜨린 경우는 다음 `handle()`이 없어 놓치므로 `total`에도 겁니다.

이 클래스를 `check_orders.py`에 저장합니다. breakpoint를 걸고 실행하는 부분은 3단계에서 그 아래에 붙입니다. 완성해 돌리면 다음과 같이 멈춥니다.

```text
Breakpoint 1, handle (request=5) at orders.c:27
27	    if (request > 0) {
CHECK FAILED: count is 2, but 3 linked after handle(-7)
```

`handle(-7)`, 없는 주문 7을 취소한 호출입니다. `cancel()`을 보면 주문을 찾지 못해도 `q->count--`가 실행됩니다. 찾았을 때만 줄이도록 고칩니다.

```c
    if (*link != NULL) {
        *link = (*link)->next;
        q->count--;
    }
```

끝에서 본 증상은 "합계가 틀리다"였고, 1단계에서 "`count`가 하나 적다"로, 2단계에서 "없는 주문을 취소한 직후"로 좁혔습니다. 코드를 의심할 범위가 함수 하나로 줄었습니다.

### `stop()`에서 하면 안 되는 것

[GDB 매뉴얼](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Breakpoints-In-Python.html)은 `stop()` 안에서 프로그램을 진행시키거나, 프레임을 바꾸거나, breakpoint를 만들고 지우지 말라고 합니다. 읽고 판단하는 데까지만 씁니다. 반환값처럼 함수가 끝나야 알 수 있는 것은 `gdb.FinishBreakpoint`를 따로 씁니다. 방법은 [GDB Extension Ch 2](/blog/tools/debugging/gdb-extension/chapter02-commands-events)에 있습니다.

`False`를 돌려줘도 공짜가 아닙니다. 걸릴 때마다 프로그램이 멈추고, GDB가 메모리를 읽고, 다시 실행합니다. 조건을 붙인 breakpoint 하나가 [Ch 5](/blog/tools/debugging/gdb-lldb/chapter05-breakpoints-watchpoints)의 측정에서 한 번에 0.16 ms였고, 이 검사는 리스트를 따라가므로 더 듭니다. 자주 불리는 함수라면 바깥쪽 함수로 옮겨 범위를 먼저 좁힙니다.

스레드가 여럿이면 다른 스레드가 `push()` 도중일 때 검사가 돌 수 있습니다. 그때는 `count`와 연결이 잠깐 어긋난 것이 정상이라 거짓 경보가 납니다. 대기열의 잠금을 쥔 뒤에 지나가는 자리에 겁니다.

## 3단계: 사람 없이 판정한다

고친 것을 확인할 때마다 디버거를 열어 읽을 필요는 없습니다. 결과를 종료 코드로 내보내면 CI에서도 쓸 수 있습니다.

2단계에서 만든 `check_orders.py`의 클래스 아래에 이어서 씁니다.

```python title="check_orders.py"
points = [QueueCheck("handle"), QueueCheck("total")]
gdb.execute("run")

if QueueCheck.problem:
    raise gdb.GdbError("CHECK FAILED: " + QueueCheck.problem)
if gdb.selected_inferior().pid != 0:
    raise gdb.GdbError("CHECK FAILED: stopped before the program ended")
for point in points:
    if point.hits == 0:
        raise gdb.GdbError("CHECK FAILED: never reached " + point.location)
print(f"CHECK PASSED: {sum(point.hits for point in points)} calls")
```

```bash
gdb -q -batch -x orders.py -x check_orders.py ./orders; echo $?
```

`-x`로 준 두 파일은 같은 이름 공간에서 실행되므로 `check_orders.py`가 앞 파일의 `read_queue()`를 그대로 씁니다. 버그가 있는 프로그램은 앞의 `CHECK FAILED` 줄과 함께 1로 끝나고, 고친 프로그램은 다음과 같이 0으로 끝납니다.

```text
[Inferior 1 (process 101) exited normally]
CHECK PASSED: 10 calls
```

`handle` 아홉 번과 `total` 한 번을 합쳐 열 번입니다.

### 확인하지 않고 통과하는 세 경우

판정하는 스크립트에서 가장 위험한 것은 실패가 아니라 **아무것도 확인하지 않은 통과**입니다. `check_orders.py`를 일부러 망가뜨려 보니 다음 세 가지가 나왔습니다.

- **breakpoint 하나가 걸리지 않음.** `handle`을 `handel`로 잘못 적으면 GDB는 `Function "handel" not defined.`라고만 하고 breakpoint를 보류한 채 넘어갑니다. 전체 횟수가 0인지만 보던 판은 `total`에서 한 번 걸렸다는 이유로 `CHECK PASSED: 1 calls`를 찍었습니다. 그래서 **breakpoint마다** 한 번은 걸렸는지 봅니다. 이제는 `CHECK FAILED: never reached handel`로 실패합니다.
- **`stop()`에서 예외가 남.** 변수 이름을 `pendng`로 잘못 적었더니 GDB는 예외를 찍고 그 자리에 멈춘 뒤 스크립트의 다음 줄로 넘어갔습니다. `pid`를 보지 않던 판은 여기서 `CHECK PASSED: 1 calls`를 찍고 0으로 끝났습니다. 그래서 프로그램이 끝까지 갔는지(`pid`가 0인지) 봅니다. 도중에 죽은 경우도 여기서 걸립니다.
- **뒤의 명령이 종료 코드를 덮음.** `-batch`의 종료 코드는 **마지막 명령**이 성공했는지로 정해집니다. 검사 뒤에 `-ex bt`를 하나 붙였더니 검사는 실패했는데 종료 코드는 0이었습니다. 판정은 맨 뒤에 둡니다.

검사 스크립트를 만들었으면 일부러 버그가 있는 프로그램에 먼저 돌려 1이 나오는지 봅니다. 통과만 본 검사는 동작하는지 알 수 없습니다.

## LLDB로 옮기기

생각은 같고 이름이 다릅니다.

| 하는 일 | GDB | LLDB |
|-----|------|------|
| 스크립트 읽기 | `source x.py` | `command script import x.py` |
| 프로그램 안의 값 | `gdb.Value`, `v["count"]` | `lldb.SBValue`, `v.GetChildMemberWithName("count")` |
| 식 계산 | `gdb.parse_and_eval(...)` | `frame.EvaluateExpression(...)` |
| 한 줄 요약 | printer의 `to_string()` | `type summary` 함수 |
| 원소 펼치기 | printer의 `children()` | `type synthetic` 클래스 |
| 걸릴 때마다 실행 | `Breakpoint.stop()` | `breakpoint command add -F` 함수 |
| 메모리나 변수를 못 읽을 때 | `gdb.MemoryError` 같은 예외 | 예외 없음. `value.GetError()`를 직접 확인 |

마지막 줄이 가장 중요한 차이입니다. LLDB는 읽기에 실패해도 예외를 던지지 않고 0을 돌려줍니다. 확인하지 않으면 잘못된 주소를 리스트의 정상적인 끝(`NULL`)으로 착각합니다.

이름을 틀렸을 때도 같습니다. `check()`에서 `GetError()`를 보지 않던 판에 변수 이름을 `pendng`로 잘못 적었더니, **버그가 있는 프로그램이** `10 calls checked`로 통과했습니다. 없는 변수를 빈 대기열로 읽은 것입니다.

<details>
<summary><code>orders_lldb.py</code> — 요약, 원소, breakpoint 검사</summary>

```python title="orders_lldb.py"
import lldb

MAX_ORDERS = 100

def read_queue(queue):
    """Return (orders, problem). problem is None when the queue is sound."""
    queue = queue.GetNonSyntheticValue()
    orders, seen = [], set()
    node = queue.GetChildMemberWithName("head")
    while node.GetValueAsUnsigned() != 0:
        address = node.GetValueAsUnsigned()
        if address in seen:
            return orders, "the links form a loop"
        if len(orders) == MAX_ORDERS:
            return orders, f"more than {MAX_ORDERS} orders"
        seen.add(address)
        order = node.Dereference()
        next_node = order.GetChildMemberWithName("next")
        next_node.GetValueAsUnsigned()       # forces the read
        if next_node.GetError().Fail():
            return orders, f"bad link {address:#x}"
        orders.append(order)
        node = next_node
    count = queue.GetChildMemberWithName("count").GetValueAsSigned()
    if count != len(orders):
        return orders, f"count is {count}, but {len(orders)} linked"
    return orders, None

def queue_summary(value, internal_dict):
    orders, problem = read_queue(value)
    text = f"queue of {len(orders)}"
    return f"{text} [BROKEN: {problem}]" if problem else text

class QueueChildren:
    def __init__(self, value, internal_dict):
        self.value = value
        self.orders = []
    def update(self):
        self.orders, _ = read_queue(self.value)
    def num_children(self):
        return len(self.orders)
    def get_child_at_index(self, index):
        order = self.orders[index]
        return order.Clone(f"[{index}]")

last_call = "program start"

def check(frame, location, internal_dict):
    global last_call
    queue = frame.EvaluateExpression("pending")
    if queue.GetError().Fail():              # LLDB does not raise an exception
        print(f"CHECK FAILED: {queue.GetError()}")
        return True
    _, problem = read_queue(queue)
    if problem:
        print(f"CHECK FAILED: {problem} after {last_call}")
        return True                          # stop here
    request = frame.FindVariable("request")
    if request.IsValid():
        last_call = f"handle({request.GetValueAsSigned()})"
    return False                             # keep running

def __lldb_init_module(debugger, internal_dict):
    debugger.HandleCommand("type summary add -e -F orders_lldb.queue_summary queue")
    debugger.HandleCommand("type synthetic add -l orders_lldb.QueueChildren queue")
```

</details>

모듈을 읽으면 `__lldb_init_module()`이 불려 요약과 원소를 등록합니다. 대화형으로는 이렇게 씁니다.

```bash
lldb --no-lldbinit --batch ./orders -o "command script import ./orders_lldb.py" \
  -o "breakpoint set -n handle -n total" \
  -o "breakpoint command add -F orders_lldb.check 1" -o run
```

```text
CHECK FAILED: count is 2, but 3 linked after handle(-7)
...
       frame #0: 0x0000000100000420 orders`handle(request=5) at orders.c:27:9
```

같은 호출을 찾았습니다. 다만 이 명령의 종료 코드는 검사가 실패해도 0입니다. 판정까지 맡기려면 LLDB를 바깥의 Python에서 부립니다.

<details>
<summary><code>check_orders_lldb.py</code> — 종료 코드로 판정</summary>

```python title="check_orders_lldb.py"
import os
import sys
import lldb

def run_check(program):
    debugger = lldb.SBDebugger.Create()
    debugger.SetAsync(False)
    debugger.HandleCommand("command script import ./orders_lldb.py")
    target = debugger.CreateTarget(program)
    if not target.IsValid():
        return "cannot open " + program
    points = {name: target.BreakpointCreateByName(name) for name in ("handle", "total")}
    for point in points.values():
        point.SetScriptCallbackFunction("orders_lldb.check")
    error = lldb.SBError()
    process = target.Launch(target.GetLaunchInfo(), error)
    if error.Fail():
        return str(error)
    if process.GetState() == lldb.eStateStopped:
        process.Kill()
        return "stopped before the program ended"
    for name, point in points.items():
        if point.GetHitCount() == 0:
            return "never reached " + name
    print(f"{sum(point.GetHitCount() for point in points.values())} calls checked")
    return None

lldb.SBDebugger.Initialize()
sys.exit(run_check(os.path.abspath(sys.argv[1])))
```

</details>

```bash
PYTHONPATH=$(lldb -P) xcrun python3 check_orders_lldb.py ./orders; echo $?
```

버그가 있는 프로그램에서는 `CHECK FAILED: …`와 `stopped before the program ended`를 찍고 1로, 고친 프로그램에서는 `10 calls checked`를 찍고 0으로 끝납니다. 여기서도 breakpoint마다 걸린 횟수를 보므로, 이름을 `handel`로 바꾸면 고친 프로그램에서도 `never reached handel`을 찍고 1로 끝납니다. `lldb -P`는 LLDB의 Python 모듈이 있는 경로를 알려 줍니다. `xcrun python3`를 쓰는 이유는 이 모듈이 Xcode의 Python에 맞춰 빌드되어 있기 때문입니다.

Debian 13에서는 `python3-lldb-19`만으로는 `import lldb`가 실패했습니다. 라이브러리를 이어 주는 개발 패키지가 필요하고, 바깥 Python에서는 디버그 서버의 위치도 직접 알려 줘야 합니다.

```bash
sudo apt install python3-lldb-19 liblldb-19-dev
PYTHONPATH="$(lldb-19 -P)" \
LLDB_DEBUGSERVER_PATH="$(command -v lldb-server-19)" \
  python3 check_orders_lldb.py ./orders
```

GDB의 `gdb` 모듈은 GDB 안에만 있어서 바깥에서 import할 수 없습니다. GDB를 바깥에서 부릴 때는 위처럼 `-batch -x`를 쓰거나, 편집기가 쓰는 기계용 인터페이스인 [GDB/MI](/blog/tools/debugging/gdb-extension/chapter05-mi-dap-protocol)를 씁니다.

## 매번 읽히게 하기

혼자 쓰는 printer는 홈 디렉터리의 `~/.gdbinit`에 넣습니다. libstdc++의 printer가 자동으로 등록되지 않는 환경이라면 그것도 여기서 등록합니다. 경로는 Debian 13의 것입니다.

```text
# ~/.gdbinit
source ~/myproj/gdb/orders.py

python
import sys
sys.path.insert(0, '/usr/share/gcc/python')
from libstdcxx.v6.printers import register_libstdcxx_printers
register_libstdcxx_printers(None)
end
```

먼저 `info pretty-printer`를 쳐 봅니다. 목록에 `libstdc++-v6`가 이미 있으면 아래쪽은 필요 없습니다. LLDB는 `~/.lldbinit`에 `command script import` 줄을 넣습니다.

팀이 함께 쓴다면 라이브러리와 같이 배포합니다. GDB는 `libfoo.so`를 읽을 때 같은 자리의 `libfoo.so-gdb.py`를 찾아 실행합니다. 처음에는 거부됩니다.

```text
warning: File "/root/ch09/lib/libfoo.so-gdb.py" auto-loading has been declined by your `auto-load safe-path' set to "$debugdir:$datadir/auto-load".
```

디버거로 열기만 해도 남의 코드가 실행되는 일을 막는 장치입니다. `~/.gdbinit`에 `add-auto-load-safe-path /root/ch09/lib`처럼 믿는 디렉터리만 넣습니다. `/`를 넣으면 보호가 사라집니다.

스크립트가 실패했는데 이유가 한 줄로만 나오면 `set python print-stack full`을 켭니다. 어느 줄에서 났는지 traceback이 나옵니다.

## 어떤 확장을 고를까

이 장에서 쓴 printer와 breakpoint 말고도 끼울 자리가 더 있습니다. 불편한 것에서 시작해 고릅니다.

| 불편한 것 | 쓸 것 | 자세히 |
|------|------|------|
| 값을 보려고 `print`를 여러 번 침 | pretty-printer | [GDB Extension Ch 3](/blog/tools/debugging/gdb-extension/chapter03-pretty-printers) |
| 같은 명령 묶음을 되풀이함 | 인자가 없으면 `.gdbinit`의 `define`, 판단이 필요하면 `gdb.Command` | [GDB Extension Ch 2](/blog/tools/debugging/gdb-extension/chapter02-commands-events) |
| 포인터로 이어진 트리를 그림으로 보고 싶음 | 그림 파일을 쓰는 `gdb.Command` | 바로 아래의 `tree-dot` |
| 조건이 복잡해 `break … if`로 못 적음 | `Breakpoint.stop()` 또는 `$이름()` 함수를 만드는 `gdb.Function` | 이 장, [GDB Extension Ch 2](/blog/tools/debugging/gdb-extension/chapter02-commands-events) |
| 멈출 때마다 같은 것을 확인함 | `gdb.events.stop` | [Ch 10의 창 만들기](/blog/tools/debugging/gdb-lldb/chapter10-tui-frontends) |
| `bt`에 래퍼 함수가 너무 많음 | frame filter | [GDB Extension Ch 4](/blog/tools/debugging/gdb-extension/chapter04-frame-unwinder) |
| `bt`가 중간에 끊김 | 디버그 정보부터 확인. 그래도 안 되면 unwinder | [GDB Extension Ch 4](/blog/tools/debugging/gdb-extension/chapter04-frame-unwinder) |

<details>
<summary><code>tree-dot</code> — 트리를 Graphviz 파일로 쓰는 명령</summary>

`gdb.Command`를 상속하면 내 명령이 생깁니다. 명령을 치면 `invoke()`가 불리고, 뒤에 친 글자가 `arg`로 들어옵니다.

```python title="tree_dot.py"
import gdb

MAX_NODES = 200
VALUE, LINKS = "value", ("left", "right")    # member names of your struct

class TreeDot(gdb.Command):
    """tree-dot EXPRESSION FILE: write a tree as a Graphviz file."""

    def __init__(self):
        super().__init__("tree-dot", gdb.COMMAND_DATA)

    def invoke(self, arg, from_tty):
        args = gdb.string_to_argv(arg)
        if len(args) != 2:
            raise gdb.GdbError("usage: tree-dot EXPRESSION FILE")
        lines, seen, todo = [], set(), [gdb.parse_and_eval(args[0])]
        while todo and len(seen) < MAX_NODES:
            node = todo.pop()
            address = int(node)
            if address == 0 or address in seen:
                continue
            seen.add(address)
            try:
                text = str(int(node[VALUE]))
            except gdb.MemoryError:
                lines.append(f'"{address:#x}" [label="bad {address:#x}", color=red];')
                continue
            lines.append(f'"{address:#x}" [label="{text}"];')
            for link in LINKS:
                if int(node[link]) != 0:
                    lines.append(f'"{address:#x}" -> "{int(node[link]):#x}" [label="{link}"];')
                    todo.append(node[link])
        with open(args[1], "w") as out:
            out.write("digraph tree {\n" + "\n".join(lines) + "\n}\n")
        more = ", stopped at the limit" if todo else ""
        print(f"wrote {args[1]}: {len(seen)} nodes{more}")

TreeDot()
```

`struct tree { int value; struct tree *left, *right; };`로 만든 세 노드짜리 트리에 써 봅니다.

```text
(gdb) source tree_dot.py
(gdb) tree-dot root tree.dot
wrote tree.dot: 3 nodes
```

```bash
dot -Tpng tree.dot -o tree.png      # needs Graphviz
```

내 구조체에 맞추려면 위쪽의 `VALUE`와 `LINKS`에 멤버 이름을 적습니다. 연결 리스트라면 `LINKS = ("next",)`입니다. 값이 정수가 아니면 `int(node[VALUE])`를 `node[VALUE]`를 글자로 바꾸는 코드로 고칩니다.

망가진 트리도 그립니다. 되돌아가는 연결은 화살표로 나타나고, 읽을 수 없는 주소는 빨간 `bad` 상자가 됩니다. 빈 트리는 `0 nodes`이고, 200개에서 멈추면 그렇다고 알려 줍니다.

</details>

한 번 쓰고 버릴 확인이라면 만들지 않는 편이 빠릅니다. 같은 확인을 세 번째 하고 있거나, 다음 사람도 할 것 같으면 만듭니다. 메모리 누수나 해제 후 사용처럼 전용 도구가 있는 문제도 직접 만들지 않습니다. [ASan](/blog/tools/debugging/sanitizers/chapter02-asan-ubsan)이나 [Memcheck](/blog/tools/debugging/valgrind/chapter02-memcheck)가 더 많이 잡습니다. 스크립트가 필요한 곳은 "`count`는 연결된 수와 같아야 한다"처럼 **내 프로그램만 아는 규칙**입니다.

## 정리

- printer는 프로그램의 가정을 그대로 따라 하지 말고 의심합니다. `count`와 실제 연결을 따로 세었기 때문에 버그가 보였습니다.
- 그 확인을 `stop()`에 넣으면 처음 깨진 호출에서 멈춥니다. 입구에서 검사하므로 범인은 바로 앞 호출입니다.
- 종료 코드로 판정할 때는 "확인하지 못함"도 실패로 만듭니다. breakpoint마다 걸렸는지, 끝까지 갔는지, 판정이 마지막 명령인지를 봅니다.
- LLDB는 메모리나 변수를 못 읽어도 예외로 알리지 않습니다. `GetError()`를 봅니다.

이 검사는 적어 둔 규칙만 봅니다. 가격이 틀린 주문은 `CHECK PASSED`로 지나갑니다. 새 버그를 고칠 때마다 규칙을 한 줄씩 더하면 같은 버그가 다시 들어오는 것을 막을 수 있습니다.

## 다음 장 예고

[Ch 10: TUI와 프런트엔드](/blog/tools/debugging/gdb-lldb/chapter10-tui-frontends)는 버그 하나를 TUI, 직접 만든 Python 창, gdb-dashboard, 편집기로 차례로 쫓습니다. 이 장의 값 읽기를 멈출 때마다 갱신되는 창으로 만들어 봅니다.

## 관련 항목

- [Ch 5: 브레이크포인트와 워치포인트](/blog/tools/debugging/gdb-lldb/chapter05-breakpoints-watchpoints) — Python 없이 `commands`와 조건만으로 되는 범위
- [GDB Extension Ch 1: Python API 입문](/blog/tools/debugging/gdb-extension/chapter01-python-api-basics) — `Value`·`Type`·`Frame`의 메서드
- [GDB 매뉴얼: Python API](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Python-API.html) — `Values From Inferior`, `Breakpoints In Python` 절
- [LLDB: Python Scripting](https://lldb.llvm.org/use/python-reference.html) — formatter와 breakpoint 함수
