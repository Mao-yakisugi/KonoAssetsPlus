# KonoAsset+Plus & KonoAsset-Ext (`v0.1.0-beta.1`)

[日本語](../README.md) | [English](README.en.md) | **한국어** | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md)

원본 [KonoAsset](https://github.com/siloneco/KonoAsset)(MIT License) 환경에 **비파괴 방식으로 추가·병행 사용할 수 있는** 비공식 확장·개선 프로젝트입니다.  
원본 앱 본체·설정·어셋 메타데이터 형식(`metadata/*.json` v3)을 변경하지 않고 박스 관리, 버전 비의존 Discord 공유 코드, 로컬 브리지, 브라우저 확장, 내장 MCP 허브, 플러그인 시스템을 추가합니다.

> **📘 처음 사용하시는 분을 위한 상세 설정 가이드**  
> 초기 설정, 원본과의 공존/저장 위치 전환, 브라우저 확장 및 API 토큰, 박스 공유, R-18 필터, 외부 AI(MCP) 연동, PC 이사 백업, 문제 해결은 **[설정 및 사용 가이드 (한국어)](SETUP_GUIDE.ko.md)**를 참고하세요.

---

## β 테스트 버전 (`v0.1.0-beta.1`) 안내

- 현재 베타 테스트 버전입니다. 원본 데이터와 공유하거나 테스트하기 전에 반드시 원본 폴더의 **백업을 다른 위치에 생성**하세요.
- `KonoAsset-Ext`(로컬 브리지)를 소스로 실행하려면 **Python 3(표준 라이브러리만 사용, 추가 패키지 불필요)**이 필요합니다.
- 원본과 저장 폴더를 공유하는 경우, **원본 KonoAsset과 KonoAsset+Plus를 동시에 실행하거나 편집하지 마세요**.
- 본 프로젝트는 원본 KonoAsset 개발자와 무관한 비공식 포크 및 확장 도구입니다. 코드 라이선스는 [`LICENSE`](../LICENSE) 및 [`KonoAsset-Plus/LICENSE`](../KonoAsset-Plus/LICENSE)(MIT License), 앱 아이콘 라이선스는 [`LICENSE (icon)`](../LICENSE%20(icon))([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))을 참고하세요.

---

## 필요 환경 및 사전 준비

| 항목 | 필수 / 선택 | 설명 |
|---|---|---|
| **OS** | **필수** | Windows 10 / 11 (64-bit) |
| **WebView2 Runtime** | **필수** (본체) | Microsoft Edge WebView2 Runtime (Windows 11 기본 포함, Windows 10에서 미실행 시 설치) |
| **Python 3 (3.9+ 권장)** | **확장 사용 시 필수** | `KonoAsset-Ext`(로컬 브리지·웹 대시보드·브라우저 확장·플러그인·MCP) 실행에 필요. **표준 라이브러리(`sqlite3` 등)만 사용하며 `pip` 설치 불필요** (`--no-ext` 본체 단독 실행 시 불필요) |
| **Chrome / Edge** | 선택 | BOOTH / VTYLE 자동 가져오기 및 다운로드 기록 가져오기 브라우저 확장 사용 시 필요 |
| **원본 KonoAsset** | 선택 (Addon은 필수) | **Portable ZIP / NSIS 설치판은 본체 포함으로 단독 실행 가능**, **Addon ZIP**만 원본 KonoAsset 필요 |
| **사전 백업** | **강력 권장** | 원본 KonoAsset 데이터와 공유·병행하기 전에 반드시 원본 폴더를 다른 위치에 백업하세요 |

> **참고**: `KonoAsset-Ext`는 PC 내부 전용 `127.0.0.1:18321` 포트만 사용합니다. 미서명 베타 빌드이므로 Windows SmartScreen 경고가 뜨면 `SHA256SUMS.txt` 확인 후 **추가 정보 → 실행**을 선택하세요.

---

## 스크린샷으로 보는 주요 기능

> *아래 이미지는 모두 테스트용 더미 데이터로 촬영되었습니다.*

1. **박스 관리 및 R-18 원클릭 필터** — 원본 메인 화면을 유지하면서 박스 생성·전환·일괄 등록과 R-18 분리 표시/숨김을 지원합니다.
   ![박스 관리 및 R-18 팝오버](images/01_top_boxes.png)
2. **버전 비의존 Discord 공유 코드 (`KAPB:...`)** — 외부 서버 없이 공유 코드와 BOOTH URL 목록만 안전하게 공유합니다(어셋 원본 파일 미포함).
   ![Discord 공유 코드 모달](images/02_box_share_discord.png)
3. **공식 플러그인 5종 및 내장 MCP 허브** — Safe 모드(기본 ON), R-18 차단, REST API(`/api/v1/*`), 원클릭 Kill Switch를 제공합니다.
   ![플러그인 및 내장 MCP 허브](images/03_plugins_mcp.png)
4. **KonoAsset-Ext 웹 대시보드** — BOOTH/VTYLE 자동 가져오기, 중복 검사, `F9` Unity 즉시 전환, 통합 이사 백업을 한곳에서 관리합니다.
   ![KonoAsset-Ext 웹 대시보드](images/04_ext_dashboard.png)

---

## 주요 기능

### 1. 박스 관리 및 버전 비의존 Discord 공유 코드
- 원본 메인 화면 레이아웃을 유지하면서 하단 상태 표시줄에서 박스(컬렉션)를 생성·전환·정렬할 수 있습니다.
- 각 어셋 카드의 퀵 버튼으로 원클릭 박스 등록/해제가 가능합니다.
- **외부 서버가 필요 없는 완전 로컬 압축 공유 코드(`KAPB:...`)** 및 `.konoasset-box.json` 내보내기/가져오기를 지원합니다. Discord에 한 줄만 붙여 넣어 공유할 수 있으며, 버전 차이나 단순 BOOTH URL 목록도 자동 호환 파서로 불러옵니다.

### 2. R-18 / 민감 콘텐츠 관리 및 AI 세이프 모드
- 박스·어셋 단위 R-18 플래그 관리와 메인 목록 원클릭 필터(전체 / R-18 숨김 / R-18만)를 제공합니다.
- 외부 AI(MCP / REST API)용 **Safe 모드(기본 ON)**가 R-18 어셋 및 AI 숨김 박스를 자동 차단하고, 로컬 파일 경로 노출도 자동으로 마스킹합니다.

### 3. 내장 MCP 허브 및 외부 REST API (`/mcp`, `/api/v1/*`)
- Claude Desktop, Cursor, 로컬 LLM 등 외부 AI에서 어셋 검색, 호환 의상 조회, 코디 크레딧 생성, 라이브러리 통계 확인이 가능합니다.
- 표준 Safe 토큰과 로컬 LLM 전체 접근 토큰의 2중 Bearer 인증, 쓰기 권한 명시 토글, CORS 허용 오리진, 감사 로그, **원클릭 긴급 전체 중지(Kill Switch)**를 제공합니다.

### 4. KonoAsset-Ext (로컬 브리지 · 웹 대시보드 · Chrome/Edge 확장)
- **BOOTH / VTYLE 자동 가져오기**: 기본값으로 보유 항목(구매 완료·라이브러리·선물)만 수집하며 미구매 열람 페이지는 제외합니다. Chrome/Edge 다운로드 기록 일괄 가져오기도 지원합니다.
- **정리·유지보수**: 규칙 기반 자동 분류, 공통 소체 호환 확장, SHA-256 중복 검사, 폴더 자동 감시, 세대별 메타데이터 백업 및 부분/전체 복원.
- **VRChat / Unity 연동**: 코디 관리 및 크레딧 생성, `KonoAsset_Inbox`를 통한 Unity 전달, **전역 단축키(기본 `F9`)로 Unity ⇔ KonoAsset+Plus 즉시 전환**.
- **통합 이사 백업**: 박스·코디·라이선스·태그 사전·플러그인 설정을 하나의 파일로 내보내고 미리보기 후 다른 PC로 복원할 수 있습니다.

### 5. 플러그인 기반 및 5개 언어 지원
- LiteLoaderQQNT 스타일 샌드박스 플러그인(ZIP/폴더 설치, 기본 테마 팩, 권한 표시, 삭제 시 데이터 유지 선택).
- 본체와 확장 모두 **5개 언어(日本語 / English / 한국어 / 简体中文 / 繁體中文)** 지원. 로컬 브리지가 꺼져 있어도 Plus 본체 번역은 오프라인으로 동작합니다.

---

## 원본 KonoAsset과 함께 쓰는 2가지 방법

| 방식 | 추천 대상 | 설명 |
|---|---|---|
| **A. 확장 기능만 추가** (`KonoAsset-Ext`만 사용) | 원본 KonoAsset을 그대로 유지하고 자동화 기능만 쓰고 싶을 때 | `KonoAsset-Ext/Start_Windows.bat`과 Chrome/Edge 확장만 설치 |
| **B. 통합 병행 사용** (`KonoAsset+Plus` + `KonoAsset-Ext`) | 박스·R-18·MCP·테마·플러그인을 모두 쓰고 싶을 때 | 별도 앱 ID(`dev.konoassets.plus.app`)로 공존. 첫 실행 시 **「Plus 전용으로 복사」** 또는 **「원본과 공유」** 선택 |

---

## 빠른 시작 (Windows)

### 1. 실행
- 일반 실행: `Start_KonoAsset_Plus.bat` (확장 비활성화: `Start_KonoAsset_Plus.bat --no-ext`)
- 소스 개발 실행: `Start_KonoAsset_Dev.bat`
- 로컬 브리지 단독 실행: `KonoAsset-Ext/Start_Windows.bat` (포트 `18321`)
- 테스트 격리 실행: `KonoAsset-Ext/Start_Windows_Test.bat` (포트 `18322`, 실제 데이터에 영향 없음)

### 2. Chrome / Edge 확장 기능 연결
1. 브라우저에서 `chrome://extensions`(Edge는 `edge://extensions`)를 열고 **개발자 모드**를 켭니다.
2. 「압축해제된 확장 프로그램을 로드합니다」에서 `KonoAsset-Ext/extension` 폴더를 선택합니다.
3. 대시보드(`http://127.0.0.1:18321`) 설정에서 **API Token**을 복사해 브라우저 확장의 API Token 입력란에 붙여 넣습니다.
4. 그림 안내서: [`docs/extension-setup-guide.html`](extension-setup-guide.html) (5개 언어 · 오프라인 지원)

### 3. 개발 빌드 및 테스트 (개발자용)
```powershell
# 데스크톱 앱 개발 실행 / 배포 빌드
cd KonoAsset-Plus
pnpm install
pnpm tauri dev
# pnpm tauri build

# 백엔드 단위 테스트
cd ..\KonoAsset-Ext
python -m unittest discover -s tests -v
```

---

## 문서 목록

| 문서 | 내용 |
|---|---|
| **[설정 및 사용 가이드 (한국어)](SETUP_GUIDE.ko.md)** | 초기 설정, 저장 위치 공존, 브라우저 확장, 박스 공유, R-18, MCP/AI 연동, 이사 백업, FAQ |
| [`docs/compatibility.md`](compatibility.md) | 원본 호환성, 라이브러리 UUID 관리, 구버전 마이그레이션, 업그레이드 체크리스트 (일본어) |
| [`docs/extension-setup-guide.html`](extension-setup-guide.html) | Chrome / Edge 확장 기능 그림 설치 가이드 (5개 언어 · 오프라인) |
| [`docs/plugin-mcp-hybrid-design.md`](plugin-mcp-hybrid-design.md) | 플러그인 및 내장 MCP 허브 설계서 (일본어) |
| [`FILE_MAP.md`](../FILE_MAP.md) | 전체 소스 파일 맵, HTTP API 목록, MCP 도구, Rust 크레이트 색인 |
| [`KonoAsset-Ext/sample_plugins/AI_PLUGIN_DEV_GUIDE.md`](../KonoAsset-Ext/sample_plugins/AI_PLUGIN_DEV_GUIDE.md) | 플러그인 제작자·AI 어시스턴트용 개발 명세서 |

---

## 주의사항

- `KonoAsset-Ext/Start_KonoAsset_Ext.bat`는 WSL 개발 환경 전용입니다. Windows 일반 사용 시 `Start_KonoAsset_Plus.bat` 또는 `KonoAsset-Ext/Start_Windows.bat`를 사용하세요.
- `plugin_data/`, `plugin_data_test/`, `test_konoasset_data/`, `*.sqlite3` 등 런타임 데이터와 토큰은 `.gitignore`로 제외됩니다. 설정 파일이나 API 토큰을 타인과 공유하지 마세요.

---

## 재배포·개조 정책 및 라이선스·크레딧

- **자유 재배포 및 개조**: **원본 KonoAsset, 아이콘 원저작자, 각 어셋 제작자 및 플랫폼 등 타 권리자의 권리·라이선스·약관을 침해하거나 방해하지 않는 한 사전 허락 없이 자유롭게 재배포·개조·포크·재공개할 수 있습니다.**
  - 재배포·개조 시 ① `LICENSE`(MIT) 유지, ② 동봉 아이콘 사용·수정 시 `LICENSE (icon)`(CC BY 4.0) 크레딧 및 수정 내역 표기, ③ 비공식 포크임을 명시(원본 개발자 문의 방지) 3가지만 지켜주세요.
- **코드**: [MIT License](../LICENSE) (원본 [KonoAsset](https://github.com/siloneco/KonoAsset) Copyright (c) 2025 siloneco and other contributors / KonoAsset+Plus & KonoAsset-Ext Copyright (c) 2026 contributors).
- **앱 아이콘**: [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/) (전문은 [`LICENSE (icon)`](../LICENSE%20(icon)) 참고).
  - 원저작자: Copyright (c) 2025 Jan_kumaVRC, siloneco, Raifa21, pukorufu and other contributors (원본 프로젝트: [siloneco/KonoAsset](https://github.com/siloneco/KonoAsset)).
  - 수정 내용: 원본 KonoAsset 아이콘을 기반으로 파란색 그라데이션 배색으로 변경하고 우측 상단에 '+' 배지를 추가했습니다.
  - 본 비공식 포크 및 수정 아이콘은 원저작자 또는 원본 KonoAsset의 공식 보증이나 제휴를 의미하지 않습니다.
