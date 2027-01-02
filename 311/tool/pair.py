# 使い方: python3 -I pair.py <板の切り出し dir> <実画面 dir> <出力 dir>
import sys, json
from PIL import Image, ImageDraw, ImageFont
bd, sd, out = sys.argv[1:4]
font = ImageFont.truetype('/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf', 30)
SUB = {"more-04": "差し替え: /api/tts を返さない", "more-05": "差し替え: /api/tts を返さない", "more-06": "差し替え: /api/tts に無音 WAV",
       "more-08": "差し替え: branch・marks を 500、clipboard を拒否", "rewrite-06": "差し替え: branch の POST を返さない",
       "rewrite-09": "差し替え: rewrite を 500", "rewrite-11": "差し替え: rewrite・truncate・restore を 500"}
for board, prefix, slug in (("TalkMore", "more", "TalkMore"), ("TalkRewrite", "rewrite", "TalkRewrite")):
    for i, st in enumerate(json.load(open(f'{bd}/{board}/states.json')), 1):
        key = f'{prefix}-{i:02d}'
        cols = [('板', f'{bd}/{board}/{st["file"]}')]
        if key in ('more-08', 'rewrite-11'):
            cols += [('実画面（押した直後）', f'{sd}/{key}.png'), ('実画面（札まで送った後）', f'{sd}/{key}-top.png'), ('実画面（会話なし）', f'{sd}/{key}-gone.png')]
        elif key == 'rewrite-07':
            cols += [('実画面 eeb7474（作り直し直後）', f'{sd}/{key}.png'), ('実画面（上へ送った後）', f'{sd}/{key}-top.png')]
        elif key == 'rewrite-03':
            cols += [('実画面 eeb7474（開いたまま）', f'{sd}/{key}.png'), ('実画面（手で送った後）', f'{sd}/{key}-top.png')]
        else:
            cols += [('実画面 eeb7474', f'{sd}/{key}.png')]
        ims = [(l, Image.open(p).convert('RGB')) for l, p in cols]
        head, gap = 110, 24
        W = sum(im.width for _, im in ims) + gap * (len(ims) + 1)
        H = head + max(im.height for _, im in ims) + gap
        c = Image.new('RGB', (W, H), 'white'); d = ImageDraw.Draw(c)
        d.text((gap, 12), f'{board} {i}. {st["name"]}', font=font, fill='black')
        if key in SUB: d.text((gap, 70), SUB[key], font=ImageFont.truetype(font.path, 24), fill=(190, 40, 40))
        x = gap
        for n, (l, im) in enumerate(ims):
            d.text((x + (420 if n == 0 else 0), 70 if n else 48), l, font=font, fill=(60, 60, 60))
            c.paste(im, (x, head)); x += im.width + gap
        c.save(f'{out}/{slug}-{i:02d}.jpg', quality=85)
