#!/bin/bash
# 테스트 전용 자세 인식 모델 내려받기 (앱에는 포함되지 않음, 브라우저 E2E 의 pose 테스트에만 사용)
# 출처: npm 패키지 @yosefsabag/mediapipe-pose@0.5.3 안의 assets/pose_landmarker_lite.task
set -e
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
cd "$TMP" && npm pack @yosefsabag/mediapipe-pose@0.5.3 >/dev/null
mkdir -p "$HERE/testmodel" && tar xzf "$TMP"/*.tgz -C "$HERE/testmodel" package/assets/pose_landmarker_lite.task
rm -rf "$TMP"
echo "저장: $HERE/testmodel/package/assets/pose_landmarker_lite.task"
