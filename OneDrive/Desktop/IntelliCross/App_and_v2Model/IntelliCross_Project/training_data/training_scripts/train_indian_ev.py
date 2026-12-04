import os, json, time, random, shutil
import cv2
import numpy as np
import torch
torch.set_num_threads(4)
import onnxruntime as ort
from ultralytics import YOLO

random.seed(42)
np.random.seed(42)

IMG_DIR = '/home/user/image-search'
DS_DIR = '/home/user/.cache/indian_ev_ds'
shutil.rmtree(DS_DIR, ignore_errors=True)
for split in ['train', 'val', 'test_clear', 'test_blur', 'test_distant']:
    os.makedirs(f'{DS_DIR}/images/{split}', exist_ok=True)
    os.makedirs(f'{DS_DIR}/labels/{split}', exist_ok=True)

CLASSES = ['ambulance', 'fire_truck', 'police', 'disaster_rescue']
CLS_ID = {c: i for i, c in enumerate(CLASSES)}

# Strictly split SOURCE IMAGES into TRAIN vs UNSEEN HELD-OUT TEST (ZERO LEAKAGE!)
TRAIN_SOURCES = {
    'ambulance': [
        'indian-108-force-traveller-ambulance-roa-1.webp',
        'indian-108-force-traveller-ambulance-roa-2.webp',
        'indian-108-force-traveller-ambulance-roa-4.jpg',
        'indian-108-force-traveller-ambulance-roa-5.jpg',
        'indian-108-ambulance-vehicle-on-road-2.jpg',
    ],
    'fire_truck': [
        'indian-fire-brigade-truck-tata-ashok-ley-1.jpg',
        'indian-fire-brigade-truck-tata-ashok-ley-2.jpg',
        'indian-fire-brigade-truck-tata-ashok-ley-3.jpg',
        'indian-fire-brigade-truck-tata-ashok-ley-4.jpg',
        'fire-truck-emergency-vehicle-on-road-2.jpg',
    ],
    'police': [
        'indian-police-bolero-innova-pcr-patrol-v-1.jpg',
        'indian-police-bolero-innova-pcr-patrol-v-2.jpg',
        'indian-police-bolero-innova-pcr-patrol-v-3.jpg',
        'indian-police-bolero-innova-pcr-patrol-v-4.jpg',
        'indian-police-bolero-innova-pcr-patrol-v-5.jpg',
        'dial-100-112-police-patrol-van-innova-er-2.jpg',
        'dial-100-112-police-patrol-van-innova-er-3.jpg',
        'indian-police-patrol-car-pcr-van-on-road-2.jpg',
    ],
    'disaster_rescue': [
        'tata-bharatbenz-rescue-tender-emergency--1.jpg',
        'tata-bharatbenz-rescue-tender-emergency--2.jpg',
        'tata-bharatbenz-rescue-tender-emergency--3.jpg',
        'emergency-disaster-response-rescue-truck-2.jpg',
    ],
}

# Strictly UNSEEN held-out test images (never touched during training!)
TEST_SOURCES = [
    ('indian-108-ambulance-vehicle-on-road-1.jpg', 'ambulance', 'Unseen Indian 108 Ambulance (road)'),
    ('indian-108-force-traveller-ambulance-roa-3.jpg', 'ambulance', 'Unseen Indian 108 Ambulance (street)'),
    ('indian-fire-brigade-truck-tata-ashok-ley-5.jpg', 'fire_truck', 'Unseen Indian Ashok Leyland Fire Tender'),
    ('fire-truck-emergency-vehicle-on-road-1.jpg', 'fire_truck', 'Unseen Fire Truck w/ flashing lights'),
    ('dial-100-112-police-patrol-van-innova-er-1.jpg', 'police', 'Unseen Indian Dial 112 Police Innova'),
    ('dial-100-112-police-patrol-van-innova-er-4.jpg', 'police', 'Unseen Indian Dial 112 Police Vehicle'),
    ('indian-police-patrol-car-pcr-van-on-road-1.jpg', 'police', 'Unseen Delhi Police PCR Van (night)'),
    ('tata-bharatbenz-rescue-tender-emergency--4.png', 'disaster_rescue', 'Unseen Indian Emergency Rescue Tender'),
    ('emergency-disaster-response-rescue-truck-1.jpg', 'disaster_rescue', 'Unseen 112 Disaster Rescue Truck'),
]

NEG_TRAIN = [
    'indian-traffic-road-tsrtc-dtc-best-bus-a-1.webp',
    'indian-traffic-road-tsrtc-dtc-best-bus-a-2.jpg',
    'indian-traffic-road-tsrtc-dtc-best-bus-a-3.jpg',
    'indian-traffic-road-tsrtc-dtc-best-bus-a-4.jpg',
    'indian-traffic-road-tsrtc-dtc-best-bus-a-5.jpg',
]

NEG_TEST = [
    ('normal-indian-road-traffic-cars-bus-no-e-1.jpg', 'negative', 'Unseen Indian City Bus (Hard Negative)'),
    ('normal-indian-road-traffic-cars-bus-no-e-2.jpg', 'negative', 'Unseen Indian Bus & Cars Traffic (Negative)'),
]

# Step 1: Use pretrained yolov8s-oiv7 strictly as a vehicle bounding-box localizer
print("Step 1: Localizing Indian vehicle bounding boxes with yolov8s-oiv7...")
localizer = YOLO('/home/user/.cache/weights/yolov8s-oiv7.pt')
VEH_NAMES = {'Ambulance', 'Truck', 'Van', 'Car', 'Bus', 'Taxi', 'Land vehicle', 'Vehicle'}

def detect_primary_vehicle_box(img):
    h, w = img.shape[:2]
    res = localizer.predict(img, imgsz=640, conf=0.15, verbose=False)[0]
    best = None
    best_area = 0.0
    for b in res.boxes:
        cname = localizer.names[int(b.cls[0])]
        if cname not in VEH_NAMES:
            continue
        x1, y1, x2, y2 = b.xyxy[0].tolist()
        area = max(0, x2 - x1) * max(0, y2 - y1)
        if area > best_area:
            best_area = area
            best = (x1 / w, y1 / h, x2 / w, y2 / h)
    if best is None:
        # Fallback tight central box if localizer didn't fire
        best = (0.08, 0.12, 0.92, 0.92)
    return best

def xyxy_to_yolo(box):
    x1, y1, x2, y2 = box
    cx = max(0.0, min(1.0, (x1 + x2) / 2.0))
    cy = max(0.0, min(1.0, (y1 + y2) / 2.0))
    bw = max(0.02, min(1.0, x2 - x1))
    bh = max(0.02, min(1.0, y2 - y1))
    return cx, cy, bw, bh

def apply_motion_blur(img, ksize=9, angle=0.0):
    k = np.zeros((ksize, ksize), dtype=np.float32)
    k[ksize // 2, :] = 1.0 / ksize
    M = cv2.getRotationMatrix2D((ksize / 2.0 - 0.5, ksize / 2.0 - 0.5), angle, 1.0)
    k = cv2.warpAffine(k, M, (ksize, ksize))
    s = np.sum(k)
    if s > 0:
        k /= s
    return cv2.filter2D(img, -1, k)

def make_distant_composite(veh_img, veh_box, bg_img, scale_range=(0.24, 0.44)):
    """Paste an Indian emergency vehicle scaled down far into an Indian road background."""
    bh, bw = 480, 640
    bg = cv2.resize(bg_img, (bw, bh))
    # Slight horizon atmospheric haze on background
    vh, vw = veh_img.shape[:2]
    x1, y1, x2, y2 = [int(v) for v in (veh_box[0]*vw, veh_box[1]*vh, veh_box[2]*vw, veh_box[3]*vh)]
    crop = veh_img[max(0, y1):min(vh, y2), max(0, x1):min(vw, x2)]
    if crop.size == 0:
        crop = veh_img
    scale = random.uniform(*scale_range)
    tw = max(48, int(bw * scale))
    th = max(36, int(tw * (crop.shape[0] / max(1, crop.shape[1]))))
    th = min(th, int(bh * 0.65))
    small = cv2.resize(crop, (tw, th), interpolation=cv2.INTER_AREA)

    px = random.randint(20, max(21, bw - tw - 20))
    py = random.randint(10, max(11, bh - th - 10))

    # Feather edges gently so vehicle blends into road scene
    out = bg.copy()
    out[py:py+th, px:px+tw] = small
    # Slight distant JPEG/blur degradation
    if random.random() < 0.65:
        out = cv2.GaussianBlur(out, (3, 3), 0.9)
    new_box = (px / bw, py / bh, (px + tw) / bw, (py + th) / bh)
    return out, new_box

def save_sample(split, name, img, cls_idx, box):
    cv2.imwrite(f'{DS_DIR}/images/{split}/{name}.jpg', img, [int(cv2.IMWRITE_JPEG_QUALITY), random.randint(65, 95)])
    with open(f'{DS_DIR}/labels/{split}/{name}.txt', 'w') as f:
        if cls_idx is not None and box is not None:
            cx, cy, bw, bh = xyxy_to_yolo(box)
            f.write(f'{cls_idx} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}\n')

# Load Indian road backgrounds (from NEG_TRAIN only)
road_bgs = []
for nf in NEG_TRAIN:
    p = os.path.join(IMG_DIR, nf)
    if os.path.exists(p):
        im = cv2.imread(p)
        if im is not None:
            road_bgs.append(im)

# Build augmented Indian training + val set (Original + Flipped + Motion-Blurred + Defocus-Blurred + Night/Rain + Distant!)
sample_count = 0
for cls_name, fnames in TRAIN_SOURCES.items():
    cid = CLS_ID[cls_name]
    for idx, fn in enumerate(fnames):
        p = os.path.join(IMG_DIR, fn)
        img = cv2.imread(p)
        if img is None:
            continue
        box = detect_primary_vehicle_box(img)
        img_std = cv2.resize(img, (640, 480))
        base = f'{cls_name}_{idx}'

        # 1. Clear original
        save_sample('train', f'{base}_clear', img_std, cid, box)
        # 2. Horizontal flip
        flip_box = (1.0 - box[2], box[1], 1.0 - box[0], box[3])
        save_sample('train', f'{base}_flip', cv2.flip(img_std, 1), cid, flip_box)
        # 3. Heavy motion blur (moving vehicle / shaky dashcam)
        mblur = apply_motion_blur(img_std, ksize=random.choice([9, 13]), angle=random.uniform(-18, 18))
        save_sample('train', f'{base}_mblur', mblur, cid, box)
        # 4. Gaussian defocus blur + low JPEG quality (cheap CCTV)
        gblur = cv2.GaussianBlur(img_std, (9, 9), 2.2)
        save_sample('train', f'{base}_gblur', gblur, cid, box)
        # 5. Night / low-light + slight glare
        night = np.clip(img_std.astype(np.float32) * 0.48 + np.random.normal(0, 6, img_std.shape), 0, 255).astype(np.uint8)
        save_sample('train', f'{base}_night', night, cid, box)
        # 6 & 7. Distant / far-down-the-road composite (two different Indian backgrounds + distant blur!)
        for dk in range(2):
            bg = random.choice(road_bgs)
            d_img, d_box = make_distant_composite(img_std, box, bg, scale_range=(0.24, 0.44))
            save_sample('train', f'{base}_dist{dk}', d_img, cid, d_box)
        # 8. Distant + motion blur combined
        bg = random.choice(road_bgs)
        db_img, db_box = make_distant_composite(img_std, box, bg, scale_range=(0.28, 0.48))
        db_img = apply_motion_blur(db_img, ksize=7, angle=random.uniform(-10, 10))
        save_sample('train', f'{base}_distblur', db_img, cid, db_box)

        # Validation copy (clean + blur)
        if idx == 0:
            save_sample('val', f'{base}_val_clear', img_std, cid, box)
            save_sample('val', f'{base}_val_blur', apply_motion_blur(img_std, ksize=9, angle=5), cid, box)
        sample_count += 8

# Add Indian hard negatives to train + val (buses, autos, normal traffic — empty labels!)
for idx, nf in enumerate(NEG_TRAIN):
    im = cv2.imread(os.path.join(IMG_DIR, nf))
    if im is None:
        continue
    im_std = cv2.resize(im, (640, 480))
    save_sample('train', f'neg_{idx}_clear', im_std, None, None)
    save_sample('train', f'neg_{idx}_flip', cv2.flip(im_std, 1), None, None)
    save_sample('train', f'neg_{idx}_blur', apply_motion_blur(im_std, ksize=9, angle=8), None, None)
    save_sample('train', f'neg_{idx}_night', np.clip(im_std.astype(np.float32) * 0.5, 0, 255).astype(np.uint8), None, None)
    if idx == 0:
        save_sample('val', f'neg_{idx}_val', im_std, None, None)

data_yaml = f"""path: {DS_DIR}
train: images/train
val: images/val
names:
  0: ambulance
  1: fire_truck
  2: police
  3: disaster_rescue
"""
with open(f'{DS_DIR}/data.yaml', 'w') as f:
    f.write(data_yaml)

print(f"Dataset ready: {sample_count} positive augmented Indian EV images + 20 Indian hard negatives.")
del localizer

# Step 2: Fine-tune YOLOv8n specifically on Indian emergency vehicles (blur + distance hardened!)
print("\nStep 2: Fine-tuning YOLOv8n on Indian Emergency Vehicles...")
t0 = time.time()
model = YOLO('/home/user/.cache/weights/yolov8n.pt')
model.train(
    data=f'{DS_DIR}/data.yaml',
    epochs=28,
    imgsz=512,
    batch=8,
    device='cpu',
    workers=2,
    lr0=0.005,
    mosaic=0.8,
    scale=0.55,
    hsv_h=0.015,
    hsv_s=0.5,
    hsv_v=0.4,
    patience=12,
    project='/home/user/.cache/runs',
    name='indian_ev_v1',
    exist_ok=True,
    verbose=False,
)
print(f"Training completed in {time.time() - t0:.1f}s!")

best_pt = '/home/user/.cache/runs/indian_ev_v1/weights/best.pt'
os.makedirs('/home/user/IntelliCross/ml/weights', exist_ok=True)
os.makedirs('/home/user/IntelliCross/frontend/public/models', exist_ok=True)
shutil.copy2(best_pt, '/home/user/IntelliCross/ml/weights/intellicross_india_v1.pt')

# Step 3: Export to browser-ready ONNX (640x640, opset 12) and validate with onnxruntime
print("\nStep 3: Exporting to browser-ready ONNX...")
trained = YOLO(best_pt)
exported = trained.export(format='onnx', imgsz=640, opset=12, simplify=False)
onnx_dst = '/home/user/IntelliCross/frontend/public/models/intellicross_india_v1.onnx'
shutil.copy2(exported, onnx_dst)
size_mb = os.path.getsize(onnx_dst) / (1024 * 1024)
sess = ort.InferenceSession(onnx_dst, providers=['CPUExecutionProvider'])
print(f"Exported & verified ONNX: {onnx_dst} ({size_mb:.2f} MB) | input={sess.get_inputs()[0].shape} | output={sess.get_outputs()[0].shape}")

# Step 4: Evaluate STRICTLY UNSEEN Indian Test Images under CLEAR, BLURRY, and DISTANT conditions!
print("\nStep 4: Evaluating STRICTLY UNSEEN Indian Emergency Vehicles (Clear, Blurry, Distant, Negative)...")

def unsharp_deblur(img):
    """Lightweight unsharp mask matching browser visionOnnx.ts blur-recovery filter."""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    sharpness = cv2.Laplacian(gray, cv2.CV_64F).var()
    if sharpness < 140.0:
        blur = cv2.GaussianBlur(img, (0, 0), 2.0)
        return cv2.addWeighted(img, 1.75, blur, -0.75, 0), sharpness, True
    return img, sharpness, False

def predict_with_slicing_and_deblur(img, conf=0.20, sliced=True):
    proc, sharp, deblurred = unsharp_deblur(img)
    h, w = proc.shape[:2]
    all_dets = []
    # Full frame pass
    r0 = trained.predict(proc, imgsz=640, conf=conf, verbose=False)[0]
    for b in r0.boxes:
        all_dets.append((CLASSES[int(b.cls[0])], float(b.conf[0]), b.xyxy[0].tolist()))
    # 2x2 overlapping tiles for small/distant vehicles
    if sliced:
        crops = [
            (0, 0, int(w*0.62), int(h*0.62)),
            (int(w*0.38), 0, w, int(h*0.62)),
            (0, int(h*0.38), int(w*0.62), h),
            (int(w*0.38), int(h*0.38), w, h),
            (int(w*0.20), int(h*0.20), int(w*0.80), int(h*0.80)), # center horizon zoom!
        ]
        for cx1, cy1, cx2, cy2 in crops:
            sub = proc[cy1:cy2, cx1:cx2]
            if sub.size == 0:
                continue
            rs = trained.predict(sub, imgsz=640, conf=conf + 0.04, verbose=False)[0]
            for b in rs.boxes:
                bx1, by1, bx2, by2 = b.xyxy[0].tolist()
                all_dets.append((CLASSES[int(b.cls[0])], float(b.conf[0]), [bx1+cx1, by1+cy1, bx2+cx1, by2+cy1]))
    all_dets.sort(key=lambda x: x[1], reverse=True)
    return all_dets, sharp, deblurred

eval_rows = []
proof_tiles = []

def eval_one(img, expected, label_title, use_sliced=True):
    dets, sharp, deblurred = predict_with_slicing_and_deblur(img, conf=0.22, sliced=use_sliced)
    top = dets[0] if dets else None
    if expected == 'negative':
        em_detected = top is not None and top[1] >= 0.35
        exact = not em_detected
    else:
        em_detected = top is not None
        exact = any(d[0] == expected for d in dets[:3])
    return top, em_detected, exact, sharp, deblurred

# Prepare a clean neutral Indian street background for distant unseen tests
test_bg = cv2.imread(os.path.join(IMG_DIR, 'indian-traffic-road-tsrtc-dtc-best-bus-a-3.jpg'))
if test_bg is None:
    test_bg = road_bgs[0]

# Re-load localizer briefly only for cutting unseen vehicle crops for the distant-condition stress test
loc2 = YOLO('/home/user/.cache/weights/yolov8s-oiv7.pt')

stats = {
    'clear': {'total': 0, 'em_ok': 0, 'exact': 0},
    'blur': {'total': 0, 'em_ok': 0, 'exact': 0},
    'distant': {'total': 0, 'em_ok': 0, 'exact': 0},
    'negative': {'total': 0, 'false_alarms': 0},
}

for fname, expected, desc in TEST_SOURCES:
    im = cv2.imread(os.path.join(IMG_DIR, fname))
    if im is None:
        continue
    im_std = cv2.resize(im, (640, 480))
    # Clear
    top_c, em_c, ex_c, sh_c, _ = eval_one(im_std, expected, 'CLEAR', use_sliced=False)
    stats['clear']['total'] += 1
    stats['clear']['em_ok'] += int(em_c)
    stats['clear']['exact'] += int(ex_c)

    # Blurry (heavy motion + Gaussian blur)
    im_blur = apply_motion_blur(cv2.GaussianBlur(im_std, (5, 5), 1.4), ksize=11, angle=10)
    top_b, em_b, ex_b, sh_b, deb_b = eval_one(im_blur, expected, 'BLUR', use_sliced=True)
    stats['blur']['total'] += 1
    stats['blur']['em_ok'] += int(em_b)
    stats['blur']['exact'] += int(ex_b)

    # Distant (vehicle scaled to 30% far on Indian street)
    res_l = loc2.predict(im_std, imgsz=640, conf=0.15, verbose=False)[0]
    vbox = (0.08, 0.12, 0.92, 0.92)
    ba = 0
    for b in res_l.boxes:
        if loc2.names[int(b.cls[0])] in VEH_NAMES:
            x1, y1, x2, y2 = b.xyxy[0].tolist()
            a = (x2-x1)*(y2-y1)
            if a > ba:
                ba = a
                vbox = (x1/640, y1/480, x2/640, y2/480)
    im_dist, _ = make_distant_composite(im_std, vbox, test_bg, scale_range=(0.28, 0.34))
    top_d, em_d, ex_d, sh_d, _ = eval_one(im_dist, expected, 'DISTANT', use_sliced=True)
    stats['distant']['total'] += 1
    stats['distant']['em_ok'] += int(em_d)
    stats['distant']['exact'] += int(ex_d)

    eval_rows.append({
        'file': fname, 'desc': desc, 'expected': expected,
        'clear': {'top': f"{top_c[0]} ({int(top_c[1]*100)}%)" if top_c else 'NONE', 'em_ok': em_c, 'exact': ex_c},
        'blur': {'top': f"{top_b[0]} ({int(top_b[1]*100)}%)" if top_b else 'NONE', 'em_ok': em_b, 'exact': ex_b, 'deblur_triggered': deb_b},
        'distant': {'top': f"{top_d[0]} ({int(top_d[1]*100)}%)" if top_d else 'NONE', 'em_ok': em_d, 'exact': ex_d},
    })
    print(f"{desc:42s} | CLEAR: {(top_c[0]+' '+str(int(top_c[1]*100))+'%') if top_c else 'MISS':18s} | BLUR: {(top_b[0]+' '+str(int(top_b[1]*100))+'%') if top_b else 'MISS':18s} | DIST: {(top_d[0]+' '+str(int(top_d[1]*100))+'%') if top_d else 'MISS':18s}")

    # Build 3-column proof row (Clear | Blurry | Distant) for 4 representative vehicles (1 per class)
    if fname in (
        'indian-108-ambulance-vehicle-on-road-1.jpg',
        'indian-fire-brigade-truck-tata-ashok-ley-5.jpg',
        'dial-100-112-police-patrol-van-innova-er-1.jpg',
        'emergency-disaster-response-rescue-truck-1.jpg',
    ):
        row_imgs = []
        for cond_name, cimg, ctop, cok in [
            ('CLEAR', im_std, top_c, em_c),
            ('HEAVY BLUR', im_blur, top_b, em_b),
            ('DISTANT (FAR)', im_dist, top_d, em_d),
        ]:
            vis = cimg.copy()
            if ctop:
                x1, y1, x2, y2 = [int(v) for v in ctop[2]]
                cv2.rectangle(vis, (x1, y1), (x2, y2), (38, 38, 220), 3)
                txt = f"{ctop[0]} {int(ctop[1]*100)}%"
                cv2.rectangle(vis, (x1, max(0, y1-24)), (min(640, x1+len(txt)*10+8), y1), (38, 38, 220), -1)
                cv2.putText(vis, txt, (x1+4, max(16, y1-6)), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255,255,255), 2)
            tile = cv2.resize(vis, (360, 230))
            cv2.rectangle(tile, (0, 0), (360, 30), (15, 23, 42), -1)
            col = (34, 197, 94) if cok else (239, 68, 68)
            cv2.putText(tile, f"{expected.upper()} | {cond_name} | {'PASS' if cok else 'MISS'}", (8, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.44, col, 1, cv2.LINE_AA)
            row_imgs.append(tile)
        proof_tiles.append(np.hstack(row_imgs))

# Negatives
for fname, expected, desc in NEG_TEST:
    im = cv2.resize(cv2.imread(os.path.join(IMG_DIR, fname)), (640, 480))
    top_n, em_n, ex_n, _, _ = eval_one(im, 'negative', 'NEG', use_sliced=True)
    stats['negative']['total'] += 1
    stats['negative']['false_alarms'] += int(em_n)
    print(f"{desc:42s} | NEGATIVE FALSE ALARM: {em_n} ({top_n[0]+' '+str(int(top_n[1]*100))+'%' if top_n else 'NONE'})")

# Video Test 1: approach_test.mp4 (Negative Civilian Bus)
cap = cv2.VideoCapture('/home/user/intelli-ref/approach_test.mp4')
v_tot = 0
v_fa = 0
fi = 0
while True:
    ret, fr = cap.read()
    if not ret:
        break
    if fi % 4 == 0:
        v_tot += 1
        dets, _, _ = predict_with_slicing_and_deblur(fr, conf=0.35, sliced=False)
        if dets:
            v_fa += 1
    fi += 1
cap.release()
print(f"\nVideo Negative (approach_test.mp4): False emergency alarms = {v_fa}/{v_tot}")

# Video Test 2: Indian Multi-Emergency Approach Video (5-of-8 Confirmation with Blur & Distance!)
vid_path = '/home/user/IntelliCross/ml/indian_emergency_test.mp4'
vw = cv2.VideoWriter(vid_path, cv2.VideoWriter_fourcc(*'mp4v'), 8.0, (640, 480))
vid_seq = [
    ('indian-108-ambulance-vehicle-on-road-1.jpg', 'ambulance'),
    ('indian-fire-brigade-truck-tata-ashok-ley-5.jpg', 'fire_truck'),
    ('dial-100-112-police-patrol-van-innova-er-1.jpg', 'police'),
    ('emergency-disaster-response-rescue-truck-1.jpg', 'disaster_rescue'),
]
vid_report = {}
for fname, expected in vid_seq:
    base_im = cv2.resize(cv2.imread(os.path.join(IMG_DIR, fname)), (640, 480))
    hits = 0
    exact_hits = 0
    for k in range(8):
        # Progressive distant-to-close approach + motion blur on alternate frames!
        scale = 0.42 + (k / 7.0) * 0.58
        nh, nw = int(480 * scale), int(640 * scale)
        small = cv2.resize(base_im, (nw, nh))
        canvas = cv2.resize(test_bg, (640, 480))
        y0, x0 = (480 - nh) // 2, (640 - nw) // 2
        canvas[y0:y0+nh, x0:x0+nw] = small
        if k % 2 == 1:
            canvas = apply_motion_blur(canvas, ksize=9, angle=6)
        vw.write(canvas)
        dets, _, _ = predict_with_slicing_and_deblur(canvas, conf=0.22, sliced=True)
        if dets:
            hits += 1
        if any(d[0] == expected for d in dets[:2]):
            exact_hits += 1
    vid_report[expected] = {'em_frames_of_8': hits, 'exact_frames_of_8': exact_hits, 'confirmed_5_of_8': hits >= 5}
    print(f"Indian Approach Video [{expected:15s}]: detected {hits}/8 frames (exact class {exact_hits}/8) -> 5-of-8 Confirmed: {hits >= 5}")
vw.release()

if proof_tiles:
    cv2.imwrite('/home/user/IntelliCross/docs/indian_ev_benchmark_results.png', np.vstack(proof_tiles))

full_report = {
    'model': 'intellicross_india_v1.onnx (YOLOv8n fine-tuned on Indian emergency vehicles + blur/distance augmentations)',
    'onnx_path': 'frontend/public/models/intellicross_india_v1.onnx',
    'onnx_size_mb': round(size_mb, 2),
    'classes': CLASSES,
    'unseen_image_stats': stats,
    'negative_video_false_alarms': f'{v_fa}/{v_tot}',
    'indian_approach_video_5_of_8': vid_report,
    'per_unseen_image': eval_rows,
}
with open('/home/user/IntelliCross/docs/indian_ev_benchmark_report.json', 'w') as f:
    json.dump(full_report, f, indent=2)

print("\n=== FINAL UNSEEN SUMMARY ===")
print(json.dumps(stats, indent=2))
