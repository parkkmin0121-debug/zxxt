# ZXXT 테스트 안내

## 폴더 배치
```
zxxt/           저장소 루트 = 앱 (ZXXT_APP_DIR 로 다른 위치 지정 가능)
  tests/        이 폴더
```
경로는 모두 이 폴더 기준 상대 경로이거나 환경변수로 바꿀 수 있습니다 (`lib/paths.mjs`, `sqltest/*.sh`).

## 준비
| 필요 | 확인·설치 |
|---|---|
| Node.js 22 이상 | `node -v` (단위 테스트가 Node 22 의 TypeScript 실행 기능 사용) |
| psql, curl, bash, timeout | 리눅스/맥 기본 또는 패키지 설치 |
| 앱 의존성 | `cd .. && npm install` |
| 테스트 의존성 | `npm install` (embedded-postgres, pg, puppeteer-core) |
| Chrome/Chromium (E2E 만) | `/usr/bin/google-chrome` 또는 `CHROME_PATH=...` |
| 자세 인식 테스트 모델 (pose E2E 만) | `npm run fetch-test-model` (npm 에서 내려받음, 앱에는 포함 안 됨) |

포트: Postgres 54329, 가짜 Supabase 4020, 가짜 FASHN 4010(+결과 https 4011), 앱 3000. 실행기가 자동으로 띄우고 끕니다.

## 실행
| 명령 | 내용 | 걸리는 시간(참고) |
|---|---|---|
| `npm test` | 전체 | 약 35~45분 |
| `npm run test:unit` | 보안 단위 테스트 (SSRF·이미지 검증·IP 제한) | 수 초 |
| `npm run test:sql` | 마이그레이션 3회 재실행, SQL 테스트 5종, 기존 DB 업그레이드, 함수 권한 | 1~2분 |
| `npm run test:integration` | 실서비스 모드 앱 + 가짜 Supabase·FASHN: API 보안, 정산, 운영, 보안·정산 통합, 장애 주입, 삭제 동시성 | 약 20분 |
| `npm run test:demo` | 데모 모드 API (유료 차단, IP 제한) | 1~2분 |
| `npm run test:e2e` | 헤드리스 Chrome 화면 테스트 | 3~5분 |
| `npm run test:real` | 실제 Supabase 읽기 전용 권한 확인 (선택) | 수 초 |

개별 스크립트를 직접 돌릴 수도 있습니다 (서비스가 이미 떠 있어야 함): `bash run-sb.sh fault-test.mjs`, `node api-test.mjs demo` 등.
`--skip-build` 를 주면 앱 빌드를 생략합니다.

## 결과 읽기
`results/summary.md`, `results/summary.json`, 테스트별 로그 `results/*.log`.

| 표시 | 뜻 |
|---|---|
| PASS | 실행했고 모두 통과 |
| FAIL | 실행했고 하나 이상 실패 (종료 코드 1) |
| SKIP | `--only` 로 제외 |
| BLOCKED | 전제조건이 없어 실행할 수 없음 — 비고에 원인 |

## 테스트 분류
| 분류 | 파일 | 외부 서비스 |
|---|---|---|
| 단위 | `unit/security.test.mjs` | 없음 (로컬 https 서버·가짜 DNS 응답) |
| SQL | `sqltest/test-*.sql`, `fresh.sh`, `upgrade-test.sh` | 임베디드 Postgres + Supabase 흉내(stub.sql) |
| 모의 서버 통합 | `api-test.mjs`, `settle-test.mjs`, `ops-test.mjs`, `security-api-test.mjs`, `fault-test.mjs`, `deletion-test.mjs` | 가짜 Supabase(`mock-supabase.mjs`, 실제 Postgres 함수·권한 사용), 가짜 FASHN(`mock-fashn.mjs`) |
| 브라우저 E2E | `e2e.mjs`, `pose-test2.mjs`, `glb-test.mjs` | 없음 (데모 모드) |
| 실제 서비스 통합 | `real/supabase-readonly.mjs` | 실제 Supabase (읽기 전용) |

## 환경변수
| 이름 | 용도 |
|---|---|
| `ZXXT_APP_DIR` | 앱 폴더 (기본 `..` = 저장소 루트) |
| `ZXXT_SHOTS_DIR` | 화면 캡처 폴더 (기본 `./shots`) |
| `ZXXT_PG_DIR` | 임베디드 Postgres 데이터 폴더 (기본 OS 임시 폴더) |
| `CHROME_PATH` | Chrome 실행 파일 |
| `REAL_SUPABASE_URL`, `REAL_SUPABASE_ANON_KEY` | 실제 Supabase 읽기 전용 확인 (anon 키만. service_role 키를 넣으면 스스로 거부) |

테스트에는 실제 API 키·실제 사용자 데이터가 들어가지 않습니다. 가짜 키(`test-key`, `service-key`)는 가짜 서버에서만 통합니다.
운영 API 비밀값(CRON_SECRET)은 실행할 때마다 무작위로 만듭니다.

## 실제 FASHN
비용이 발생하므로 자동 테스트에 넣지 않았습니다(BLOCKED 로 표시). 직접 확인하려면 실서비스 환경에서 로그인 후 AI 피팅 1회를 실행하고,
`ai_usage` 의 `units_charged`·`jobs` 와 `fitting_results` 가 기대대로 남는지, 서버 로그에 `AI_OUTPUT`/`UnsafeUrl` 오류가 없는지 확인하세요.
결과가 URL 로 오는 경우(현재는 `return_base64: true` 라 보통 data URL) 호스트가 `FASHN_OUTPUT_HOSTS` 허용 목록에 있어야 합니다.

## 알려진 한계
- GLB 화면 테스트는 헤드리스 Chrome 의 IndexedDB 가 가끔 응답하지 않아 멈출 수 있습니다(앱 수정 전 버전에서도 재현). 실행기가 최대 2번 다시 실행하고 그 사실을 결과에 적습니다.
- 가짜 Supabase 는 PostgREST·Storage·Auth 의 일부만 흉내 냅니다. 실제 서비스의 모든 동작을 보장하지 않습니다.

## 언제 어떤 테스트를 돌리나 (v1 MVP 기준)

| 바꾼 것 | 돌릴 테스트 |
|---|---|
| 일반 화면·기능 | `npm run test:dev` (데모 API 테스트 `api-test.mjs` + 브라우저 E2E `e2e.mjs`·`e2e-v2.mjs`) |
| DB·인증·권한 | `npm run test:sql` + `npm run test:integration` 의 보안(security-api) |
| 사용량·정산·무료 체험 | `npm run test:billing` (SQL `test-settlement`·`test-free-trial` + 통합 `api-sb`·`settle`·`fault`) |
| Storage·탈퇴 | `npm run test:integration` (deletion) + SQL `test-ownership` |
| 배포 직전 | `npm test` (전체) |

- `e2e.mjs` = v1 핵심 동선(모바일 390px 우선): 첫 화면 옷 선택 → 사진 업로드(형식·해상도 검사) → 실패·재시도 → 성공 → 실제 다운로드 파일 → 내 결과 → 체험 한도 안내 → PC 검색·정렬·필터 → 격리된 3D 화면이 주소로는 살아 있는지
- `e2e-v2.mjs` = `NEXT_PUBLIC_FEATURES=all` 로 다시 빌드한 앱에서 3D 아바타·3D 피팅룸·찜·코디 회귀
