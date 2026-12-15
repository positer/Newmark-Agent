"""Check native and downscaled PNGs against the fixture's own client geometry."""
import json
import sys
from pathlib import Path
from PIL import Image

root = Path(sys.argv[1])
for mode in (-1, -2, -4):
    for limit in (400, 2048):
        f = root / f'dpi{mode}-{limit}.png'
        v = json.loads(Path(str(f) + '.json').read_text(encoding='utf8'))
        im = Image.open(f).convert('RGB')
        w, h = v['width'], v['height']
        assert im.size == (min(w, limit), round(h * min(1, limit / w))), (f, im.size, w, h)
        sx, sy = im.width / w, im.height / h
        client = v['client']
        for key, source, scale in [('x','x',sx),('y','y',sy),('width','cw',sx),('height','ch',sy)]:
            assert abs(client[key] - v[source]*scale) < 0.01, (f, key, client)
        for dx, dy, rgb in [(16,16,(255,0,0)),(584,16,(0,255,0)),(16,344,(0,0,255)),
                            (584,344,(255,255,0)),(560,300,(0,0,0)),(100,75,(255,255,255))]:
            point = round((v['x']+dx)*sx), round((v['y']+dy)*sy)
            pixel = im.getpixel(point)
            assert all(abs(a-b)<5 for a,b in zip(pixel,rgb)), (f,point,pixel,rgb)
        print('PASS', f.name, im.size)
