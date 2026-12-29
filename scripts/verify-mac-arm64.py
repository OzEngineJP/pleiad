"""Check the unpacked macOS app before uploading its release artifacts."""
import json
import os
from pathlib import Path
import subprocess
import sys


def verify(contents):
    modules = Path("Resources/app/node_modules")
    prebuilds = modules / "node-pty/prebuilds"
    required = {Path("MacOS/Pleiad")}
    for script, binary in [
        ("build-computer-mac", "Helpers/pleiad-computer-helper"),
        ("pack-agent-browser", "Resources/agent-browser/agent-browser"),
        ("pack-speech", "Helpers/speech"),
    ]:
        if Path(f"scripts/{script}.cjs").exists():
            required.add(Path(binary))
    for name in ("pty.node", "spawn-helper"):
        required.add(prebuilds / "darwin-arm64" / name)
    # Older tags may predate a dependency. A failed optional install must not hide it.
    packages = json.loads(Path("package-lock.json").read_text(encoding="utf-8"))["packages"]
    for package, binary in [
        ("@koromix/koffi-darwin-arm64", "darwin_arm64/koffi.node"),
        ("@napi-rs/canvas-darwin-arm64", "skia.darwin-arm64.node"),
        ("sherpa-onnx-darwin-arm64", "sherpa-onnx.node"),
        ("keytar", "build/Release/keytar.node"),
    ]:
        if f"node_modules/{package}" in packages:
            required.add(modules / package / binary)

    # Thin and universal Mach-O, including both byte orders. Never follow framework links.
    magic = {bytes.fromhex(h) for h in ("feedface", "feedfacf", "cafebabe", "cafebabf")}
    magic |= {h[::-1] for h in magic}
    count = 0
    for root, _, files in os.walk(contents, onerror=raise_error):
        for name in files:
            file = Path(root) / name
            if file.is_symlink():
                continue
            with file.open("rb") as stream:
                if stream.read(4) not in magic:
                    continue
            relative = file.relative_to(contents)
            # node-pty ships both prebuilds. Only these two files target Intel.
            intel = relative.parent == prebuilds / "darwin-x64" and name in ("pty.node", "spawn-helper")
            arch = "x86_64" if intel else "arm64"
            subprocess.run(["lipo", str(file), "-verify_arch", arch], check=True)
            required.discard(relative)
            count += 1
    if required:
        sys.exit(f"Missing Mach-O binaries: {sorted(map(str, required))}")
    print(f"Verified {count} Mach-O files")


def raise_error(error):
    raise error


if __name__ == "__main__":
    verify(Path(sys.argv[1]) / "Contents")
