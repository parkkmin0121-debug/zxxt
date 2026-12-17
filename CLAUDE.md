# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

ZXXT 는 사용자의 전신 사진에 옷을 입혀 보는 AI 가상 피팅 웹앱입니다 (Next.js 15.5 App Router · React 19 · TypeScript · Tailwind 4 · Supabase · FASHN Try-On API). 사용자·문서·코드 주석은 모두 한국어입니다. 설정·보안 규칙의 자세한 설명은 `README.md`, 테스트 안내는 `tests/TESTING.md`, 작업 기록은 `progress.md` 에 있습니다.

## 명령

앱 (저장소 루트, Node 20+):

```bash
npm install          # postinstall 이 MediaPipe WASM 을 public/mediapipe/ 로 복사 (git 제외 폴더)
npm run dev          # http://localhost:3000
npm run lint         # eslint
npx tsc --noEmit     # 타입 검사 (npm run build 에도 포함)
npm run build        # prebuild 에서 MediaPipe 복사 다시 실행
```

테스트 (`tests/` 는 별도 npm 패키지, Node 22+ 필요, psql·Chrome 등은 `tests/TESTING.md` 참고):

```bash
cd tests && npm install
npm run test:unit         # 보안 단위 테스트 (수 초)
npm run test:sql          # 임베디드 Postgres 로 마이그레이션·권한 검사
npm run test:integration  # 실서비스 모드 앱 + 가짜 Supabase(mock-supabase.mjs)·FASHN(mock-fashn.mjs), 약 20분
npm run test:dev          # 데모 API + 브라우저 E2E (일반 화면 수정 후)
npm run test:billing      # 사용량·정산·무료 체험 수정 후
npm test                  # 전체 35~45분 (배포 직전)
node run-all.mjs --only=unit,sql --skip-build   # 그룹 골라 실행, 앱 빌드 생략
```

개별 스크립트는 서비스가 떠 있을 때 직접 실행할 수 있습니다: `bash run-sb.sh fault-test.mjs`, `node api-test.mjs demo`. 결과는 `tests/results/summary.md` 에 PASS/FAIL/SKIP/BLOCKED 로 남습니다. 실제 FASHN 호출은 유료라 자동 테스트에 없습니다.

## 아키텍처

### 두 가지 실행 모드
- **데모 모드**: `NEXT_PUBLIC_SUPABASE_URL`/`ANON_KEY` 가 없으면 자동 (`src/lib/config.ts` 의 `isSupabaseConfigured`). 인증 없음, 데이터는 브라우저 IndexedDB. 유료 AI 는 기본 차단 (`DEMO_AI_ENABLED`).
- **실서비스 모드**: Supabase Auth + DB + 비공개 Storage. `src/middleware.ts` 가 보호 페이지를 `/auth` 로 보냄.
- 클라이언트 데이터 접근은 항상 `getRepo()` (`src/lib/data/index.ts`) 를 거칩니다. 같은 `Repo` 인터페이스(`repo.ts`)를 `local.ts`(데모)와 `supabase.ts`(실서비스)가 구현하므로, 데이터 기능을 바꿀 때는 두 구현을 함께 고쳐야 합니다.

### v1 / v2 기능 스위치
v1 은 "옷 고르기 → `/fitting` 사진 업로드 → AI 피팅 → `/history` 저장" 2D 동선만 보입니다. 3D 아바타·3D 피팅룸·GLB·코디·찜(v2)은 코드·DB·URL 을 그대로 두고 메뉴에서만 숨깁니다. `src/lib/features.ts` 의 `NEXT_PUBLIC_FEATURES` (빌드 시 결정, `all` 또는 쉼표 목록)로 켭니다. v2 코드는 삭제하지 말고 숨김 상태로 유지합니다.

### 서버 전용 코드 (`src/lib/server/`, `src/app/api/`)
- 비밀 키(`SUPABASE_SERVICE_ROLE_KEY`, `FASHN_API_KEY`, `CRON_SECRET`)는 서버 전용입니다. `NEXT_PUBLIC_` 접두사를 붙이면 브라우저로 노출됩니다.
- `/api/fitting/route.ts` 흐름: 사용 가능 여부(`ai-guard`) → 로그인 → 요청 크기 → 이미지 검증(`image-check`) → DB 에서 사용량 원자적 예약 → FASHN 호출(`fashn`) → 결과를 서버가 Storage 에 먼저 저장(`result-store`) → 정산. `maxDuration = 120` 안에서 단계별 시간 예산을 계산하니 시간 관련 값을 바꿀 때 주석의 예산 계산을 같이 맞춥니다.
- 사용량 예약·정산 RPC(`consume_ai_quota`, `record_ai_step`, `finish_ai_usage`)는 service_role 만 호출 가능 (`supabase-admin`). 정산 원칙: 실제 생성된 벌 수만 차감, 결과를 확인할 수 없으면 `unsettled` 로 두고 무료·성공 처리 경로를 만들지 않음.
- 실서비스 모드는 `Idempotency-Key` 필수(없으면 428, 같은 키 다른 내용이면 422). 같은 요청 재전송이 이중 과금되지 않아야 합니다.
- FASHN 결과 URL 다운로드는 `safe-fetch` (SSRF 방지: https·`FASHN_OUTPUT_HOSTS` 허용 목록·공인 IP 고정 연결·리다이렉트 불허)를 반드시 거칩니다.
- 로그는 `log.ts` 의 `logEvent` 로 남기며 키·토큰·서명 URL·이미지·이메일을 자동으로 가립니다. 운영 경보는 `AI_OPS_ALERT` 등 태그로 검색합니다 (README 4장 목록).
- 운영 API `/api/ops/{reconcile,maintenance,health}` 는 `Authorization: Bearer <CRON_SECRET>` 만 허용(`ops-auth`), `vercel.json` Cron 이 하루 1번 호출 (Vercel Hobby 제한). 동시 실행은 `ops_leases`(`lease.ts`)로 막습니다.
- 데이터 삭제·탈퇴는 `/api/account/delete` 만 처리 (`account-deletion`, `storage-purge`): '삭제 중' 잠금 → Storage 파일 전부 삭제·재확인 → DB·계정 삭제. 작업 토큰 + 90초 임대로 한 번에 한 작업만 진행합니다.

### DB (`supabase/migrations/`)
번호 순서대로 SQL Editor 에서 실행하며, 모든 파일은 다시 실행해도 안전해야 합니다(멱등). 새 변경은 기존 파일을 고치지 말고 다음 번호 파일로 추가하고, `tests/sqltest/` 의 재실행·업그레이드·권한 테스트로 확인합니다. 모든 테이블은 RLS 로 본인 데이터만, Storage 는 `<사용자 ID>/...` 경로의 비공개 버킷입니다. 한도 값은 `app_limits` 테이블에 있습니다 (무료 체험 `per_user_free_total`, 0012). README 의 마이그레이션 표는 0011 까지만 적혀 있으니 0012 가 있다는 점에 유의합니다.

### 그 밖
- 사진 관절 분석(`src/lib/pose.ts`, MediaPipe)은 브라우저에서만 실행되고 사진을 서버로 보내지 않습니다.
- 치수 결합 순서(`src/lib/body.ts`): 직접 측정 → 사진 추정 → 키 기반 평균 비율.
- UI 부품은 shadcn 방식(cva + tailwind-merge)으로 직접 작성한 `src/components/ui.tsx`. 디자인: 흰 바탕·검정·포인트 `#0055ff`.
- AI 결과 화면에는 "AI 생성 이미지 · 실제 핏 측정 아님" 고지를 유지합니다.
