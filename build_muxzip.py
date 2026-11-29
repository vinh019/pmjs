#!/usr/bin/env python3
import hashlib
import subprocess
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent
OUT_FILE = REPO_ROOT / "PMJS-AutoPatch-vinh019.muxupd"


def get_head_sha() -> str:
    try:
        return subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, text=True
        ).strip()
    except Exception:
        return "unknown"


def add_bytes(zf: zipfile.ZipFile, manifest: list[str], arcname: str, data: bytes, mode: int = 0o644) -> None:
    info = zipfile.ZipInfo(arcname)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.create_system = 3  # Unix
    info.external_attr = (0o100000 | mode) << 16
    zf.writestr(info, data)
    digest = hashlib.sha256(data).hexdigest()
    manifest.append(f"{digest}  {arcname}")


def add_dir(zf: zipfile.ZipFile, manifest: list[str], src_dir: Path, dst_prefix: str) -> int:
    count = 0
    for path in sorted(src_dir.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(src_dir).as_posix()
        arcname = f"{dst_prefix}/{rel}"
        data = path.read_bytes()
        if path.suffix in {".js", ".cjs", ".mjs", ".json", ".sh"}:
            data = data.replace(b"\r\n", b"\n")
        mode = 0o755 if path.suffix == ".sh" else 0o644
        add_bytes(zf, manifest, arcname, data, mode=mode)
        count += 1
    return count


def main() -> None:
    sha = get_head_sha()
    manifest_lines: list[str] = []
    total = 0
    with zipfile.ZipFile(OUT_FILE, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for folder in ("js", "profiles", "runner"):
            total += add_dir(zf, manifest_lines, REPO_ROOT / folder, f"opt/pmjs/share/pmjs/{folder}")

        add_bytes(zf, manifest_lines, "opt/pmjs/.pmjs_version", f"{sha}\n".encode("utf-8"), mode=0o644)
        total += 1

        wrapper = (
            "#!/bin/sh\n"
            'export PMJS_TRUST_CACHE="${PMJS_TRUST_CACHE:-1}"\n'
            'export PMJS_ASTC="${PMJS_ASTC:-1}"\n'
            "\n"
            'CPU_GOV_FILE="/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"\n'
            'GPU_GOV_FILE="/sys/class/devfreq/gpu/governor"\n'
            'ORIG_CPU_GOV=""\n'
            'ORIG_GPU_GOV=""\n'
            "\n"
            'if [ -w "$CPU_GOV_FILE" ]; then\n'
            '  ORIG_CPU_GOV=$(cat "$CPU_GOV_FILE" 2>/dev/null)\n'
            '  echo performance > "$CPU_GOV_FILE" 2>/dev/null || true\n'
            "fi\n"
            'if [ -w "$GPU_GOV_FILE" ]; then\n'
            '  ORIG_GPU_GOV=$(cat "$GPU_GOV_FILE" 2>/dev/null)\n'
            '  echo performance > "$GPU_GOV_FILE" 2>/dev/null || true\n'
            "fi\n"
            "\n"
            "restore_govs() {\n"
            '  [ -n "$ORIG_CPU_GOV" ] && [ -w "$CPU_GOV_FILE" ] && echo "$ORIG_CPU_GOV" > "$CPU_GOV_FILE" 2>/dev/null || true\n'
            '  [ -n "$ORIG_GPU_GOV" ] && [ -w "$GPU_GOV_FILE" ] && echo "$ORIG_GPU_GOV" > "$GPU_GOV_FILE" 2>/dev/null || true\n'
            "}\n"
            "trap restore_govs EXIT INT TERM\n"
            "\n"
            '/opt/pmjs/bin/pmjs "$@"\n'
            "RC=$?\n"
            "restore_govs\n"
            "exit $RC\n"
        ).encode("utf-8")
        add_bytes(zf, manifest_lines, "usr/bin/pmjs", wrapper, mode=0o755)
        total += 1

        updater_src = REPO_ROOT / "scripts" / "Update PMJS.sh"
        updater_bytes = updater_src.read_bytes().replace(b"\r\n", b"\n")
        add_bytes(zf, manifest_lines, "mnt/mmc/ROMS/Ports/Update PMJS.sh", updater_bytes, mode=0o755)
        total += 1

        # Write manifest.sha256 required by muOS .muxupd VERIFY_UPDATE
        manifest_text = "\n".join(sorted(manifest_lines, key=lambda l: l.split("  ", 1)[1])) + "\n"
        info = zipfile.ZipInfo("manifest.sha256")
        info.compress_type = zipfile.ZIP_DEFLATED
        info.create_system = 3
        info.external_attr = (0o100000 | 0o644) << 16
        zf.writestr(info, manifest_text.encode("utf-8"))

    size_kb = OUT_FILE.stat().st_size / 1024
    print(f"Built {OUT_FILE} ({total} payload files + manifest.sha256, {size_kb:.1f} KB, commit {sha[:7]})")


if __name__ == "__main__":
    main()
