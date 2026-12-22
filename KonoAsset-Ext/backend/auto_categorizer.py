"""カテゴリ自動分別エンジン（階層ジャンル・複数特徴チェーン・対応アバター自動検出）."""

from __future__ import annotations
from .protection import synchronized

import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from .konoasset_store import ASSET_TYPE_FILES, KonoAssetStore
from .shared_bodies import DEFAULT_SHARED_BODY_GROUPS, resolve_shared_bodies


def _keyword_matches(keyword: str, text_lower: str) -> bool:
    kw_l = keyword.lower()
    if not kw_l:
        return False
    # 英数字のみの短いキーワードが "VRChat" の "hat" 等に誤爆しないよう単語境界を使う
    if kw_l.isascii() and kw_l.replace(" ", "").isalnum():
        return re.search(rf"(?<![a-z0-9]){re.escape(kw_l)}(?![a-z0-9])", text_lower) is not None
    return kw_l in text_lower


# よく使われるVRChatアバター名辞書（KonoAsset登録済みAvatar名も実行時に自動合流）
COMMON_VRCHAT_AVATARS: List[str] = [
    "キプフェル", "Kipfel", "マヌカ", "Manuka", "桔梗", "Kikyo", "森羅", "Shinra",
    "セレスティア", "Celestia", "舞夜", "Maya", "シフォン", "Chiffon", "ショコラ", "Chocolat",
    "薄荷", "Hakka", "ライム", "Lime", "ミルティナ", "Milltina", "カリン", "Karin",
    "ラスク", "Rusk", "萌", "Moe", "リーファ", "Rifa", "ルルネ", "Lulune",
    "しなの", "Shinano", "真冬", "Mafuyu", "ソフィナ", "セフィラ", "ラシューシャ",
    "ウルフェリア", "リアアリス", "水瀬", "Minase", "竜胆", "Rindo", "京", "Kyo",
    "Grus", "ムルル", "Mururu", "イメリス", "Imeris", "ここあ", "Cocoa",
]


# 優先順位付き・細かい階層ジャンル定義（大分類・小分類）
DEFAULT_CATEGORY_RULES: List[Dict[str, Any]] = [
    {
        "category": "衣装・靴",
        "group": "衣装",
        "keywords": [
            "靴", "ブーツ", "スニーカー", "パンプス", "ローファー", "サンダル", "ヒール",
            "シューズ", "スリッパ", "足元", "shoes", "boots", "sneaker", "footwear", "heels",
        ],
        "extensions": [],
    },
    {
        "category": "衣装・ドレス",
        "group": "衣装",
        "keywords": ["ドレス", "ワンピース", "メイド", "ゴスロリ", "ロリータ", "dress", "onepiece", "maid"],
        "extensions": [],
    },
    {
        "category": "衣装・水着",
        "group": "衣装",
        "keywords": ["水着", "ビキニ", "swimsuit", "bikini", "swimwear"],
        "extensions": [],
    },
    {
        "category": "衣装・和服",
        "group": "衣装",
        "keywords": ["和服", "着物", "浴衣", "袴", "振袖", "kimono", "yukata"],
        "extensions": [],
    },
    {
        "category": "衣装・制服",
        "group": "衣装",
        "keywords": ["制服", "セーラー", "ブレザー", "学生服", "uniform", "sailor"],
        "extensions": [],
    },
    {
        "category": "衣装",
        "group": "衣装",
        "keywords": [
            "衣装", "対応衣装", "服", "パーカー", "ジャケット", "スカート", "パンツ",
            "部屋着", "下着", "コスチューム", "コート", "ニット", "セーター", "シャツ",
            "ソックス", "タイツ", "outfit", "cloth", "clothing", "hoodie", "jacket",
            "costume", "wear",
        ],
        "extensions": [],
    },
    {
        "category": "髪型",
        "group": "髪型",
        "keywords": [
            "髪", "ヘア", "ヘアスタイル", "ツインテール", "ポニーテール", "ボブ",
            "ロングヘア", "ショートヘア", "前髪", "ウィッグ", "hair", "hairstyle", "wig",
        ],
        "extensions": [],
    },
    {
        "category": "アクセサリー・眼鏡",
        "group": "アクセサリー",
        "keywords": ["眼鏡", "メガネ", "めがね", "サングラス", "ゴーグル", "glasses", "eyewear", "goggles"],
        "extensions": [],
    },
    {
        "category": "アクセサリー・ケモミミ",
        "group": "アクセサリー",
        "keywords": ["ケモミミ", "獣耳", "猫耳", "犬耳", "狐耳", "うさ耳", "尻尾", "しっぽ", "kemonomimi", "tail", "ears"],
        "extensions": [],
    },
    {
        "category": "アクセサリー",
        "group": "アクセサリー",
        "keywords": [
            "アクセ", "アクセサリー", "ピアス", "イヤリング", "ネックレス", "指輪", "リング",
            "帽子", "キャップ", "リボン", "翼", "羽", "バッグ", "リュック", "チョーカー",
            "accessory", "earring", "necklace", "hat", "ribbon", "wing", "bag",
        ],
        "extensions": [],
    },
    {
        "category": "テクスチャ・色変え",
        "group": "テクスチャ",
        "keywords": [
            "色変え", "カラバリ", "カラーバリエーション", "改変テクスチャ", "色違い",
            "リカラー", "color variation", "recolor", "color pack",
        ],
        "extensions": [],
    },
    {
        "category": "テクスチャ・メイク",
        "group": "テクスチャ",
        "keywords": [
            "メイク", "アイテクスチャ", "瞳", "アイシャドウ", "リップ", "チーク",
            "タトゥー", "肌テクスチャ", "makeup", "eye texture", "tattoo", "skin texture",
        ],
        "extensions": [],
    },
    {
        "category": "テクスチャ",
        "group": "テクスチャ",
        "keywords": ["テクスチャ", "ノーマルマップ", "デカール", "texture", "normal map", "decal", "psd"],
        "extensions": [".psd", ".clip", ".tga"],
    },
    {
        "category": "アニメーション・動くテクスチャ",
        "group": "アニメーション",
        "keywords": [
            "動くテクスチャ", "アニメーションテクスチャ", "uvスクロール", "発光アニメ",
            "フリップブック", "gifテクスチャ", "animated texture", "uv scroll", "flipbook",
        ],
        "extensions": [],
    },
    {
        "category": "アニメーション",
        "group": "アニメーション",
        "keywords": [
            "アニメーション", "ポーズ", "エモート", "ダンス", "モーション", "待機モーション",
            "mmd", "afk", "animation", "pose", "emote", "dance", "motion",
        ],
        "extensions": [".anim", ".vmd"],
    },
    {
        "category": "表情・フェイストラッキング",
        "group": "表情",
        "keywords": [
            "表情", "表情セット", "表情改変", "フェイストラッキング", "vrcft",
            "face tracking", "expression", "faceemo", "リップシンク",
        ],
        "extensions": [],
    },
    {
        "category": "ギミック・音",
        "group": "システム",
        "keywords": [
            "音が鳴る", "足音", "効果音", "サウンド", "音声", "audio", "sound", "footstep",
            "se付き", "sfx", "音楽プレイヤー", "ミュージック",
        ],
        "extensions": [".wav", ".ogg", ".mp3"],
    },
    {
        "category": "システム",
        "group": "システム",
        "keywords": [
            "システム", "ギミック", "osc", "udon", "udonsharp", "vrcfury", "modular avatar",
            "exメニュー", "ペン", "カメラ", "ライト",
            "スイッチ", "トグル", "制御", "system", "gimmick",
            "toggle", "controller", "menu",
        ],
        "extensions": [],
    },
    {
        "category": "マテリアル",
        "group": "マテリアル",
        "keywords": [
            "マテリアル", "マットキャップ", "シェーダー", "プリセット", "liltoon", "poiyomi",
            "material", "matcap", "shader", "toon", "preset",
        ],
        "extensions": [".mat", ".shader"],
    },
    {
        "category": "ツール",
        "group": "ツール",
        "keywords": [
            "ツール", "エディタ拡張", "自動化", "変換", "最適化", "軽量化", "圧縮", "転送",
            "インポーター", "インストーラー", "ユーティリティ", "アトラス", "管理ツール",
            "tool", "editor", "utility", "importer", "installer", "optimizer", "converter",
            "meshdeleter", "avatar optimizer", "aaao",
        ],
        "extensions": [".cs"],
    },
    {
        "category": "3Dモデル",
        "group": "3Dモデル",
        "keywords": [
            "3dモデル", "素体", "アバター", "小物", "プロップ", "武器", "剣", "銃",
            "家具", "ワールド", "部屋", "背景", "ステージ", "3d model", "avatar",
            "prop", "weapon", "furniture", "world", "room", "stage",
        ],
        "extensions": [".fbx", ".vrm", ".blend", ".obj", ".glb"],
    },
]


class CategoryRulesStore:
    """プラグイン専用フォルダに分別ルール(JSON)を保存・読込する."""

    def __init__(self, rules_file: Path) -> None:
        self.rules_file = rules_file

    def load(self) -> List[Dict[str, Any]]:
        if not self.rules_file.exists():
            return [dict(r) for r in DEFAULT_CATEGORY_RULES]
        raw = json.loads(self.rules_file.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            raise ValueError("category_rules.json must be a list")
        return raw

    def save(self, rules: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        cleaned: List[Dict[str, Any]] = []
        for r in rules:
            if not isinstance(r, dict):
                continue
            cat = str(r.get("category") or "").strip()
            if not cat:
                continue
            group = str(r.get("group") or cat.split("・")[0]).strip()
            kws = [str(k).strip() for k in (r.get("keywords") or []) if str(k).strip()]
            exts = [
                str(e).strip().lower()
                for e in (r.get("extensions") or [])
                if str(e).strip()
            ]
            cleaned.append({"category": cat, "group": group, "keywords": kws, "extensions": exts})

        self.rules_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.rules_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(cleaned, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.rules_file)
        return cleaned

    def reset(self) -> List[Dict[str, Any]]:
        return self.save([dict(r) for r in DEFAULT_CATEGORY_RULES])


def _collect_asset_file_hints(data_dir: Path, asset_id: str) -> tuple[str, set[str]]:
    if not asset_id:
        return "", set()
    asset_dir = data_dir / "data" / asset_id
    if not asset_dir.exists() or not asset_dir.is_dir():
        return "", set()
    names: List[str] = []
    exts: set[str] = set()
    for fp in asset_dir.rglob("*"):
        if not fp.is_file() or fp.name.endswith(":Zone.Identifier"):
            continue
        names.append(fp.name.lower())
        if fp.suffix:
            exts.add(fp.suffix.lower())
    return " ".join(names), exts


def detect_supported_avatars(
    text_blob: str,
    known_avatars: Sequence[str],
) -> List[str]:
    """テキスト中から対応アバター名を自動検出する."""
    blob_l = text_blob.lower()
    detected: List[str] = []
    seen_lower: set[str] = set()
    for avatar in list(known_avatars) + COMMON_VRCHAT_AVATARS:
        av = avatar.strip()
        if len(av) < 2:
            continue
        av_l = av.lower()
        if av_l in seen_lower:
            continue
        if av_l in blob_l:
            detected.append(av)
            seen_lower.add(av_l)
    return detected


def suggest_category_for_asset(
    asset: Dict[str, Any],
    data_dir: Path,
    rules: Sequence[Dict[str, Any]],
    known_avatars: Sequence[str] = (),
    shared_body_groups: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """単一アセットに対する主カテゴリ・複合ジャンルチェーン・対応アバター候補を計算する."""
    desc = asset.get("description", {})
    name = str(desc.get("name") or "")
    name_l = name.lower()
    tags_list = [str(t) for t in (desc.get("tags") or [])]
    tags_l = " ".join(t.lower() for t in tags_list)
    memo = str(desc.get("memo") or "")
    memo_l = memo.lower()
    existing_cat = str(asset.get("category") or "").strip()
    existing_cat_l = existing_cat.lower()

    file_names_l, file_exts = _collect_asset_file_hints(data_dir, str(asset.get("id") or ""))

    scored_rules: List[Dict[str, Any]] = []

    for idx, rule in enumerate(rules):
        cat = str(rule.get("category") or "").strip()
        if not cat:
            continue
        score = 0
        reasons: List[str] = []

        for kw in rule.get("keywords") or []:
            kw_s = str(kw)
            if not kw_s:
                continue
            if _keyword_matches(kw_s, name_l):
                score += 3
                reasons.append(f"名前:{kw}")
            elif (
                _keyword_matches(kw_s, tags_l)
                or _keyword_matches(kw_s, memo_l)
                or _keyword_matches(kw_s, existing_cat_l)
            ):
                score += 2
                reasons.append(f"タグ/メモ:{kw}")
            elif _keyword_matches(kw_s, file_names_l):
                score += 1
                reasons.append(f"ファイル:{kw}")

        for ext in rule.get("extensions") or []:
            ext_l = str(ext).lower()
            if ext_l in file_exts:
                score += 2
                reasons.append(f"拡張子:{ext_l}")

        if score > 0:
            # 細分化カテゴリ（"・"あり）を同点時に優先
            is_specific = "・" in cat
            name_hit = any(r.startswith("名前:") for r in reasons)
            scored_rules.append(
                {
                    "category": cat,
                    "group": str(rule.get("group") or cat.split("・")[0]),
                    "score": score,
                    "isSpecific": is_specific,
                    "nameHit": name_hit,
                    "order": idx,
                    "reasons": reasons[:4],
                }
            )

    # 同一グループに細分化カテゴリ（例: 衣装・靴）がある場合は親（衣装）の重複を省く
    specific_groups = {r["group"] for r in scored_rules if r["isSpecific"]}
    filtered_rules = [
        r
        for r in scored_rules
        if not (not r["isSpecific"] and r["group"] in specific_groups and r["category"] == r["group"])
    ]

    # 複合ジャンルチェーンは自然な階層順（衣装→髪型→アクセ→テクスチャ→アニメ→ギミック→...）で並べる
    genre_chain: List[str] = [
        r["category"] for r in sorted(filtered_rules, key=lambda r: r["order"])
    ]

    # 主カテゴリは「名前にヒットしたルール（本体種別寄り）を優先 → スコア降順 → ルール定義順」
    primary_sorted = sorted(
        filtered_rules,
        key=lambda r: (
            not (r["nameHit"] and r["group"] in ("衣装", "髪型", "アクセサリー")),
            -r["score"],
            not r["isSpecific"],
            r["order"],
        ),
    )
    best = primary_sorted[0] if primary_sorted else None
    primary_cat = best["category"] if best else ""

    all_reasons: List[str] = []
    for r in scored_rules[:4]:
        for reason in r["reasons"]:
            if reason not in all_reasons:
                all_reasons.append(reason)

    text_blob = f"{name} {' '.join(tags_list)} {memo}"
    raw_detected_avatars = detect_supported_avatars(
        text_blob,
        known_avatars=known_avatars,
    )
    sb_groups = shared_body_groups if shared_body_groups is not None else DEFAULT_SHARED_BODY_GROUPS
    shared_info = resolve_shared_bodies(
        text_blob=text_blob,
        direct_avatars=raw_detected_avatars,
        primary_category=primary_cat,
        genre_chain=genre_chain,
        groups=sb_groups,
    )

    asset_type = str(asset.get("assetType") or "")
    can_apply = asset_type in ("AvatarWearable", "WorldObject", "OtherAsset")

    return {
        "assetId": asset.get("id"),
        "assetType": asset_type,
        "name": name,
        "creator": desc.get("creator", ""),
        "currentCategory": existing_cat,
        "suggestedCategory": primary_cat,
        "genreChain": genre_chain,
        "detectedAvatars": shared_info["detectedAvatars"],
        "sharedBodyAvatars": shared_info["sharedBodyAvatars"],
        "effectiveAvatars": shared_info["effectiveAvatars"],
        "sharedBodyGroups": shared_info["sharedBodyGroups"],
        "expandedBodyGroups": shared_info["expandedBodyGroups"],
        "sharedBodyTags": shared_info["sharedBodyTags"],
        "compatibilityScope": shared_info["compatibilityScope"],
        "compatibilityNote": shared_info["compatibilityNote"],
        "cautions": shared_info["cautions"],
        "score": best["score"] if best else 0,
        "matchedReasons": all_reasons[:6],
        "canApply": can_apply,
    }


def preview_auto_categorize(
    store: KonoAssetStore,
    rules: Sequence[Dict[str, Any]],
    only_unclassified: bool = True,
    shared_body_groups: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """対象アセットのカテゴリ自動判定プレビュー一覧を生成する."""
    all_assets = store.list_all_assets()
    known_avatars = [
        str(a.get("description", {}).get("name") or "").strip()
        for a in all_assets
        if a.get("assetType") == "Avatar"
    ]

    suggestions: List[Dict[str, Any]] = []
    matched_count = 0

    for asset in all_assets:
        asset_type = asset["assetType"]
        if asset_type == "Avatar":
            continue
        current_cat = str(asset.get("category") or "").strip()
        if only_unclassified and current_cat:
            continue

        suggestion = suggest_category_for_asset(
            asset,
            store.data_dir,
            rules,
            known_avatars=known_avatars,
            shared_body_groups=shared_body_groups,
        )
        if suggestion["suggestedCategory"]:
            matched_count += 1
        suggestions.append(suggestion)

    return {
        "totalEvaluated": len(suggestions),
        "matchedCount": matched_count,
        "availableCategories": [str(r["category"]) for r in rules if r.get("category")],
        "items": suggestions,
    }


@synchronized
def apply_category_assignments(
    store: KonoAssetStore,
    assignments: Sequence[Dict[str, Any]],
    allow_if_running: bool = False,
) -> Dict[str, Any]:
    """確定したカテゴリ・複合ジャンルタグ・対応アバターをKonoAsset JSONへ一括反映する."""
    assign_map: Dict[str, Dict[str, Any]] = {}
    for entry in assignments:
        aid = str(entry.get("assetId") or "").strip()
        if not aid:
            continue
        assign_map[aid] = {
            "category": str(entry.get("category") or "").strip(),
            "addTags": [str(t).strip() for t in (entry.get("addTags") or []) if str(t).strip()],
            "addSupportedAvatars": [
                str(a).strip() for a in (entry.get("addSupportedAvatars") or []) if str(a).strip()
            ],
        }

    modified_by_type: Dict[str, Dict[str, Any]] = {}
    changes: List[Dict[str, Any]] = []

    for asset_type in ("AvatarWearable", "WorldObject", "OtherAsset"):
        if asset_type not in ASSET_TYPE_FILES:
            continue
        raw = store.load_raw(asset_type)
        type_changed = False
        for asset in raw.get("data", []):
            aid = asset.get("id")
            if aid not in assign_map:
                continue
            spec = assign_map[aid]
            item_changed = False
            diff: Dict[str, Any] = {
                "assetId": aid,
                "assetType": asset_type,
                "name": asset.get("description", {}).get("name", ""),
            }

            new_cat = spec["category"]
            if new_cat and str(asset.get("category") or "") != new_cat:
                diff["before"] = str(asset.get("category") or "")
                diff["after"] = new_cat
                asset["category"] = new_cat
                item_changed = True

            if spec["addTags"]:
                desc = asset.setdefault("description", {})
                existing_tags = list(desc.get("tags", []))
                added_tags = [t for t in spec["addTags"] if t not in existing_tags]
                if added_tags:
                    existing_tags.extend(added_tags)
                    desc["tags"] = existing_tags
                    diff["addedTags"] = added_tags
                    item_changed = True

            if spec["addSupportedAvatars"] and asset_type == "AvatarWearable":
                existing_avs = list(asset.get("supportedAvatars", []))
                added_avs = [a for a in spec["addSupportedAvatars"] if a not in existing_avs]
                if added_avs:
                    asset["supportedAvatars"] = sorted(set(existing_avs).union(added_avs))
                    diff["addedSupportedAvatars"] = added_avs
                    item_changed = True

            if item_changed:
                type_changed = True
                changes.append(diff)

        if type_changed:
            modified_by_type[asset_type] = raw

    backup_info = None
    if modified_by_type:
        first = True
        for asset_type, payload in modified_by_type.items():
            info = store.save_raw_atomic(
                asset_type=asset_type,
                payload=payload,
                reason="auto_categorize",
                allow_if_running=allow_if_running,
                create_backup=first,
            )
            if first:
                backup_info = info
                first = False

    return {
        "updatedCount": len(changes),
        "changes": changes,
        "backup": backup_info,
    }
