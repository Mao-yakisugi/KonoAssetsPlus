# KonoAsset+Plus & KonoAsset-Ext (`v0.2.0`)

[日本語](../README.md) | [English](README.en.md) | **한국어** | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md)

원본 [KonoAsset](https://github.com/siloneco/KonoAsset)(MIT License) 환경에 **비파괴 방식으로 추가·병행 사용할 수 있는** 비공식 확장·개선 프로젝트입니다.  
원본 앱 본체·설정·어셋 메타데이터 형식(`metadata/*.json` v3)을 변경하지 않고 박스 관리, 버전 비의존 Discord 공유 코드, 로컬 브리지, 브라우저 확장, 내장 MCP 허브, 플러그인 시스템을 추가합니다.

> **📘 처음 사용하시는 분을 위한 상세 설정 가이드**  
> 초기 설정, 원본과의 공존/저장 위치 전환, 브라우저 확장 및 API 토큰, 박스 공유, R-18 필터, 외부 AI(MCP) 연동, PC 이사 백업, 문제 해결은 **[설정 및 사용 가이드 (한국어)](SETUP_GUIDE.ko.md)**를 참고하세요.

---

## 릴리스 안내 (`v0.2.0`)

- 원본 데이터와 공유하거나 테스트하기 전에 반드시 원본 폴더의 **백업을 다른 위치에 생성**하세요.
- **기본 권장(일상 사용) 구성은 「원본 KonoAsset + 도킹 확장(`KonoAsset-Ext` / Addon ZIP)」**입니다. 개조된 본체가 포함된 **NSIS 설치판(`KonoAsset+Plus`)은 테스트·검증 환경 전용**으로 분리되어 있습니다.
- Windows에서는 단일 바이너리 **`KonoAsset-Bridge.exe`(Rust)** 가 포함되어 **Python 설치 없이 동작**합니다.(*Python 기반 네이티브 플러그인을 사용할 때만 Python 3가 필요합니다.*)
- 테스트 목적으로 원본과 저장 폴더를 공유하는 경우, **원본 KonoAsset과 KonoAsset+Plus를 동시에 실행하거나 편집하지 마세요**.
- 본 프로젝트는 원본 KonoAsset 개발자와 무관한 비공식 포크 및 확장 도구입니다. 코드 라이선스는 [`LICENSE`](../LICENSE) 및 [`KonoAsset-Plus/LICENSE`](../KonoAsset-Plus/LICENSE)(MIT License), 앱 아이콘 라이선스는 [`LICENSE (icon)`](../LICENSE%20(icon))([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))을 참고하세요.

---

## 필요 환경 및 사전 준비

| 항목 | 필수 / 선택 | 설명 |
|---|---|---|
| **OS** | **필수** | Windows 10 / 11 (64-bit) ※ macOS / Linux 지원은 `v0.3.0` 이후 구현 예정 |
| **원본 KonoAsset** | **기본 구성 시 필수** | 기본 권장인 **도킹 구성(Addon ZIP / `KonoAsset-Ext`)**은 공식 원본 KonoAsset과 함께 사용합니다. 테스트·검증용 **NSIS 설치판**만 개조된 본체를 포함해 단독 실행할 수 있습니다 |
| **Python 3 (3.9+ 권장)** | **선택(Python 네이티브 플러그인 사용 시에만)** | Windows 배포판은 단일 바이너리 **`KonoAsset-Bridge.exe`가 내장되어 Python 없이 동작**합니다. Python 기반 네이티브 플러그인(`runner: "python"`)이나 개발용 소스 실행·호환 테스트 시에만 필요합니다(표준 라이브러리만 사용, `pip` 불필요) |
| **Chrome / Edge** | 선택 | BOOTH / VTYLE 자동 가져오기 및 다운로드 기록 가져오기 브라우저 확장 사용 시 필요 |
| **WebView2 Runtime** | 테스트용 본체만 필수 | Microsoft Edge WebView2 Runtime (테스트용 `KonoAsset+Plus` 본체 실행 시 필요, Windows 11 기본 포함) |
| **사전 백업** | **강력 권장** | 원본 KonoAsset 데이터와 공유·병행하기 전에 반드시 원본 폴더를 다른 위치에 백업하세요 |

> **참고**: `KonoAsset-Ext`는 PC 내부 전용 `127.0.0.1:18321` 포트만 사용합니다. Windows 코드 서명(Authenticode)이 적용되지 않아 Windows SmartScreen 경고가 뜨면 GitHub Releases의 `SHA256SUMS.txt` 확인 후 **추가 정보 → 실행**을 선택하세요.

---

## 스크린샷으로 보는 주요 기능

> *아래 이미지는 모두 테스트용 더미 데이터로 촬영되었습니다.*

1. **박스 관리 및 R-18 원클릭 필터** — 원본 메인 화면을 유지하면서 박스 생성·전환·일괄 등록과 R-18 분리 표시/숨김을 지원합니다.
   ![박스 관리 및 R-18 팝오버](images/01_top_boxes.png)
2. **버전 비의존 Discord 공유 코드 (`KAPB:...`)** — 외부 서버 없이 공유 코드와 BOOTH URL 목록만 안전하게 공유합니다(어셋 원본 파일 미포함).
   ![Discord 공유 코드 모달](images/02_box_share_discord.png)
3. **공식 플러그인 9종 및 내장 MCP 허브** — Safe 모드(기본 ON), R-18 차단, REST API(`/api/v1/*`), 원클릭 Kill Switch를 제공합니다.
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
- 샌드박스형 플러그인 시스템(ZIP/폴더 설치, 기본 테마 팩, 권한 표시, 삭제 시 데이터 유지 선택).
- 본체와 확장 모두 **5개 언어(日本語 / English / 한국어 / 简体中文 / 繁體中文)** 지원. 로컬 브리지가 꺼져 있어도 Plus 본체 번역은 오프라인으로 동작합니다.

---

## 도입 방식 및 배포 패키지 선택

| 방식 / 패키지 | 용도 | 설명 |
|---|---|---|
| **A. 원본 도킹 구성** (`KonoAsset-Ext` / **Addon ZIP**) | **기본 권장 (일상 사용)** | 공식 원본 KonoAsset과 저장 폴더를 그대로 유지한 채 `KonoAsset-Ext`(로컬 브리지·웹 대시보드·Chrome/Edge 확장·MCP·플러그인)를 연동합니다. 원본 업데이트를 안전하게 따라갈 수 있습니다 |
| **B. 개조 본체 포함판** (`KonoAsset+Plus` / **NSIS 설치판**) | **테스트·검증 전용** | 본체 UI 확장이 필요한 기능(메인 박스 바·R-18 원클릭 필터·테마 등)을 검증하는 테스트 환경용 패키지입니다. 별도 앱 ID(`dev.konoassets.plus.app`)로 동작하며 실제 데이터 보호를 위해 **「Plus 전용으로 복사」** 또는 격리 폴더 사용을 권장합니다 |

---

## 빠른 시작 (Windows)

### 1. 기본 구성(원본 KonoAsset + 도킹 확장) 실행
- 공식 원본 KonoAsset은 그대로 두고 확장 브리지만 실행합니다:
  - 일반 실행(원본 데이터 연동): `KonoAsset-Ext/Start_Windows.bat` (포트 `18321`, 대시보드 `http://127.0.0.1:18321`)
  - 격리 테스트 환경(실제 데이터 미접촉): `KonoAsset-Ext/Start_Windows_Test.bat` (포트 `18322`)

### 2. Chrome / Edge 확장 기능 연결
1. 브라우저에서 `chrome://extensions`(Edge는 `edge://extensions`)를 열고 **개발자 모드**를 켭니다.
2. 「압축해제된 확장 프로그램을 로드합니다」에서 `KonoAsset-Ext/extension` 폴더를 선택합니다.
3. 대시보드(`http://127.0.0.1:18321`) 설정에서 **API Token**을 복사해 브라우저 확장의 API Token 입력란에 붙여 넣습니다.
4. 그림 안내서: [`docs/extension-setup-guide.html`](extension-setup-guide.html) (5개 언어 · 오프라인 지원)

### 3. 테스트·검증용(NSIS 설치판 `KonoAsset+Plus`) 실행
- 테스트용 본체 + 확장 실행: `Start_KonoAsset_Plus.bat` (확장 비활성화: `Start_KonoAsset_Plus.bat --no-ext`)
- 소스 개발 실행: `Start_KonoAsset_Dev.bat`

### 4. 개발 빌드 및 테스트 (개발자용)
```powershell
# 데스크톱 앱 개발 실행 / 배포 빌드
cd KonoAsset-Plus
pnpm install
pnpm tauri dev
# pnpm tauri build

# 확장·워크플로 검증 테스트 (Python unittest)
cd ..\KonoAsset-Ext
python -m unittest discover -s tests -v

# Rust 브리지 단위·호환 테스트
cd rust-bridge
cargo test --locked
```

---

## 문서 목록

| 문서 | 내용 |
|---|---|
| **[릴리스 노트 (`v0.2.0` · 5개 언어)](RELEASE_NOTES_v0.2.md)** | `v0.1` 대비 변경 사항(사용자/개발자 관점), 구 베타 철회 안내, `v0.3+` macOS/Linux 로드맵 |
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
