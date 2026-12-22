"""Report differences in maintained application sources without modifying either tree."""
from pathlib import Path
import os
import sys
from hashlib import sha256

root = Path(__file__).resolve().parent
upstream = root.parent / "KonoAsset-develop" / "KonoAsset-develop"
plus = root / "KonoAsset-Plus"
skip = {"target", "dist", "build", "node_modules", "gen", "generated", ".git", "temp"}
generated = {"bindings.ts", "routeTree.gen.ts", "routeTree.gen.tsx"}


def sources(base):
    paths = {"index.html", "package.json", "src-backend/tauri/tauri.conf.json",
             "src-backend/Cargo.toml", "src-backend/tauri/Cargo.toml"}
    for subtree in ("src", "src-backend/tauri/src", "src-backend/crates", "public"):
        tree = base / subtree
        if not tree.is_dir():
            raise SystemExit(f"比較対象が見つかりません {tree}")
        for folder, dirs, files in os.walk(tree):
            dirs[:] = [name for name in dirs if name not in skip]
            for name in files:
                p = Path(folder) / name
                if name in generated or p.suffix not in {".ts",".tsx",".rs",".js",".css",".json",".toml"}:
                    continue
                paths.add(p.relative_to(base).as_posix())
    return paths


def differences():
    left, right = sources(upstream), sources(plus)
    for path in sorted(left | right):
        if path not in left:
            yield "+ " + path
        elif path not in right:
            yield "- " + path
        elif (upstream/path).read_text(encoding="utf-8") != (plus/path).read_text(encoding="utf-8"):
            yield "~ " + path


def signatures(changes):
    for line in changes:
        path = line[2:]
        def digest(base):
            file = base / path
            if not file.exists():
                return "-"
            return sha256(file.read_text(encoding="utf-8").encode()).hexdigest()
        yield f"{line} {digest(upstream)} {digest(plus)}"


if __name__ == "__main__":
    changes = list(differences())
    print(*changes, sep="\n")
    print(f"差分 {len(changes)} 件")
    if "--baseline" in sys.argv:
        (root/"docs"/"upstream-differences.txt").write_text("\n".join(signatures(changes))+"\n",encoding="utf-8")
    elif "--check" in sys.argv:
        expected = (root/"docs"/"upstream-differences.txt").read_text(encoding="utf-8").splitlines()
        raise SystemExit(int(list(signatures(changes)) != expected))
