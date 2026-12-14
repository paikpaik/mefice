#!/usr/bin/env bash
# Mefice 배포 파일 만들기 (macOS)
#
#   scripts/release.sh <버전> [--universal] [--publish]
#
#   <버전>        예: 0.2.0  (tauri.conf.json · package.json · Cargo.toml 버전을 맞춘다)
#   --universal   Apple Silicon + Intel 공용으로 빌드 (rustup target add x86_64-apple-darwin 필요)
#   --publish     만든 파일을 GitHub Release(v<버전>)로 올린다. 없으면 파일만 만들고 올릴 명령을 보여 준다.
#
# 서명 키: ~/.tauri/mefice.key (다른 위치면 MEFICE_SIGNING_KEY=경로). 이 키가 없으면 업데이트를 낼 수 없으니 꼭 백업.
# 릴리스 노트: release/notes.md 가 있으면 사용, 없으면 "Mefice <버전>".
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="${1:-}"
shift || true
UNIVERSAL=0
PUBLISH=0
for a in "$@"; do
  case "$a" in
    --universal) UNIVERSAL=1 ;;
    --publish) PUBLISH=1 ;;
    *) echo "알 수 없는 옵션: $a" >&2; exit 1 ;;
  esac
done
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "사용법: scripts/release.sh <버전 예: 0.2.0> [--universal] [--publish]" >&2
  exit 1
fi

KEY="${MEFICE_SIGNING_KEY:-$HOME/.tauri/mefice.key}"
if [[ ! -f "$KEY" ]]; then
  echo "서명 키가 없어요: $KEY" >&2
  exit 1
fi

REPO="paikpaik/mefice"
TAG="v$VERSION"

# 1) 버전 맞추기
node -e '
const fs = require("fs");
const v = process.argv[1];
for (const f of ["src-tauri/tauri.conf.json", "package.json"]) {
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  j.version = v;
  fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n");
}
const c = "src-tauri/Cargo.toml";
fs.writeFileSync(c, fs.readFileSync(c, "utf8").replace(/^version = ".*"$/m, `version = "${v}"`));
' "$VERSION"
echo "버전: $VERSION"

# 2) 빌드 (업데이트 파일 서명 포함)
# CI=true: dmg 창 꾸미기(Finder AppleScript)를 건너뛴다. 이 단계가 "리소스 사용 중"으로 자주 실패해서.
export CI="${CI:-true}"
export TAURI_SIGNING_PRIVATE_KEY="$(cat "$KEY")"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
if [[ $UNIVERSAL == 1 ]]; then
  pnpm tauri build --target universal-apple-darwin
  BUNDLE="src-tauri/target/universal-apple-darwin/release/bundle"
  ARCH="universal"
  PLATFORMS=("darwin-aarch64" "darwin-x86_64")
else
  pnpm tauri build
  BUNDLE="src-tauri/target/release/bundle"
  case "$(uname -m)" in
    arm64) ARCH="aarch64"; PLATFORMS=("darwin-aarch64") ;;
    *) ARCH="x64"; PLATFORMS=("darwin-x86_64") ;;
  esac
fi

# 3) 올릴 파일 모으기
OUT="release/$TAG"
export OUT
rm -rf "$OUT" && mkdir -p "$OUT"
DMG="$(ls "$BUNDLE"/dmg/*.dmg | head -1)"
cp "$DMG" "$OUT/Mefice_${VERSION}_${ARCH}.dmg"
UPD="Mefice_${VERSION}_${ARCH}.app.tar.gz"
cp "$BUNDLE/macos/Mefice.app.tar.gz" "$OUT/$UPD"
SIG="$(cat "$BUNDLE/macos/Mefice.app.tar.gz.sig")"
# 빌드 폴더의 Mefice.app은 필요한 파일을 다 모은 뒤 지운다.
# 남겨 두면 Spotlight나 Launchpad에서 설치한 앱과 함께 "Mefice"가 두 개로 보인다.
rm -rf "$BUNDLE/macos/Mefice.app"

NOTES="Mefice $VERSION"
[[ -f release/notes.md ]] && NOTES="$(cat release/notes.md)"

# 4) 자동 업데이트용 latest.json (설치된 앱이 이 파일을 보고 새 버전을 안다)
node -e '
const [version, notes, sig, url, ...platforms] = process.argv.slice(1);
const out = { version, notes, pub_date: new Date().toISOString(), platforms: {} };
for (const p of platforms) out.platforms[p] = { signature: sig, url };
require("fs").writeFileSync(process.env.OUT + "/latest.json", JSON.stringify(out, null, 2) + "\n");
' "$VERSION" "$NOTES" "$SIG" "https://github.com/$REPO/releases/download/$TAG/$UPD" "${PLATFORMS[@]}"

echo
echo "만든 파일 ($OUT):"
ls -lh "$OUT"

CMD=(gh release create "$TAG" "$OUT"/* --repo "$REPO" --title "Mefice $VERSION" --notes "$NOTES")
if [[ $PUBLISH == 1 ]]; then
  "${CMD[@]}"
  echo "올렸어요: https://github.com/$REPO/releases/tag/$TAG"
else
  echo
  echo "올리려면 (공개 릴리스가 만들어져요):"
  printf '  %q' "${CMD[@]}"; echo
  echo "버전 변경(tauri.conf.json · package.json · Cargo.toml)은 커밋해 두세요."
fi
