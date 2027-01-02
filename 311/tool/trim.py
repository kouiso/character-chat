# 使い方: python3 -I trim.py <録画.webm> … 読み込み中の骨組みが消える秒を出す（場面の帯の文字が出た時）。
import sys, subprocess
from PIL import Image
raw = subprocess.run(['ffmpeg','-v','error','-i',sys.argv[1],'-vf','fps=10,crop=240:30:40:271,format=gray','-f','rawvideo','-'], capture_output=True, check=True).stdout
size = 240*30
import statistics
for i in range(len(raw)//size):
    # 骨組みと白紙は平ら、帯の文字が出ると明暗が割れる（シートで暗くなっていても割れる）。
    if statistics.pstdev(raw[i*size:(i+1)*size]) > 14:
        print(f'{i/10 + 0.3:.2f}'); break
else:
    sys.exit('loaded frame not found')
