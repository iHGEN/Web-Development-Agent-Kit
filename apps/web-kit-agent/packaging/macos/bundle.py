"""Assemble a universal macOS bundle from Intel and Apple Silicon Mach-O files."""
from pathlib import Path
import plistlib
import struct
import sys


def universal(out, intel, silicon):
    # Fat headers are big endian. Both slices are aligned on 16 KiB boundaries.
    data = bytearray(struct.pack(">II", 0xCAFEBABE, 2) + bytes(40))
    for index, (binary, expected) in enumerate(((intel, 0x1000007), (silicon, 0x100000C))):
        image = binary.read_bytes()
        magic, cpu, subtype, kind = struct.unpack_from("<4I", image)
        if (magic, cpu, kind) != (0xFEEDFACF, expected, 2):
            raise ValueError(f"Wrong executable type for {binary}")
        data.extend(bytes((-len(data)) % (1 << 14)))
        struct.pack_into(">5I", data, 8 + index * 20, cpu, subtype, len(data), len(image), 14)
        data.extend(image)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)
    out.chmod(0o755)


base, version, arm, intel = sys.argv[1:]
temp = Path(base)
contents = temp / "Install Web Kit Agent.app" / "Contents"
universal(contents / "MacOS/Setup", temp / "x86_64", temp / "aarch64")
universal(contents / "Helpers/web-kit-agent", Path(intel), Path(arm))
info = dict(
    CFBundleExecutable="Setup",
    CFBundleName="Install Web Kit Agent",
    CFBundleIdentifier="dev.ihgen.web-kit-agent.setup",
    CFBundleShortVersionString=version,
    CFBundleVersion=version,
    CFBundlePackageType="APPL",
    CFBundleInfoDictionaryVersion="6.0",
    LSMinimumSystemVersion="11.0",
    LSUIElement=True,
    LSArchitecturePriority=["arm64", "x86_64"],
)
(contents / "Info.plist").write_bytes(plistlib.dumps(info))
