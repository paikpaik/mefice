<div align="center">

<img src="assets/icon.png" width="112" alt="Mefice 아이콘" />

# Mefice

**AI 팀원을 고용해서 일을 맡기는 나만의 사무실**

말로 일을 맡기면 PM이 나눠 팀원에게 시키고, 끝나면 결과 보고서로 알려 줘요.<br />
코딩을 몰라도 쓸 수 있는 로컬 데스크톱 앱이에요.

[![최신 릴리스](https://img.shields.io/github/v/release/paikpaik/mefice?label=%EB%8B%A4%EC%9A%B4%EB%A1%9C%EB%93%9C&color=f5c518)](https://github.com/paikpaik/mefice/releases/latest)
![macOS](https://img.shields.io/badge/macOS-11%2B%20%C2%B7%20Apple%20Silicon-111)
![Tauri](https://img.shields.io/badge/Tauri-2-24c8db)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue)](LICENSE)

[다운로드](https://github.com/paikpaik/mefice/releases/latest) · [기능](#기능) · [설치](#설치) · [개발하기](#개발하기)

</div>

<p align="center">
  <img src="docs/images/report.png" width="49%" alt="결과 보고서: 한 일, 사장님이 확인할 것, 바뀐 파일" />
  <img src="docs/images/issues.png" width="49%" alt="이슈 보드: PM이 정리한 할 일과 진행 상태" />
</p>

## 왜 만들었나

개발자는 IDE와 터미널에서 AI 에이전트를 부리지만, 개발을 모르는 사람과 학생은 대부분 채팅창 수준에 머물러요. 터미널 도구는 강력하지만 문턱이 높아요.

Mefice는 그 사이를 메워요. 같은 엔진을 쓰면서 **"사장과 팀"**이라는 익숙한 그림으로 바꿔서, 누구나 일을 맡기고 결과를 확인하고 적용할 수 있게 했어요.

- 간단한 일은 **대화**로 바로 끝내요.
- 큰 일은 **PM**이 나눠서 팀원에게 맡기고 결과를 모아 와요.
- 팀원이 고친 내용은 **사장님이 확인한 다음에** 내 폴더에 반영돼요.

## 기능

| | |
|---|---|
| 👥 **팀 꾸리기** | 개발, 문서, 디자인, 조사 같은 분야별 팀원을 고용해요. '출시 준비팀'처럼 묶음으로 한 번에 뽑을 수 있어요. 대기 중인 팀원은 비용이 들지 않아요. |
| 🧭 **PM 위임** | 목표를 말하면 PM이 작업을 나누고, 병렬로 맡기고, 결과를 모아 보고해요. |
| 📋 **결과 보고서** | 한 일, 사장님이 확인할 것, 바뀐 파일과 미리보기(문서, 웹 페이지, 코드)를 한 장에 보여 줘요. |
| 🗂️ **이슈 보드** | 할 일을 `TSK-1`, `TSK-2`처럼 쌓아 두면 PM이 내용, 방향, 규모, 담당자, 예상 시간을 정리해요. 이슈마다 브랜치가 생기고, 적용하면 완료돼요. |
| 🔁 **반복 업무** | "매주 월요일 9시 주간 보고서"처럼 정해 두면 그 시간에 알아서 해요. |
| ✋ **중간 확인** | 큰 일은 시작하기 전에 계획을 먼저 보여 주고 허락을 받게 할 수 있어요. |
| 🧠 **기억과 회사 지침** | 팀원이 일하면서 알게 된 것을 기억하고, 회사 전체 규칙을 모든 작업에 함께 전달해요. |
| 🛡️ **안전한 적용** | 작업은 내 폴더 밖의 별도 작업 공간에서 진행되고, 충돌은 적용하기 전에 미리 알려 줘요. |
| 🔔 **알림** | 승인이 필요하거나 일이 끝나면 시스템 알림으로 알려 주고, 자리를 비운 사이 생긴 일을 모아 보여 줘요. |
| 🎨 **테마** | 라이트/다크, 포인트 색 4가지 |

## 설치

> 지금은 **Apple Silicon(M1 이후) Mac, macOS 11 이상**만 지원해요.

1. [최신 릴리스](https://github.com/paikpaik/mefice/releases/latest)에서 `Mefice_x.y.z_aarch64.dmg`를 내려받아 열고, Mefice를 **Applications** 폴더로 끌어다 놓으세요.
2. 처음 열 때 "Apple이 확인할 수 없는 앱"이라는 안내가 나오면: **시스템 설정 → 개인정보 보호 및 보안 → 맨 아래 "그래도 열기"**를 누르세요. 아직 Apple 공증 전이라 처음에 한 번만 필요해요.
3. 첫 화면 안내에 따라 실행 도구(Claude Code CLI)를 설치하고, **본인 Claude 계정**으로 로그인하세요.
4. 일할 폴더를 고르면 홈의 **시작 가이드**가 첫 결과까지 안내해요.

새 버전이 나오면 앱이 알려 주고, 버튼 하나로 업데이트할 수 있어요.

### 미리 알아 두세요

- Mefice는 [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) CLI를 실행 엔진으로 써요. 팀원이 일한 만큼 **본인 Claude 요금제 사용량**이 쓰여요.
- 상태를 확인하려고 모델을 주기적으로 부르지 않아요. 모델은 사장님이 일을 맡기거나, 맡긴 일이 끝났을 때만 불러요.

## 개인 정보와 안전

- **모든 데이터는 내 컴퓨터에만** 저장돼요(`~/Library/Application Support/dev.mefice.app`). 중앙 서버가 없어요.
- Claude **로그인 정보를 저장하지 않아요**. 로그인했는지 여부만 확인해요.
- 고른 폴더에 Mefice가 `.git`이나 `.claude` 같은 숨김 폴더를 만들지 않아요. 작업 공간은 앱 데이터 폴더 안에 따로 만들어요.
- 사장님이 직접 바꾼 내용은 덮어쓰지 않아요. 겹치면 적용하기 전에 알려 줘요.

## 동작 방식

```
사장님 ──▶ 대화 ─────────────────────────────▶ Claude Code CLI (내 폴더)
   │
   └────▶ PM ──▶ 계획 ──▶ 팀원 A ─┐  각자 별도 작업 공간(git worktree)
                       └▶ 팀원 B ─┤  병렬 실행, 의존 작업은 순서대로
                                  ▼
                     결과 보고서 ──▶ 사장님 확인 ──▶ 내 폴더에 적용
```

- **앱**: Tauri 2 (Rust) + React 19 + TypeScript + Vite
- **실행 엔진**: Claude Code CLI를 `stream-json` 모드로 실행하고, 권한 요청을 앱 화면의 승인으로 연결해요.
- **저장소**: SQLite (`rusqlite`), 마이그레이션 내장
- **격리**: 작업마다 git worktree를 만들고, 적용 전에 `merge-tree`로 충돌을 미리 확인해요.
- **업데이트**: GitHub Releases의 `latest.json`을 확인하고, 서명을 검증한 뒤 설치해요.

## 개발하기

### 준비물

- macOS, [Rust](https://rustup.rs/) (stable), Node.js 20+, [pnpm](https://pnpm.io/)
- [Claude Code CLI](https://docs.claude.com/en/docs/claude-code/overview), 로그인된 상태

### 실행

```bash
pnpm install
pnpm dev:app      # 개발 모드 (창 제목 "Mefice (개발)")
```

개발 모드는 설치한 앱과 **데이터를 따로** 써요(`dev.mefice.app.dev`). 그래서 설치한 Mefice로 이 저장소를 개발하면서 개발 모드를 함께 켜 둘 수 있어요.

### 테스트

```bash
cd src-tauri
cargo test --lib                                      # 단위 테스트
cargo clippy --all-targets                            # 린트
cargo test live_ -- --ignored --test-threads=1        # 실제 CLI 통합 테스트 (모델 사용량 발생)
```

### 프로젝트 구조

```
src/                  React 화면
  screens/            홈, 일(대화·이슈·팀 작업·반복 업무), 팀, 설정
  components/         결과 보고서, 모달, 시작 가이드 등
  office/             사무실과 캐릭터
src-tauri/src/        Rust 백엔드
  runtime/            Claude Code CLI 실행과 스트림 처리
  executor.rs         실행 관리, 권한 요청, 알림
  pm.rs               PM 계획과 위임
  issues.rs           이슈 보드
  routines.rs         반복 업무 스케줄
  workspace.rs, git.rs  작업 공간 격리와 적용
  db/                 SQLite 마이그레이션
scripts/release.sh    릴리스 빌드와 배포
docs/                 배포 안내, 검수 기록
```

### 릴리스

```bash
scripts/release.sh 0.2.0             # 빌드만 (release/v0.2.0/)
scripts/release.sh 0.2.0 --publish   # GitHub Release까지
```

서명 키, 배포 절차, 테스터 안내는 [docs/RELEASE.md](docs/RELEASE.md)에 있어요.

## 로드맵

- [ ] Apple 공증 (설치 시 "그래도 열기" 없애기)
- [ ] Intel Mac 지원 (universal 빌드)
- [ ] 회사 꾸미기와 코인

## 기여하기

버그, 불편한 점, 아이디어는 [Issues](https://github.com/paikpaik/mefice/issues)에 남겨 주세요. 사용자 화면의 문구는 개발을 모르는 사람도 이해할 수 있는 한국어로 써요.

## 라이선스

[MIT](LICENSE)

---

<sub>Mefice는 개인 프로젝트이며 Anthropic과 관련이 없어요. Claude와 Claude Code는 Anthropic의 상표예요.</sub>
