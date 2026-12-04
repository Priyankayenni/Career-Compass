import os, glob, json, shutil, random, time, gc
import cv2
import numpy as np
import torch
torch.set_num_threads(4)
from ultralytics import YOLO

random.seed(112)
np.random.seed(112)

IMG_DIR = '/home/user/image-search'
V2_DS = '/home/user/.cache/indian_ev_v2_ds'
V3_DS = '/home/user/.cache/indian_ev_v3_ds'
CLASSES = ['ambulance', 'fire_truck', 'police', 'disaster_rescue']
CLS_ID = {c: i for i, c in enumerate(CLASSES)}

# Load the EXACT locked frozen_test manifest from v2 so NEVER a single frozen_test image leaks!
with open(os.path.join(V2_DS, 'frozen_test_manifest.json')) as f:
    FROZEN = json.load(f)

def dhash(img, hash_size=8):
    g = cv2.cvtColor(cv2.resize(img, (hash_size + 1, hash_size)), cv2.COLOR_BGR2GRAY)
    diff = g[:, 1:] > g[:, :-1]
    return int(''.join('1' if b else '0' for b in diff.flatten()), 2)

def hamming(h1, h2):
    return (h1 ^ h2).bit_count()

frozen_files = {it['file'] for c in FROZEN for it in FROZEN[c]}
frozen_hashes = []
for fn in frozen_files:
    im = cv2.imread(os.path.join(IMG_DIR, fn))
    if im is not None:
        frozen_hashes.append(dhash(im))

if os.path.exists(V3_DS):
    shutil.rmtree(V3_DS)
for sub in ['images/train', 'images/val', 'labels/train', 'labels/val']:
    os.makedirs(os.path.join(V3_DS, sub), exist_ok=True)

loc = YOLO('/home/user/.cache/weights/yolov8s-oiv7.pt')
VEH_NAMES = {'Ambulance', 'Truck', 'Van', 'Car', 'Bus', 'Taxi', 'Land vehicle', 'Vehicle'}

EXCLUDE_FILES = {
    'delhi-fire-service-mumbai-fire-brigade-r-3.jpg',
    'delhi-fire-service-mumbai-fire-brigade-r-5.jpg',
    'indian-fire-brigade-engine-truck-water-t-1.webp',
    'dial-100-112-police-patrol-van-innova-er-1.jpg',
    'telangana-up-maharashtra-police-patrol-c-3.jpg',
    'ndrf-india-disaster-rescue-vehicle-truck-1.jpg',
    'ndrf-india-disaster-rescue-vehicle-truck-3.jpg',
    'ndrf-india-disaster-rescue-vehicle-truck-4.jpg',
    'ndrf-india-disaster-rescue-vehicle-truck-5.jpg',
    'ndrf-sdrf-india-disaster-response-rescue-3.jpg',
    'tata-bharatbenz-rescue-tender-emergency--4.png',
    'emergency-rescue-tender-vehicle-truck-hy-5.jpg',
}
REASSIGN_CLASS = {
    'ndrf-india-disaster-rescue-vehicle-truck-2.jpg': 'ambulance',
    'disaster-management-rescue-van-emergency-3.png': 'fire_truck',
    'emergency-rescue-tender-vehicle-truck-hy-1.jpg': 'fire_truck',
    'emergency-rescue-tender-vehicle-truck-hy-2.jpg': 'fire_truck',
    'emergency-rescue-tender-vehicle-truck-hy-3.png': 'fire_truck',
    'emergency-rescue-tender-vehicle-truck-hy-4.jpg': 'fire_truck',
}

def map_class(fname):
    if fname in EXCLUDE_FILES:
        return None
    if fname in REASSIGN_CLASS:
        return REASSIGN_CLASS[fname]
    f = fname.lower()
    if any(k in f for k in [
        'white-force-traveller', 'white-toyota-innova', 'white-maruti-ertiga',
        'indian-highway-traffic', 'red-best-bus', 'red-tata-truck',
        'indian-school-bus', 'indian-traffic-road', 'normal-indian-road', 'indian-city-road-traffic'
    ]):
        return 'negative'
    if any(k in f for k in ['108-ambulance', '108-force-traveller', 'eeco-tata-winger-ambulance', 'indian-ambulance-road']):
        return 'ambulance'
    if any(k in f for k in ['fire-brigade', 'fire-service', 'fire-truck']):
        return 'fire_truck'
    if any(k in f for k in ['police', 'dial-100-112']):
        return 'police'
    if any(k in f for k in ['disaster-management', 'emergency-disaster', 'orange-white-disaster', 'mobile-command-emergency', 'civil-defence-emergency']):
        return 'disaster_rescue'
    return None

seen_hashes = list(frozen_hashes)
pool = {c: [] for c in CLASSES + ['negative']}

for path in sorted(glob.glob(os.path.join(IMG_DIR, '*'))):
    fname = os.path.basename(path)
    if fname in frozen_files:
        continue
    cls = map_class(fname)
    if cls is None:
        continue
    im = cv2.imread(path)
    if im is None or min(im.shape[:2]) < 100:
        continue
    h = dhash(im)
    # Strictly reject ANY duplicate OR near-duplicate of frozen_test OR already-seen train images!
    if any(hamming(h, ph) <= 9 for ph in seen_hashes):
        continue

    if cls != 'negative':
        oh, ow = im.shape[:2]
        res = loc.predict(im, imgsz=640, conf=0.16, verbose=False)[0]
        boxes = []
        for b in res.boxes:
            if loc.names[int(b.cls[0])] in VEH_NAMES:
                x1, y1, x2, y2 = b.xyxy[0].tolist()
                area_r = ((x2 - x1) * (y2 - y1)) / (ow * oh)
                if area_r >= 0.06:
                    boxes.append([x1/ow, y1/oh, x2/ow, y2/oh, area_r])
        if not boxes:
            continue
        boxes.sort(key=lambda x: x[4], reverse=True)
        seen_hashes.append(h)
        pool[cls].append({'file': fname, 'box': boxes[0][:4]})
    else:
        seen_hashes.append(h)
        pool['negative'].append({'file': fname})

splits = {'train': {}, 'val': {}}
for cls, items in pool.items():
    nv = 4 if cls == 'negative' else 2
    splits['val'][cls] = items[:nv]
    splits['train'][cls] = items[nv:]

print("Stage-2 strictly leak-free sources (0 overlap with 24 locked frozen_test):")
for sp in ['train', 'val']:
    print(f"  {sp:6s}:", {c: len(splits[sp][c]) for c in pool})

def apply_motion_blur(img, ksize, angle):
    k = np.zeros((ksize, ksize), dtype=np.float32); k[ksize // 2, :] = 1.0 / ksize
    M = cv2.getRotationMatrix2D((ksize/2.0 - 0.5, ksize/2.0 - 0.5), angle, 1.0)
    k = cv2.warpAffine(k, M, (ksize, ksize))
    return cv2.filter2D(img, -1, k / max(1e-6, np.sum(k)))

def apply_jpeg(img, q):
    _, buf = cv2.imencode('.jpg', img, [int(cv2.IMWRITE_JPEG_QUALITY), q])
    return cv2.imdecode(buf, cv2.IMREAD_COLOR)

def apply_night_glare(img, dark=0.48):
    return np.clip(img.astype(np.float32) * dark, 0, 255).astype(np.uint8)

def paste_distant(bg_img, veh_crop, scale_w, blur_sigma=0.7):
    bh, bw = bg_img.shape[:2]
    tw = max(48, int(bw * scale_w))
    th = max(36, int(tw * veh_crop.shape[0] / max(1, veh_crop.shape[1])))
    if th > int(bh * 0.65):
        th = int(bh * 0.65); tw = max(48, int(th * veh_crop.shape[1] / max(1, veh_crop.shape[0])))
    small = cv2.resize(veh_crop, (tw, th), interpolation=cv2.INTER_AREA)
    px = random.randint(max(4, int(bw*0.08)), max(8, bw - tw - int(bw*0.08)))
    py = random.randint(max(10, int(bh*0.22)), max(14, bh - th - int(bh*0.06)))
    out = bg_img.copy()
    mask = np.ones((th, tw), dtype=np.float32)
    fe = min(4, tw // 10, th // 10)
    if fe > 0:
        for i in range(fe):
            a = (i + 1) / (fe + 1)
            mask[i, :] *= a; mask[th-1-i, :] *= a; mask[:, i] *= a; mask[:, tw-1-i] *= a
    m3 = mask[:, :, None]
    out[py:py+th, px:px+tw] = np.clip(small.astype(np.float32)*m3 + out[py:py+th, px:px+tw].astype(np.float32)*(1-m3), 0, 255).astype(np.uint8)
    if blur_sigma > 0:
        out = cv2.GaussianBlur(out, (3, 3), blur_sigma)
    return out, [px/bw, py/bh, (px+tw)/bw, (py+th)/bh]

def save_sample(split, tag, img, cid=None, box=None):
    cv2.imwrite(os.path.join(V3_DS, f'images/{split}/{tag}.jpg'), img, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
    lp = os.path.join(V3_DS, f'labels/{split}/{tag}.txt')
    if cid is not None and box is not None:
        x1, y1, x2, y2 = [max(0.0, min(1.0, float(v))) for v in box]
        bw, bh = max(0.01, x2 - x1), max(0.01, y2 - y1)
        with open(lp, 'w') as f:
            f.write(f"{cid} {(x1+x2)/2:.6f} {(y1+y2)/2:.6f} {bw:.6f} {bh:.6f}\n")
    else:
        open(lp, 'w').close()

train_bgs = [cv2.resize(cv2.imread(os.path.join(IMG_DIR, it['file'])), (640, 480)) for it in splits['train']['negative']]
val_bgs = [cv2.resize(cv2.imread(os.path.join(IMG_DIR, it['file'])), (640, 480)) for it in splits['val']['negative']]

# High-signal balanced ~920 train set (145 per EV class = 580 pos + 340 mined Indian hard negatives!) -> 10 FULL epochs!
npos, nneg = 0, 0
for cls in CLASSES:
    cid = CLS_ID[cls]
    items = splits['train'][cls]
    per_item = max(10, int(round(145 / max(1, len(items)))))
    for idx, it in enumerate(items):
        im = cv2.resize(cv2.imread(os.path.join(IMG_DIR, it['file'])), (640, 480))
        bx = it['box']
        crop = im[int(bx[1]*480):int(bx[3]*480), int(bx[0]*640):int(bx[2]*640)]
        if crop.size == 0: crop = im
        flp = cv2.flip(im, 1); fbx = [1.0 - bx[2], bx[1], 1.0 - bx[0], bx[3]]
        variants = [
            ('clr', im, bx),
            ('flp', flp, fbx),
            ('mb1', apply_motion_blur(im, 9, random.uniform(-16, 16)), bx),
            ('mb2', apply_motion_blur(cv2.GaussianBlur(flp, (5,5), 1.2), 11, random.uniform(-18, 18)), fbx),
            ('def', cv2.GaussianBlur(im, (7,7), 1.8), bx),
            ('ngt', apply_night_glare(im, 0.50), bx),
            ('jpg', apply_jpeg(im, 28), bx),
        ]
        for di in range(max(4, per_item - len(variants))):
            bg = random.choice(train_bgs)
            sc = random.uniform(0.20, 0.48)
            comp, cbx = paste_distant(bg, cv2.flip(crop, 1) if di % 2 else crop, sc, blur_sigma=0.7)
            if di % 3 == 1:
                comp = apply_motion_blur(comp, 9, random.uniform(-12, 12))
            variants.append((f'dst{di}', comp, cbx))
        for vn, vim, vbx in variants[:per_item]:
            save_sample('train', f'{cls}_{idx}_{vn}', vim, cid, vbx)
            npos += 1

    for idx, it in enumerate(splits['val'][cls]):
        im = cv2.resize(cv2.imread(os.path.join(IMG_DIR, it['file'])), (640, 480))
        bx = it['box']
        crop = im[int(bx[1]*480):int(bx[3]*480), int(bx[0]*640):int(bx[2]*640)]
        save_sample('val', f'{cls}_v{idx}_clr', im, cid, bx)
        save_sample('val', f'{cls}_v{idx}_blur', apply_motion_blur(cv2.GaussianBlur(im, (5,5), 1.2), 11, 10), cid, bx)
        comp, cbx = paste_distant(val_bgs[idx % len(val_bgs)], crop, 0.30, 0.7)
        save_sample('val', f'{cls}_v{idx}_dist', comp, cid, cbx)

# Mined Indian Hard Negatives (extra emphasis on white cars/Innovas/Ertigas/Dzires + Indian traffic jams!)
neg_items = splits['train']['negative']
for idx, it in enumerate(neg_items):
    im = cv2.resize(cv2.imread(os.path.join(IMG_DIR, it['file'])), (640, 480))
    flp = cv2.flip(im, 1)
    h, w = im.shape[:2]
    is_confuser = any(k in it['file'].lower() for k in ['white-', 'traffic-jam', 'highway-traffic', 'red-best', 'red-tata'])
    n_rep = 10 if is_confuser else 7
    nvars = [
        ('clr', im),
        ('flp', flp),
        ('mb', apply_motion_blur(im, 9, 10)),
        ('def', cv2.GaussianBlur(flp, (7,7), 1.8)),
        ('ngt', apply_night_glare(im, 0.52)),
        ('zm1', cv2.resize(im[int(h*0.18):int(h*0.82), int(w*0.18):int(w*0.82)], (640, 480))),
        ('zm2', cv2.resize(flp[int(h*0.12):int(h*0.88), int(w*0.12):int(w*0.88)], (640, 480))),
        ('q1', cv2.resize(im[0:int(h*0.62), 0:int(w*0.62)], (640, 480))),
        ('q2', cv2.resize(im[0:int(h*0.62), int(w*0.38):w], (640, 480))),
        ('q3', cv2.resize(im[int(h*0.38):h, int(w*0.38):w], (640, 480))),
    ]
    for vn, vim in nvars[:n_rep]:
        save_sample('train', f'neg_{idx}_{vn}', vim, None, None)
        nneg += 1

for idx, it in enumerate(splits['val']['negative']):
    im = cv2.resize(cv2.imread(os.path.join(IMG_DIR, it['file'])), (640, 480))
    save_sample('val', f'neg_v{idx}_clr', im, None, None)
    save_sample('val', f'neg_v{idx}_zm', cv2.resize(im[90:390, 120:520], (640, 480)), None, None)

with open(os.path.join(V3_DS, 'data.yaml'), 'w') as f:
    f.write(f"path: {V3_DS}\ntrain: images/train\nval: images/val\nnames:\n  0: ambulance\n  1: fire_truck\n  2: police\n  3: disaster_rescue\n")

print(f"Stage-2 dataset ready: {npos + nneg} train ({npos} pos + {nneg} hard-mined Indian negatives)")
t0 = time.time()

# Stage-2 full convergence fine-tuning from intellicross_india_v2.pt!
model = YOLO('/home/user/IntelliCross/ml/weights/intellicross_india_v2.pt')
model.train(
    data=os.path.join(V3_DS, 'data.yaml'),
    epochs=10,
    imgsz=416,
    batch=4,
    device='cpu',
    workers=0,
    cache=False,
    freeze=4,
    warmup_epochs=0.5,
    cos_lr=True,
    lr0=0.00075,
    lrf=0.05,
    optimizer='AdamW',
    cls=2.0,
    box=7.5,
    project='/home/user/.cache/runs',
    name='indian_ev_v3',
    exist_ok=True,
    mosaic=0.25,
    close_mosaic=3,
    fliplr=0.5,
    hsv_h=0.012,
    hsv_s=0.35,
    hsv_v=0.30,
    scale=0.45,
    erasing=0.2,
    plots=False,
    verbose=True,
)
print(f"Stage-2 v3 training completed in {time.time()-t0:.1f}s!")

best_pt = '/home/user/.cache/runs/indian_ev_v3/weights/best.pt'
dst_pt = '/home/user/IntelliCross/ml/weights/intellicross_india_v3.pt'
shutil.copy2(best_pt, dst_pt)

gc.collect()
trained = YOLO(dst_pt)
exported = trained.export(format='onnx', imgsz=416, opset=12, simplify=False)
dst_onnx = '/home/user/IntelliCross/frontend/public/models/intellicross_india_v3.onnx'
shutil.copy2(exported, dst_onnx)
print(f"Exported Stage-2 v3 ONNX: {dst_onnx} ({os.path.getsize(dst_onnx)/(1024*1024):.2f} MB)")
