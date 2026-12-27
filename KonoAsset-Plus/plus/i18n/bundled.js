  const BUNDLED_PLUGIN_I18N = {
    "official-asset-notes": {
      ja: {
        name: "アセット辞書・メモ帳",
        summary: "アバター改変の数値や色設定、自分用メモをまとめて残せるメモ帳",
        description: "改変数値・シェーダー設定・用語辞書・アセット別メモをプラグイン専用領域へ安全に保存します（本体削除時もデータ保持を選択可能）。"
      },
      en: {
        name: "Asset Dictionary & Notes",
        summary: "Keep avatar tweak numbers, shader notes, and personal memos in one notebook",
        description: "Safely store customization values, shader settings, glossary terms, and per-asset notes in dedicated plugin storage (data can be kept on uninstall)."
      },
      ko: {
        name: "에셋 사전 / 메모장",
        summary: "아바타 개변 수치와 색상 설정, 나만의 메모를 한곳에 정리하는 메모장",
        description: "개변 수치, 셰이더 설정, 용어 사전, 에셋별 메모를 플러그인 전용 영역에 안전하게 저장합니다 (제거 시 데이터 유지 선택 가능)."
      },
      "zh-CN": {
        name: "资产词典与备忘录",
        summary: "集中记录改模数值、配色设置和个人备注的专用笔记本",
        description: "将改模参数、着色器设置、术语词典和资产备注安全保存到插件专用存储区（卸载时可选择保留数据）。"
      },
      "zh-TW": {
        name: "資產詞典與備忘錄",
        summary: "集中記錄改模數值、配色設定與個人備忘的專用筆記本",
        description: "將改模參數、著色器設定、術語詞典與資產備註安全儲存至外掛專用儲存區（解除安裝時可選擇保留資料）。"
      }
    },
    "official-booth-tag-dictionary": {
      ja: {
        name: "BOOTHタグ連動辞書",
        summary: "バラバラになりがちなタグ表記を自動でそろえて整理できる辞書ツール",
        description: "登録アセットやBOOTH商品ページのタグを自動集計して用語辞書・表記ゆれ統一ルールを管理し、プレビュー確認付きでタグ一括反映ができます（本体削除時も辞書データ保持に対応）。"
      },
      en: {
        name: "BOOTH Tag Dictionary",
        summary: "Unify inconsistent tags across your assets and BOOTH items automatically",
        description: "Automatically aggregate tags from registered assets and BOOTH pages to manage normalization rules and bulk-apply tags with preview (keeps dictionary data on uninstall)."
      },
      ko: {
        name: "BOOTH 태그 연동 사전",
        summary: "제각각인 태그 표기를 자동으로 통일하고 정리해 주는 사전 도구",
        description: "등록된 에셋과 BOOTH 상품 페이지의 태그를 자동 집계하여 용어 사전 및 표기 통일 규칙을 관리하고 미리보기 후 일괄 적용할 수 있습니다."
      },
      "zh-CN": {
        name: "BOOTH 标签联动词典",
        summary: "自动统一零散标签写法的词典整理工具",
        description: "自动汇总已注册资产与 BOOTH 商品页标签，管理术语词典与写法统一规则，并支持预览确认后批量应用标签（卸载时支持保留词典数据）。"
      },
      "zh-TW": {
        name: "BOOTH 標籤連動詞典",
        summary: "自動統一零散標籤寫法的詞典整理工具",
        description: "自動彙整已註冊資產與 BOOTH 商品頁標籤，管理術語詞典與寫法統一規則，並支援預覽確認後批次套用標籤（解除安裝時支援保留詞典資料）。"
      }
    },
    "official-github-importer": {
      ja: {
        name: "GitHub アセット登録アダプタ",
        summary: "GitHub で配布されているツールや衣装も簡単に登録できる補助ツール",
        description: "GitHub リポジトリ／Release URL や手動貼付 Release JSON をローカル解析し、KonoAsset 共通登録ペイロード JSON を生成します（外部通信なし）。"
      },
      en: {
        name: "GitHub Asset Import Adapter",
        summary: "Easily register tools and outfits distributed on GitHub",
        description: "Locally parse GitHub repository/release URLs or pasted Release JSON to generate standard KonoAsset registration payloads (no external requests)."
      },
      ko: {
        name: "GitHub 에셋 등록 어댑터",
        summary: "GitHub에서 배포되는 툴이나 의상도 간편하게 등록할 수 있는 보조 도구",
        description: "GitHub 저장소/릴리스 URL 또는 직접 붙여넣은 Release JSON을 로컬에서 분석해 KonoAsset 공통 등록 JSON을 생성합니다 (외부 통신 없음)."
      },
      "zh-CN": {
        name: "GitHub 资产注册适配器",
        summary: "轻松登记在 GitHub 发布的工具和服饰资源",
        description: "在本地解析 GitHub 仓库/Release 链接或手动粘贴的 Release JSON，生成 KonoAsset 通用注册 JSON（无外部网络通信）。"
      },
      "zh-TW": {
        name: "GitHub 資產登錄轉接器",
        summary: "輕鬆登錄於 GitHub 發布的工具與服飾資源",
        description: "於本機解析 GitHub 儲存庫/Release 連結或手動貼上的 Release JSON，產生 KonoAsset 通用登錄 JSON（無外部網路通訊）。"
      }
    },
    "official-library-insights": {
      ja: {
        name: "ライブラリ整理チェッカー",
        summary: "タグやメモの付け忘れを一目でチェックして整理できる診断ツール",
        description: "アセット種別内訳・タグ未設定・カテゴリ未設定・メモ未記入を読み取り専用で集計します（おまけ：VRChat 改変チェックリスト付き）。"
      },
      en: {
        name: "Library Organization Checker",
        summary: "Spot missing tags, categories, and memos in your library at a glance",
        description: "Read-only summary of asset type breakdown, missing tags, missing categories, and empty notes (includes bonus VRChat avatar upload checklist)."
      },
      ko: {
        name: "라이브러리 정리 체커",
        summary: "태그나 메모가 빠진 에셋을 한눈에 찾아 정리하는 점검 도구",
        description: "에셋 유형 분포, 태그 미설정, 카테고리 미설정, 메모 미작성 항목을 읽기 전용으로 집계합니다 (VRChat 개변 체크리스트 포함)."
      },
      "zh-CN": {
        name: "资源库整理检查器",
        summary: "一眼查出漏填标签、分类或备注的资源整理工具",
        description: "以只读方式统计资产类型分布、未设标签、未设分类及未填备注项目（附带 VRChat 改模检查清单）。"
      },
      "zh-TW": {
        name: "資源庫整理檢查器",
        summary: "一眼找出漏填標籤、分類或備註的資源整理工具",
        description: "以唯讀方式統計資產類型分布、未設標籤、未設分類及未填備註項目（附帶 VRChat 改模檢查清單）。"
      }
    },
    "official-license-credits": {
      ja: {
        name: "ライセンス・クレジット出力",
        summary: "SNS や動画の概要欄に貼るクレジット表記・利用規約をまとめて作成",
        description: "登録アセットのライセンス条件・クレジット表記を絞り込み、Markdown / テキスト / VRChat・動画概要欄 / CSV で出力します。"
      },
      en: {
        name: "License & Credits Exporter",
        summary: "Create ready-to-paste credit lists for SNS, VRChat, and video descriptions",
        description: "Filter license terms and credit lines for registered assets and export as Markdown, plain text, VRChat/video descriptions, or CSV."
      },
      ko: {
        name: "라이선스 / 크레딧 내보내기",
        summary: "SNS나 영상 설명란에 바로 붙여 넣을 크레딧과 이용 규약을 한 번에 작성",
        description: "등록된 에셋의 라이선스 조건과 크레딧 표기를 필터링하여 Markdown / 텍스트 / VRChat 및 영상 설명란 / CSV로 내보냅니다."
      },
      "zh-CN": {
        name: "许可证与署名导出",
        summary: "一键生成可直接粘贴到社交平台或视频简介的署名与授权清单",
        description: "筛选已注册资产的许可条款与署名格式，支持导出为 Markdown、纯文本、VRChat/视频简介及 CSV。"
      },
      "zh-TW": {
        name: "授權條款與署名匯出",
        summary: "一鍵產生可直接貼到社群或影片說明欄的署名與授權清單",
        description: "篩選已註冊資產的授權條件與署名格式，支援匯出為 Markdown、純文字、VRChat/影片說明欄及 CSV。"
      }
    },
    "official-outfit-checklist": {
      ja: {
        name: "VRChat 改変チェックリスト",
        summary: "VRChat へアップロードする前の確認項目をチェックリストで管理",
        description: "PhysBone・シェーダー・テクスチャ軽量化・クレジット確認などのアップロード前チェック項目を管理します。"
      },
      en: {
        name: "VRChat Avatar Checklist",
        summary: "Track pre-upload checks for your VRChat avatar with a simple checklist",
        description: "Manage pre-upload checks such as PhysBone setup, shaders, texture optimization, and credit verification."
      },
      ko: {
        name: "VRChat 개변 체크리스트",
        summary: "VRChat 업로드 전에 확인할 항목을 체크리스트로 간편하게 관리",
        description: "PhysBone, 셰이더, 텍스처 경량화, 크레딧 확인 등 업로드 전 점검 항목을 관리합니다."
      },
      "zh-CN": {
        name: "VRChat 改模检查清单",
        summary: "用清单管理上传 VRChat 前需要确认的各项细节",
        description: "管理上传前的各项检查，包括 PhysBone、着色器、贴图轻量化与署名确认等。"
      },
      "zh-TW": {
        name: "VRChat 改模檢查清單",
        summary: "用清單管理上傳 VRChat 前需要確認的各項細節",
        description: "管理上傳前的各項檢查，包括 PhysBone、著色器、貼圖輕量化與署名確認等。"
      }
    },
    "official-site-templates": {
      ja: {
        name: "他サイト登録テンプレート",
        summary: "BOOTH 以外の海外ショップ（Gumroad 等）で買った商品も簡単登録",
        description: "Gumroad / Payhip / Jinxxy / Sketchfab / Fantia / itch.io など BOOTH・VTYLE 以外の配布元テンプレートで共通登録 JSON を生成します。"
      },
      en: {
        name: "Other Storefront Templates",
        summary: "Easily register assets bought from Gumroad, Jinxxy, itch.io, and other shops",
        description: "Generate standard registration JSON using templates for non-BOOTH/VTYLE storefronts such as Gumroad, Payhip, Jinxxy, Sketchfab, Fantia, and itch.io."
      },
      ko: {
        name: "외부 사이트 등록 템플릿",
        summary: "BOOTH 외 해외 샵(Gumroad 등)에서 구매한 상품도 쉽게 등록",
        description: "Gumroad / Payhip / Jinxxy / Sketchfab / Fantia / itch.io 등 BOOTH 및 VTYLE 외 배포처 템플릿으로 공통 등록 JSON을 생성합니다."
      },
      "zh-CN": {
        name: "其他站点注册模板",
        summary: "轻松登记在 Gumroad 等非 BOOTH 平台购买的商品",
        description: "使用 Gumroad / Payhip / Jinxxy / Sketchfab / Fantia / itch.io 等 BOOTH 与 VTYLE 之外的平台模板生成通用注册 JSON。"
      },
      "zh-TW": {
        name: "其他站點登錄範本",
        summary: "輕鬆登錄於 Gumroad 等非 BOOTH 平台購買的商品",
        description: "使用 Gumroad / Payhip / Jinxxy / Sketchfab / Fantia / itch.io 等 BOOTH 與 VTYLE 以外的平台範本產生通用登錄 JSON。"
      }
    },
    "official-theme-pack": {
      ja: {
        name: "カスタムテーマスタジオ（テーマパック）",
        summary: "アプリの色・壁紙（画像/GIF/動画）・文字フォントを自分好みに着せ替え",
        description: "配色・背景メディア（静止画/GIF/動画）・すりガラス透過・角丸・手持ちカスタムフォント（.ttf/.otf/.woff2）まで自由にカスタマイズできます。"
      },
      en: {
        name: "Custom Theme Studio (Theme Pack)",
        summary: "Personalize app colors, wallpapers (image/GIF/video), and fonts freely",
        description: "Customize colors, background media (image/GIF/video), frosted glass opacity, corner radius, and your own custom fonts (.ttf/.otf/.woff2)."
      },
      ko: {
        name: "커스텀 테마 스튜디오 (테마 팩)",
        summary: "앱 색상, 배경(이미지/GIF/동영상), 글꼴을 내 취향대로 꾸미기",
        description: "색상, 배경 미디어(이미지/GIF/동영상), 반투명 유리 효과, 모서리 둥글기, 사용자 정의 폰트(.ttf/.otf/.woff2)까지 자유롭게 꾸밀 수 있습니다."
      },
      "zh-CN": {
        name: "自定义主题工作室（主题包）",
        summary: "自由更换应用配色、壁纸（图片/GIF/视频）和字体外观",
        description: "自由定制配色、背景媒体（图片/GIF/视频）、毛玻璃透明、圆角以及本地自定义字体（.ttf/.otf/.woff2）。"
      },
      "zh-TW": {
        name: "自訂主題工作室（主題包）",
        summary: "自由更換應用程式配色、桌布（圖片/GIF/影片）與字型外觀",
        description: "自由自訂配色、背景媒體（圖片/GIF/影片）、毛玻璃透明、圓角以及本機自訂字型（.ttf/.otf/.woff2）。"
      }
    },
    "official-unused-assets": {
      ja: {
        name: "未使用・整理候補診断",
        summary: "重複して登録した商品や整理できていないアセットを見つけてお掃除",
        description: "未設定項目・類似名/同一 BOOTH ID 重複候補・長期未メモ放置アセットを読み取り専用で診断し、優先度付きレポートを出力します。"
      },
      en: {
        name: "Unused & Cleanup Diagnostics",
        summary: "Find duplicate items and unorganized assets to tidy up your library",
        description: "Read-only diagnostics for missing fields, similar names / duplicate BOOTH IDs, and long-unnoted assets, with a prioritized cleanup report."
      },
      ko: {
        name: "미사용 / 정리 후보 진단",
        summary: "중복 등록되었거나 정리되지 않은 에셋을 찾아 깔끔하게 정돈",
        description: "미설정 항목, 유사 이름/동일 BOOTH ID 중복 후보, 장기간 메모 없는 에셋을 읽기 전용으로 진단해 우선순위 리포트를 출력합니다."
      },
      "zh-CN": {
        name: "未使用与整理候选诊断",
        summary: "找出重复登记或长期未整理的资产，轻松清理资源库",
        description: "以只读方式诊断未填写项、相似名称/相同 BOOTH ID 重复候选及长期无备注资产，并输出按优先级排序的报告。"
      },
      "zh-TW": {
        name: "未使用與整理候選診斷",
        summary: "找出重複登錄或長期未整理的資產，輕鬆清理資源庫",
        description: "以唯讀方式診斷未填寫項、相似名稱/相同 BOOTH ID 重複候選及長期無備註資產，並輸出依優先順序排列的報告。"
      }
    },
    "official-update-diff-view": {
      ja: {
        name: "更新差分ビュー",
        summary: "以前と比べてどのアセットが増えた・変わったかを一覧で見比べ",
        description: "ライブラリ構成やファイル一覧のスナップショットを世代管理付きで保存し、追加・削除・変更の差分を色分け表示・Markdown 出力します。"
      },
      en: {
        name: "Update Diff View",
        summary: "Compare what assets were added, removed, or changed since last time",
        description: "Save versioned snapshots of your library structure and file list, highlight added/removed/changed items, and export diffs to Markdown."
      },
      ko: {
        name: "업데이트 차이 보기",
        summary: "이전과 비교해 어떤 에셋이 늘거나 바뀌었는지 한눈에 비교",
        description: "라이브러리 구성과 파일 목록 스냅샷을 세대별로 저장하고 추가/삭제/변경 차이를 색상으로 표시하며 Markdown으로 내보냅니다."
      },
      "zh-CN": {
        name: "更新差异视图",
        summary: "直观对比与上次相比新增、删除或变更了哪些资产",
        description: "按版本保存资源库结构与文件列表快照，用颜色区分新增、删除与变更差异，并支持导出为 Markdown。"
      },
      "zh-TW": {
        name: "更新差異檢視",
        summary: "直覺對比與上次相比新增、刪除或變更了哪些資產",
        description: "依版本儲存資源庫結構與檔案清單快照，以色彩區分新增、刪除與變更差異，並支援匯出為 Markdown。"
      }
    }
  };

  function getLocalizedPluginName(p) {
    if (!p) return "";
    const id = typeof p === "string" ? p : p.id;
    const entry = id && BUNDLED_PLUGIN_I18N[id];
    if (entry) {
      const lang = getActiveUiLang();
      if (entry[lang]?.name) return entry[lang].name;
      if (entry.en?.name) return entry.en.name;
    }
    return (typeof p === "object" && p.name) || id || "";
  }

  function getLocalizedPluginSummary(p) {
    if (!p) return "";
    const id = typeof p === "string" ? p : p.id;
    const entry = id && BUNDLED_PLUGIN_I18N[id];
    if (entry) {
      const lang = getActiveUiLang();
      if (entry[lang]?.summary) return entry[lang].summary;
      if (entry.en?.summary) return entry.en.summary;
    }
    return "";
  }

  function getLocalizedPluginDesc(p) {
    if (!p || typeof p !== "object") return "";
    const entry = p.id && BUNDLED_PLUGIN_I18N[p.id];
    if (entry) {
      const lang = getActiveUiLang();
      if (entry[lang]?.description) return entry[lang].description;
      if (entry.en?.description) return entry.en.description;
    }
    return p.description || "";
  }
