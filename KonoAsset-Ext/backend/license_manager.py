"""ライセンス条件サイドカー管理（任意でKonoAsset純正タグへの同期にも対応）."""

from __future__ import annotations
from .protection import synchronized

from typing import Any, Dict, List, Sequence

from .hash_index import SidecarDB
from .konoasset_store import ASSET_TYPE_FILES, KonoAssetStore


VALID_TRI = ("unknown", "ok", "ng", "conditional")
VALID_CREDIT = ("unknown", "required", "optional", "not_required")

LICENSE_TAG_PREFIX = "lic:"

TAG_LABELS = {
    "allow_modify": {"ok": "改変OK", "ng": "改変NG", "conditional": "改変条件付"},
    "allow_redistribute": {"ok": "再配布OK", "ng": "再配布NG", "conditional": "再配布条件付"},
    "allow_commercial": {"ok": "商用OK", "ng": "商用NG", "conditional": "商用条件付"},
    "require_credit": {
        "required": "クレジット必須",
        "optional": "クレジット任意",
        "not_required": "クレジット不要",
    },
}


def validate_license_payload(raw: Dict[str, Any]) -> Dict[str, Any]:
    allow_modify = str(raw.get("allow_modify", "unknown"))
    allow_redistribute = str(raw.get("allow_redistribute", "unknown"))
    allow_commercial = str(raw.get("allow_commercial", "unknown"))
    require_credit = str(raw.get("require_credit", "unknown"))

    if allow_modify not in VALID_TRI:
        raise ValueError(f"Invalid allow_modify: {allow_modify}")
    if allow_redistribute not in VALID_TRI:
        raise ValueError(f"Invalid allow_redistribute: {allow_redistribute}")
    if allow_commercial not in VALID_TRI:
        raise ValueError(f"Invalid allow_commercial: {allow_commercial}")
    if require_credit not in VALID_CREDIT:
        raise ValueError(f"Invalid require_credit: {require_credit}")

    return {
        "allow_modify": allow_modify,
        "allow_redistribute": allow_redistribute,
        "allow_commercial": allow_commercial,
        "require_credit": require_credit,
        "license_url": str(raw.get("license_url", "")).strip(),
        "notes": str(raw.get("notes", "")).strip(),
    }


def has_license_signal(lic: Dict[str, Any]) -> bool:
    return bool(
        str(lic.get("license_url") or "").strip()
        or str(lic.get("notes") or "").strip()
        or lic.get("allow_modify", "unknown") != "unknown"
        or lic.get("allow_redistribute", "unknown") != "unknown"
        or lic.get("allow_commercial", "unknown") != "unknown"
        or lic.get("require_credit", "unknown") != "unknown"
    )


def _trim_trailing_url_punct(url: str) -> str:
    return url.strip().rstrip(")）]］}｝>＞.,。、！!？?;；:：'\"」』】〉》")


def _normalize_for_license_match(raw: str) -> str:
    out = []
    for ch in str(raw or ""):
        code = ord(ch)
        if ch == "\u3000":
            out.append(" ")
        elif 0xFF21 <= code <= 0xFF3A or 0xFF41 <= code <= 0xFF5A or 0xFF10 <= code <= 0xFF19:
            out.append(chr(code - 0xFEE0))
        elif ch == "（":
            out.append("(")
        elif ch == "）":
            out.append(")")
        elif ch == "：":
            out.append(":")
        else:
            out.append(ch)
    return "".join(out)


def _mask_modify_false_positives(src: str) -> str:
    import re

    s = re.sub(
        r"改変(?:後|済|済み|データ|版|した(?:もの|データ|ファイル|アセット|モデル)?|して|時)?(?:データ|版|ファイル|アセット|モデル)?(?:の|を)?(?:再配布|二次配布|再頒布)",
        "[MASK_MOD_REDIST]",
        src,
        flags=re.I,
    )
    s = re.sub(r"(?:再配布|二次配布|再頒布).{0,4}改変", "[MASK_MOD_REDIST]", s, flags=re.I)
    s = re.sub(
        r"(?:redistribution\s+of\s+modified|redistributing\s+modified|re-?distribute\s+modified)",
        "[MASK_MOD_REDIST]",
        s,
        flags=re.I,
    )
    s = re.sub(
        r"(?:R-?18|成人向け|センシティブ|NSFW)(?:向け|用)?(?:の)?(?:改変|modification|modify).{0,6}(?:禁止|NG|不可|お断り|prohibited|not\s+allowed)",
        "[MASK_MOD_R18]",
        s,
        flags=re.I,
    )
    return s


def extract_license_from_text(text: str) -> Dict[str, Any] | None:
    """BOOTH等の商品説明文からライセンス条件と規約URLをヒューリスティック抽出する."""
    import re

    src = _normalize_for_license_match(text).strip()
    if not src:
        return None

    lic: Dict[str, Any] = {
        "allow_modify": "unknown",
        "allow_redistribute": "unknown",
        "allow_commercial": "unknown",
        "require_credit": "unknown",
        "license_url": "",
        "notes": "",
    }

    urls = [
        _trim_trailing_url_punct(u)
        for u in re.findall(r"https?://[^\s<>\"')）\]］}｝>＞。、，,]+", src)
    ]
    urls = [u for u in urls if u]
    vn3_url = next((u for u in urls if re.search(r"vn3\.org|uvn3", u, re.I)), "")
    terms_url = vn3_url or next(
        (u for u in urls if re.search(r"license|terms|kiyaku|tos|rule|agreement", u, re.I)),
        "",
    )
    if terms_url:
        lic["license_url"] = terms_url[:500]

    m_text = _mask_modify_false_positives(src)
    if re.search(r"改変.{0,6}(?:条件付|条件|要相談|相談|要連絡|一部可|一部|応相談|制限)|一部改変|modification.{0,12}(?:conditional|ask|contact)", m_text, re.I):
        lic["allow_modify"] = "conditional"
    elif re.search(r"通常改変.{0,4}(?:OK|可|可能|許可|自由)", m_text, re.I):
        lic["allow_modify"] = "ok"
    elif re.search(r"改変.{0,4}(?:禁止|NG|不可|お断り)|no\s+modif|modifications?\s+(?:not\s+allowed|prohibited|forbidden)|do\s+not\s+modify", m_text, re.I):
        lic["allow_modify"] = "ng"
    elif re.search(r"改変.{0,4}(?:OK|可|可能|自由|歓迎|許可)|modifications?\s*(?:ok|allowed|permitted)|modifiable", m_text, re.I):
        lic["allow_modify"] = "ok"

    if re.search(r"(?:再配布|二次配布|再頒布).{0,6}(?:条件付|条件|要相談|相談|要連絡|応相談|一部|限定|許可を得)|redistribution.{0,12}(?:conditional|ask|contact)", src, re.I):
        lic["allow_redistribute"] = "conditional"
    elif re.search(r"(?:再配布|二次配布|再頒布|無断転載).{0,6}(?:禁止|NG|不可|お断り)|no\s+redistribut|redistribution\s+(?:not\s+allowed|prohibited|forbidden)|do\s+not\s+redistribute", src, re.I):
        lic["allow_redistribute"] = "ng"
    elif re.search(r"(?:再配布|二次配布|再頒布).{0,4}(?:OK|可|可能|自由|許可)|redistribution\s*(?:ok|allowed|permitted)", src, re.I):
        lic["allow_redistribute"] = "ok"

    if re.search(
        r"商用(?:利用)?.{0,10}(?:不可|禁止|NG).{0,6}(?:\(|,|、|但し|ただし|※).{0,24}(?:個人|VTuber|配信|収益化|動画).{0,12}(?:OK|可|可能|許可)",
        src,
        re.I,
    ) or re.search(
        r"商用(?:利用)?[はの]?(?:条件付|条件|要相談|相談|要連絡|応相談|個人.{0,4}可|一部)|個人(?:利用|の?収益化|VTuber)?.{0,8}(?:のみ|限定).{0,6}(?:OK|可|可能)|commercial.{0,12}(?:conditional|ask|contact|personal\s+streaming\s+ok)",
        src,
        re.I,
    ):
        lic["allow_commercial"] = "conditional"
    elif re.search(r"商用(?:利用)?.{0,4}(?:禁止|NG|不可|お断り)|非商用|non-?commercial|no\s+commercial|commercial\s+use\s+(?:not\s+allowed|prohibited|forbidden)", src, re.I):
        lic["allow_commercial"] = "ng"
    elif re.search(r"商用(?:利用)?.{0,4}(?:OK|可|可能|自由|許可)|commercial(?:\s+use)?\s*(?:ok|allowed|permitted)", src, re.I):
        lic["allow_commercial"] = "ok"

    if re.search(r"クレジット(?:表記)?(?:は|も)?.{0,4}(?:不要|なし|無し|いりません)|no\s+credit|credit\s+(?:is\s+)?not\s+required", src, re.I):
        lic["require_credit"] = "not_required"
    elif re.search(r"クレジット(?:表記)?(?:は|も)?.{0,4}(?:任意|お好みで)|credit\s*(?:is\s+)?optional", src, re.I):
        lic["require_credit"] = "optional"
    elif re.search(r"クレジット(?:表記)?(?:は|も)?.{0,4}(?:必須|必要|明記|お願い)|credit\s*(?:is\s+)?required|must\s+credit|attribution\s+required", src, re.I):
        lic["require_credit"] = "required"

    is_vn3 = bool(vn3_url) or bool(re.search(r"\bVN3\b|VN3ライセンス", src, re.I))
    if not has_license_signal(lic) and not is_vn3:
        return None
    lic["notes"] = "VN3ライセンス (BOOTH自動取得)" if is_vn3 else "BOOTH自動取得"
    return lic


def normalize_license_candidate(raw: Any, description: str = "") -> Dict[str, Any] | None:
    """送信済みlicenseオブジェクトまたは説明文から有効なライセンス辞書を生成する."""
    if isinstance(raw, dict):
        try:
            clean = validate_license_payload(raw)
            if has_license_signal(clean):
                return clean
        except ValueError:
            pass
    return extract_license_from_text(description)


def build_license_tags(lic: Dict[str, Any]) -> List[str]:
    tags: List[str] = []
    for field, mapping in TAG_LABELS.items():
        val = lic.get(field)
        if val in mapping:
            tags.append(f"{LICENSE_TAG_PREFIX}{mapping[val]}")
    return tags


@synchronized
def save_licenses_bulk(
    db: SidecarDB,
    store: KonoAssetStore,
    asset_ids: Sequence[str],
    license_payload: Dict[str, Any],
    sync_to_konoasset_tags: bool = False,
    allow_if_running: bool = False,
) -> Dict[str, Any]:
    """複数アセットへライセンス条件を一括保存する（任意でKonoAssetタグ同期）."""
    clean = validate_license_payload(license_payload)
    saved: List[Dict[str, Any]] = []
    for aid in asset_ids:
        saved.append(db.upsert_license(aid, clean))

    backup_info = None
    synced_count = 0
    if sync_to_konoasset_tags and asset_ids:
        target_ids = set(asset_ids)
        lic_tags = build_license_tags(clean)
        modified_by_type: Dict[str, Dict[str, Any]] = {}

        for asset_type in ASSET_TYPE_FILES:
            raw = store.load_raw(asset_type)
            changed = False
            for asset in raw.get("data", []):
                if asset.get("id") not in target_ids:
                    continue
                desc = asset.setdefault("description", {})
                existing = [
                    t for t in desc.get("tags", []) if not str(t).startswith(LICENSE_TAG_PREFIX)
                ]
                merged = existing + [t for t in lic_tags if t not in existing]
                if merged != desc.get("tags", []):
                    desc["tags"] = merged
                    changed = True
                    synced_count += 1
            if changed:
                modified_by_type[asset_type] = raw

        if modified_by_type:
            first = True
            for asset_type, payload in modified_by_type.items():
                info = store.save_raw_atomic(
                    asset_type=asset_type,
                    payload=payload,
                    reason="license_tag_sync",
                    allow_if_running=allow_if_running,
                    create_backup=first,
                )
                if first:
                    backup_info = info
                    first = False

    return {
        "savedCount": len(saved),
        "syncedTagCount": synced_count,
        "backup": backup_info,
        "items": saved,
    }
