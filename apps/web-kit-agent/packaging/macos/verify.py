"""Check the ad hoc CodeDirectory and signed pages for both universal slices."""
import hashlib
from pathlib import Path
from struct import unpack_from
import sys


def verify(image, contents, main):
    ncmds, = unpack_from("<I", image, 16)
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
    magic, _, _, flags, hashes, _, _, pages, limit, hs, ht, _, shift = unpack_from(
        ">9I4B", image, cd
    )
    if magic != 0xFADE0C02 or not flags & 2 or ht != 2 or hs != 32:
        raise ValueError("Expected an ad hoc SHA-256 code signature")
    if signature != limit or pages != (limit + (1 << shift) - 1) >> shift:
        raise ValueError("Signed range mismatch")

    def check(index, data):
        start = cd + hashes + index * hs
        if hashlib.sha256(data).digest() != image[start:start + hs]:
            raise ValueError(f"Hash mismatch for slot {index}")

    for i in range(pages):
        check(i, image[i << shift:min((i + 1) << shift, limit)])
    if main:
        check(-1, (contents / "Info.plist").read_bytes())
        check(-3, (contents / "_CodeSignature/CodeResources").read_bytes())
    return pages


contents = Path(sys.argv[1]) / "Contents"
for executable in ("MacOS/Setup", "Helpers/web-kit-agent"):
    image = (contents / executable).read_bytes()
    magic, n = unpack_from(">II", image)
    if (magic, n) != (0xCAFEBABE, 2):
        raise ValueError("Expected two universal slices")
    cpus = set()
    for slice_id in range(n):
        cpu, _, start, size, _ = unpack_from(">5I", image, 8 + 20 * slice_id)
        cpus.add(cpu)
        pages = verify(image[start:start + size], contents, executable == "MacOS/Setup")
        print(f"{executable} CPU {cpu:#x} passed {pages} signed page checks")
    if cpus != {0x1000007, 0x100000C}:
        raise ValueError("Expected Apple Silicon and Intel")
