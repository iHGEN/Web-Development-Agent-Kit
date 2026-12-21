"""Build a Finder-launchable, universal macOS app with read-only fixtures."""
from pathlib import Path
import plistlib
import shutil
import struct
import sys


def universal(arm, intel, destination):
    # Both slices are aligned on 16 KiB boundaries.
    data = bytearray(struct.pack(">II", 0xCAFEBABE, 2) + bytes(40))
    for i, (binary, expected) in enumerate(((intel, 0x1000007), (arm, 0x100000C))):
        image = binary.read_bytes()
        magic, cpu, subtype, kind = struct.unpack_from("<4I", image)
        if (magic, cpu, kind) != (0xFEEDFACF, expected, 2):
            raise ValueError(f"Wrong executable type for {binary}")
        data.extend(bytes((-len(data)) % (1 << 14)))
        struct.pack_into(">5I", data, 8 + i * 20, cpu, subtype, len(data), len(image), 14)
        data.extend(image)
    destination.parent.mkdir(parents=True)
    destination.write_bytes(data)
    destination.chmod(0o755)


arm, intel, resources, app = map(Path, sys.argv[1:])
if not resources.is_dir() or resources.is_symlink() or resources.resolve() in app.resolve().parents:
    raise ValueError("Supply a separate real resources directory")
for entry in resources.rglob("*"):
    if entry.is_symlink() or not (entry.is_dir() or entry.is_file()):
        raise ValueError(f"Unexpected resource type for {entry}")

contents = app / "Contents"
universal(arm, intel, contents / "MacOS/RolloverTest")
shutil.copytree(resources, contents / "Resources")
info = dict(
    CFBundleExecutable="RolloverTest",
    CFBundleIdentifier="dev.ihgen.web-kit-agent.rollover-test",
    CFBundleName="Web Kit Rollover Test",
    CFBundlePackageType="APPL",
    CFBundleInfoDictionaryVersion="6.0",
    CFBundleShortVersionString="1.0.1",
    CFBundleVersion="2",
    LSMinimumSystemVersion="11.0",
    LSUIElement=True,
    LSArchitecturePriority=["arm64", "x86_64"],
)
(contents / "Info.plist").write_bytes(plistlib.dumps(info))
