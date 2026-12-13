# Mefice 배포 가이드 (macOS)

## 처음 한 번: 서명 키

- 업데이트 서명 키: `~/.tauri/mefice.key` (비밀 키), `~/.tauri/mefice.key.pub` (공개 키 → `src-tauri/tauri.conf.json`의 `plugins.updater.pubkey`).
- **비밀 키는 저장소에 넣지 말고 따로 백업하세요** (비밀번호 관리자 등). 잃어버리면 이미 설치한 사람들에게 자동 업데이트를 보낼 수 없습니다. 새 키로 바꾸면 기존 설치본은 수동으로 새로 설치해야 합니다.
- 키에 비밀번호를 두고 싶으면 `pnpm tauri signer generate -w ~/.tauri/mefice.key`로 다시 만들고, 공개 키를 설정에 바꿔 넣은 뒤 빌드할 때 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`를 지정합니다.

## 릴리스 절차

1. (선택) `release/notes.md`에 이번 버전 변경 사항을 적습니다. 앱의 "새 버전" 안내에 보입니다.
2. 빌드: `scripts/release.sh 0.2.0`
   - 버전(tauri.conf.json · package.json · Cargo.toml)을 맞추고, 설치 파일과 업데이트 파일을 `release/v0.2.0/`에 만듭니다.
   - Intel Mac도 지원하려면 `rustup target add x86_64-apple-darwin` 후 `--universal`.
3. 확인: `release/v0.2.0/`의 dmg를 열어 설치해 봅니다.
4. 올리기: `scripts/release.sh 0.2.0 --publish` 또는 스크립트가 보여 준 `gh release create …` 명령. **공개 릴리스**가 만들어지고, 설치된 앱들이 다음 실행 때 새 버전을 알게 됩니다.
5. 버전 변경을 커밋합니다.

자동 업데이트는 `https://github.com/paikpaik/mefice/releases/latest/download/latest.json`을 봅니다. 가장 최근 릴리스(draft·prerelease 제외)의 `latest.json`이 기준입니다.

## 테스터에게 보낼 안내 (붙여넣기용)

> **Mefice 설치하기**
> 1. `Mefice_x.y.z_aarch64.dmg`를 열고 Mefice를 Applications 폴더로 끌어다 놓으세요. (Apple Silicon Mac용)
> 2. 처음 열 때 "Apple이 확인할 수 없는 앱" 안내가 나오면: **시스템 설정 → 개인정보 보호 및 보안 → 맨 아래 "그래도 열기"**를 누르세요. (아직 Apple 공증 전이라 한 번만 필요해요)
> 3. 처음 화면 안내대로 실행 도구를 설치하고, 본인 Claude 계정으로 로그인하세요. Mefice는 로그인 정보를 저장하지 않아요.
> 4. 일할 폴더를 고르면 시작이에요. 새 버전이 나오면 앱이 알려 줘요.

## 알아 둘 것

- **아직 Apple 공증 전**입니다 (ad-hoc 서명). Apple Developer 계정(연 $99)이 생기면 `bundle.macOS.signingIdentity`를 인증서 이름으로 바꾸고, 빌드할 때 `APPLE_ID` · `APPLE_PASSWORD`(앱 암호) · `APPLE_TEAM_ID`를 지정하면 공증까지 자동으로 됩니다. 그러면 2번 안내가 필요 없어집니다.
- 개발 모드(`pnpm tauri dev`)와 설치한 앱은 **같은 데이터**(`~/Library/Application Support/dev.mefice.app`)를 씁니다. 둘을 동시에 켜지 마세요. 나중에 켠 쪽이 진행 중이던 작업을 "중단됨"으로 정리합니다.
- dmg 창 꾸미기(Finder 배치)는 자주 "리소스 사용 중"으로 실패해서 스크립트에서 건너뜁니다 (`CI=true`). 설치에는 영향이 없습니다.
- 아이콘 원본: `assets/icon.svg` → `assets/icon.png`(1024px) → `pnpm tauri icon assets/icon.png`.
