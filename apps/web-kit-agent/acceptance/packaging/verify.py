"""Verify a Finder bundle including both code slices and all fixture resources."""
from hashlib import sha256
from pathlib import Path
import plistlib
from struct import unpack_from
import sys


def verify_code(image, contents, cpu):
    magic, actual_cpu, _, kind, ncmds = unpack_from("<5I", image)
    if (magic, actual_cpu, kind) != (0xFEEDFACF, cpu, 2):
        raise ValueError("Mach-O slice type mismatch")
    offset = 32
    for _ in range(ncmds):
        tag, size = unpack_from("<II", image, offset)
        if tag == 0x1D:  # LC_CODE_SIGNATURE
            signature, = unpack_from("<I", image, offset + 8)
            break
        offset += size
    else:
        raise ValueError("Missing signature")
    magic, length, count = unpack_from(">3I", image, signature)
    if magic != 0xFADE0CC0 or length + signature > len(image):
        raise ValueError("Bad signature header")
    slots = dict(unpack_from(">II", image, signature + 12 + 8 * i) for i in range(count))
    cd = signature + slots[0]
    magic, _, _, flags, hashes, _, special, pages, limit, hs, ht, _, shift = unpack_from(
        ">9I4B", image, cd
    )
    if magic != 0xFADE0C02 or not flags & 2 or ht != 2 or hs != 32 or special < 3:
        raise ValueError("Expected an ad hoc SHA-256 code signature")
    if signature != limit or pages != (limit + (1 << shift) - 1) >> shift:
        raise ValueError("Signed range mismatch")

    def check(index, data):
        start = cd + hashes + index * hs
        if sha256(data).digest() != image[start:start + hs]:
            raise ValueError(f"Hash mismatch for slot {index}")

    for i in range(pages):
        check(i, image[i << shift:min((i + 1) << shift, limit)])
    check(-1, (contents / "Info.plist").read_bytes())
    check(-3, (contents / "_CodeSignature/CodeResources").read_bytes())
    return pages


def resource_digests(root):
    hashes = {}
    for entry in root.rglob("*"):
        if entry.is_symlink() or not (entry.is_dir() or entry.is_file()):
            raise ValueError(f"Unexpected resource type for {entry}")
        if entry.is_file():
            hashes["Resources/" + entry.relative_to(root).as_posix()] = sha256(entry.read_bytes()).digest()
    return hashes


contents = Path(sys.argv[1]) / "Contents"
info = plistlib.loads((contents / "Info.plist").read_bytes())
if info["CFBundleExecutable"] != "RolloverTest" or info["CFBundlePackageType"] != "APPL":
    raise ValueError("Unexpected bundle entry point")
executable = contents / "MacOS/RolloverTest"
if executable.is_symlink() or not executable.stat().st_mode & 0o111:
    raise ValueError("Main executable is not runnable")
image = executable.read_bytes()
magic, n = unpack_from(">II", image)
if (magic, n) != (0xCAFEBABE, 2):
    raise ValueError("Expected two universal slices")
cpus = set()
for i in range(n):
    cpu, _, start, size, _ = unpack_from(">5I", image, 8 + 20 * i)
    cpus.add(cpu)
    pages = verify_code(image[start:start + size], contents, cpu)
    print(f"CPU {cpu:#x} passed {pages} signed page checks and both bundle hashes")
if cpus != {0x1000007, 0x100000C}:
    raise ValueError("Expected Apple Silicon and Intel")

signed = plistlib.loads((contents / "_CodeSignature/CodeResources").read_bytes())["files2"]
hashes = resource_digests(contents / "Resources")
if not hashes or hashes.keys() != signed.keys():
    raise ValueError(f"Resource manifest mismatch for {hashes.keys() ^ signed.keys()}")
for name, digest in hashes.items():
    if digest != signed[name]["hash2"]:
        raise ValueError(f"Resource hash mismatch for {name}")
if len(sys.argv) == 3 and resource_digests(Path(sys.argv[2])) != hashes:
    raise ValueError("Bundled files differ from the given resource tree")
print(f"All {len(hashes)} packaged resources passed SHA-256 verification")
