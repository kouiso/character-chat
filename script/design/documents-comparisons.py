#!/usr/bin/env python3
# 資料画面の証跡用に、板の fragment を 390×844 へ並べ直して実装画像と左右に並べる。
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "doc/evidence/2026-12-02/documents"
CMP = OUT / "cmp"
CMP.mkdir(parents=True, exist_ok=True)

NAMES = [
    "01-normal",
    "02-many-long-title",
    "07-detail-sheet",
    "12-add-selected",
    "13-add-busy",
    "08-delete-confirm",
    "09-delete-busy",
    "11-delete-toast",
    "03-empty",
    "04-list-loading",
    "14-upload-slow",
    "15-upload-stopped",
    "06-offline",
    "17-upload-too-large",
    "18-upload-unsupported",
    "19-upload-unreadable",
    "23-upload-empty",
    "05-list-error",
    "16-upload-row-error",
    "20-upload-general-error",
    "21-toggle-error",
    "10-delete-error",
    "22-document-not-found",
]
# 板では下固定の sheet / toast なので、fragment は下端に置く。
BOTTOM = {
    "07-detail-sheet",
    "12-add-selected",
    "13-add-busy",
    "08-delete-confirm",
    "09-delete-busy",
    "11-delete-toast",
    "20-upload-general-error",
}

def downscaled(image: Image.Image, width: int) -> Image.Image:
    ratio = width / image.width
    return image.resize((width, max(1, round(image.height * ratio))), Image.Resampling.LANCZOS)

normal = Image.open(OUT / "board" / "01-normal.png").convert("RGB")
normal = downscaled(normal, 390)
# 左端は本文の部品が載らないので、板そのものの縦グラデーションとして使う。
gradient = Image.new("RGB", (390, 844))
for y in range(844):
    color = normal.getpixel((0, min(y, normal.height - 1)))
    for x in range(390):
        gradient.putpixel((x, y), color)

for name in NAMES:
    board = downscaled(Image.open(OUT / "board" / f"{name}.png").convert("RGB"), 390)
    canvas = gradient.copy()
    if board.height >= 844:
        canvas = board.crop((0, 0, 390, 844))
    else:
        y = 844 - board.height if name in BOTTOM else 0
        canvas.paste(board, (0, y))

    implementation = downscaled(Image.open(OUT / f"{name}.png").convert("RGB"), 390).crop((0, 0, 390, 844))
    combined = Image.new("RGB", (792, 844), (24, 24, 32))
    combined.paste(canvas, (0, 0))
    combined.paste(implementation, (402, 0))
    combined.save(CMP / f"cmp-{name}.png")
    print(CMP / f"cmp-{name}.png")
