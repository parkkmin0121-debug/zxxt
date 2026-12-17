# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 작업 규칙 (사용자 요청)

- 사용자는 코딩이 익숙하지 않다. 모든 설명은 쉬운 한국어로 쓰고, 영어 개발 용어가 꼭 필요하면 한글 뜻과 함께 짧게 풀어 쓴다.
- 요청한 기능과 꼭 필요한 부분만 수정한다. 시키지 않은 구조 변경이나 파일 정리는 먼저 물어본다.
- 여러 파일을 수정하거나 큰 작업을 할 때는 바로 코드를 바꾸지 말고, 단계별 계획을 먼저 보여 주고 승인을 받은 뒤 진행한다.
- 코드를 작성·수정하면 직접 해 볼 수 있는 확인 방법(명령어 등)과 그 결과를 쉬운 말로 함께 알려 준다.
- 유료 외부 서비스(FASHN 등)는 사용자가 결정하기 전까지 연결하거나 키를 넣지 않는다. 무료 요금제(Vercel Hobby, Supabase Free) 기준으로 작업한다.
- 작업이 끝나면 `progress.md` 에 날짜별로 한 일·테스트 결과를 덧붙이는 것이 이 저장소의 관례다.

## 명령어

앱 (저장소 루트, Node 20 이상):

```bash
npm install      # 설치. postinstall 이 MediaPipe WASM 을 public/mediapipe/ 로 복사 (git 에 안 올림)
npm run dev      # 개발 서버 http://localhost:3000
npm run lint     # ESLint (tests/ 는 검사 제외). 기존 경고 2개 있음
npx tsc --noEmit # 타입 검사만
npm run build    # 프로덕션 빌드 (prebuild 에서 MediaPipe 다시 복사)
```

테스트는 별도 패키지 `tests/` (Node 22 이상, psql·curl 필요, E2E 는 Chrome 필요). 자세한 내용은 `tests/TESTING.md`.

```bash
cd tests && npm install
npm run test:unit          # 보안 단위 테스트 (수 초)
npm run test:sql           # 마이그레이션·SQL 테스트 (임베디드 Postgres, 1~2분)
npm run test:integration   # 실서비스 모드 + 가짜 Supabase/FASHN (약 20분)
npm run test:demo          # 데모 모드 API
npm run test:e2e           # 헤드리스 Chrome (v1 동선, 그다음 NEXT_PUBLIC_FEATURES=all 로 다시 빌드해 v2)
npm test                   # 전체 (35~45분)
node run-all.mjs --only=unit,sql --skip-build   # 그룹 골라 실행, 빌드 생략
bash run-sb.sh fault-test.mjs                   # 통합 스크립트 하나만 (서비스가 이미 떠 있어야 함)
```

결과는 `tests/results/summary.md` 에 PASS / FAIL / SKIP / BLOCKED 로 남는다. 실제 FASHN 호출은 비용 때문에 자동 테스트에 없다.

## 큰 그림

Next.js 15 (App Router) · React 19 · TypeScript · Tailwind 4 · Supabase · FASHN API(AI 피팅). 경로 별칭 `@/` = `src/`.

**두 가지 실행 모드** (`src/lib/config.ts` 의 `isSupabaseConfigured`):
- **데모 모드**: Supabase 환경변수가 없으면 자동. 데이터는 브라우저 IndexedDB(`src/lib/data/local.ts`)에 저장, 유료 AI 는 기본 차단(`DEMO_AI_ENABLED`).
- **실서비스 모드**: `src/lib/data/supabase.ts`. 화면 코드는 둘 다 `getRepo()`(`src/lib/data/index.ts`)가 돌려주는 같은 `Repo` 인터페이스(`repo.ts`)만 쓴다. 데이터 기능을 바꾸면 `local.ts` 와 `supabase.ts` 를 함께 맞춰야 한다.

**v1 / v2 기능 스위치** (`src/lib/features.ts`, 빌드 때 `NEXT_PUBLIC_FEATURES`): 기본은 v1(옷 고르기 → `/fitting` 사진 업로드·동의 → AI 피팅 → `/history` 저장). 3D 아바타(`/avatar`, `/fitting/3d`), GLB(`/models`), 코디(`/outfits`), 찜(`/likes`)은 코드·DB 를 그대로 두고 메뉴에서만 숨긴다. 지우지 말 것. v1 핵심 화면은 three.js 를 불러오지 않아야 한다(E2E 가 확인).

**서버 쪽 AI 피팅 흐름** (`src/app/api/fitting/route.ts` + `src/lib/server/*`, 모두 `server-only`):
- `ai-guard.ts` 가 로그인·한도를 확인하고 DB 함수 `consume_ai_quota` 로 사용량을 예약 → `fashn.ts` 가 FASHN 호출 → `result-store.ts` 가 결과를 Storage 에 먼저 저장 → `finish_ai_usage` 로 정산. 예약·정산 함수는 service_role(`supabase-admin.ts`)만 실행 가능.
- 실서비스 모드는 `Idempotency-Key` 헤더 필수(없으면 428, 같은 키에 다른 내용이면 422). 중복 과금 방지 장치이므로 우회하지 말 것.
- 이미지 검증은 `image-check.ts`, FASHN 결과 다운로드는 SSRF 방지가 들어간 `safe-fetch.ts`, 로그는 민감 정보를 가리는 `log.ts` 를 거친다.
- 시간 예산: 함수 제한 120초 안에서 AI 단계 마감 기본 98초(`AI_TIMEOUT_MS`). 확인 못 한 작업은 실패가 아니라 `unsettled` 로 남긴다.

**운영 API** (`src/app/api/ops/{reconcile,maintenance,health}`): `CRON_SECRET` Bearer 토큰으로만 열림. `vercel.json` Cron 이 하루 1번 호출(Hobby 제한). 대사·결과 복구·파일 정리·멈춘 계정 삭제 이어받기. 동시 실행은 `lease.ts`(`ops_leases`)로 막는다.

**계정·데이터 삭제** (`/api/account/delete`, `account-deletion.ts`, `storage-purge.ts`): Storage 파일을 먼저 다 지우고 확인한 뒤에만 DB·계정을 지운다. 삭제 중에는 작업 토큰·임대로 잠그고, 그 사용자의 업로드·쓰기를 DB 정책에서 막는다.

**DB** (`supabase/migrations/0001~0012`): Supabase SQL Editor 에서 번호 순서대로 실행하며 모두 다시 실행해도 안전해야 한다(SQL 테스트가 3번 반복 실행으로 확인). 스키마를 바꿀 때는 기존 파일을 고치지 말고 새 번호 파일을 추가하고, `tests/sqltest/` 테스트와 업그레이드 테스트도 함께 맞춘다. 한도 값은 `app_limits` 테이블에 있다. (README 표에는 0011 까지만 적혀 있고 0012 무료 체험은 4장에 설명돼 있다.)

**그 밖에**: `src/middleware.ts` 가 실서비스 모드에서 로그인 필요한 페이지를 보호한다. 샘플 옷 데이터는 `src/lib/catalog.ts`. 디자인은 흰 바탕·검정·포인트 색 `#0055ff`.

## 환경변수

전체 목록과 설명은 `README.md` 2장과 `.env.example`. `SUPABASE_SERVICE_ROLE_KEY`, `FASHN_API_KEY`, `CRON_SECRET` 은 서버 전용이라 `NEXT_PUBLIC_` 을 붙이면 안 된다. `FASHN_API_BASE`, `FASHN_OUTPUT_ALLOW_LOOPBACK_FOR_TESTS` 는 테스트(가짜 서버) 전용.
