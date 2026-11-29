"""RingHer helpers for the render job folder.
python3 scripts/rf_tools.py to_png <source> <plate.png>      photo bytes to PNG, EXIF orientation applied
python3 scripts/rf_tools.py ai_prep <final_dir> <material_ref> [factor]   square 1024 crop around the ring
python3 scripts/rf_tools.py check                            import check for the composite step"""
import sys, json, os, shutil

def to_png(src, dst):
    from PIL import Image, ImageOps
    im = ImageOps.exif_transpose(Image.open(src)).convert('RGB')
    im.save(dst)
    print('PLATE', im.size[0], im.size[1])

def ai_prep(final_dir, material_ref, fac=3.5):
    import numpy as np
    from PIL import Image
    A = np.load(f'{final_dir}/ring_alpha.npy'); comp = Image.open(f'{final_dir}/composite.png').convert('RGB')
    ys, xs = np.nonzero(A > 0.5); cx, cy = (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2
    ext = max(np.ptp(xs), np.ptp(ys)); s = int(round(ext * fac / 2)) * 2
    W, H = comp.size; s = min(s, H, W)
    x0 = int(np.clip(cx - s / 2, 0, W - s)); y0 = int(np.clip(cy - s / 2, 0, H - s))
    box = [x0, y0, x0 + s, y0 + s]
    os.makedirs('ai', exist_ok=True)
    comp.crop(box).resize((1024, 1024), Image.LANCZOS).save('ai/crop1024.png')
    shutil.copy(material_ref, 'ai/material_ref.png')
    json.dump(dict(box=box, ring_extent_px=int(ext), factor=fac, final_dir=final_dir), open('ai/crop_box.json', 'w'), indent=1)
    print('box', box, 'ring extent', int(ext))

if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'to_png': to_png(sys.argv[2], sys.argv[3])
    elif cmd == 'ai_prep': ai_prep(sys.argv[2], sys.argv[3], float(sys.argv[4]) if len(sys.argv) > 4 else 3.5)
    elif cmd == 'check':
        os.environ["OPENCV_IO_ENABLE_OPENEXR"] = "1"
        import numpy, cv2, scipy, PIL
        print('OK')
