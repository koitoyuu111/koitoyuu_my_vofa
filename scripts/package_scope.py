"""Build Koitoyuu Scope locally. Publish only clean desktop/scope commits."""
from manual import publish_docs
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory, NamedTemporaryFile
import tomllib
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
APP = "Koitoyuu Scope"
ARCHIVE_NAME = re.compile(r"Koitoyuu-Scope(?:-[0-9]+\.[0-9]+\.[0-9]+)?-(?:source|windows-x64)\.zip")
FILES = ("LICENSE", "NOTICE.md", "THIRD_PARTY_NOTICES.txt", "README.md",
         "CHANGELOG.md", "CONTRIBUTING.md", "使用指南.md", "固件指令速查.md",
         "测试说明.md", "examples/模拟速度环.csv", "docs/使用手册.md", "docs/工程文档.md",
         "docs/正式版工作台.png", "docs/工程导入预览.png", "docs/工作台方案.png",
         "docs/界面原型.html", "encoder-order/analyze.py", "encoder-order/test_analyze.py",
         "encoder-order/README.md")


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def revision():
    if git("branch", "--show-current").strip() != b"desktop/scope":
        sys.exit("Expected the local desktop/scope branch.")
    if git("status", "--porcelain").strip():
        sys.exit("Commit changes before publishing. Use build_scope.cmd for a development build.")
    # Tauri embeds the entire UI folder, including ignored files.
    if git("ls-files", "--others", "--", "ui").strip():
        sys.exit("Untracked UI assets detected. Check the ui folder.")
    return git("rev-parse", "HEAD").decode().strip()


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def previous_packages(out, current):
    """Retire only our last published ZIPs, never unrelated files or modified copies."""
    manifest = out / "SHA256SUMS.txt"
    if not manifest.is_file():
        return []
    stale = []
    for line in manifest.read_text("utf8").splitlines():
        checksum, _, name = line.partition("  ")
        if name in current or not ARCHIVE_NAME.fullmatch(name):
            continue
        path = out / name
        if path.is_file() and not path.is_symlink() and digest(path) == checksum:
            stale.append((path, checksum))
    return stale


def retire(stale):
    for path, checksum in stale:
        if path.is_file() and not path.is_symlink() and digest(path) == checksum:
            path.unlink()


def run(*args, cwd=ROOT):
    subprocess.run(args, cwd=cwd, check=True)


def configure():
    local = ROOT / ".local-tools"
    if (local / "bin/cargo.exe").is_file():
        os.environ["PATH"] = str(local/"bin") + os.pathsep + os.environ["PATH"]
        os.environ["CARGO_HOME"] = str(local/"cargo-home")
        os.environ.setdefault("RUSTFLAGS", "-Clink-self-contained=yes")
    os.environ["CARGO_TARGET_DIR"] = str(ROOT/"src-tauri/target")
    rust = subprocess.check_output(["rustc", "-vV"]).decode()
    if "host: x86_64-pc-windows-" not in rust:
        sys.exit("A Windows x64 Rust toolchain is required.")


def publish(stage, out):
    # Never replace the live directory or copy recordings into a package.
    ordered = sorted((p for p in stage.rglob("*") if p.is_file()),
                     key=lambda p: (p.name != APP+".exe", p.name == "SHA256SUMS.txt"))
    data = out / APP / "portable_data"
    data.mkdir(parents=True, exist_ok=True)
    for src in ordered:
        dst = out / src.relative_to(stage)
        if dst.is_relative_to(data) and dst.exists():
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=dst.parent, delete=False) as tmp:
            pending = Path(tmp.name)
        try:
            shutil.copyfile(src, pending)
            pending.replace(dst)
        finally:
            pending.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--release", action="store_true")
    parser.add_argument("--offline", action="store_true")
    opt = parser.parse_args()
    version = json.loads((ROOT/"package.json").read_text("utf8"))["version"]
    if (version != json.loads((ROOT/"src-tauri/tauri.conf.json").read_text("utf8"))["version"]
            or version != tomllib.loads((ROOT/"src-tauri/Cargo.toml").read_text("utf8"))["package"]["version"]):
        sys.exit("Version mismatch: package.json / Cargo.toml / tauri.conf.json")
    commit = revision() if opt.release else None
    out = ROOT/"dist"/("Scope" if commit else "Dev")
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        sys.exit("Expected a numeric major.minor.patch version")
    folder = "Koitoyuu-Scope-" + version
    source_zip = folder + "-source.zip"
    win_zip = folder + "-windows-x64.zip"
    stale = previous_packages(out, {source_zip, win_zip})
    configure()
    if opt.offline:
        os.environ["CARGO_NET_OFFLINE"] = "true"
    flags = ["--release", "--locked", "--features", "custom-protocol",
             "--manifest-path", "src-tauri/Cargo.toml"]
    with TemporaryDirectory(prefix="scope-") as tmp:
        stage = Path(tmp)/"bundle"
        app = stage/APP
        (app/"portable_data").mkdir(parents=True)
        if commit:
            git("archive", "--format=zip", f"--prefix={folder}/",
                "--output="+str(stage/source_zip), commit)
            with ZipFile(stage/source_zip) as z:
                if z.testzip() or any({"portable_data", "target", "dist", ".local-tools", "recordings"}
                                      .intersection(Path(n).parts) for n in z.namelist()):
                    sys.exit("Invalid source package")
                z.extractall(Path(tmp)/"check")
            snapshot = Path(tmp)/"check"/folder
            run("node", "--test", *sorted(str(p) for p in (snapshot/"tests").glob("*.test.cjs")), cwd=snapshot)
            run(sys.executable, "-X", "utf8", "encoder-order/test_analyze.py", cwd=snapshot)
            swd = ROOT.parent/"koitoyuu_FOC_BLDC/dist/4310/4310_SWD.hex"
            if swd.is_file():
                os.environ["TEST_4310_HEX"] = str(swd)
            run("cargo", "test", "--lib", *flags)
        run("cargo", "build", "--bin", "FluxScope", *flags)
        binary = ROOT/"src-tauri/target/release"
        shutil.copyfile(binary/"FluxScope.exe", app/(APP+".exe"))
        if (binary/"WebView2Loader.dll").is_file():
            shutil.copyfile(binary/"WebView2Loader.dll", app/"WebView2Loader.dll")
        for name in FILES:
            (app/name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT/name, app/name)
        guides = publish_docs(ROOT, stage, version, {
            "上位机使用手册": "docs/使用手册.md", "上位机更新记录": "CHANGELOG.md",
            "固件指令速查": "固件指令速查.md", "上报通道速查": "使用指南.md",
        })
        for name in guides:
            shutil.copyfile(stage/name, app/("使用手册.html" if name == "上位机使用手册.html" else name))
        (app/"portable_data/README.txt").write_text(
            "Keep this folder for local settings and recordings. Do not distribute its contents.\n", encoding="utf8")
        info = f"{APP} {version} | Windows x64\n"
        info += ("Git desktop/scope  "+commit if commit else "Local development build")+"\n"
        info += f"Portable: {win_zip}\n"
        if commit:
            info += f"Source: {source_zip}\n"
        (stage/"VERSION.txt").write_text(info, encoding="utf8")
        shutil.copyfile(stage/"VERSION.txt", app/"VERSION.txt")
        with ZipFile(stage/win_zip, "w", ZIP_DEFLATED) as z:
            for path in sorted(app.rglob("*")):
                if path.is_file():
                    z.write(path, folder + "/" + path.relative_to(app).as_posix())
        with ZipFile(stage/win_zip) as z:
            if z.testzip() or z.read(folder+"/"+APP+".exe") != (app/(APP+".exe")).read_bytes():
                sys.exit("Invalid portable ZIP")
        names = [win_zip, "VERSION.txt", f"{APP}/{APP}.exe", *guides]
        if commit:
            if revision() != commit:
                sys.exit("Source changed during build. Release cancelled.")
            names.append(source_zip)
        (stage/"SHA256SUMS.txt").write_text("".join(f"{digest(stage/n)}  {n}\n" for n in names), encoding="utf8")
        publish(stage, out)
        retire(stale)
        print(info, out)


if __name__ == "__main__":
    main()
