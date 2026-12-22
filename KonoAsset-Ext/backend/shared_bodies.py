"""共通素体アバター辞書・部位別互換展開エンジン（案A対応）.

参考: https://note.com/halmond/n/n9c1c55a0d76f （【BOOTH】共通素体アバターまとめ）
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Sequence, Tuple


def _alias_matches(alias: str, text_lower: str) -> bool:
    al = alias.strip().lower()
    if len(al) < 2:
        return False
    if al.isascii() and al.replace(" ", "").replace("-", "").replace("_", "").isalnum():
        return re.search(rf"(?<![a-z0-9]){re.escape(al)}(?![a-z0-9])", text_lower) is not None
    return al in text_lower


# 35種類の共通素体グループ + 近似体型（自動展開しない注意グループ）
DEFAULT_SHARED_BODY_GROUPS: List[Dict[str, Any]] = [
    {
        "name": "まめふれんず",
        "creator": "もち山金魚",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["まめふれんず", "mamefriends", "まめひなた素体", "まめひなた共通素体"],
        "members": [
            {"name": "まめひなた", "aliases": ["まめひなた", "Mamehinata"]},
            {"name": "キプフェル", "aliases": ["キプフェル", "Kipfel"]},
            {"name": "クロンカ", "aliases": ["クロンカ", "clonka"]},
            {"name": "ウズルハ", "aliases": ["ウズルハ", "Uzuruha"]},
            {"name": "みつまめ", "aliases": ["みつまめ", "Mitsumame"]},
            {"name": "ウルタラ", "aliases": ["ウルタラ", "UltharA", "ulthara"]},
            {"name": "イサナイ・ヌク", "aliases": ["イサナイ・ヌク", "イサナイヌク", "Isanai Nuku"]},
            {"name": "イルネル", "aliases": ["イルネル", "Yilnel"]},
            {"name": "ノラフィリカ", "aliases": ["ノラフィリカ", "NoraFirika"]},
        ],
    },
    {
        "name": "まるぼでぃ(MARUBODY)",
        "creator": "ゐちち",
        "autoExpand": True,
        "caution": "MARUBODYはv1.0/v2.0で素体変更があり、シェイプキー名やPhysBone設定が作者ごとに異なります",
        "groupAliases": ["まるぼでぃ", "MARUBODY", "まるぼでぃアバターズ"],
        "members": [
            {"name": "イェーナ", "aliases": ["イェーナ", "Yena"]},
            {"name": "ネミア", "aliases": ["ネミア", "Nenmir"]},
            {"name": "リセ", "aliases": ["リセ", "Lise"]},
            {"name": "ルキフェル", "aliases": ["ルキフェル", "Lucifer"]},
            {"name": "かんぺきメイドメロトロン", "aliases": ["かんぺきメイドメロトロン", "メロトロン"]},
            {"name": "むんき", "aliases": ["むんき", "Munkki"]},
            {"name": "大神ララン", "aliases": ["大神ララン", "Ohkami Laran"]},
            {"name": "レティニア＆レティニエッタ", "aliases": ["レティニア", "レティニエッタ"]},
            {"name": "キルサイク", "aliases": ["キルサイク", "KILSIKE"]},
        ],
    },
    {
        "name": "＋Head",
        "creator": "よわい",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["+Head", "＋Head", "PlusHead", "+head"],
        "members": [
            {"name": "Alué(アルエ)", "aliases": ["Alué", "アルエ"]},
            {"name": "カルネ", "aliases": ["カルネ", "KALNE"]},
            {"name": "バメッサ", "aliases": ["バメッサ"]},
            {"name": "ルェルツ", "aliases": ["ルェルツ", "Rwerutu"]},
            {"name": "ガルッピ", "aliases": ["ガルッピ"]},
            {"name": "トネール", "aliases": ["トネール"]},
            {"name": "クプカ", "aliases": ["クプカ", "Kupka"]},
            {"name": "トガノ", "aliases": ["トガノ", "Togano"]},
            {"name": "アクセルくん", "aliases": ["アクセルくん"]},
            {"name": "シャオレイくん", "aliases": ["シャオレイくん", "Xiaolei"]},
            {"name": "ヴェルベイン", "aliases": ["ヴェルベイン"]},
            {"name": "ノアール", "aliases": ["ノアール"]},
            {"name": "フォウ", "aliases": ["フォウ", "Føw"]},
            {"name": "珀兎", "aliases": ["珀兎", "Hakuto"]},
            {"name": "ベイカー", "aliases": ["ベイカー"]},
            {"name": "桃華", "aliases": ["桃華", "Touka"]},
            {"name": "マロ", "aliases": ["マロ"]},
            {"name": "墨惺", "aliases": ["墨惺"]},
            {"name": "ジルド", "aliases": ["ジルド", "JiLuDo"]},
            {"name": "女装男子の曾我くん", "aliases": ["曾我くん"]},
            {"name": "久遠", "aliases": ["久遠"]},
            {"name": "灯祈深", "aliases": ["灯祈深", "テイゲ シン"]},
            {"name": "ルミエール", "aliases": ["ルミエール", "Lumiere"]},
            {"name": "4-carol", "aliases": ["4-carol"]},
            {"name": "サラミ・フォルマッジ", "aliases": ["サラミ・フォルマッジ"]},
            {"name": "四つ耳のヨルン", "aliases": ["四つ耳のヨルン", "ヨルン"]},
            {"name": "ENTo(エント)", "aliases": ["ENTo", "エント"]},
            {"name": "チャールズ", "aliases": ["チャールズ"]},
            {"name": "レシーグ", "aliases": ["レシーグ"]},
            {"name": "ミーツェ", "aliases": ["ミーツェ", "Mieze"]},
            {"name": "紅華", "aliases": ["紅華", "ホンファ"]},
            {"name": "プロキオ", "aliases": ["プロキオ", "Procyo"]},
            {"name": "12B", "aliases": ["12B"]},
            {"name": "オリオン", "aliases": ["オリオン"]},
            {"name": "イリスフテロ", "aliases": ["イリスフテロ", "Irisftero"]},
            {"name": "シュテ", "aliases": ["シュテ"]},
            {"name": "ウィジャー", "aliases": ["ウィジャー"]},
            {"name": "淵羽晶", "aliases": ["淵羽晶", "えんばしょう"]},
        ],
    },
    {
        "name": "MTbody",
        "creator": "みけじん",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["MTbody", "MTBody", "ミケテクボディ"],
        "members": [
            {"name": "APRONA(エプロナ)", "aliases": ["APRONA", "エプロナ"]},
            {"name": "ANGIE(アンジー)", "aliases": ["ANGIE", "アンジー"]},
            {"name": "ねことりのあくまKV", "aliases": ["ねことりのあくま"]},
            {"name": "桃芳", "aliases": ["桃芳"]},
            {"name": "もべ", "aliases": ["もべ", "mobe"]},
            {"name": "River", "aliases": ["River"]},
            {"name": "Nikaku", "aliases": ["Nikaku"]},
            {"name": "iu9(アイユーク)", "aliases": ["iu9", "アイユーク"]},
        ],
    },
    {
        "name": "LSbody",
        "creator": "よわい",
        "autoExpand": True,
        "caution": "LSbody素体は別売り（ヒール用シェイプキーなし）",
        "groupAliases": ["LSbody", "LSBody"],
        "members": [
            {"name": "セレスト", "aliases": ["セレスト"]},
            {"name": "みみの", "aliases": ["みみの"]},
            {"name": "りとり", "aliases": ["りとり"]},
            {"name": "スフェン", "aliases": ["スフェン"]},
            {"name": "とここちゃん", "aliases": ["とここちゃん"]},
        ],
    },
    {
        "name": "AABody",
        "creator": "トクナガ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["AABody", "AAbody"],
        "members": [
            {"name": "AKASHA(アカシャ)", "aliases": ["AKASHA", "アカシャ"]},
            {"name": "宙猫", "aliases": ["宙猫", "そらねこ"]},
            {"name": "つみげ", "aliases": ["つみげ", "Tsumige"]},
        ],
    },
    {
        "name": "ソルシエル素体",
        "creator": "HARIPON!!",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["ソルシエル素体", "PROJECT SOLCIEL", "SOLCIEL"],
        "members": [
            {"name": "シュウカ", "aliases": ["シュウカ", "SYUUKA"]},
            {"name": "ノイ", "aliases": ["ノイ", "NOI"]},
            {"name": "メロル", "aliases": ["メロル", "MEROL"]},
            {"name": "リルク", "aliases": ["リルク", "RIRUKU"]},
            {"name": "レノン", "aliases": ["レノン", "LENON"]},
        ],
    },
    {
        "name": "シャオマオ3共通素体",
        "creator": "竹本和司／タケワカ",
        "autoExpand": True,
        "caution": "アバターごとに素体サイズが異なる場合があります",
        "groupAliases": ["シャオマオ3共通素体"],
        "members": [
            {"name": "ヴィアメルト", "aliases": ["ヴィアメルト"]},
            {"name": "カヴァルリエ", "aliases": ["カヴァルリエ", "KAWAII VALKYRIE"]},
            {"name": "シャオマオ3", "aliases": ["シャオマオ3"]},
            {"name": "TONICA(トニカ)", "aliases": ["TONICA", "トニカ"]},
            {"name": "リュココ", "aliases": ["リュココ"]},
        ],
    },
    {
        "name": "bodyset2",
        "creator": "FLANK/Feedback03",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["bodyset2", "FLASTORE共通素体"],
        "members": [
            {"name": "スヴァルトリリヤ", "aliases": ["スヴァルトリリヤ"]},
            {"name": "セレニウム", "aliases": ["セレニウム"]},
            {"name": "Shery", "aliases": ["Shery"]},
            {"name": "鳴耶", "aliases": ["鳴耶"]},
            {"name": "NO.3", "aliases": ["NO.3"]},
            {"name": "Nio", "aliases": ["Nio"]},
            {"name": "フェイロン", "aliases": ["フェイロン"]},
            {"name": "ミュオン", "aliases": ["ミュオン"]},
            {"name": "Rono", "aliases": ["Rono"]},
        ],
    },
    {
        "name": "and ST共通素体",
        "creator": "ひゅうがなつ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["and ST共通素体", "ドットエスティ共通素体"],
        "members": [
            {"name": "一色晴", "aliases": ["一色晴", "一色 晴", "いっしきひより"]},
            {"name": "枡花蒼", "aliases": ["枡花蒼", "枡花 蒼", "ますはな あお"]},
        ],
    },
    {
        "name": "なのです共通素体",
        "creator": "シキランス",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["なのです共通素体", "スタジオなのです共通素体"],
        "members": [
            {"name": "くろにゃむ", "aliases": ["くろにゃむ", "KURONYAM"]},
            {"name": "双迦", "aliases": ["双迦", "SOKA"]},
            {"name": "ルギネア", "aliases": ["ルギネア", "RUGINEA"]},
        ],
    },
    {
        "name": "ライム共通素体",
        "creator": "こまど / komado",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["ライム共通素体", "ライム素体"],
        "members": [
            {"name": "ライム", "aliases": ["ライム", "Lime"]},
            {"name": "シフォン", "aliases": ["シフォン", "Chiffon"]},
            {"name": "ショコラ", "aliases": ["ショコラ", "Chocolat"]},
        ],
    },
    {
        "name": "INABA共通素体",
        "creator": "goLden takasan",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["INABA共通素体"],
        "members": [
            {"name": "INABA", "aliases": ["INABA"]},
            {"name": "狐雨", "aliases": ["狐雨", "Kosame"]},
            {"name": "椎名", "aliases": ["椎名", "Shiina"]},
            {"name": "Lilith(リリス)", "aliases": ["Lilith", "リリス"]},
        ],
    },
    {
        "name": "狐薄共通素体",
        "creator": "香坂もち",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["狐薄共通素体"],
        "members": [
            {"name": "狐薄", "aliases": ["狐薄", "Kohaku"]},
            {"name": "ヨール", "aliases": ["ヨール", "Yawl"]},
        ],
    },
    {
        "name": "リーファ共通素体",
        "creator": "ひゅうがなつ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["リーファ共通素体", "小動物素体"],
        "members": [
            {"name": "リーファ", "aliases": ["リーファ", "Rifa"]},
            {"name": "ルーナリット", "aliases": ["ルーナリット"]},
        ],
    },
    {
        "name": "セフィラ共通素体",
        "creator": "有坂みと",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["セフィラ共通素体", "アッシュ共通素体"],
        "members": [
            {"name": "アッシュ", "aliases": ["アッシュ"]},
            {"name": "セフィラ", "aliases": ["セフィラ", "Sephira"]},
        ],
    },
    {
        "name": "プラチナ共通素体",
        "creator": "有坂みと",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["プラチナ共通素体"],
        "members": [
            {"name": "ナユ", "aliases": ["ナユ", "Nayu"]},
            {"name": "プラチナ", "aliases": ["プラチナ", "Platinum"]},
            {"name": "ホノカ", "aliases": ["ホノカ", "Honoka"]},
        ],
    },
    {
        "name": "リミリア共通素体",
        "creator": "SKYMY",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["リミリア共通素体"],
        "members": [
            {"name": "エルキュナ2", "aliases": ["エルキュナ2", "ERUQYUNA2"]},
            {"name": "リミリア", "aliases": ["リミリア", "LIMILIA"]},
        ],
    },
    {
        "name": "ウラモ共通素体",
        "creator": "かなﾘぁ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["ウラモ共通素体"],
        "members": [
            {"name": "ウラモ", "aliases": ["ウラモ"]},
            {"name": "ハオラン", "aliases": ["ハオラン", "HAOLAN"]},
        ],
    },
    {
        "name": "あのん共通素体",
        "creator": "長兎路こより",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["あのん共通素体"],
        "members": [
            {"name": "あのん", "aliases": ["あのん"]},
            {"name": "むろむ", "aliases": ["むろむ"]},
        ],
    },
    {
        "name": "イズール共通素体",
        "creator": "びきたん",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["イズール共通素体"],
        "members": [
            {"name": "イズール", "aliases": ["イズール", "Izul"]},
            {"name": "エルミーナ", "aliases": ["エルミーナ", "Elmina"]},
        ],
    },
    {
        "name": "ニャスカ共通素体",
        "creator": "火村ユウヤ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["ニャスカ共通素体"],
        "members": [
            {"name": "大神リュカ", "aliases": ["大神リュカ", "Ohkami Lyuca"]},
            {"name": "ニャスカ", "aliases": ["ニャスカ", "Nyasuka"]},
        ],
    },
    {
        "name": "ソラハ共通素体",
        "creator": "こここや",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["ソラハ共通素体"],
        "members": [
            {"name": "ソラハ", "aliases": ["ソラハ"]},
            {"name": "つぼみ", "aliases": ["つぼみ"]},
        ],
    },
    {
        "name": "ティコ共通素体",
        "creator": "せう",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["ティコ共通素体"],
        "members": [
            {"name": "ティコ", "aliases": ["ティコ", "Tycho"]},
            {"name": "ポプリ", "aliases": ["ポプリ", "Popuri"]},
        ],
    },
    {
        "name": "APOLLO共通素体",
        "creator": "まべ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["APOLLO共通素体", "APOLLO素体"],
        "members": [
            {"name": "APOLLO", "aliases": ["APOLLO"]},
            {"name": "Mμ(第二世代)", "aliases": ["Mμ"]},
        ],
    },
    {
        "name": "ホライズ共通素体",
        "creator": "寺井",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["ホライズ共通素体"],
        "members": [
            {"name": "ハーミット", "aliases": ["ハーミット", "Hermit"]},
            {"name": "ファルリア", "aliases": ["ファルリア", "Falria"]},
            {"name": "ホライズ", "aliases": ["ホライズ", "Horiz"]},
        ],
    },
    {
        "name": "梅雨(TSUYU)共通素体",
        "creator": "しゆ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["梅雨共通素体", "TSUYU共通素体"],
        "members": [
            {"name": "梅雨(TSUYU)", "aliases": ["梅雨", "TSUYU"]},
            {"name": "ラ・ユヌ＝テア", "aliases": ["ラ・ユヌ＝テア", "LaUne=Thea"]},
        ],
    },
    {
        "name": "ひびき(Hibiki)共通素体",
        "creator": "SakuSaku",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["ひびき共通素体", "SBodyOne"],
        "members": [
            {"name": "Sion(シオン)", "aliases": ["Sion"]},
            {"name": "セシリア・S・ライアーテル", "aliases": ["S.laiahTel", "ライアーテル"]},
            {"name": "ひびき(Hibiki)", "aliases": ["ひびき", "Hibiki"]},
            {"name": "Roa(ロア)", "aliases": ["Roa"]},
        ],
    },
    {
        "name": "犬巻わふ子共通素体",
        "creator": "たつお研究所",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["犬巻わふ子共通素体"],
        "members": [
            {"name": "犬巻わふ子", "aliases": ["犬巻わふ子"]},
            {"name": "キナリア", "aliases": ["キナリア"]},
        ],
    },
    {
        "name": "ちまぷに素体",
        "creator": "Hamuketsu/はむけつ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["ちまぷに素体"],
        "members": [
            {"name": "こうめ", "aliases": ["こうめ"]},
            {"name": "おもち", "aliases": ["おもち"]},
        ],
    },
    {
        "name": "KM3 Doll",
        "creator": "Hamuketsu/はむけつ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["KM3 Doll"],
        "members": [
            {"name": "ネロ(nero)", "aliases": ["nero"]},
            {"name": "ミリィ(mili)", "aliases": ["ミリィ", "mili"]},
        ],
    },
    {
        "name": "藻類観察会共通素体1",
        "creator": "オオカナダモ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["藻類観察会共通素体1"],
        "members": [
            {"name": "リディ", "aliases": ["リディ", "Lydie"]},
            {"name": "連翹", "aliases": ["連翹", "Rengyo"]},
        ],
    },
    {
        "name": "藻類観察会共通素体2",
        "creator": "オオカナダモ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["藻類観察会共通素体2"],
        "members": [
            {"name": "ローシュ", "aliases": ["ローシュ"]},
            {"name": "ルゥファ", "aliases": ["ルゥファ"]},
        ],
    },
    {
        "name": "藻類観察会共通素体A",
        "creator": "オオカナダモ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["藻類観察会共通素体A"],
        "members": [
            {"name": "トレーズ", "aliases": ["トレーズ"]},
            {"name": "ユーシア", "aliases": ["ユーシア"]},
            {"name": "シャンメイ", "aliases": ["シャンメイ"]},
            {"name": "ウェンルイ", "aliases": ["ウェンルイ"]},
            {"name": "ミーシャ", "aliases": ["ミーシャ"]},
            {"name": "エルミーヌ", "aliases": ["エルミーヌ"]},
            {"name": "こずえ", "aliases": ["こずえ"]},
            {"name": "ちよ", "aliases": ["ちよ"]},
        ],
    },
    {
        "name": "ルナト素体",
        "creator": "ぜれゔぃあ",
        "autoExpand": True,
        "caution": "",
        "groupAliases": ["ルナト素体"],
        "members": [
            {"name": "ルナト", "aliases": ["ルナト"]},
            {"name": "ネージュ", "aliases": ["ネージュ"]},
        ],
    },
    # --- 近似体型（共通素体ではないため自動展開しない） ---
    {
        "name": "こまどアバター（近似体型）",
        "creator": "こまど / komado",
        "autoExpand": False,
        "caution": "共通素体ではなく近似体型です（スケール調整が必要・水着など密着系はBlender調整推奨）",
        "groupAliases": ["こまどアバター"],
        "members": [
            {"name": "カリン", "aliases": ["カリン", "Karin"]},
            {"name": "ラスク", "aliases": ["ラスク", "Rusk"]},
            {"name": "ミルク", "aliases": ["ミルク", "Milk Re"]},
            {"name": "ミント", "aliases": ["ミント", "Mint"]},
        ],
    },
]


HEAD_ONLY_CATEGORIES = {
    "表情・フェイストラッキング",
    "テクスチャ・メイク",
    "髪型",
    "アクセサリー・眼鏡",
}

HEAD_ONLY_KEYWORDS = [
    "表情", "表情セット", "表情改変", "フェイストラッキング", "vrcft", "face tracking",
    "アイテクスチャ", "顔テクスチャ", "瞳テクスチャ", "リップシンク", "メイク",
    "髪型", "ヘアスタイル", "前髪", "ウィッグ", "expression", "eye texture", "face texture",
]

HEAD_ADJUST_CATEGORIES = {
    "アクセサリー・ケモミミ",
}

HEAD_ADJUST_KEYWORDS = [
    "帽子", "キャップ", "ベレー帽", "フード", "ヘアアクセ", "ヘアピン", "カチューシャ",
    "ヘッドドレス", "hat", "cap", "hood", "headpiece", "hairpin",
]

BODY_SHARED_PREFIXES = ("衣装",)


class SharedBodiesStore:
    """プラグイン専用フォルダに共通素体グループ辞書(JSON)を保存・読込する."""

    def __init__(self, file_path: Path) -> None:
        self.file_path = file_path

    def load(self) -> List[Dict[str, Any]]:
        if not self.file_path.exists():
            return json.loads(json.dumps(DEFAULT_SHARED_BODY_GROUPS, ensure_ascii=False))
        raw = json.loads(self.file_path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            raise ValueError("shared_bodies.json must be a list")
        return raw

    def save(self, groups: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        cleaned: List[Dict[str, Any]] = []
        for g in groups:
            if not isinstance(g, dict):
                continue
            name = str(g.get("name") or "").strip()
            if not name:
                continue
            members_clean: List[Dict[str, Any]] = []
            for m in g.get("members") or []:
                if isinstance(m, str) and m.strip():
                    members_clean.append({"name": m.strip(), "aliases": [m.strip()]})
                elif isinstance(m, dict) and str(m.get("name") or "").strip():
                    mname = str(m["name"]).strip()
                    aliases = [str(a).strip() for a in (m.get("aliases") or [mname]) if str(a).strip()]
                    if mname not in aliases:
                        aliases.insert(0, mname)
                    members_clean.append({"name": mname, "aliases": aliases})
            cleaned.append(
                {
                    "name": name,
                    "creator": str(g.get("creator") or "").strip(),
                    "autoExpand": bool(g.get("autoExpand", True)),
                    "caution": str(g.get("caution") or "").strip(),
                    "groupAliases": [
                        str(a).strip() for a in (g.get("groupAliases") or [name]) if str(a).strip()
                    ],
                    "members": members_clean,
                }
            )
        self.file_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.file_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(cleaned, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.file_path)
        return cleaned

    def reset(self) -> List[Dict[str, Any]]:
        return self.save(DEFAULT_SHARED_BODY_GROUPS)


def determine_compatibility_scope(
    primary_category: str,
    genre_chain: Sequence[str],
    text_blob: str,
) -> Tuple[str, str]:
    """アセットの部位・種別から共通素体の展開スコープを判定する."""
    text_l = text_blob.lower()
    cat = (primary_category or "").strip()

    # 1. 顔・頭専用（表情セット・メイク・髪型・眼鏡など）→ 絶対に素体展開しない
    if cat in HEAD_ONLY_CATEGORIES:
        return ("head_only", "顔・頭専用パーツのため個別アバター限定（共通素体へ展開しません）")

    # 衣装本体が主カテゴリの場合は「首から下」なので体パーツ優先
    if any(cat.startswith(p) for p in BODY_SHARED_PREFIXES):
        return ("body_shared", "体パーツ（衣装系）のため共通素体グループへ自動展開")

    # テキストに顔・表情専用ワードがある場合
    if any(_alias_matches(kw, text_l) for kw in HEAD_ONLY_KEYWORDS):
        return ("head_only", "表情・顔/頭向けパーツのため個別アバター限定（共通素体へ展開しません）")

    # 2. 帽子・フード・ケモミミ等（首・頭の重心位置差があるため自動展開は控え注意表示）
    if cat in HEAD_ADJUST_CATEGORIES or (
        cat.startswith("アクセサリー") and any(_alias_matches(kw, text_l) for kw in HEAD_ADJUST_KEYWORDS)
    ):
        return (
            "head_adjust",
            "帽子・頭周辺アクセは共通素体でも首/頭の位置調整が必要なため自動展開を保留",
        )

    # 3. 汎用アクセサリー（指輪・ネックレス・翼・バッグ等）や複合チェーンに衣装が含まれる場合
    if cat == "アクセサリー" or any(g.startswith("衣装") for g in genre_chain):
        return ("body_shared", "体向けパーツのため共通素体グループへ自動展開")

    return ("generic", "アバター非依存・または個別限定カテゴリのため共通素体展開なし")


def resolve_shared_bodies(
    text_blob: str,
    direct_avatars: Sequence[str],
    primary_category: str,
    genre_chain: Sequence[str],
    groups: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    """検出されたアバター名・素体名と部位スコープから、案Aの展開結果を算出する."""
    text_l = text_blob.lower()
    scope, scope_note = determine_compatibility_scope(primary_category, genre_chain, text_blob)

    # まず直接言及されたアバター名を正規化しつつ収集
    canonical_direct: List[str] = []
    seen_direct: set[str] = set()

    def _add_direct(name: str) -> None:
        key = name.lower()
        if key not in seen_direct:
            seen_direct.add(key)
            canonical_direct.append(name)

    matched_groups: List[Dict[str, Any]] = []
    matched_group_names: set[str] = set()

    # 辞書内のメンバー名・素体グループ名に一致するかチェック
    for g in groups:
        gname = str(g.get("name") or "").strip()
        if not gname:
            continue
        group_hit = any(_alias_matches(al, text_l) for al in (g.get("groupAliases") or []))
        member_hit = False
        for m in g.get("members") or []:
            mname = str(m.get("name") or "").strip()
            aliases = m.get("aliases") or [mname]
            if any(_alias_matches(al, text_l) for al in aliases) or any(
                d.lower() in [a.lower() for a in aliases] for d in direct_avatars
            ):
                _add_direct(mname)
                member_hit = True
        if (group_hit or member_hit) and gname not in matched_group_names:
            matched_group_names.add(gname)
            matched_groups.append(g)

    # 辞書外の直接検出アバターも維持（ただし既に正規化済みエイリアスと重複するものは省く）
    known_alias_to_canon: Dict[str, str] = {}
    for g in groups:
        for m in g.get("members") or []:
            mname = str(m.get("name") or "").strip()
            for al in m.get("aliases") or [mname]:
                known_alias_to_canon[str(al).lower()] = mname

    for av in direct_avatars:
        canon = known_alias_to_canon.get(av.lower(), av)
        _add_direct(canon)

    expanded_siblings: List[str] = []
    seen_all = set(seen_direct)
    shared_body_tags: List[str] = []
    cautions: List[str] = []
    expanded_group_names: List[str] = []

    for g in matched_groups:
        gname = str(g.get("name") or "")
        auto_expand = bool(g.get("autoExpand", True))
        caution = str(g.get("caution") or "").strip()
        if caution:
            cautions.append(f"{gname}: {caution}")

        if scope == "body_shared" and auto_expand:
            expanded_group_names.append(gname)
            tag_body = f"素体:{gname}"
            if tag_body not in shared_body_tags:
                shared_body_tags.append(tag_body)
            for m in g.get("members") or []:
                mname = str(m.get("name") or "").strip()
                if mname and mname.lower() not in seen_all:
                    seen_all.add(mname.lower())
                    expanded_siblings.append(mname)

    # 実際に同素体展開が行われた場合のみ「元対応:...」タグを付けて由来を残す（案A）
    if expanded_siblings:
        for orig in canonical_direct:
            tag_orig = f"元対応:{orig}"
            if tag_orig not in shared_body_tags:
                shared_body_tags.append(tag_orig)

    effective_avatars = list(canonical_direct) + list(expanded_siblings)

    note_parts = [scope_note]
    if expanded_group_names:
        note_parts.append(f"展開素体: {', '.join(expanded_group_names)}")
    if cautions:
        note_parts.extend(cautions)

    return {
        "detectedAvatars": canonical_direct,
        "sharedBodyAvatars": expanded_siblings,
        "effectiveAvatars": effective_avatars,
        "sharedBodyGroups": [str(g.get("name")) for g in matched_groups],
        "expandedBodyGroups": expanded_group_names,
        "sharedBodyTags": shared_body_tags,
        "compatibilityScope": scope,
        "compatibilityNote": " / ".join(note_parts),
        "cautions": cautions,
    }


def suggest_avatar_compat_tags(
    avatar_name: str,
    groups: Sequence[Dict[str, Any]] = DEFAULT_SHARED_BODY_GROUPS,
) -> List[str]:
    """アバター名から相互参照用タグ候補（本人＋共通素体名＋同素体メンバー）を提案する."""
    av = (avatar_name or "").strip()
    if not av:
        return []
    av_l = av.lower()
    suggested: List[str] = [av]
    seen = {av_l}

    def _add(val: str) -> None:
        v = val.strip()
        if v and v.lower() not in seen:
            seen.add(v.lower())
            suggested.append(v)

    for g in groups:
        if not g.get("autoExpand", True):
            continue
        members = g.get("members") or []
        hit = False
        for m in members:
            aliases = [str(m.get("name") or "")] + [str(a) for a in (m.get("aliases") or [])]
            if any(_alias_matches(al, av_l) or av_l == al.lower() for al in aliases if al):
                hit = True
                break
        if hit:
            _add(str(g.get("name") or ""))
            for al in g.get("groupAliases") or []:
                _add(str(al))
            for m in members:
                _add(str(m.get("name") or ""))
    return suggested


def find_compatible_assets(
    *,
    target_tags: Sequence[str],
    all_assets: Sequence[Dict[str, Any]],
    include_manual_fit: bool = True,
    exclude_asset_id: str = "",
) -> Dict[str, Any]:
    """相互参照タグ群と手動フィット優先ルールで互換アセットを検索する.

    優先ルール:
    - 明示的な互換性（supportedAvatars / tags / 名前）が一致するアセットは、
      include_manual_fit が False でも常に表示する（互換性が手動フィット設定より優先）。
    - include_manual_fit が True の場合は、手動フィットのみのアセットも追加表示する。
    """
    clean_tags = [str(t).strip() for t in target_tags if str(t).strip()]
    clean_tags_l = [t.lower() for t in clean_tags]

    matched_items: List[Dict[str, Any]] = []
    direct_count = 0
    manual_only_count = 0

    for asset in all_assets:
        if asset.get("id") == exclude_asset_id:
            continue
        if asset.get("assetType") == "Avatar":
            continue

        desc = asset.get("description") or {}
        extra = asset.get("extra") or {}
        is_manual_fit = bool(extra.get("manual_fit", False))

        supported = [str(a) for a in (asset.get("supportedAvatars") or [])]
        tags = [str(t) for t in (desc.get("tags") or [])]
        name = str(desc.get("name") or "")

        haystack_items = [s.lower() for s in supported + tags]
        name_l = name.lower()

        matched_by: List[str] = []
        for raw_t, t_l in zip(clean_tags, clean_tags_l):
            if any(t_l in h for h in haystack_items) or _alias_matches(raw_t, name_l):
                matched_by.append(raw_t)

        is_direct = len(matched_by) > 0
        if is_direct:
            direct_count += 1
            matched_items.append(
                {
                    "asset": asset,
                    "matchType": "direct_and_manual" if is_manual_fit else "direct",
                    "matchedBy": matched_by,
                    "isManualFit": is_manual_fit,
                }
            )
        elif include_manual_fit and is_manual_fit:
            manual_only_count += 1
            matched_items.append(
                {
                    "asset": asset,
                    "matchType": "manual_fit_only",
                    "matchedBy": ["手動フィット"],
                    "isManualFit": True,
                }
            )

    return {
        "queryTags": clean_tags,
        "includeManualFit": include_manual_fit,
        "totalCount": len(matched_items),
        "directCount": direct_count,
        "manualFitOnlyCount": manual_only_count,
        "items": matched_items,
    }
