# ZXXT — 너의 멋짐 미리보기

사기 전에 내 사진에 옷을 먼저 입혀 보는 AI 가상 피팅 웹앱.

### v1 MVP (기본): 2D AI 피팅 3단계
1. **옷 고르기** — 첫 화면/`/catalog` 에서 '입어보기'로 바로 선택 (샘플 옷 또는 내 옷장에 올린 실제 옷 사진)
2. **내 사진으로 AI 피팅** — `/fitting` 에서 개인정보 안내 확인 → 전신 사진 업로드(형식·크기 검사) → FASHN 으로 피팅. 아바타 불필요
3. **결과 저장** — 결과 다운로드·공유, '내 결과'(`/history`)에 저장·다시 보기

### v2 기능 (코드·DB 유지, 메뉴에서만 숨김)
3D 아바타(`/avatar`), 3D 피팅룸(`/fitting/3d`), 사진 관절 분석, GLB 의류 모델(`/models`), 코디(`/outfits`), 찜(`/likes`).
빌드할 때 `NEXT_PUBLIC_FEATURES=all`(또는 `avatar3d,outfits,models,likes` 중 필요한 것)을 주면 메뉴·화면에 다시 나타납니다 (`src/lib/features.ts`).
주소로 직접 들어가면 v1 에서도 작동합니다.

기술: Next.js 15 · React 19 · TypeScript · Tailwind CSS 4 · Three.js / React Three Fiber · Supabase · MediaPipe

---

## 1. 내 컴퓨터에서 실행하기

필요한 것: [Node.js](https://nodejs.org) **20 이상** (LTS 버전 설치)

```bash
npm install        # 처음 한 번만 — 필요한 부품 설치 (MediaPipe WASM 이 public/mediapipe/ 로 자동 복사됨)
npm run dev        # 개발 서버 실행 → http://localhost:3000
```

배포 전에 실제 서비스와 같은 방식으로 확인하려면:

```bash
npm run lint       # 코드 검사
npm run build      # 프로덕션 빌드 (타입 검사 포함)
npm start          # 빌드한 결과 실행 → http://localhost:3000
```

> 아무 설정 없이 실행하면 **데모 모드**로 동작합니다. 회원가입 없이 모든 화면을 써 볼 수 있고, 데이터는 그 브라우저에만 저장됩니다. 데모 모드에서 유료 AI 피팅은 기본으로 꺼져 있습니다.

## 2. 환경변수

`.env.example` 을 복사해 `.env.local` 로 이름을 바꾸고 값을 채웁니다. (Vercel 에서는 Project Settings → Environment Variables)

| 이름 | 공개 여부 | 필수 | 설명 |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | 브라우저 공개 | 실서비스 | Supabase → Project Settings → API → Project URL. 비우면 데모 모드 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 브라우저 공개 | 실서비스 | 같은 화면의 `anon` `public` 키. RLS 로 보호되므로 공개돼도 됨 |
| `SUPABASE_SERVICE_ROLE_KEY` | **서버 전용** | 실서비스 + AI 피팅 | 같은 화면의 `service_role` 키. AI 사용량 예약·정산을 서버만 하도록 쓰임. **없으면 AI 피팅이 안전하게 꺼짐** |
| `CRON_SECRET` | **서버 전용** | 운영 자동화 | 운영 API(`/api/ops/*`) 비밀값, 32자 이상 무작위. Vercel Cron 이 자동으로 보냄. **없으면 운영 API 전체가 닫힘** |
| `FASHN_API_KEY` | **서버 전용** | AI 피팅 | [app.fashn.ai](https://app.fashn.ai) 에서 발급 (유료 크레딧). 없으면 "엔진 미연결" 안내 |
| `AI_FITTING_ENABLED` | 서버 | 선택 | `false` 면 AI 피팅 전체 중단 (긴급 스위치). 기본 켜짐 |
| `AI_TIMEOUT_MS` | 서버 | 선택 | AI 단계 마감(ms, 요청 도착부터). 기본·최대 98000 (= 함수 제한 120초 − 여유 2초 − 결과 저장·정산 몫 20초) |
| `DEMO_AI_ENABLED` | 서버 | 선택 | 데모 모드에서 유료 AI 허용. 기본 `false`(차단). 시연할 때만 잠깐 `true` |
| `DEMO_AI_DAILY_LIMIT` / `DEMO_AI_PER_IP_DAILY` | 서버 | 선택 | 데모 허용 시 하루 전체 / IP 당 한도. 기본 20 / 3 (서버 인스턴스마다 따로 셈) |
| `DEMO_AI_UNKNOWN_IP_DAILY` | 서버 | 선택 | IP 를 확인할 수 없는 요청 **전체가 함께** 쓰는 하루 한도. 기본 = `DEMO_AI_PER_IP_DAILY` |
| `DEMO_AI_ACCEPT_PER_INSTANCE_LIMITS` | 서버 | 선택 | Vercel 에서 데모 AI 를 켜려면 `true` 필요 (데모 한도가 인스턴스마다 따로라 실제 최대가 한도 × 인스턴스 수임을 받아들인다는 뜻). 없으면 데모 AI 차단 |
| `TRUSTED_PROXY` | 서버 | 선택 | 데모 IP 제한에 쓸 클라이언트 IP 출처: `vercel`(Vercel 에서 기본) / `header` / `none`(그 밖의 기본 — 헤더를 믿지 않음) |
| `TRUSTED_IP_HEADER` | 서버 | `header` 일 때 | 앞단 프록시가 **항상 덮어쓰는** IP 헤더 이름 (예: `x-real-ip`). 클라이언트가 보낸 값을 그대로 넘기는 프록시라면 쓰지 말 것 |
| `FASHN_OUTPUT_HOSTS` | 서버 | 선택 | FASHN 결과 이미지를 내려받아도 되는 호스트(쉼표 구분, `host` 또는 `host:port`). 기본 `cdn.fashn.ai,media.fashn.ai` (FASHN 공식 문서의 결과 전달 도메인). FASHN 이 다른 도메인을 쓰기 시작하면 여기에 추가 |
| `NEXT_PUBLIC_POSE_MODEL_URL` | 브라우저 공개 | 선택 | 관절 인식 모델 주소. 비우면 구글 공식 저장소 |

> ⚠️ `SUPABASE_SERVICE_ROLE_KEY` · `FASHN_API_KEY` · `CRON_SECRET` 앞에는 **절대 `NEXT_PUBLIC_` 을 붙이지 마세요.** 붙이면 브라우저로 노출됩니다. service_role 키는 모든 보안 규칙(RLS)을 무시하는 관리자 키입니다.
>
> `FASHN_API_BASE`, `FASHN_OUTPUT_ALLOW_LOOPBACK_FOR_TESTS` 는 자동 테스트(가짜 서버)용입니다. 실서비스에서는 설정하지 마세요. (`FASHN_OUTPUT_ALLOW_LOOPBACK_FOR_TESTS` 는 Vercel 에서 자동으로 무시됨)

## 3. Supabase 연결하기

1. [supabase.com](https://supabase.com) 에서 새 프로젝트 만들기
2. 왼쪽 메뉴 **SQL Editor** 에서 `supabase/migrations/` 의 파일 **11개를 번호 순서대로** 하나씩 붙여넣고 **Run**

   | 파일 | 내용 |
   |---|---|
   | `0001_init.sql` | 기본 테이블 7개(profiles, avatars, body_measurements, clothing_items, fitting_sessions, fitting_results, saved_outfits) + 본인 데이터만 접근(RLS) + 가입 시 프로필 자동 생성 + 회원 탈퇴 함수 + 비공개 Storage 버킷 3개 |
   | `0002_ai_usage_limits.sql` | AI 사용량 표(`ai_usage`)와 한도 설정 표(`app_limits`: 사용자 하루 10회 / 월 100회 / 서비스 전체 하루 300회 기본값) |
   | `0003_photo_analysis.sql` | 치수별 신뢰도(`confidence`) 열 + 치수 출처 값 검사 |
   | `0004_garment_models.sql` | 내 옷 3D 모델(GLB) 버킷 `clothing-models` + Storage 정책에 포함 |
   | `0005_ai_usage_settlement.sql` | 사용량 정산: 실제 과금 수·결과 모름 수 분리, 단계 기록, 실패 반복 제한(`per_user_daily_failed`, 기본 8), 오래된 요청 'unsettled' 전환 |
   | `0006_photo_estimate_meta.sql` | 사진 추정값의 AI 원래 값·신뢰도·수정 여부(`photo_meta`) + 신뢰도 범위 검사 |
   | `0007_server_only_quota.sql` | **사용량 예약·정산을 서버 전용(service_role)으로 전환**, 사용자에게 민감한 열 숨김, 관리자 정산 검증·감사 기록(`ai_usage_audit`) |
   | `0008_ops_hardening.sql` | 멱등성(같은 요청 중복 과금 방지), 서비스 전체 월간 한도, FASHN 장애 차단기, 자동 대사·결과 복구·운영 보고 함수, 남의 행 연결 금지 검사, 서버 전용 데이터 삭제, 탈퇴는 서버 API 로만 |
   | `0009_integrity_hardening.sql` | **장애 상황 무결성**: 삭제 진행 중 잠금(`account_deletions`, 진행 중·탈퇴 완료 사용자의 업로드·DB 쓰기 차단), 같은 키 다른 요청 거부(`request_hash`), AI 결과 서버 저장(사용 기록당 결과 1건, 정해진 경로), 복구 응답 유실 대비 상태 조회, 운영 작업 동시 실행 방지(`ops_leases`) |
   | `0010_deletion_ownership.sql` | **삭제 작업 소유권**: 삭제마다 작업 토큰 + 임대 만료 시각. 토큰이 맞아야 갱신·완료·실패 표시 가능, 서버가 멈추면 임대가 끝난 뒤에만 이어받기. 진행 중인 탈퇴는 데이터 삭제 요청이 와도 탈퇴로 끝까지 진행, 탈퇴 완료는 Auth 계정이 실제로 없을 때만 기록 |
   | `0011_settlement_consistency.sql` | **단계 기록·정산 일치**: 최종 정산(`finish_ai_usage`)이 서버의 단계 결과를 함께 받아 빠진 기록만 채움(확정된 기록은 그대로) → 과금 수와 기록이 일치하고 결과 복구가 예약됨 |

   - 모든 파일은 다시 실행해도 안전합니다. 다시 실행할 때도 **0001부터 순서대로** 실행하세요 (중간 파일만 다시 실행하면 뒤 파일의 변경이 덮어써질 수 있음).
   - 한도는 **Table Editor → app_limits** 에서 숫자만 고치면 즉시 적용됩니다. `ai_enabled` 를 false 로 두면 AI 피팅 전체 중단.
3. **Authentication → URL Configuration**
   - Site URL: 내 주소 (예: `http://localhost:3000` 또는 배포 주소)
   - Redirect URLs: `http://localhost:3000/**` 와 배포 주소 `https://<내 도메인>/**` 추가 (가입 확인 메일 링크용)
4. **Project Settings → API** 에서 Project URL, `anon` 키, `service_role` 키를 `.env.local` 에 넣고 `npm run dev` 다시 실행
5. 가입 확인 메일이 기본으로 켜져 있습니다 (Authentication → Providers → Email). 가입 후 메일의 링크를 눌러야 로그인됩니다.

## 4. 보안·비용 보호 규칙 (AI 피팅)

- **누가 호출할 수 있나**: 실서비스 모드에서는 로그인한 사용자만. 서버가 쿠키 세션을 Supabase Auth 로 확인한 뒤 진행합니다.
- **사용량 예약·정산은 서버만**: `consume_ai_quota` · `record_ai_step` · `finish_ai_usage` 는 service_role 만 실행할 수 있습니다. 사용자는 Supabase REST 로 직접 호출할 수 없고, 예약 토큰은 서버 밖으로 나가지 않습니다. 사용자는 `get_ai_quota()`(본인 사용량 조회)만 호출할 수 있습니다.
- **정산 규칙**
  - 실제로 생성된 옷 벌 수만 차감. 일부만 생성되면 그때까지의 결과를 주고 생성된 만큼만 차감
  - 생성 0벌(요청 거부·생성 실패)이면 차감 없음
  - 생성은 끝났는데 결과를 못 받은 경우는 비용이 났으므로 차감
  - 시간 초과 등으로 결과를 확인할 수 없으면 일단 차감하고 '확인 중(unsettled)' — 관리자가 확인 후 조정
  - 생성 실패가 하루 `per_user_daily_failed`(기본 8회)에 이르면 그날은 차단 (무료 재시도 악용 방지)
- **같은 요청 중복 과금 방지(멱등성)**: 피팅룸이 요청마다 `Idempotency-Key` 를 보냅니다. 응답을 못 받아 다시 눌러도 서버는 이전 처리 결과만 알려 주고 다시 과금하지 않습니다.
  - 실서비스 모드에서는 **키가 없으면 거부(428)** — 키 없이는 재전송 때 이중 과금을 막을 수 없기 때문 (데모 모드는 선택)
  - 같은 키로 **다른 사진·옷·종류**를 보내면 이전 결과를 돌려주지 않고 **422 로 거부** (서버가 이미지 내용의 지문을 비교)
  - 키는 브라우저에 10분 동안 보관돼 **새로고침·재접속 뒤에도** 같은 키로 이어집니다 (저장소를 못 쓰면 메모리만)
- **결과는 서버가 먼저 저장**: AI 결과(부분 결과 포함)를 서버가 `fitting-results/<사용자>/ai-<사용 기록>.jpg` 에 저장하고 피팅 기록을 만든 뒤 응답합니다. 응답 도중 브라우저가 닫혀도 결과는 기록에 남고, 같은 키로 다시 보내면 `409` 와 저장된 기록 ID 를 돌려줍니다. 저장이 확인되지 않으면 '전달 안 됨'으로 정산돼 자동 복구가 같은 경로에 다시 저장합니다 (브라우저는 따로 저장하지 않아 기록이 두 번 생기지 않음)
- **FASHN 장애 차단기**: 최근 10분 동안 FASHN 연결·시간 초과·요청 과다·인증·크레딧 오류가 5건 이상이고 절반 이상이면, 5분 동안 새 요청을 FASHN 에 보내지 않고 바로 안내합니다 (`app_limits` 에서 조정).
- **비용 상한**: 사용자 하루·월, 서비스 전체 하루·월(`global_monthly`, 기본 6000회)
- **무료 체험 (0012)**: 사용자 1명이 평생 쓸 수 있는 AI 피팅 횟수 `app_limits.per_user_free_total`(기본 5, 옷 1벌 = 1). 실패해서 비용이 안 난 요청은 세지 않고, 같은 요청 재전송은 중복 차감 없이 '이미 처리됨'으로 응답. 다 쓰면 `429 QUOTA_FREE_TRIAL_USED` + 안내. `null` 로 바꾸면 무료 한도 없음(v2 유료 요금제용). 결제 기능은 없음
  - 한계: 탈퇴하면 사용 기록도 지워져 같은 이메일로 재가입하면 다시 체험할 수 있음 (막으려면 탈퇴자 이메일 지문 보관 등 별도 정책 필요)
- **이미지 검사 (입력)**: JPG/PNG/WEBP 만, 4MB 이하(받는 도중 4MB 를 넘으면 즉시 중단), 256~4096px, 파일 내용(매직 바이트)으로 형식 확인. 외부 주소는 거부하고 본인 Storage 폴더의 서명 URL 만 허용
  - data URL 은 **엄격하게 Base64 해독**(허용 문자·길이·패딩·표준 표기, 해독 전에 크기 계산) 후 검증. 선언한 형식(`data:image/png`, Content-Type)과 실제 파일 형식이 다르면 거부
  - 파일 구조 확인: 잘린 JPEG(끝 표시 없음), IEND 없는 PNG, 길이가 안 맞는 WEBP 거부. 픽셀 수 제한 (픽셀 단위 손상까지는 디코더 없이 확인 불가)
- **FASHN 결과 이미지**: 입력과 별도 기준(15MB, 64~8192px, 픽셀 4천만 이하)으로 같은 검증. 결과가 data URL 이어도 해독해서 검사
- **외부 결과 다운로드 (SSRF 방지)**: FASHN 이 결과를 주소로 줄 때만 서버가 내려받으며
  - https 만, `FASHN_OUTPUT_HOSTS` 허용 목록의 호스트·포트만, IP 숫자 주소·사용자정보(`user@`)·역슬래시·공백 등 우회 표기 거부
  - DNS 결과의 **모든** 주소가 공인 IP 여야 함 (localhost·사설·루프백·링크로컬·CGNAT·멀티캐스트·문서용·IPv6 ULA/링크로컬·IPv4 를 품은 IPv6 등 차단)
  - 검사한 IP 로 **고정 연결**(연결 때 DNS 를 다시 묻지 않음 → DNS rebinding 차단), 인증서는 원래 호스트 이름으로 확인
  - 리다이렉트(3xx)는 따라가지 않고 실패, 시간 제한(요청 마감 안에서), 크기 제한(선언 크기 + 받는 도중 15MB 넘으면 즉시 끊음)
  - 실패해도 생성은 끝났으므로 비용은 '발생'으로 정산하고 자동 복구가 같은 규칙으로 다시 시도
- **실행 시간 예산**: 요청 도착부터 AI 단계 마감(기본 98초) → 정리 몫(결과 다운로드 여유 5초 + 저장·정산) → 함수 제한 120초. 새 옷을 보내기 전 남은 시간을 확인해 부족하면 보내지 않음(비용 없음). 상태 조회·다운로드·정산 재시도도 마감을 넘기지 않음. 이미 보낸 작업이 마감에 걸리면 '실패'가 아니라 '확인 중'으로 남겨 자동 대사가 판단
- **단계 기록과 정산 일치 (0011)**: '완료' 단계 기록이 일시 오류로 빠져도 최종 정산 때 서버가 아는 결과로 채워(확정된 DB 기록은 바꾸지 않음) 과금 수와 단계 기록이 일치하고 결과 복구도 예약됨
- **데모 모드**: 유료 AI 호출 기본 차단. `DEMO_AI_ENABLED=true` 일 때만 IP·전체 한도 안에서 허용
  - IP 는 **신뢰할 수 있는 프록시가 덮어쓴 값만** 사용 (`TRUSTED_PROXY`). Vercel 은 x-forwarded-for 를 덮어써 위조가 전달되지 않음(Vercel 공식 문서). 그 밖의 환경 기본값은 '헤더 불신' → 모든 요청이 'IP 확인 불가' 한 묶음으로 함께 제한 (헤더를 바꿔 가며 우회 불가). IPv6 는 /64 단위로 묶음
  - 한계: 메모리에 세므로 서버 인스턴스마다 따로이고 재시작하면 초기화. 그래서 Vercel 에서는 `DEMO_AI_ACCEPT_PER_INSTANCE_LIMITS=true` 가 없으면 데모 AI 를 켜지 않음. 정확한 전역 한도가 필요하면 실서비스 모드(DB 에서 원자적으로 예약). 공유 저장소(Redis 등)로 데모 한도를 묶는 것은 추가 인프라가 필요해 선택 사항으로 남김
- **긴급 차단**: 환경변수 `AI_FITTING_ENABLED=false` 또는 DB `app_limits.ai_enabled = false`

### 관리자: '확인 중(unsettled)' 사용량 정리

SQL Editor 는 관리자 권한으로 실행되므로 아래 명령을 바로 쓸 수 있습니다.

1. 확인할 목록: `select * from ai_usage_review;` (FASHN 작업 ID 는 `jobs` 열)
2. FASHN 대시보드에서 작업 ID 로 실제 과금 여부 확인
3. 정산:
   ```sql
   select admin_resolve_ai_usage('<요청 id>', 'partial', <실제 과금 벌 수>, <크레딧>, '확인 근거 메모');
   ```
   - 상태는 `succeeded`(전부 과금) / `partial`(일부) / `failed`(0) 중 하나
   - **거부되는 경우**: 기록상 완료된 작업 수(또는 서버가 확정한 과금 수)보다 적게 정산, 예약 수보다 많이 정산, 상태와 과금 수가 맞지 않음(succeeded 인데 일부만, partial 인데 0 또는 전부, failed 인데 1 이상), 메모 5자 미만, 이미 정산된 요청, 5분이 안 된 진행 중 요청
   - 정산할 때마다 변경 전/후가 `ai_usage_audit` 에 기록됩니다
4. 서버 로그에서 `AI_SETTLEMENT_FAILED` · `AI_STEP_RECORD_FAILED` 를 검색하면 DB 에 못 남긴 기록을 찾을 수 있습니다

### 자동 운영 (대사·복구·정리·보고)

`vercel.json` 에 등록된 Vercel Cron 이 운영 API 를 부릅니다. 모든 운영 API 는 `Authorization: Bearer <CRON_SECRET>` 이 맞아야만 실행되고, 로그인 쿠키·Supabase 키로는 통과하지 않습니다.

| API | 하는 일 | 위험한 처리는? |
|---|---|---|
| `/api/ops/reconcile` | ① 5분 넘게 멈춘 요청을 `unsettled` 로 전환 ② '결과 모름' 단계를 FASHN 에 직접 조회해 **FASHN 이 완료/실패라고 확인해 준 것만** 정산 ③ 과금됐지만 사용자에게 전달 못 한 결과를 다시 받아 피팅 기록에 복구 ④ 운영 보고 | 확인이 안 되는 작업은 바꾸지 않고 시도 횟수만 쌓음 → 12회 넘으면 `needs_admin`(관리자 검토)으로 넘김. 무료·성공 처리 경로 없음. 복구는 정해진 경로에 덮어쓰고 DB 응답이 끊기면 상태를 조회해 확인 — **업로드한 파일을 지우지 않음**. 동시에 여러 번 불려도 한 번만 실행(`ops_leases`) |
| `/api/ops/maintenance` | ① 서버 중단으로 멈춘 데이터 삭제·탈퇴 이어서 끝내기 ② DB 가 참조하지 않는 24시간 넘은 파일과 탈퇴한 사용자 폴더 삭제 ③ 기록된 AI 결과 파일이 실제로 있는지 점검(없으면 복구 재예약 + `RESULT_FILE_MISSING` 경보) ④ 7일 지난 탈퇴 기록 정리. `?dryRun=1` 이면 개수만 보고 | 방금 올린(덮어쓴) 파일·사용 중인 파일·진행 중·복구 대기 결과 경로는 건드리지 않음 |
| `/api/ops/health` | 지난 1시간 요청·실패율, FASHN 장애, 미정산 적체, 멈춘 작업, 사용량 급증, 한도 80% 경보 | 읽기만 함 |

- **Vercel Hobby 요금제는 Cron 을 하루 1번만** 실행할 수 있어 기본값은 하루 1번(새벽 3시대, 한국 시간)입니다. Pro 요금제라면 `vercel.json` 의 `schedule` 을 `*/10 * * * *` 처럼 바꾸면 10분마다 대사합니다. 직접 실행: `curl -H "Authorization: Bearer $CRON_SECRET" https://<도메인>/api/ops/reconcile`
- 경보는 서버 로그에 `AI_OPS_ALERT` 로 남습니다 (Vercel → Logs 에서 검색). 그 밖의 로그 태그: `AI_SETTLEMENT_FAILED`, `AI_STEP_RECORD_FAILED`, `RECONCILE_NEEDS_ADMIN`, `RECOVERY_GAVE_UP`, `ACCOUNT_DELETE_FAILED`, `RESULT_STORE_AMBIGUOUS`, `RESULT_FILE_MISSING`, `AI_RESULT_SERVER_SAVE_FAILED`, `ACCOUNT_DELETE_LEASE_LOST`, `ACCOUNT_DELETE_CONTINUING`, `ACCOUNT_DELETE_SCOPE_WIDENED`, `ACCOUNT_DELETE_FINISH_FAILED`
- 서버 로그는 기록 전에 키·토큰·서명 URL·사진 데이터·이메일을 자동으로 가립니다 (`src/lib/server/log.ts`)
- 관리자 검토 목록: `select * from ai_usage where needs_admin or status = 'unsettled';` → 위 '관리자 정산' 방법으로 처리 (정산하면 `needs_admin` 해제)

## 5. 개인정보 처리 (사진·치수)

| 데이터 | 어디에 | 누가 볼 수 있나 | 언제 지워지나 |
|---|---|---|---|
| 전신 사진·옷 사진·피팅 결과·GLB | Supabase Storage 비공개 버킷 `<사용자 ID>/...` (공개 URL 없음, 1시간짜리 서명 URL 로만 표시) | 본인만 (Storage 정책) | 사용자가 삭제할 때, 사진을 바꿀 때(옛 사진), 데이터 삭제·탈퇴 때. 남은 파일은 정기 정리가 삭제 |
| 신체 치수·신뢰도 | `body_measurements` | 본인만 (RLS) | 데이터 삭제·탈퇴 때 |
| AI 사용 기록 | `ai_usage` (사진·치수 없음, 횟수·상태·FASHN 작업 ID) | 본인은 안전한 열만, 나머지는 서버 | 탈퇴 때. '데이터 삭제'로는 지워지지 않음(한도 우회 방지) |
| 사진 관절 분석 | 브라우저 안에서만 계산 (사진을 서버로 보내지 않음) | — | 저장하지 않음 (결과 치수만 사용자가 적용하면 저장) |
| **FASHN 으로 보내는 것** | AI 피팅을 누를 때만: 전신 사진 1장 + 옷 이미지 (서버가 검사 후 전달) | FASHN | FASHN 쪽 보관 기간은 **FASHN 약관·개인정보 정책**에 따름 (ZXXT 가 통제할 수 없음 — 서비스 약관에 고지 필요) |
| **v1 피팅 화면에서 올린 사진** | 브라우저 메모리에만 (저장소에 안 남김) → AI 피팅 요청 때 서버를 거쳐 FASHN 으로 전달. ZXXT 서버·Storage 에는 저장하지 않음 | — | 화면을 닫으면 사라짐. 결과 이미지만 '내 결과'에 저장 |

- **데이터 삭제·회원 탈퇴는 서버 API(`/api/account/delete`)가 처리**: Storage 파일을 모두 지우고 '남은 파일이 없는지' 확인한 뒤에만 DB 기록·계정을 지웁니다. 파일 삭제가 실패하면 아무것도 지우지 않고 다시 시도하도록 안내합니다.
  - 시작하는 순간 **'삭제 중'으로 표시**해 그 사용자의 새 업로드·DB 쓰기·AI 예약을 DB/Storage 정책에서 막습니다. 같은 사용자의 두 번째 삭제 요청은 `409`
  - 폴더 깊이와 관계없이 끝까지 탐색(한계: 32단계·20만 개 — 넘으면 **오류로 멈춤**, 조용히 성공 처리하지 않음). 삭제 후 다시 탐색해 0개가 될 때까지 최대 3번 반복하고, 마지막에 한 번 더 확인합니다
  - 탈퇴가 끝나면 '탈퇴 완료' 기록이 7일 동안 남아, 아직 만료되지 않은 옛 로그인 토큰으로 파일을 올리는 것도 막습니다
  - 처리 중 서버가 멈추면 '삭제 중' 상태가 남아 사용자는 계속 잠기고, 운영 점검(`/api/ops/maintenance`)이 이어서 끝냅니다
  - **한 번에 한 작업만**: 삭제 작업은 시작할 때 작업 토큰과 90초짜리 임대를 받고, 파일 목록 한 페이지·삭제 한 묶음마다(최소 15초 간격) 임대를 갱신합니다. 그래서 2분 넘게 걸리는 대량 삭제 중에도 두 번째 요청은 `409` 로 거절됩니다. 다른 작업이 이어받으면 원래 작업은 다음 갱신 때 멈추고, 완료·실패 표시도 하지 못합니다
  - **삭제 범위는 DB 가 정한 값으로**: 진행 중(또는 서버 중단으로 멈춘) 탈퇴가 있으면 '데이터 삭제' 요청도 탈퇴로 끝까지 진행하고, 응답에 실제 범위(`scope`)와 요청한 범위(`requestedScope`)를 함께 알려 줍니다 (화면은 로그아웃 후 안내). 이전 탈퇴가 '실패'로 끝났다면 계정은 그대로이므로 새로 고른 범위를 따릅니다
  - **함수 제한 시간 대비**: 삭제 API 는 90초(제한 120초), 운영 점검은 150초(제한 300초) 예산을 넘기면 스스로 멈추고 임대를 바로 풉니다(`202 DELETE_CONTINUING`). 다시 누르거나 다음 운영 점검이 곧바로 이어받습니다. Vercel 이 함수를 강제로 끝내도 임대(90초)가 끝나면 이어받을 수 있습니다
  - Vercel Hobby 는 운영 점검이 하루 1번이라, 사용자가 다시 누르지 않으면 중단된 삭제가 최대 하루 뒤에 끝날 수 있습니다 (그동안 업로드·변경은 계속 막힘)

## 6. 사진 관절 분석 (MediaPipe Pose)

- 브라우저 안에서 실행되고 분석을 위해 사진을 서버로 보내지 않습니다.
- WASM 은 `npm install`(그리고 `npm run build` 직전)에 `public/mediapipe/` 로 자동 복사됩니다. 이 폴더는 git 에 올리지 않습니다.
- 모델 파일은 기본으로 구글 공식 주소에서 받습니다. 직접 호스팅하려면 공식 `pose_landmarker_lite.task` 를 `public/models/` 에 넣고 `NEXT_PUBLIC_POSE_MODEL_URL=/models/pose_landmarker_lite.task` 로 지정하세요.
- 치수 결합 순서: 직접 측정 → 사진 추정(분석 패널에서 적용한 항목) → 키 기반 평균 비율. 사진 추정값은 숫자를 고쳐도 '사진 추정'으로 남고 신뢰도는 AI 원래 값을 그대로 표시합니다.

## 7. 배포 (Vercel)

1. 이 폴더를 GitHub 저장소에 올리기 (`.env.local` 은 올라가지 않음)
2. [vercel.com](https://vercel.com) → New Project → 저장소 선택 (Framework: Next.js 자동 인식)
3. Environment Variables 에 2장의 값 입력 — 최소 `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `FASHN_API_KEY`, `CRON_SECRET` → Deploy (`vercel.json` 의 Cron 이 자동 등록됨)
4. 배포 주소를 Supabase 의 Site URL·Redirect URLs 에 등록
5. `NEXT_PUBLIC_` 으로 시작하는 값은 빌드할 때 코드에 들어가므로, 바꾼 뒤에는 **다시 배포**해야 적용됩니다

## 8. 테스트

테스트는 이 저장소의 `tests/` 폴더에 있습니다. `cd tests` → `npm install` → `npm test`.
자세한 준비물·개별 명령·결과 읽는 법은 `tests/TESTING.md` 를 보세요.

| 명령 | 내용 |
|---|---|
| `npm test` | 전체 (단위 → SQL → 모의 서버 통합 → 데모 → 브라우저 E2E → 실제 연동(선택)) |
| `npm run test:unit` | 보안 단위 테스트 (SSRF·이미지 검증·IP 제한) |
| `npm run test:sql` | 마이그레이션 반복 실행·업그레이드·권한 |
| `npm run test:integration` | 실서비스 모드 + 가짜 Supabase·FASHN (정산·장애·삭제·보안) |
| `npm run test:e2e` | 헤드리스 Chrome 화면 테스트 (v1 핵심 동선 모바일 우선 → `NEXT_PUBLIC_FEATURES=all` 로 다시 빌드해 v2 기능 회귀) |
| `npm run test:real` | 실제 Supabase 읽기 전용 권한 확인 (`REAL_SUPABASE_URL`·`REAL_SUPABASE_ANON_KEY` 필요) |

결과는 PASS / FAIL / SKIP(제외) / BLOCKED(전제조건 없음)로 나뉘고 `results/summary.md` 에 남습니다.
실제 FASHN 호출은 비용이 들어 자동 테스트에 넣지 않았습니다.

## 폴더 구조

```
src/
  app/                    페이지 (랜딩, auth, mypage, avatar/new·edit, catalog, fitting, outfits, history, settings, models)
  app/api/fitting         AI 피팅 서버 API (키는 서버에서만 사용)
  app/api/status          연결 상태 확인 (true/false 와 사유만 응답)
  components/three        3D 아바타·간이 의류·GLB 정렬 (React Three Fiber)
  components/avatar       치수 입력 부품, 사진 관절 분석 패널
  lib/data                저장소: supabase.ts(실서비스) / local.ts(데모)
  lib/body.ts             치수 추정·결합·핏 계산
  lib/catalog.ts          샘플 카탈로그 (가짜 데이터)
  lib/pose.ts             MediaPipe 관절 분석 → 치수 추정 + 신뢰도
  app/api/ops            운영 API: reconcile(대사·복구), maintenance(파일 정리), health(운영 보고) — CRON_SECRET 필요
  app/api/account/delete  데이터 삭제·회원 탈퇴 (Storage 먼저, 확인 후 DB·계정)
  lib/server/             서버 전용: 이미지 검증(image-check), AI 사용량 보호(ai-guard), FASHN 호출(fashn),
                          service_role 클라이언트(supabase-admin), 대사·복구(reconcile), 파일 삭제·정리(storage-purge),
                          운영 API 인증(ops-auth), 로그 가림(log), AI 결과 저장(result-store),
                          삭제 실행·소유권·이어서 끝내기(account-deletion), 운영 작업 동시 실행 방지(lease),
                          외부 결과 안전 다운로드·SSRF 방지(safe-fetch)
  middleware.ts           로그인 필요한 페이지 보호 (실서비스 모드)
public/models             샘플 GLB 2종 (scripts/make-sample-glb.mjs 로 생성)
scripts/                  copy-mediapipe.mjs, make-sample-glb.mjs
supabase/migrations       DB 구조 SQL 0001~0011
vercel.json               Vercel Cron (자동 대사·파일 정리)
docs/cloth-simulation.md  천 시뮬레이션 도입 검토
progress.md               개발 진행 기록
```
