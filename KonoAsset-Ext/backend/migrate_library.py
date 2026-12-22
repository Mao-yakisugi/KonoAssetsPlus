"""登録先を確認した旧版データを空のライブラリにコピーする。"""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile

from .backup_manager import BackupManager, METADATA_FILES
from .config import PluginConfig
from .library_identity import digest
from .hash_index import DEFAULT_BOX_ROWS, SidecarDB
from .protection import validate


_LEGACY_DEFAULT_ICONS = frozenset({"", "\U0001f4e6", "\U0001f51e"})


def _has_only_default_boxes(conn) -> bool:
    rows = [
        (r[0], r[1], "" if (r[2] or "") in _LEGACY_DEFAULT_ICONS else r[2], r[3], r[4], r[5])
        for r in conn.execute(
            "SELECT id, name, icon, sort_order, ai_hidden, is_r18_default FROM main.boxes"
        ).fetchall()
    ]
    return len(rows) == len(DEFAULT_BOX_ROWS) and set(rows) == set(DEFAULT_BOX_ROWS)


def copy_database(cfg, source):
    # 旧DBのスキーマ更新は一時コピー上でのみ実行する。
    with tempfile.TemporaryDirectory() as temp:
        snapshot = Path(temp) / "snapshot.db"
        with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as old:
            with closing(sqlite3.connect(snapshot)) as dest:
                old.backup(dest)
        SidecarDB(snapshot)
        with SidecarDB(cfg.db_path)._connect() as conn:
            conn.execute("ATTACH DATABASE ? AS legacy", (str(snapshot),))
            conn.execute("BEGIN IMMEDIATE")
            tables = conn.execute("SELECT name FROM main.sqlite_master WHERE type='table'").fetchall()
            for (table,) in tables:
                if table.startswith("sqlite_"):
                    continue
                if table == "library_owner":
                    if conn.execute("SELECT 1 FROM library_owner WHERE id != ?", (cfg.library_id,)).fetchone():
                        raise ValueError("登録先が一致しません")
                    continue
                name = '"' + table.replace('"', '""') + '"'
                if table == "boxes":
                    if conn.execute("SELECT 1 FROM main.boxes LIMIT 1").fetchone():
                        if not _has_only_default_boxes(conn):
                            raise ValueError("移行先のSQLiteは空ではありません")
                        conn.execute("DELETE FROM main.boxes")
                elif conn.execute(f"SELECT 1 FROM main.{name} LIMIT 1").fetchone():
                    raise ValueError("移行先のSQLiteは空ではありません")
                columns = [row[1] for row in conn.execute(f"PRAGMA main.table_info({name})")]
                fields = ",".join('"' + c.replace('"', '""') + '"' for c in columns)
                conn.execute(f"INSERT INTO main.{name} ({fields}) SELECT {fields} FROM legacy.{name}")
            # 旧版の保留分には登録先がない。手動確認まで自動登録しない。
            conn.execute("UPDATE booth_crawl_list SET status='queued' WHERE status='pending'")


def migrate(cfg, target, mode, include_db=False, previous_path=None):
    if target.resolve() != cfg.konoasset_path.resolve() or mode != cfg.environment:
        raise ValueError("設定と指定した保存先・共有区分が一致しません")
    source = cfg.plugin_path
    if previous_path is not None:
        location = os.path.normcase(str(previous_path.resolve()))
        source = source / "libraries" / digest(f"{mode}:{location}")
        if source.resolve() == cfg.library_path.resolve() or not source.is_dir():
            raise ValueError("移行可能な旧ライブラリがありません")
    count = copy_backups(cfg, previous_path or target, source)
    if include_db:
        copy_database(cfg, source / "sidecar.sqlite3")
    return count


def copy_backups(cfg, target, source):
    legacy = source / "backups"
    if not legacy.is_dir():
        return 0
    old = BackupManager(target, legacy)
    count = 0
    for item in old.list_backups():
        src = legacy / item["id"]
        dest = cfg.backups_path / item["id"]
        names = [name for name in METADATA_FILES if (src / name).is_file()]
        if not names or sorted(names) != sorted(item.get("files", [])):
            continue
        for name in names:
            validate(json.loads((src / name).read_text(encoding="utf-8")), name)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".migration-") as temp:
            stage = Path(temp) / "snapshot"
            stage.mkdir()
            for name in names:
                shutil.copy2(src / name, stage / name)
                validate(json.loads((stage / name).read_text(encoding="utf-8")), name)
            manifest = dict(item, libraryId=cfg.library_id)
            (stage / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            if not dest.exists():
                stage.rename(dest)
            else:
                if dest.resolve() != dest.parent.resolve() / dest.name:
                    raise ValueError(f"移行先を確認してください {dest}")
                missing = []
                for name in names + ["manifest.json"]:
                    path = dest / name
                    if not path.exists():
                        missing.append(name)
                    elif name == "manifest.json":
                        if json.loads(path.read_text(encoding="utf-8")) not in (item, manifest):
                            raise ValueError(f"移行先が競合しています {path}")
                    elif path.read_bytes() != (stage / name).read_bytes():
                        raise ValueError(f"移行先が競合しています {path}")
                if not missing:
                    continue
                for name in missing:
                    os.link(stage / name, dest / name)
            count += 1
    return count


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path)
    parser.add_argument("mode", choices=["PLUS", "SHARED"])
    parser.add_argument("--previous-path", type=Path, help="UUID導入前の保存先")
    parser.add_argument("--include-db", action="store_true")
    parser.add_argument("--config", type=Path, default=Path("plugin_data/config.json"))
    args = parser.parse_args()
    if not args.config.is_file():
        parser.error("設定ファイルがありません")
    config = PluginConfig.load_or_default(args.config)
    config.verify_target(args.target)
    print("バックアップのコピー件数", migrate(config, args.target, args.mode, args.include_db, args.previous_path))
