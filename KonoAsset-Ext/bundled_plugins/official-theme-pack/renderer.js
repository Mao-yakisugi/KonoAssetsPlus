(function (api) {
  if (!api || !api.id) return;

  const LEGACY_KEY = "selected_preset";
  const STATE_KEY = "theme_studio_v2";
  const BG_SLOT = "bg_media";
  const FONT_SLOT = "custom_font";

  const OTP_LANGS = ["ja", "en", "ko", "zh-CN", "zh-TW"];
  const OTP_I18N = {
    studioTitle: ["カスタムテーマスタジオ", "Custom Theme Studio", "커스텀 테마 스튜디오", "自定义主题工作室", "自訂主題工作室"],
    studioDesc: [
      "配色・静止画/GIF/動画背景・すりガラス透過・角丸・手持ちフォントをリアルタイムにカスタマイズします。",
      "Customize colors, image/GIF/video backgrounds, frosted glass transparency, corner radius, and custom fonts in real time.",
      "배색, 이미지/GIF/동영상 배경, 반투명 유리 효과, 둥근 모서리, 사용자 폰트를 실시간으로 커스터마이즈합니다.",
      "实时自定义配色、静态图/GIF/视频背景、磨砂玻璃透明、圆角和本地字体。",
      "即時自訂配色、靜態圖/GIF/影片背景、毛玻璃透明、圓角與自備字型。",
    ],
    resetAllBtn: ["本体既定へ戻す", "Restore Defaults", "기본값으로 복원", "恢复默认", "還原預設"],
    toastResetAll: ["テーマを本体既定へ戻しました", "Restored theme to defaults", "테마를 기본값으로 복원했습니다", "已将主题恢复为默认", "已將主題還原為預設"],
    preset_reset: ["本体既定", "App Default", "앱 기본값", "应用默认", "應用程式預設"],
    preset_sky: ["スカイブルー", "Sky Blue", "스카이 블루", "天蓝色", "天藍色"],
    preset_mint: ["ミントグリーン", "Mint Green", "민트 그린", "薄荷绿", "薄荷綠"],
    preset_lavender: ["ラベンダー", "Lavender", "라벤더", "薰衣草紫", "薰衣草紫"],
    preset_amber: ["アンバー", "Amber", "앰버", "琥珀橙", "琥珀橘"],
    preset_rose: ["ローズ", "Rose", "로즈", "玫瑰红", "玫瑰紅"],
    preset_cream: ["クリームノート", "Cream Note", "크림 노트", "奶油笔记", "奶油筆記"],
    preset_midnight: ["ミッドナイトダーク", "Midnight Dark", "미드나이트 다크", "午夜深色", "午夜深色"],
    preset_forest_dark: ["フォレストダーク", "Forest Dark", "포레스트 다크", "森林深色", "森林深色"],
    glass_solid: ["くっきり不透明", "Crisp Solid", "선명한 불투명", "清晰不透明", "清晰不透明"],
    glass_soft_glass: ["ふんわりすりガラス", "Soft Glass", "부드러운 반투명 유리", "柔和磨砂玻璃", "柔和毛玻璃"],
    glass_clear_glass: ["クリア透過", "Clear Glass", "클리어 투명", "清透玻璃", "清透玻璃"],
    font_default: ["本体標準フォント", "App Default Font", "앱 기본 폰트", "应用默认字体", "應用程式預設字型"],
    font_yugothic: ["游ゴシック（モダン）", "Yu Gothic (Modern)", "Yu Gothic (모던)", "游黑体（现代）", "游黑體（現代）"],
    font_meiryo: ["メイリオ（くっきり）", "Meiryo (Crisp)", "Meiryo (선명)", "Meiryo（清晰）", "Meiryo（清晰）"],
    font_bizud: ["BIZ UDPゴシック（高視認）", "BIZ UDP Gothic (High Legibility)", "BIZ UDP Gothic (고시인성)", "BIZ UDP 黑体（高清晰）", "BIZ UDP 黑體（高清晰）"],
    font_yumincho: ["游明朝（明朝体）", "Yu Mincho (Serif)", "Yu Mincho (명조체)", "游明朝（宋体）", "游明朝（明體）"],
    font_rounded: ["丸ゴシック系（やわらか）", "Rounded Sans (Soft)", "둥근 고딕 (부드러움)", "圆体（柔和）", "圓體（柔和）"],
    font_mono: ["等幅フォント（コード風）", "Monospace (Code)", "고정폭 폰트 (코드 스타일)", "等宽字体（代码风）", "等寬字型（程式碼風）"],
    font_custom: ["カスタムフォント（手持ちファイル）", "Custom Font (Local File)", "커스텀 폰트 (로컬 파일)", "自定义字体（本地文件）", "自訂字型（本機檔案）"],
    fontCustomUnselected: ["{label}（ファイル未選択）", "{label} (No file selected)", "{label} (파일 미선택)", "{label}（未选择文件）", "{label}（尚未選擇檔案）"],
    colorSectionTitle: [
      "1. カラープリセット・カスタム配色（サイドバー・背景・文字色対応）",
      "1. Color Presets & Custom Palette (Sidebar, Background, Text)",
      "1. 컬러 프리셋 · 커스텀 배색 (사이드바·배경·글자색 지원)",
      "1. 配色预设与自定义颜色（支持侧边栏、背景与文字色）",
      "1. 配色預設與自訂顏色（支援側邊欄、背景與文字色）",
    ],
    colorSectionSub: [
      "各パーツを自由に組み合わせてオリジナルテーマを作れます",
      "Mix and match each area freely to build your own theme",
      "각 영역을 자유롭게 조합해 나만의 테마를 만들 수 있습니다",
      "自由组合各区域配色，打造专属主题",
      "自由組合各區域配色，打造專屬主題",
    ],
    colorGroupBasic: ["基本カラー（アクセント・枠線）", "Core Colors (Accent & Border)", "기본 색상 (강조·테두리)", "基础配色（强调色与边框）", "基礎配色（強調色與邊框）"],
    colorGroupSidebar: ["左サイドバー", "Left Sidebar", "왼쪽 사이드바", "左侧边栏", "左側邊欄"],
    colorGroupSurface: ["画面背景・文字色", "Canvas Background & Text", "화면 배경 · 글자색", "界面背景与文字色", "畫面背景與文字色"],
    color_accent: ["アクセント色", "Accent color", "강조 색상", "强调色", "強調色"],
    color_text: ["ボタン文字色", "Button text", "버튼 글자색", "按钮文字色", "按鈕文字色"],
    color_border: ["枠線色", "Border color", "테두리 색상", "边框颜色", "邊框顏色"],
    color_sidebarBg: ["サイドバー背景色", "Sidebar background", "사이드바 배경색", "侧边栏背景色", "側邊欄背景色"],
    color_sidebarText: ["サイドバー文字色", "Sidebar text", "사이드바 글자색", "侧边栏文字色", "側邊欄文字色"],
    color_sidebarAccent: ["サイドバー選択/ホバー色", "Sidebar active/hover", "사이드바 선택/호버 색", "侧边栏选中/悬停色", "側邊欄選取/懸停色"],
    color_bg: ["メイン背景色", "Main background", "메인 배경색", "主背景色", "主背景色"],
    color_cardBg: ["カード・枠内背景色", "Card / panel background", "카드 · 패널 배경색", "卡片/面板背景色", "卡片/面板背景色"],
    color_fg: ["通常文字色", "Primary text", "기본 글자색", "正文文字色", "一般文字色"],
    color_mutedFg: ["説明・補助文字色", "Muted / helper text", "설명 · 보조 글자색", "说明/辅助文字色", "說明/輔助文字色"],
    clearBtn: ["解除", "Clear", "해제", "清除", "清除"],
    toastPresetApplied: ["配色「{name}」を適用しました", "Applied palette \"{name}\"", "배색 '{name}'을(를) 적용했습니다", "已应用配色「{name}」", "已套用配色「{name}」"],
    toastPresetReset: ["配色を本体既定へ戻しました", "Restored colors to defaults", "배색을 기본값으로 복원했습니다", "已将配色恢复为默认", "已將配色還原為預設"],
    bgSectionTitle: ["2. 背景メディア（静止画・GIF・動画）", "2. Background Media (Image / GIF / Video)", "2. 배경 미디어 (이미지 · GIF · 동영상)", "2. 背景媒体（图片 / GIF / 视频）", "2. 背景媒體（圖片 / GIF / 影片）"],
    bgSectionHint: [
      "PNG / JPG / WebP / GIF（最大25 MiB）・MP4 / WebM（最大60 MiB・ミュート自動ループ）",
      "PNG / JPG / WebP / GIF (max 25 MiB) · MP4 / WebM (max 60 MiB, muted auto-loop)",
      "PNG / JPG / WebP / GIF (최대 25 MiB) · MP4 / WebM (최대 60 MiB, 음소거 자동 반복)",
      "支持 PNG / JPG / WebP / GIF（最大 25 MiB）、MP4 / WebM（最大 60 MiB，静音自动循环）",
      "支援 PNG / JPG / WebP / GIF（最大 25 MiB）、MP4 / WebM（最大 60 MiB，靜音自動循環）",
    ],
    badgeVideo: ["動画", "Video", "동영상", "视频", "影片"],
    badgeGif: ["GIF", "GIF", "GIF", "GIF", "GIF"],
    badgeImage: ["画像", "Image", "이미지", "图片", "圖片"],
    badgeHidden: ["一時非表示", "Hidden", "임시 숨김", "暂时隐藏", "暫時隱藏"],
    badgeUnset: ["未設定", "Not set", "미설정", "未设置", "未設定"],
    bgChangeBtn: ["ファイルを変更", "Change File", "파일 변경", "更换文件", "變更檔案"],
    bgSelectBtn: ["画像 / GIF / 動画を選択", "Choose Image / GIF / Video", "이미지 / GIF / 동영상 선택", "选择图片 / GIF / 视频", "選擇圖片 / GIF / 影片"],
    uploadingBtn: ["アップロード中...", "Uploading...", "업로드 중...", "上传中...", "上傳中..."],
    toastBgApplied: ["背景「{name}」を適用しました", "Applied background \"{name}\"", "배경 '{name}'을(를) 적용했습니다", "已应用背景「{name}」", "已套用背景「{name}」"],
    toastLoadFailed: ["読み込み失敗: {error}", "Load failed: {error}", "불러오기 실패: {error}", "加载失败：{error}", "載入失敗：{error}"],
    bgShowBtn: ["背景を表示", "Show Background", "배경 표시", "显示背景", "顯示背景"],
    bgHideBtn: ["一時非表示", "Hide Temporarily", "임시 숨김", "暂时隐藏", "暫時隱藏"],
    deleteBtn: ["削除", "Delete", "삭제", "删除", "刪除"],
    toastBgDeleted: ["背景メディアを削除しました", "Deleted background media", "배경 미디어를 삭제했습니다", "已删除背景媒体", "已刪除背景媒體"],
    bgEmptyText: ["背景メディアはまだ設定されていません", "No background media configured yet", "배경 미디어가 아직 설정되지 않았습니다", "尚未设置背景媒体", "尚未設定背景媒體"],
    sliderBgOpacity: ["背景の不透明度", "Background opacity", "배경 불투명도", "背景不透明度", "背景不透明度"],
    sliderBgBlur: ["背景のぼかし", "Background blur", "배경 흐림", "背景模糊", "背景模糊"],
    sliderBgBrightness: ["背景の明るさ", "Background brightness", "배경 밝기", "背景亮度", "背景亮度"],
    sliderBgSaturation: ["背景の彩度", "Background saturation", "배경 채도", "背景饱和度", "背景飽和度"],
    sliderBgOverlay: ["文字視認用オーバーレイ", "Readability overlay", "가독성 오버레이", "文字可读性遮罩", "文字可讀性遮罩"],
    sliderBgRate: ["動画の再生速度", "Video playback speed", "동영상 재생 속도", "视频播放速度", "影片播放速度"],
    bgFitLabel: ["表示フィット:", "Fit mode:", "표시 맞춤:", "缩放模式：", "顯示填滿："],
    bgFitCover: ["画面いっぱい (cover)", "Fill screen (cover)", "화면 가득 채우기 (cover)", "铺满画面 (cover)", "填滿畫面 (cover)"],
    bgFitContain: ["全体を表示 (contain)", "Show entire image (contain)", "전체 표시 (contain)", "完整显示 (contain)", "完整顯示 (contain)"],
    bgFitFill: ["引き伸ばし (fill)", "Stretch (fill)", "늘려서 채우기 (fill)", "拉伸填满 (fill)", "拉伸填滿 (fill)"],
    overlayColor: ["オーバーレイ色", "Overlay color", "오버레이 색상", "叠加层颜色", "疊加層顏色"],
    glassSectionTitle: ["3. 透過・すりガラス・角丸", "3. Transparency, Frosted Glass & Radius", "3. 투명도 · 반투명 유리 · 둥근 모서리", "3. 透明、磨砂玻璃与圆角", "3. 透明、毛玻璃與圓角"],
    toastGlassApplied: ["質感「{name}」を適用しました", "Applied surface style \"{name}\"", "질감 '{name}'을(를) 적용했습니다", "已应用质感「{name}」", "已套用質感「{name}」"],
    sliderSurfaceOpacity: ["カード・背景の不透明度", "Card / panel opacity", "카드 · 배경 불투명도", "卡片与背景不透明度", "卡片與背景不透明度"],
    sliderSidebarOpacity: ["サイドバーの不透明度", "Sidebar opacity", "사이드바 불투명도", "侧边栏不透明度", "側邊欄不透明度"],
    sliderGlassBlur: ["すりガラスぼかし (Blur)", "Frosted glass blur", "반투명 유리 흐림 (Blur)", "磨砂玻璃模糊 (Blur)", "毛玻璃模糊 (Blur)"],
    sliderRadius: ["カード・ボタンの角丸", "Card & button corner radius", "카드 · 버튼 둥근 모서리", "卡片与按钮圆角", "卡片與按鈕圓角"],
    surfaceTintLabel: ["ガラスの色味（任意ティント）", "Glass tint (optional)", "유리 색조 (선택)", "玻璃色调（可选）", "玻璃色調（選填）"],
    resetAutoBtn: ["自動に戻す", "Auto", "자동 복원", "恢复自动", "還原自動"],
    fontSectionTitle: ["4. フォント・手持ちカスタムフォント", "4. Fonts & Custom Local Font", "4. 폰트 · 사용자 지정 폰트", "4. 字体与本地自定义字体", "4. 字型與自備自訂字型"],
    fontSectionHint: [
      ".ttf / .otf / .woff / .woff2（最大25 MiB）に対応",
      "Supports .ttf / .otf / .woff / .woff2 (max 25 MiB)",
      ".ttf / .otf / .woff / .woff2 지원 (최대 25 MiB)",
      "支持 .ttf / .otf / .woff / .woff2（最大 25 MiB）",
      "支援 .ttf / .otf / .woff / .woff2（最大 25 MiB）",
    ],
    toastSelectCustomFontFirst: [
      "先に下のボタンから手持ちのフォントファイルを選択してください",
      "Please select a local font file using the button below first",
      "먼저 아래 버튼에서 로컬 폰트 파일을 선택해 주세요",
      "请先点击下方按钮选择本地字体文件",
      "請先點擊下方按鈕選擇本機字型檔案",
    ],
    toastFontUpdated: ["フォント設定を更新しました", "Updated font settings", "폰트 설정을 업데이트했습니다", "已更新字体设置", "已更新字型設定"],
    fontChangeBtn: ["フォントを変更", "Change Font", "폰트 변경", "更换字体", "變更字型"],
    fontSelectBtn: ["手持ちフォントを選択", "Choose Local Font", "로컬 폰트 선택", "选择本地字体", "選擇本機字型"],
    loadingBtn: ["読み込み中...", "Loading...", "불러오는 중...", "加载中...", "載入中..."],
    toastFontApplied: ["カスタムフォント「{name}」を適用しました", "Applied custom font \"{name}\"", "커스텀 폰트 '{name}'을(를) 적용했습니다", "已应用自定义字体「{name}」", "已套用自訂字型「{name}」"],
    toastFontLoadFailed: ["フォント読み込み失敗: {error}", "Failed to load font: {error}", "폰트 불러오기 실패: {error}", "字体加载失败：{error}", "字型載入失敗：{error}"],
    toastFontDeleted: ["カスタムフォントを削除しました", "Deleted custom font", "커스텀 폰트를 삭제했습니다", "已删除自定义字体", "已刪除自訂字型"],
    badgeUnregistered: ["未登録", "None", "미등록", "未登记", "未登錄"],
    fontEmptyText: [
      "手持ちのカスタムフォント (.ttf / .otf / .woff2) を読み込みできます",
      "Load your own custom font file (.ttf / .otf / .woff2)",
      "보유한 커스텀 폰트 (.ttf / .otf / .woff2)를 불러올 수 있습니다",
      "可加载本地自定义字体文件（.ttf / .otf / .woff2）",
      "可載入自備的自訂字型檔案（.ttf / .otf / .woff2）",
    ],
    sliderFontScale: ["文字サイズ倍率", "Font size scale", "글자 크기 배율", "字体大小倍率", "字體大小倍率"],
    sliderLetterSpacing: ["字間（文字間隔）", "Letter spacing", "자간 (글자 간격)", "字距（字符间距）", "字距（字元間距）"],
  };

  function otpText(key, vars) {
    let lang = "ja";
    try {
      lang = (api.i18n && typeof api.i18n.getLang === "function" && api.i18n.getLang()) || "ja";
    } catch {}
    const entry = OTP_I18N[key];
    const idx = OTP_LANGS.indexOf(lang);
    let text = Array.isArray(entry) ? (entry[idx] ?? entry[0]) : key;
    if (vars && typeof vars === "object") {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    return text;
  }

  const COLOR_PRESETS = [
    {
      id: "reset",
      labelKey: "preset_reset",
      accent: "", border: "", text: "",
      sidebarBg: "", sidebarText: "", sidebarAccent: "",
      bg: "", cardBg: "", fg: "", mutedFg: "",
    },
    {
      id: "sky",
      labelKey: "preset_sky",
      accent: "#0284c7", border: "#7dd3fc", text: "#ffffff",
      sidebarBg: "#f0f9ff", sidebarText: "#0f172a", sidebarAccent: "#e0f2fe",
      bg: "#ffffff", cardBg: "#ffffff", fg: "#0f172a", mutedFg: "#475569",
    },
    {
      id: "mint",
      labelKey: "preset_mint",
      accent: "#059669", border: "#6ee7b7", text: "#ffffff",
      sidebarBg: "#ecfdf5", sidebarText: "#064e3b", sidebarAccent: "#d1fae5",
      bg: "#f8fffc", cardBg: "#ffffff", fg: "#0f172a", mutedFg: "#475569",
    },
    {
      id: "lavender",
      labelKey: "preset_lavender",
      accent: "#7c3aed", border: "#c4b5fd", text: "#ffffff",
      sidebarBg: "#f5f3ff", sidebarText: "#2e1065", sidebarAccent: "#ede9fe",
      bg: "#fcfbff", cardBg: "#ffffff", fg: "#1e1b4b", mutedFg: "#5b557a",
    },
    {
      id: "amber",
      labelKey: "preset_amber",
      accent: "#d97706", border: "#fcd34d", text: "#ffffff",
      sidebarBg: "#fffbeb", sidebarText: "#451a03", sidebarAccent: "#fef3c7",
      bg: "#fffdf7", cardBg: "#ffffff", fg: "#292524", mutedFg: "#78716c",
    },
    {
      id: "rose",
      labelKey: "preset_rose",
      accent: "#e11d48", border: "#fda4af", text: "#ffffff",
      sidebarBg: "#fff1f2", sidebarText: "#4c0519", sidebarAccent: "#ffe4e6",
      bg: "#fffafa", cardBg: "#ffffff", fg: "#1f2937", mutedFg: "#6b7280",
    },
    {
      id: "cream",
      labelKey: "preset_cream",
      accent: "#b45309", border: "#e7d5b8", text: "#ffffff",
      sidebarBg: "#f5ede0", sidebarText: "#3b2f2f", sidebarAccent: "#eadcc6",
      bg: "#fbf8f1", cardBg: "#fffdf9", fg: "#2d2420", mutedFg: "#72645a",
    },
    {
      id: "midnight",
      labelKey: "preset_midnight",
      accent: "#38bdf8", border: "#334155", text: "#082f49",
      sidebarBg: "#0f172a", sidebarText: "#e2e8f0", sidebarAccent: "#1e293b",
      bg: "#0b1120", cardBg: "#111827", fg: "#f1f5f9", mutedFg: "#94a3b8",
    },
    {
      id: "forest_dark",
      labelKey: "preset_forest_dark",
      accent: "#34d399", border: "#26463b", text: "#022c22",
      sidebarBg: "#0b1d17", sidebarText: "#d1fae5", sidebarAccent: "#133027",
      bg: "#081410", cardBg: "#0f241d", fg: "#ecfdf5", mutedFg: "#86b5a5",
    },
  ];

  const GLASS_PRESETS = [
    { id: "solid", labelKey: "glass_solid", surfaceOpacity: 1.0, sidebarOpacity: 1.0, glassBlur: 0, radius: 8 },
    { id: "soft_glass", labelKey: "glass_soft_glass", surfaceOpacity: 0.82, sidebarOpacity: 0.78, glassBlur: 10, radius: 12 },
    { id: "clear_glass", labelKey: "glass_clear_glass", surfaceOpacity: 0.62, sidebarOpacity: 0.56, glassBlur: 16, radius: 16 },
  ];

  const FONT_PRESETS = [
    { id: "default", labelKey: "font_default" },
    { id: "yugothic", labelKey: "font_yugothic" },
    { id: "meiryo", labelKey: "font_meiryo" },
    { id: "bizud", labelKey: "font_bizud" },
    { id: "yumincho", labelKey: "font_yumincho" },
    { id: "rounded", labelKey: "font_rounded" },
    { id: "mono", labelKey: "font_mono" },
    { id: "custom", labelKey: "font_custom" },
  ];

  const COLOR_PICKER_GROUPS = [
    {
      titleKey: "colorGroupBasic",
      items: [
        { key: "accent", labelKey: "color_accent", fallback: "#0284c7" },
        { key: "text", labelKey: "color_text", fallback: "#ffffff" },
        { key: "border", labelKey: "color_border", fallback: "#7dd3fc" },
      ],
    },
    {
      titleKey: "colorGroupSidebar",
      items: [
        { key: "sidebarBg", labelKey: "color_sidebarBg", fallback: "#f0f9ff" },
        { key: "sidebarText", labelKey: "color_sidebarText", fallback: "#0f172a" },
        { key: "sidebarAccent", labelKey: "color_sidebarAccent", fallback: "#e0f2fe" },
      ],
    },
    {
      titleKey: "colorGroupSurface",
      items: [
        { key: "bg", labelKey: "color_bg", fallback: "#ffffff" },
        { key: "cardBg", labelKey: "color_cardBg", fallback: "#ffffff" },
        { key: "fg", labelKey: "color_fg", fallback: "#111827" },
        { key: "mutedFg", labelKey: "color_mutedFg", fallback: "#64748b" },
      ],
    },
  ];

  const COLOR_STATE_KEYS = [
    "accent",
    "border",
    "text",
    "sidebarBg",
    "sidebarText",
    "sidebarAccent",
    "bg",
    "cardBg",
    "fg",
    "mutedFg",
  ];

  const BG_FIT_OPTIONS = [
    { v: "cover", labelKey: "bgFitCover" },
    { v: "contain", labelKey: "bgFitContain" },
    { v: "fill", labelKey: "bgFitFill" },
  ];

  const STRING_STATE_KEYS = [
    "presetId",
    ...COLOR_STATE_KEYS,
    "bgMode",
    "bgFit",
    "bgOverlayColor",
    "surfaceTint",
    "fontPreset",
  ];

  const NUMBER_STATE_KEYS = [
    "bgVersion",
    "bgOpacity",
    "bgBlur",
    "bgBrightness",
    "bgSaturation",
    "bgPlaybackRate",
    "bgOverlayOpacity",
    "surfaceOpacity",
    "sidebarOpacity",
    "glassBlur",
    "radius",
    "customFontVersion",
    "fontScale",
    "letterSpacing",
  ];

  const ALLOWED_BG_MODES = new Set(["none", "image", "video"]);
  const ALLOWED_BG_FITS = new Set(["cover", "contain", "fill"]);
  const ALLOWED_FONT_PRESETS = new Set(FONT_PRESETS.map((p) => p.id));

  // --- State & persistence ---

  function defaultState() {
    return {
      presetId: "reset",
      accent: "",
      border: "",
      text: "",
      sidebarBg: "",
      sidebarText: "",
      sidebarAccent: "",
      bg: "",
      cardBg: "",
      fg: "",
      mutedFg: "",
      bgMode: "none",
      bgVersion: 0,
      bgFit: "cover",
      bgOpacity: 0.45,
      bgBlur: 0,
      bgBrightness: 1.0,
      bgSaturation: 1.0,
      bgPlaybackRate: 1.0,
      bgOverlayColor: "#000000",
      bgOverlayOpacity: 0.15,
      surfaceOpacity: 1.0,
      sidebarOpacity: 1.0,
      glassBlur: 0,
      surfaceTint: "",
      radius: 8,
      fontPreset: "default",
      customFontVersion: 0,
      fontScale: 1.0,
      letterSpacing: 0,
    };
  }

  let state = defaultState();
  let mediaMap = {};
  let saveTimer = null;
  let unsubLang = null;

  if (typeof api.dispose === "function") {
    api.dispose(() => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (typeof unsubLang === "function") {
        unsubLang();
        unsubLang = null;
      }
    });
  }

  function isDefaultVisual(st) {
    return (
      COLOR_STATE_KEYS.every((k) => !st[k]) &&
      st.bgMode === "none" &&
      st.surfaceOpacity >= 0.999 &&
      st.sidebarOpacity >= 0.999 &&
      st.glassBlur === 0 &&
      !st.surfaceTint &&
      st.radius === 8 &&
      st.fontPreset === "default" &&
      Math.abs(st.fontScale - 1.0) < 0.005 &&
      Math.abs(st.letterSpacing) < 0.001
    );
  }

  function buildThemePayload(st) {
    if (isDefaultVisual(st)) return {};
    const payload = {};
    if (st.accent) payload["--kap-plugin-accent"] = st.accent;
    if (st.border) payload["--kap-plugin-border"] = st.border;
    if (st.text) payload["--kap-plugin-text"] = st.text;
    if (st.sidebarBg) payload["--kap-plugin-sidebar-bg"] = st.sidebarBg;
    if (st.sidebarText) payload["--kap-plugin-sidebar-text"] = st.sidebarText;
    if (st.sidebarAccent) payload["--kap-plugin-sidebar-accent"] = st.sidebarAccent;
    if (st.bg) payload["--kap-plugin-bg"] = st.bg;
    if (st.cardBg) payload["--kap-plugin-card-bg"] = st.cardBg;
    if (st.fg) payload["--kap-plugin-fg"] = st.fg;
    if (st.mutedFg) payload["--kap-plugin-muted-fg"] = st.mutedFg;

    if (st.bgMode !== "none" && mediaMap[BG_SLOT]) {
      payload.bgMode = st.bgMode;
      payload.bgSlot = BG_SLOT;
      payload.bgVersion = st.bgVersion || mediaMap[BG_SLOT].updatedAt || 1;
      payload.bgFit = st.bgFit;
      payload.bgOpacity = st.bgOpacity;
      payload.bgBlur = st.bgBlur;
      payload.bgBrightness = st.bgBrightness;
      payload.bgSaturation = st.bgSaturation;
      payload.bgPlaybackRate = st.bgPlaybackRate;
      payload.bgOverlayColor = st.bgOverlayColor || "#000000";
      payload.bgOverlayOpacity = st.bgOverlayOpacity;
    } else {
      payload.bgMode = "none";
    }

    payload.surfaceOpacity = st.surfaceOpacity;
    payload.sidebarOpacity = st.sidebarOpacity;
    payload.glassBlur = st.glassBlur;
    if (st.surfaceTint) payload.surfaceTint = st.surfaceTint;
    payload.radius = st.radius;

    if (st.fontPreset === "custom" && mediaMap[FONT_SLOT]) {
      payload.fontPreset = "custom";
      payload.customFontSlot = FONT_SLOT;
      payload.customFontVersion = st.customFontVersion || mediaMap[FONT_SLOT].updatedAt || 1;
    } else {
      payload.fontPreset = st.fontPreset === "custom" ? "default" : st.fontPreset;
    }
    payload.fontScale = st.fontScale;
    payload.letterSpacing = st.letterSpacing;
    return payload;
  }

  async function applyState(immediateSave) {
    await api.theme.set(buildThemePayload(state));
    if (immediateSave) {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      await api.storage.set(STATE_KEY, state);
    } else {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        api.storage.set(STATE_KEY, state).catch(() => {});
      }, 220);
    }
  }

  function formatBytes(n) {
    const num = Number(n || 0);
    if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MiB`;
    if (num >= 1024) return `${Math.round(num / 1024)} KB`;
    return `${num} B`;
  }

  // FIND-05: ホワイトリスト抽出でプロトタイプ汚染 (__proto__/constructor/prototype) と未知キーを遮断
  function sanitizeSavedState(saved) {
    const out = defaultState();
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return out;
    const has = (k) => Object.prototype.hasOwnProperty.call(saved, k);
    for (const key of STRING_STATE_KEYS) {
      if (!has(key)) continue;
      const val = saved[key];
      if (typeof val !== "string") continue;
      if (key === "bgMode" && !ALLOWED_BG_MODES.has(val)) continue;
      if (key === "bgFit" && !ALLOWED_BG_FITS.has(val)) continue;
      if (key === "fontPreset" && !ALLOWED_FONT_PRESETS.has(val)) continue;
      out[key] = val;
    }
    for (const key of NUMBER_STATE_KEYS) {
      if (!has(key)) continue;
      const val = saved[key];
      if (typeof val === "number" && Number.isFinite(val)) out[key] = val;
    }
    return out;
  }

  async function loadInitialState() {
    try {
      mediaMap = (await api.theme.listMedia()) || {};
    } catch {
      mediaMap = {};
    }
    try {
      const saved = await api.storage.get(STATE_KEY);
      if (saved && typeof saved === "object" && !Array.isArray(saved)) {
        state = sanitizeSavedState(saved);
      } else {
        const legacy = await api.storage.get(LEGACY_KEY);
        const p = COLOR_PRESETS.find((x) => x.id === legacy);
        if (p && p.accent) {
          state = sanitizeSavedState({ presetId: p.id, accent: p.accent, border: p.border, text: p.text });
        }
      }
      if (state.bgMode !== "none" && !mediaMap[BG_SLOT]) state.bgMode = "none";
      if (state.fontPreset === "custom" && !mediaMap[FONT_SLOT]) state.fontPreset = "default";
      await api.theme.set(buildThemePayload(state));
    } catch {}
  }

  const initPromise = loadInitialState();

  // --- Lightweight DOM helpers (no innerHTML sinks) ---

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [key, val] of Object.entries(props)) {
        if (val === undefined || val === null) continue;
        if (key === "className") node.className = val;
        else if (key === "text") node.textContent = val;
        else if (key === "style") {
          for (const [sk, sv] of Object.entries(val)) node.style[sk] = sv;
        } else if (key.startsWith("on") && typeof val === "function") {
          node.addEventListener(key.slice(2).toLowerCase(), val);
        } else {
          node[key] = val;
        }
      }
    }
    for (const child of children) {
      if (child === undefined || child === null || child === false) continue;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return node;
  }

  function clearEl(node) {
    if (typeof node.replaceChildren === "function") node.replaceChildren();
    else while (node.firstChild) node.removeChild(node.firstChild);
  }

  function makeCard(titleText, rightNode, ...bodyNodes) {
    return el("section", { className: "otp-card" },
      el("div", { className: "otp-card-head" },
        el("h3", { className: "otp-card-title", text: titleText }),
        rightNode || null
      ),
      ...bodyNodes
    );
  }

  function makeSlider(opts) {
    const valEl = el("span", { className: "otp-val", text: opts.format(opts.value) });
    const input = el("input", {
      type: "range",
      className: "otp-range",
      min: String(opts.min),
      max: String(opts.max),
      step: String(opts.step),
      value: String(opts.value),
      id: opts.id,
      onInput: () => {
        const v = Number(input.value);
        valEl.textContent = opts.format(v);
        opts.onChange(v);
      },
    });
    return el("div", { className: "otp-field" },
      el("div", { className: "otp-field-head" }, el("span", { text: opts.label }), valEl),
      input
    );
  }

  function makeClearableColorItem(labelText, value, clearLabel, onInput, onClear) {
    const picker = el("input", { type: "color", value, onInput: () => onInput(picker.value) });
    const clearBtn = el("button", {
      type: "button",
      className: "otp-btn",
      style: { height: "24px", padding: "0 7px" },
      text: clearLabel,
      onClick: async (e) => {
        e.preventDefault();
        await onClear();
      },
    });
    return el("label", { className: "otp-color-item" },
      el("span", { text: labelText }),
      el("span", { className: "otp-row" }, picker, clearBtn)
    );
  }

  // --- Section builders ---

  function buildHeaderSection(draw) {
    return el("div", { className: "otp-header" },
      el("div", null,
        el("h2", { className: "otp-title", text: otpText("studioTitle") }),
        el("div", {
          className: "otp-muted",
          text: otpText("studioDesc"),
        })
      ),
      el("button", {
        type: "button",
        className: "otp-btn danger",
        id: "otp-reset-all",
        text: otpText("resetAllBtn"),
        onClick: async () => {
          state = defaultState();
          await applyState(true);
          api.toast(otpText("toastResetAll"), "info");
          draw();
        },
      })
    );
  }

  function buildColorSection(draw) {
    const grid = el("div", { className: "otp-grid" });
    for (const p of COLOR_PRESETS) {
      const label = otpText(p.labelKey);
      const btn = el("button", {
        type: "button",
        className: "otp-swatch" + (state.presetId === p.id ? " active" : ""),
        style: state.presetId === p.id && p.accent ? { borderColor: p.accent } : undefined,
        onClick: async () => {
          state.presetId = p.id;
          for (const k of COLOR_STATE_KEYS) {
            state[k] = p[k] || "";
          }
          await applyState(true);
          api.toast(p.accent ? otpText("toastPresetApplied", { name: otpText(p.labelKey) }) : otpText("toastPresetReset"), "ok");
          draw();
        },
      },
        el("span", { className: "otp-dot", style: { background: p.accent || "linear-gradient(135deg,#94a3b8,#cbd5e1)" } }),
        el("span", { text: label })
      );
      grid.appendChild(btn);
    }

    const groupNodes = COLOR_PICKER_GROUPS.map((group) => {
      const pickers = el("div", { className: "otp-color-grid" });
      for (const item of group.items) {
        pickers.appendChild(
          makeClearableColorItem(
            otpText(item.labelKey),
            state[item.key] || item.fallback,
            otpText("clearBtn"),
            (val) => {
              state.presetId = "custom";
              state[item.key] = val;
              applyState(false).catch(() => {});
            },
            async () => {
              state[item.key] = "";
              await applyState(true);
              draw();
            }
          )
        );
      }
      return el("div", { className: "otp-color-group" },
        el("div", { className: "otp-subhead", text: otpText(group.titleKey) }),
        pickers
      );
    });

    return makeCard(
      otpText("colorSectionTitle"),
      el("span", { className: "otp-muted", text: otpText("colorSectionSub") }),
      grid,
      ...groupNodes
    );
  }

  function buildBackgroundSection(draw) {
    const bgInfo = mediaMap[BG_SLOT] || null;
    const isActive = Boolean(bgInfo && state.bgMode !== "none");
    const badgeText = isActive
      ? (bgInfo.kind === "video" ? otpText("badgeVideo") : (bgInfo.ext === ".gif" ? otpText("badgeGif") : otpText("badgeImage")))
      : (bgInfo ? otpText("badgeHidden") : otpText("badgeUnset"));

    const bgInput = el("input", {
      type: "file",
      id: "otp-bg-file",
      className: "otp-hidden-input",
      accept: ".png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,image/*,video/mp4,video/webm",
    });
    const bgPickBtn = el("button", {
      type: "button",
      className: "otp-btn primary",
      text: bgInfo ? otpText("bgChangeBtn") : otpText("bgSelectBtn"),
      onClick: () => bgInput.click(),
    });
    bgInput.addEventListener("change", async () => {
      const file = bgInput.files && bgInput.files[0];
      bgInput.value = "";
      if (!file) return;
      bgPickBtn.disabled = true;
      bgPickBtn.textContent = otpText("uploadingBtn");
      try {
        const res = await api.theme.uploadMedia(BG_SLOT, file.name, new Uint8Array(await file.arrayBuffer()));
        mediaMap[BG_SLOT] = res;
        state.bgMode = res.kind === "video" ? "video" : "image";
        state.bgVersion = res.updatedAt || Date.now();
        if (state.surfaceOpacity >= 0.99) {
          state.surfaceOpacity = 0.84;
          state.sidebarOpacity = 0.8;
          state.glassBlur = 8;
        }
        await applyState(true);
        api.toast(otpText("toastBgApplied", { name: res.filename }), "ok");
        draw();
      } catch (err) {
        api.toast(otpText("toastLoadFailed", { error: err.message || err }), "error");
        bgPickBtn.disabled = false;
        bgPickBtn.textContent = bgInfo ? otpText("bgChangeBtn") : otpText("bgSelectBtn");
      }
    });

    const bgActions = el("div", { className: "otp-actions" }, bgInput, bgPickBtn);
    if (bgInfo) {
      bgActions.append(
        el("button", {
          type: "button",
          className: "otp-btn",
          text: state.bgMode === "none" ? otpText("bgShowBtn") : otpText("bgHideBtn"),
          onClick: async () => {
            state.bgMode = state.bgMode === "none" ? (bgInfo.kind === "video" ? "video" : "image") : "none";
            await applyState(true);
            draw();
          },
        }),
        el("button", {
          type: "button",
          className: "otp-btn danger",
          text: otpText("deleteBtn"),
          onClick: async () => {
            await api.theme.deleteMedia(BG_SLOT);
            delete mediaMap[BG_SLOT];
            state.bgMode = "none";
            await applyState(true);
            api.toast(otpText("toastBgDeleted"), "info");
            draw();
          },
        })
      );
    }

    const bgBox = el("div", { className: "otp-media-box" },
      el("div", { className: "otp-file-info" },
        el("span", { className: isActive ? "otp-badge" : "otp-badge neutral", text: badgeText }),
        el("span", {
          className: "otp-filename",
          id: "otp-bg-filename",
          text: bgInfo ? `${bgInfo.filename} (${formatBytes(bgInfo.size)})` : otpText("bgEmptyText"),
        })
      ),
      bgActions
    );

    const pct = (v) => `${Math.round(v * 100)}%`;
    const bgSliders = el("div", { className: "otp-sliders" },
      makeSlider({ id: "otp-bg-opacity", label: otpText("sliderBgOpacity"), min: 0, max: 1, step: 0.02, value: state.bgOpacity, format: pct, onChange: (v) => { state.bgOpacity = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-bg-blur", label: otpText("sliderBgBlur"), min: 0, max: 24, step: 1, value: state.bgBlur, format: (v) => `${v}px`, onChange: (v) => { state.bgBlur = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-bg-brightness", label: otpText("sliderBgBrightness"), min: 0.3, max: 1.6, step: 0.05, value: state.bgBrightness, format: pct, onChange: (v) => { state.bgBrightness = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-bg-saturation", label: otpText("sliderBgSaturation"), min: 0, max: 2.0, step: 0.05, value: state.bgSaturation, format: pct, onChange: (v) => { state.bgSaturation = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-bg-overlay", label: otpText("sliderBgOverlay"), min: 0, max: 0.85, step: 0.02, value: state.bgOverlayOpacity, format: pct, onChange: (v) => { state.bgOverlayOpacity = v; applyState(false).catch(() => {}); } }),
      bgInfo && bgInfo.kind === "video"
        ? makeSlider({ id: "otp-bg-rate", label: otpText("sliderBgRate"), min: 0.25, max: 2.0, step: 0.05, value: state.bgPlaybackRate, format: (v) => `${v.toFixed(2)}x`, onChange: (v) => { state.bgPlaybackRate = v; applyState(false).catch(() => {}); } })
        : null
    );

    const fitSelect = el("select", {
      className: "otp-select",
      onChange: () => { state.bgFit = fitSelect.value; applyState(true).catch(() => {}); },
    });
    for (const o of BG_FIT_OPTIONS) {
      fitSelect.appendChild(el("option", { value: o.v, text: otpText(o.labelKey), selected: state.bgFit === o.v }));
    }

    const ovColorText = el("span", { text: otpText("overlayColor") });
    const ovPicker = el("input", {
      type: "color",
      value: state.bgOverlayColor || "#000000",
      onInput: () => { state.bgOverlayColor = ovPicker.value; applyState(false).catch(() => {}); },
    });

    const bgExtraRow = el("div", { className: "otp-row" },
      el("label", { className: "otp-row", style: { fontSize: "12px" } }, otpText("bgFitLabel"), fitSelect),
      el("label", { className: "otp-color-item" }, ovColorText, ovPicker)
    );

    return makeCard(
      otpText("bgSectionTitle"),
      el("span", { className: "otp-muted", text: otpText("bgSectionHint") }),
      bgBox,
      bgSliders,
      bgExtraRow
    );
  }

  function buildGlassSection(draw) {
    const glassBtns = el("div", { className: "otp-actions" });
    for (const gp of GLASS_PRESETS) {
      const label = otpText(gp.labelKey);
      glassBtns.appendChild(
        el("button", {
          type: "button",
          className: "otp-btn",
          text: label,
          onClick: async () => {
            state.surfaceOpacity = gp.surfaceOpacity;
            state.sidebarOpacity = gp.sidebarOpacity;
            state.glassBlur = gp.glassBlur;
            state.radius = gp.radius;
            await applyState(true);
            api.toast(otpText("toastGlassApplied", { name: otpText(gp.labelKey) }), "ok");
            draw();
          },
        })
      );
    }

    const pct = (v) => `${Math.round(v * 100)}%`;
    const glassSliders = el("div", { className: "otp-sliders" },
      makeSlider({ id: "otp-surface-opacity", label: otpText("sliderSurfaceOpacity"), min: 0.15, max: 1.0, step: 0.02, value: state.surfaceOpacity, format: pct, onChange: (v) => { state.surfaceOpacity = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-sidebar-opacity", label: otpText("sliderSidebarOpacity"), min: 0.15, max: 1.0, step: 0.02, value: state.sidebarOpacity, format: pct, onChange: (v) => { state.sidebarOpacity = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-glass-blur", label: otpText("sliderGlassBlur"), min: 0, max: 24, step: 1, value: state.glassBlur, format: (v) => `${v}px`, onChange: (v) => { state.glassBlur = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-radius", label: otpText("sliderRadius"), min: 0, max: 24, step: 1, value: state.radius, format: (v) => `${v}px`, onChange: (v) => { state.radius = v; applyState(false).catch(() => {}); } })
    );

    const tintRow = el("div", { className: "otp-row" },
      makeClearableColorItem(
        otpText("surfaceTintLabel"),
        state.surfaceTint || "#ffffff",
        otpText("resetAutoBtn"),
        (val) => { state.surfaceTint = val; applyState(false).catch(() => {}); },
        async () => { state.surfaceTint = ""; await applyState(true); draw(); }
      )
    );

    return makeCard(otpText("glassSectionTitle"), glassBtns, glassSliders, tintRow);
  }

  function buildFontSection(draw) {
    const fontSelect = el("select", {
      className: "otp-select",
      id: "otp-font-preset",
      onChange: async () => {
        const next = fontSelect.value;
        if (next === "custom" && !mediaMap[FONT_SLOT]) {
          api.toast(otpText("toastSelectCustomFontFirst"), "info");
          fontSelect.value = state.fontPreset;
          return;
        }
        state.fontPreset = next;
        await applyState(true);
        api.toast(otpText("toastFontUpdated"), "ok");
      },
    });
    for (const fp of FONT_PRESETS) {
      const label = otpText(fp.labelKey);
      fontSelect.appendChild(
        el("option", {
          value: fp.id,
          text: fp.id === "custom" && !mediaMap[FONT_SLOT] ? otpText("fontCustomUnselected", { label }) : label,
          selected: state.fontPreset === fp.id,
        })
      );
    }

    const fontInfo = mediaMap[FONT_SLOT] || null;
    const fontInput = el("input", {
      type: "file",
      id: "otp-font-file",
      className: "otp-hidden-input",
      accept: ".ttf,.otf,.woff,.woff2",
    });
    const fontPickBtn = el("button", {
      type: "button",
      className: "otp-btn primary",
      text: fontInfo ? otpText("fontChangeBtn") : otpText("fontSelectBtn"),
      onClick: () => fontInput.click(),
    });
    fontInput.addEventListener("change", async () => {
      const file = fontInput.files && fontInput.files[0];
      fontInput.value = "";
      if (!file) return;
      fontPickBtn.disabled = true;
      fontPickBtn.textContent = otpText("loadingBtn");
      try {
        const res = await api.theme.uploadMedia(FONT_SLOT, file.name, new Uint8Array(await file.arrayBuffer()));
        mediaMap[FONT_SLOT] = res;
        state.fontPreset = "custom";
        state.customFontVersion = res.updatedAt || Date.now();
        await applyState(true);
        api.toast(otpText("toastFontApplied", { name: res.filename }), "ok");
        draw();
      } catch (err) {
        api.toast(otpText("toastFontLoadFailed", { error: err.message || err }), "error");
        fontPickBtn.disabled = false;
        fontPickBtn.textContent = fontInfo ? otpText("fontChangeBtn") : otpText("fontSelectBtn");
      }
    });

    const fontActions = el("div", { className: "otp-actions" }, fontInput, fontPickBtn);
    if (fontInfo) {
      fontActions.appendChild(
        el("button", {
          type: "button",
          className: "otp-btn danger",
          text: otpText("deleteBtn"),
          onClick: async () => {
            await api.theme.deleteMedia(FONT_SLOT);
            delete mediaMap[FONT_SLOT];
            if (state.fontPreset === "custom") state.fontPreset = "default";
            await applyState(true);
            api.toast(otpText("toastFontDeleted"), "info");
            draw();
          },
        })
      );
    }

    const fontBox = el("div", { className: "otp-media-box" },
      el("div", { className: "otp-file-info" },
        el("span", { className: fontInfo ? "otp-badge" : "otp-badge neutral", text: fontInfo ? fontInfo.ext.replace(".", "").toUpperCase() : otpText("badgeUnregistered") }),
        el("span", {
          className: "otp-filename",
          id: "otp-font-filename",
          text: fontInfo ? `${fontInfo.filename} (${formatBytes(fontInfo.size)})` : otpText("fontEmptyText"),
        })
      ),
      fontActions
    );

    const fontSliders = el("div", { className: "otp-sliders" },
      makeSlider({ id: "otp-font-scale", label: otpText("sliderFontScale"), min: 0.85, max: 1.25, step: 0.02, value: state.fontScale, format: (v) => `${Math.round(v * 100)}%`, onChange: (v) => { state.fontScale = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-letter-spacing", label: otpText("sliderLetterSpacing"), min: -0.02, max: 0.12, step: 0.005, value: state.letterSpacing, format: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(3)}em`, onChange: (v) => { state.letterSpacing = v; applyState(false).catch(() => {}); } })
    );

    return makeCard(
      otpText("fontSectionTitle"),
      el("span", { className: "otp-muted", text: otpText("fontSectionHint") }),
      el("div", { className: "otp-row" }, fontSelect),
      fontBox,
      fontSliders
    );
  }

  // --- Panel entry ---

  api.ui.registerSettingsPanel({
    id: "theme-pack-panel",
    title: otpText("studioTitle"),
    async render(container) {
      await initPromise;
      try {
        mediaMap = (await api.theme.listMedia()) || {};
      } catch {}

      function draw() {
        const wrap = el("div", { className: "otp-wrap" },
          buildHeaderSection(draw),
          buildColorSection(draw),
          buildBackgroundSection(draw),
          buildGlassSection(draw),
          buildFontSection(draw)
        );
        clearEl(container);
        container.appendChild(wrap);
      }

      if (typeof unsubLang === "function") {
        unsubLang();
        unsubLang = null;
      }
      if (api.i18n && typeof api.i18n.onLangChange === "function") {
        unsubLang = api.i18n.onLangChange(() => {
          draw();
        });
      }

      draw();
    },
  });
})(api);
