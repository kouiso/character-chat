#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["pillow==13.0.0"]
# ///
"""画面録画 (mp4/webm) に、時間つきの枠と日本語の注釈を焼き込む。

使い方:
  uv run --script annotate-video.py --in rec.webm --out annotated.mp4 --notes notes.json [--font <ttf/ttc>]

notes.json: [{"start": 0.5, "end": 2.0, "box": [x, y, w, h], "label": "ここを押す"}, ...]
  座標は動画の実寸ピクセル。start/end は秒。box か label のどちらかは省略してよい。
  label は枠の上 (入らなければ下) に置く。

ffmpeg に drawtext (freetype) が無い環境でも動くよう、文字は Pillow で透明 PNG にして overlay する。
枠は drawbox。どちらも enable='between(t,start,end)' で、その秒の間だけ出る。
出力はそのまま再生できる形（H.264 baseline・yuv420p・faststart・音なし）にする。
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFont

FFMPEG_CANDIDATES = ["ffmpeg", "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]
FONTS = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJKjp-Bold.otf",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
    "/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc",
    "C:/Windows/Fonts/YuGothB.ttc",
]


def find_ffmpeg():
    for c in FFMPEG_CANDIDATES:
        p = shutil.which(c) or (c if os.path.isfile(c) else None)
        if p:
            return p
    sys.exit("ffmpeg が見つからない")


def probe_size(ffmpeg, path):
    ffprobe = os.path.join(os.path.dirname(ffmpeg), "ffprobe")
    ffprobe = ffprobe if os.path.isfile(ffprobe) else "ffprobe"
    out = subprocess.run([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height", "-of", "csv=p=0", path],
                         capture_output=True, text=True, check=True).stdout.strip()
    w, h = out.split(",")[:2]
    return int(w), int(h)


def fc_list_ja():
    """fc-list が日本語として返すフォント。上の候補に無い置き場（~/.local/share/fonts など）を拾う。"""
    try:
        out = subprocess.run(["fc-list", ":lang=ja", "file"], capture_output=True, text=True).stdout
    except OSError:
        return []
    return [ln.split(":")[0].strip() for ln in out.splitlines() if ln.strip()]


def load_font(size, override=None):
    for p in ([override] if override else []) + FONTS + fc_list_ja():
        if p and os.path.isfile(p):
            try:
                return ImageFont.truetype(p, size)
            except OSError:
                continue
    sys.exit("日本語フォントが見つからない。--font で渡す (fc-list :lang=ja)")


def label_png(text, font, path):
    pad = max(6, font.size // 4)
    probe = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    l, t, r, b = probe.multiline_textbbox((0, 0), text, font=font)
    img = Image.new("RGBA", (r - l + pad * 2, b - t + pad * 2), (255, 255, 255, 235))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, img.width - 1, img.height - 1], outline=(220, 0, 0, 255), width=max(2, font.size // 12))
    d.multiline_text((pad - l, pad - t), text, font=font, fill=(200, 0, 0, 255))
    img.save(path)
    return img.size


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="src", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--notes", required=True, help="JSON ファイル。[{start,end,box,label}]")
    ap.add_argument("--font")
    ap.add_argument("--thickness", type=int, help="枠の太さ px。既定は動画の幅の約 0.4%%")
    a = ap.parse_args()

    notes = json.load(open(a.notes, encoding="utf-8"))
    ffmpeg = find_ffmpeg()
    vw, vh = probe_size(ffmpeg, a.src)
    th = a.thickness or max(3, round(vw * 0.004))
    font = load_font(max(18, round(vw * 0.022)), a.font)

    tmp = tempfile.mkdtemp(prefix="annotate-video-")
    try:
        inputs = ["-i", a.src]
        chain = []
        cur = "[0:v]"
        n = 0
        for i, nt in enumerate(notes):
            s, e = float(nt["start"]), float(nt["end"])
            en = "enable='between(t,%s,%s)'" % (s, e)
            box = nt.get("box")
            if box:
                x, y, w, h = (int(v) for v in box)
                nxt = "[v%d]" % n
                chain.append("%sdrawbox=x=%d:y=%d:w=%d:h=%d:color=red@1:t=%d:%s%s" % (cur, x, y, w, h, th, en, nxt))
                cur, n = nxt, n + 1
            if nt.get("label"):
                png = os.path.join(tmp, "l%d.png" % i)
                lw, lh = label_png(str(nt["label"]).replace("\\n", "\n"), font, png)
                if box:
                    lx = max(0, min(int(box[0]), vw - lw))
                    ly = int(box[1]) - lh - th
                    if ly < 0:
                        ly = int(box[1]) + int(box[3]) + th
                else:
                    lx, ly = 10, 10
                ly = max(0, min(ly, vh - lh))
                inputs += ["-i", png]
                idx = len([x for x in inputs if x == "-i"]) - 1
                nxt = "[v%d]" % n
                chain.append("%s[%d:v]overlay=x=%d:y=%d:%s%s" % (cur, idx, lx, ly, en, nxt))
                cur, n = nxt, n + 1
        if not chain:
            sys.exit("notes が空")
        cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error"] + inputs + [
            "-filter_complex", ";".join(chain), "-map", cur, "-an",
            "-c:v", "libx264", "-profile:v", "baseline", "-pix_fmt", "yuv420p",
            "-crf", "24", "-movflags", "+faststart", a.out]
        subprocess.run(cmd, check=True)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print("OK:", a.out)


if __name__ == "__main__":
    main()
