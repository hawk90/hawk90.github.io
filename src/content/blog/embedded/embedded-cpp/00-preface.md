---
title: "Embedded C++ for Real Systems — 임베디드 모던 C++ 시리즈 소개"
slug: "embedded/embedded-cpp/00-preface"
date: 2026-04-28T09:00:00
description: "C++ 도입·자원 정리·메모리 제약·하드웨어 추상화 문제별로 시작점을 고르고, 실제 비용 비교의 범위와 40편의 읽기 순서를 안내합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 0
tags: [cpp, embedded, raii, constexpr, no-exception, modern-cpp, arm, templates]
type: tech
featured: true
topics: ["embedded"]
---

C로 작성한 센서 보드 펌웨어에 C++를 넣으려면, 먼저 바꾸려는 문제를 골라야 합니다. 잠금을 푸는 경로를 자꾸 빠뜨리는 문제와 최종 펌웨어 크기가 커지는 문제는 확인할 근거가 다릅니다. 전자는 자원 수명과 오류 경로를, 후자는 최종 링크 결과와 들어온 라이브러리를 살펴봐야 합니다.

이 시리즈는 **기능 하나의 이점과 비용을 함께 확인하고, 기존 C 코드에 적용할 범위를 정하는 방법**을 다룹니다. 이 소개 글에서는 현재 문제에 맞는 시작점과 읽은 뒤 남길 판단을 고릅니다. 각 구현의 코드와 재현 절차는 아래에 연결한 본문 40편에서 살펴봅니다.

## 읽기 전에 정할 범위

C의 포인터·구조체·비트 연산과 컴파일·링크 과정을 알고, C++의 클래스·생성자·소멸자 문법을 읽을 수 있는 독자를 대상으로 합니다. C++ 문법을 처음 배우는 과정은 별도로 필요합니다. 생성자는 객체를 초기화하고 소멸자는 수명이 끝나는 객체의 정리 작업을 수행하는 함수라는 점부터 익히면 자원 관리 절을 따라가기 쉽습니다.

실험 환경은 글마다 다릅니다. 호스트에서 실행한 결과, Arm 대상으로 컴파일한 결과, 가상 보드 실행을 같은 근거로 합치지 않습니다. 사용할 언어 표준과 라이브러리, 예외 정책, 동적 할당 허용 범위도 각 글의 전제에 맞춰 읽어야 합니다. 시리즈 전체에 복사할 단일 빌드 플래그 묶음은 두지 않습니다.

예를 들어 ABI(Application Binary Interface)는 인자 전달과 심벌 같은 바이너리 사이의 약속입니다. 보드용 라이브러리와 호출 규약을 맞추는 문제는 C++ 문법 선택만으로 해결되지 않습니다. [컴파일러 플래그](/blog/embedded/embedded-cpp/part1-02-compiler-flags)와 [ABI 호환성](/blog/embedded/embedded-cpp/part1-05-abi-compatibility)에서 프로젝트의 빌드 조건을 먼저 확인합니다. RTTI(Run-Time Type Information)는 실행 중 타입을 확인하는 기능이며, 이를 쓸지 여부도 [타입 판별 설계](/blog/embedded/embedded-cpp/part3-08-no-rtti-design)와 함께 고릅니다.

## 비용이 없다는 말에서 확인할 것

Stroustrup의 [「Abstraction and the C++ machine model」 5쪽](https://www.stroustrup.com/abstraction-and-machine.pdf)은 사용하지 않는 기능의 비용을 내지 않고, 사용하는 추상화는 합리적인 수동 구현만큼 효율적으로 구현한다는 zero-overhead 원칙을 설명합니다. 이는 작업 자체의 실행 시간이나 저장 공간이 0이라는 뜻이 아닙니다. 어떤 타깃과 옵션에서 무엇을 비교했는지를 확인해야 프로젝트에 적용할 근거가 됩니다.

시리즈 첫 글의 작은 비교가 그 경계를 보여 줍니다. 같은 동작의 C 함수와 C++ 클래스·템플릿 함수를 Cortex-M4 대상으로 컴파일하고, 실행 명령을 담는 `.text` 섹션을 비교합니다. Homebrew Clang 23.1.7에서 `-O2 -ffreestanding`과 C11/C++17을 사용해 본문의 검증 스크립트를 실행한 결과입니다.

| 확인한 대상 | 결과와 읽는 방법 |
| --- | --- |
| 정수에 1을 더하는 함수와 GPIO를 켜고 끄는 함수 | C/C++ 세 함수의 `.text` 바이트가 같았습니다. 이 작은 추상화가 같은 명령으로 내려가는 사례입니다. |
| 허용 범위 밖인 핀16을 C++ 템플릿에 전달 | `static_assert`에서 컴파일에 실패했습니다. 이 예제의 핀 범위 검사를 확인한 결과입니다. |
| 전체 펌웨어와 보드 동작 | 이 비교에서는 실행 시간·최종 펌웨어 크기·실물 핀 동작을 검증하지 않았습니다. |

소스와 실행 명령은 [임베디드 C++ vs C](/blog/embedded/embedded-cpp/part1-01-cpp-vs-c)에 있습니다. 클래스 문법이 같다는 이유로 다른 코드까지 비용이 같다고 결론내리지 않습니다. 반대로 최종 이미지가 커졌다면 [코드 크기 분석](/blog/embedded/embedded-cpp/part1-04-code-size-analysis)으로 이동해 어떤 함수·테이블·런타임이 포함됐는지 확인합니다. 이 두 글은 작은 함수의 동등성과 제품 전체의 크기를 서로 다른 질문으로 다룹니다.

## 지금 겪는 문제에서 시작합니다

처음부터 읽을 때는 Part 1에서 빌드와 런타임 조건을 정한 뒤 Part 2의 자원 수명으로 넘어갑니다. 이미 돌아가는 C++ 프로젝트가 있다면 아래 표에서 증상과 가까운 행을 고릅니다. 각 경로의 끝에서는 기능 이름의 장단점보다 해당 프로젝트에서 채택할 조건을 남기는 것이 목적입니다.

| 현재 문제 | 읽을 경로 | 읽은 뒤 남길 판단 |
| --- | --- | --- |
| C++를 넣은 뒤 부팅이나 링크가 실패합니다. | [런타임](/blog/embedded/embedded-cpp/part1-03-runtime-requirements) → [시작 코드](/blog/embedded/embedded-cpp/part1-06-startup-code) → [링커 배치](/blog/embedded/embedded-cpp/part1-07-linker-scripts) | 필요한 초기화와 라이브러리를 누가 제공하는지 정합니다. |
| 오류 반환 경로에서 잠금이나 핸들 정리를 빠뜨립니다. | [RAII 기초](/blog/embedded/embedded-cpp/part2-01-raii-basics) → [자원별 패턴](/blog/embedded/embedded-cpp/part2-02-raii-patterns) → [오류 전파](/blog/embedded/embedded-cpp/part3-06-error-handling-patterns) | 획득 실패와 정상 반환 각각의 정리 책임을 정합니다. |
| 실행 중 힙 할당을 제한해야 합니다. | [할당 없는 구성](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc) → [고정 블록 풀](/blog/embedded/embedded-cpp/part3-03-pool-allocator) → [소유권](/blog/embedded/embedded-cpp/part3-10-ownership-model) | 최대 객체 수와 고갈 시 행동, 반환 책임을 정합니다. |
| 템플릿 적용 뒤 코드가 커졌습니다. | [최종 이미지 분석](/blog/embedded/embedded-cpp/part1-04-code-size-analysis) → [템플릿 비용](/blog/embedded/embedded-cpp/part2-07-templates-cost) | 늘어난 인스턴스와 공통화할 구현을 구분합니다. |
| 보드마다 같은 드라이버를 다시 작성합니다. | [템플릿 기초](/blog/embedded/embedded-cpp/part2-06-templates-basics) → [GPIO 추상화](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction) → [HAL 설계](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns) | 컴파일 때 고정할 것과 실행 중 바꿀 것을 나눕니다. |

RAII(Resource Acquisition Is Initialization)는 자원의 획득·해제를 객체 수명과 묶는 방식입니다. [C++ Core Guidelines R.1](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#Rr-raii)은 획득·해제 호출의 짝을 객체가 관리하도록 권합니다. HAL(Hardware Abstraction Layer)은 보드별 하드웨어 접근을 감싸는 계층입니다. 위 표에서 RAII는 정리 경로를, HAL은 하드웨어 의존성이 놓일 위치를 고르는 데 쓰입니다.

### 한 번에 바꿀 범위를 고르는 예

기존 C 센서 드라이버를 유지하고, 새 통신 처리에 잠금 정리 누락이 생겼다고 가정합니다. 프로젝트는 실행 중 힙 할당과 예외를 금지합니다. 이 조건에서의 첫 검토 대상은 전체 드라이버 재작성보다 **잠금 한 종류의 수명과 실패 전달**입니다.

먼저 RAII 기초·실전 패턴에서 잠금 획득에 성공한 객체만 해제하도록 구성하고, [No-Exception 설계](/blog/embedded/embedded-cpp/part3-05-no-exception-design)에서 실패를 호출자에게 전달하는 방식을 고릅니다. 예외를 끄는 옵션만 추가해도 실패가 오류 코드로 바뀌는 것은 아닙니다. 그다음 정상 반환·오류 반환·획득 실패를 각각 시험하고, 같은 동작의 수동 정리 구현과 생성 코드를 비교합니다. 이 사례는 적용 순서를 고르는 가상의 프로젝트이며, 이 소개 글에서 해당 보드의 잠금을 실행한 결과는 아닙니다.

이 단계에서 공유 큐나 모든 주변장치까지 함께 바꾸면 자원 수명과 동시성 문제를 한꺼번에 검토하게 됩니다. 잠금 하나의 계약을 확인한 뒤 실제로 자료 전달 병목이 남는다면 Part 4로 이동합니다. 잠금 없는 구조의 기능 시험이 통과했다는 사실만으로 모든 동시 접근이나 인터럽트 사용이 안전해지지는 않으며, 해당 글의 사용 주체·수명·추가 확인 조건을 함께 읽어야 합니다.

## 본문 40편 찾아보기

본문은 5개 Part의 8·10·10·8·4편이며, 이 소개를 포함하면 41편입니다. 앞의 문제별 경로는 필요한 절부터 고르는 안내이고, 아래 목차는 각 글의 전체 제목으로 바로 찾아가는 목록입니다. 목차에 나오는 약어와 구현 기법은 해당 글에서 풀이합니다.

### Part 1: 빌드와 런타임 조건 (8편)

어떤 기능을 쓸지 정하기 전에 컴파일·링크·초기화와 표준 지원 범위를 확인합니다.

| 번호 | 글 |
| --- | --- |
| 1-01 | [임베디드 C++ vs C — 런타임·코드 크기·ABI 관점 비교](/blog/embedded/embedded-cpp/part1-01-cpp-vs-c) |
| 1-02 | [임베디드 C++ 컴파일러 플래그 분석 — -fno-rtti·-fno-exceptions·-Os](/blog/embedded/embedded-cpp/part1-02-compiler-flags) |
| 1-03 | [임베디드 C++ 런타임 요구사항 — libstdc++·newlib·crt0 분석](/blog/embedded/embedded-cpp/part1-03-runtime-requirements) |
| 1-04 | [C++ 코드 크기 분석 — 가상 함수·템플릿·예외 비용 추적](/blog/embedded/embedded-cpp/part1-04-code-size-analysis) |
| 1-05 | [C++ ABI 호환성 — Itanium ABI·name mangling·vtable 레이아웃](/blog/embedded/embedded-cpp/part1-05-abi-compatibility) |
| 1-06 | [C++ 스타트업 코드 분석 — .init_array·전역 생성자 호출 순서](/blog/embedded/embedded-cpp/part1-06-startup-code) |
| 1-07 | [임베디드 C++ 링커 스크립트 — vtable·정적 객체 배치 추적](/blog/embedded/embedded-cpp/part1-07-linker-scripts) |
| 1-08 | [임베디드 C++ 표준 선택 가이드 — C++11/14/17/20/23 트레이드오프](/blog/embedded/embedded-cpp/part1-08-cpp-standard-choice) |

### Part 2: 추상화와 자원 수명 (10편)

수동으로 관리하던 일을 객체 수명·상수 평가·템플릿으로 옮길 때 무엇이 달라지는지 확인합니다.

| 번호 | 글 |
| --- | --- |
| 2-01 | [임베디드 RAII 기초 — 리소스 안전성과 결정적 소멸 보장](/blog/embedded/embedded-cpp/part2-01-raii-basics) |
| 2-02 | [임베디드 RAII 실전 패턴 — Lock·Pin·DMA·Power 관리](/blog/embedded/embedded-cpp/part2-02-raii-patterns) |
| 2-03 | [constexpr 기초와 임베디드 적용 — 컴파일 타임 계산 활용](/blog/embedded/embedded-cpp/part2-03-constexpr-basics) |
| 2-04 | [constexpr 고급 활용 — 정렬 테이블·검색·해시 컴파일 타임 생성](/blog/embedded/embedded-cpp/part2-04-constexpr-advanced) |
| 2-05 | [consteval과 constinit 분석 — C++20 컴파일 타임 강제 메커니즘](/blog/embedded/embedded-cpp/part2-05-consteval-constinit) |
| 2-06 | [임베디드 Templates 기초 — 타입 안전과 코드 재사용 분석](/blog/embedded/embedded-cpp/part2-06-templates-basics) |
| 2-07 | [Template 비용 분석 — 코드 폭증·인스턴스화·디버그 정보 측정](/blog/embedded/embedded-cpp/part2-07-templates-cost) |
| 2-08 | [CRTP 패턴 분석 — vtable 없는 정적 다형성](/blog/embedded/embedded-cpp/part2-08-static-polymorphism) |
| 2-09 | [Type Traits 임베디드 활용 — SFINAE·is_pod·컴파일 타임 검사](/blog/embedded/embedded-cpp/part2-09-type-traits) |
| 2-10 | [C++20 Concepts 활용 — 템플릿 제약과 가독성 개선](/blog/embedded/embedded-cpp/part2-10-concepts) |

### Part 3: 메모리와 오류 처리 (10편)

저장 공간의 출처와 소유권, 할당 고갈과 실패의 전달 방식을 함께 정합니다.

| 번호 | 글 |
| --- | --- |
| 3-01 | [동적 할당 없는 임베디드 C++ — placement new·정적 객체·풀](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc) |
| 3-02 | [Custom Allocator 기초 — std::allocator 인터페이스 분석](/blog/embedded/embedded-cpp/part3-02-custom-allocator-basics) |
| 3-03 | [Pool Allocator 구현 — Fixed-Size Block과 O(1) 보장](/blog/embedded/embedded-cpp/part3-03-pool-allocator) |
| 3-04 | [std::pmr 임베디드 활용 — Polymorphic Memory Resource 분석](/blog/embedded/embedded-cpp/part3-04-pmr) |
| 3-05 | [No-Exception C++ 설계 — 코드 크기·결정성 트레이드오프](/blog/embedded/embedded-cpp/part3-05-no-exception-design) |
| 3-06 | [임베디드 에러 처리 정책 — 에러 분류표·재시도 예산·실패 맥락·Crash 기록](/blog/embedded/embedded-cpp/part3-06-error-handling-patterns) |
| 3-07 | [std::expected 분석 — C++23 결과 타입과 에러 전파](/blog/embedded/embedded-cpp/part3-07-expected) |
| 3-08 | [No-RTTI C++ 설계 — dynamic_cast 제거와 정적 타입 분기](/blog/embedded/embedded-cpp/part3-08-no-rtti-design) |
| 3-09 | [임베디드 스마트 포인터 선택 — unique·shared·custom 비교](/blog/embedded/embedded-cpp/part3-09-smart-pointer-choice) |
| 3-10 | [임베디드 C++ 소유권 모델 — single·shared·borrow 패턴](/blog/embedded/embedded-cpp/part3-10-ownership-model) |

### Part 4: 자료구조와 상태 모델 (8편)

동시 접근의 전제와 객체 수명을 확인하고, 플래그·상태·의존성을 표현하는 방식을 고릅니다.

| 번호 | 글 |
| --- | --- |
| 4-01 | [Intrusive Containers 분석 — 동적 할당 없는 컨테이너 설계](/blog/embedded/embedded-cpp/part4-01-intrusive-containers) |
| 4-02 | [ETL 라이브러리 분석 — Embedded Template Library의 STL 대체](/blog/embedded/embedded-cpp/part4-02-etl-library) |
| 4-03 | [임베디드 Lock-free 기초 — atomic·memory ordering·CAS](/blog/embedded/embedded-cpp/part4-03-lock-free-basics) |
| 4-04 | [Lock-free Container 구현 — SPSC Queue·Ring Buffer](/blog/embedded/embedded-cpp/part4-04-lock-free-container) |
| 4-05 | [Type-safe Flags 패턴 — Enum Class·Strong Typedef·Tag](/blog/embedded/embedded-cpp/part4-05-type-safe-flags) |
| 4-06 | [임베디드 State Machine 패턴 — Variant·Visitor·Table-driven 비교](/blog/embedded/embedded-cpp/part4-06-state-machine) |
| 4-07 | [Compile-time FSM 구현 — 템플릿으로 상태 전이 검증](/blog/embedded/embedded-cpp/part4-07-compile-time-fsm) |
| 4-08 | [Singleton 대안 패턴 — Service Locator·Static Init·Phantom](/blog/embedded/embedded-cpp/part4-08-singleton-alternatives) |

### Part 5: 하드웨어 추상화 (4편)

레지스터와 핀에서 시작해 주변장치 인터페이스를 묶고, 정적·동적 설계의 경계를 비교합니다.

| 번호 | 글 |
| --- | --- |
| 5-01 | [MMIO Register 추상화 — 타입 안전한 비트 필드 접근](/blog/embedded/embedded-cpp/part5-01-register-abstraction) |
| 5-02 | [GPIO 추상화 패턴 — Template·Concept으로 보드 독립성](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction) |
| 5-03 | [Peripheral 추상화 — UART·SPI·I2C를 타입과 완료 계약으로 감싸기](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction) |
| 5-04 | [임베디드 HAL 설계 패턴 — Static·Dynamic·Hybrid 비교](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns) |

## 첫 글로 가져갈 기준

실제 프로젝트에는 타깃·컴파일러와 라이브러리·최적화 옵션, 허용할 예외와 할당 범위를 먼저 적습니다. 비교할 때는 같은 입력과 같은 동작을 기준으로 삼고, 전체 이미지 크기와 함수별 명령, 정상·실패 경로를 나눠 확인합니다. 호스트나 가상 보드에서 확인한 기능은 실물의 시간 제한과 하드웨어 동작까지 입증한 것으로 확대하지 않습니다.

이 기준을 첫 사례에 적용하는 글이 [임베디드 C++ vs C — 런타임·코드 크기·ABI 관점 비교](/blog/embedded/embedded-cpp/part1-01-cpp-vs-c)입니다. 아직 도입 여부를 결정하지 않았다면 여기서 C와 C++의 작은 비교부터 시작합니다. 보드 설정과 빌드 도구 자체가 낯설다면 [Modern Embedded Recipes](/blog/embedded/modern-recipes/00-preface)의 Part 2·3에서 아키텍처와 빌드 기초를 먼저 보완할 수 있습니다.
