import os, glob, json, shutil, random
import cv2
import numpy as np
from ultralytics import YOLO

random.seed(108)
np.random.seed(108)

IMG_DIR = '/home/user/image-search'
DS_DIR = '/home/user/.cache/indian_ev_v2_ds'
CLASSES = ['ambulance', 'fire_truck', 'police', 'disaster_rescue']
CLS_ID = {c: i for i, c in enumerate(CLASSES)}

if os.path.exists(DS_DIR):
    shutil.rmtree(DS_DIR)
for sub in ['images/train', 'images/val', 'labels/train', 'labels/val']:
    os.makedirs(os.path.join(DS_DIR, sub), exist_ok=True)

loc = YOLO('/home/user/.cache/weights/yolov8s-oiv7.pt')
VEH_NAMES = {'Ambulance', 'Truck', 'Van', 'Car', 'Bus', 'Taxi', 'Land vehicle', 'Vehicle'}

# Visually audited overrides & exclusions from our contact-sheet inspection!
EXCLUDE_FILES = {
    'delhi-fire-service-mumbai-fire-brigade-r-3.jpg', # 6 firefighters blocking truck
    'delhi-fire-service-mumbai-fire-brigade-r-5.jpg', # tiny thumbnail
    'indian-fire-brigade-engine-truck-water-t-1.webp', # brochure graphic w/ text
    'dial-100-112-police-patrol-van-innova-er-1.jpg', # cropped ceremony people
    'telangana-up-maharashtra-police-patrol-c-3.jpg', # half-cropped ceremony SUV
    'ndrf-india-disaster-rescue-vehicle-truck-1.jpg', # people standing in line
    'ndrf-india-disaster-rescue-vehicle-truck-3.jpg',
    'ndrf-india-disaster-rescue-vehicle-truck-4.jpg',
    'ndrf-india-disaster-rescue-vehicle-truck-5.jpg',
    'ndrf-sdrf-india-disaster-response-rescue-3.jpg', # civilian oil tanker on broken bridge
    'tata-bharatbenz-rescue-tender-emergency--4.png', # duplicate crop of red fire tender
    'emergency-rescue-tender-vehicle-truck-hy-5.jpg', # aerial platform fire truck (small)
}

# Reassign mislabelled search results discovered in our visual audit!
REASSIGN_CLASS = {
    'ndrf-india-disaster-rescue-vehicle-truck-2.jpg': 'ambulance', # Line of 108 ambulances
    'disaster-management-rescue-van-emergency-3.png': 'fire_truck', # Red fire rescue van
    'emergency-rescue-tender-vehicle-truck-hy-1.jpg': 'fire_truck', # Red AP Fire tender
    'emergency-rescue-tender-vehicle-truck-hy-2.jpg': 'fire_truck', # Red fire tender
    'emergency-rescue-tender-vehicle-truck-hy-3.png': 'fire_truck', # Red fire tender
    'emergency-rescue-tender-vehicle-truck-hy-4.jpg': 'fire_truck', # Red Telangana fire tender
}

def dhash(img, hash_size=8):
    g = cv2.cvtColor(cv2.resize(img, (hash_size + 1, hash_size)), cv2.COLOR_BGR2GRAY)
    diff = g[:, 1:] > g[:, :-1]
    return int(''.join('1' if b else '0' for b in diff.flatten()), 2)

def hamming(h1, h2):
    return (h1 ^ h2).bit_count()

def map_class(fname):
    if fname in EXCLUDE_FILES:
        return None
    if fname in REASSIGN_CLASS:
        return REASSIGN_CLASS[fname]
    f = fname.lower()
    if any(k in f for k in ['white-force-traveller', 'white-toyota-innova', 'red-best-bus', 'red-tata-truck', 'indian-school-bus', 'indian-traffic-road', 'normal-indian-road', 'indian-city-road-traffic']):
        return 'negative'
    if any(k in f for k in ['108-ambulance', '108-force-traveller', 'eeco-tata-winger-ambulance', 'indian-ambulance-road']):
        return 'ambulance'
    if any(k in f for k in ['fire-brigade', 'fire-service', 'fire-truck']):
        return 'fire_truck'
    if any(k in f for k in ['police', 'dial-100-112']):
        return 'police'
    if any(k in f for k in ['disaster-management', 'emergency-disaster', 'orange-white-disaster', 'mobile-command-emergency']):
        return 'disaster_rescue'
    return None

# Collect deduplicated, vehicle-verified clean sources
seen_hashes = []
pool = {c: [] for c in CLASSES + ['negative']}

for path in sorted(glob.glob(os.path.join(IMG_DIR, '*'))):
    fname = os.path.basename(path)
    cls = map_class(fname)
    if cls is None:
        continue
    im = cv2.imread(path)
    if im is None or min(im.shape[:2]) < 100:
        continue
    h = dhash(im)
    if any(hamming(h, ph) <= 8 for ph in seen_hashes):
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
        # Sort by largest vehicle box; keep primary vehicle ONLY (prevents background civilian cars from being labelled EV!)
        boxes.sort(key=lambda x: x[4], reverse=True)
        primary = boxes[0][:4]
        seen_hashes.append(h)
        pool[cls].append({'file': fname, 'box': primary})
    else:
        seen_hashes.append(h)
        pool['negative'].append({'file': fname})

print("Clean deduplicated audited source pool:")
for k, v in pool.items():
    print(f"  {k:16s}: {len(v)} unique sources")

# Strictly pin diverse, representative FROZEN TEST sources (NEVER seen in train or val!)
FROZEN_PREFERRED = {
    'ambulance': [
        'indian-108-ambulance-force-traveller-fro-3.jpg', # Indian 108 Force Traveller rear/street
        'maruti-eeco-tata-winger-ambulance-india--3.jpg', # Tata Winger Indian highway
        'maruti-eeco-tata-winger-ambulance-india--5.webp', # Maruti Eeco Indian ambulance
        'indian-ambulance-road-traffic-flashing-l-3.jpg', # Night rainy flashing ambulance
    ],
    'fire_truck': [
        'indian-fire-brigade-truck-tata-ashok-ley-5.jpg', # Ashok Leyland Indian fire tender
        'delhi-fire-service-mumbai-fire-brigade-r-2.jpg', # Delhi Fire Service tender
        'indian-fire-brigade-engine-truck-water-t-4.jpg', # Tata water tender
        'fire-truck-emergency-vehicle-on-road-2.jpg',     # Night flashing fire truck
    ],
    'police': [
        'dial-100-112-police-patrol-van-innova-er-4.jpg', # Dial 112 Police Scorpio
        'indian-mahindra-bolero-police-jeep-patro-1.jpg', # Mumbai Police Mahindra Bolero
        'telangana-up-maharashtra-police-patrol-c-4.jpg', # Indian Police Toyota Innova
        'indian-police-patrol-car-pcr-van-on-road-2.jpg', # Delhi Police PCR Innova
    ],
    'disaster_rescue': [
        'emergency-disaster-response-rescue-truck-1.jpg', # 112 Unimog disaster rescue truck
        'disaster-management-rescue-van-emergency-2.jpg', # Search & rescue van
        'orange-white-disaster-rescue-truck-emerg-2.jpg', # Orange-white rescue truck
        'mobile-command-emergency-disaster-rescue-4.jpg', # Mobile incident command rescue van
    ],
    'negative': [
        'white-force-traveller-tourist-van-tempo--4.jpg', # HARD NEG: White Force Traveller tourist van!
        'white-toyota-innova-mahindra-bolero-car--2.jpg', # HARD NEG: White Mahindra Bolero civilian!
        'white-toyota-innova-car-indian-highway-r-5.jpg', # HARD NEG: White Toyota Innova civilian!
        'red-best-bus-ksrtc-tsrtc-bmtc-bus-indian-3.jpg', # HARD NEG: Red KSRTC bus!
        'red-tata-truck-lorry-water-tanker-indian-1.jpg', # HARD NEG: Red Indian Tata cargo truck!
        'indian-school-bus-yellow-auto-rickshaw-c-5.jpg', # HARD NEG: Yellow school bus!
        'normal-indian-road-traffic-cars-bus-no-e-1.jpg', # HARD NEG: Indian city bus!
        'indian-city-road-traffic-jam-cars-buses--2.jpg', # HARD NEG: Bengaluru city traffic jam!
    ],
}

splits = {'train': {c: [] for c in pool}, 'val': {c: [] for c in pool}, 'frozen_test': {c: [] for c in pool}}

for cls, items in pool.items():
    pref = set(FROZEN_PREFERRED[cls])
    rem = []
    for it in items:
        if it['file'] in pref:
            splits['frozen_test'][cls].append(it)
        else:
            rem.append(it)
    # Ensure target frozen_test count if any preferred filename was deduped
    target_ft = 8 if cls == 'negative' else 4
    while len(splits['frozen_test'][cls]) < target_ft and len(rem) > 4:
        splits['frozen_test'][cls].append(rem.pop(0))
    # 2 val sources per EV class, 4 val negative sources
    target_val = 4 if cls == 'negative' else 2
    for _ in range(min(target_val, max(1, len(rem) - 4))):
        splits['val'][cls].append(rem.pop(0))
    splits['train'][cls] = rem

print("\n=== STRICTLY LEAK-FREE SOURCE SPLITS ===")
for sp in ['train', 'val', 'frozen_test']:
    counts = {c: len(splits[sp][c]) for c in pool}
    print(f"  {sp:12s}: {counts}")

# Double-check ZERO file overlap across splits!
tr_f = {it['file'] for c in pool for it in splits['train'][c]}
va_f = {it['file'] for c in pool for it in splits['val'][c]}
ft_f = {it['file'] for c in pool for it in splits['frozen_test'][c]}
assert len(tr_f & va_f) == 0 and len(tr_f & ft_f) == 0 and len(va_f & ft_f) == 0, "SPLIT LEAK DETECTED!"
print("✅ Zero-overlap split assertion PASSED!")

# Augmentation functions
def apply_motion_blur(img, ksize, angle):
    k = np.zeros((ksize, ksize), dtype=np.float32)
    k[ksize // 2, :] = 1.0 / ksize
    M = cv2.getRotationMatrix2D((ksize / 2.0 - 0.5, ksize / 2.0 - 0.5), angle, 1.0)
    k = cv2.warpAffine(k, M, (ksize, ksize))
    return cv2.filter2D(img, -1, k / max(1e-6, np.sum(k)))

def apply_jpeg(img, q):
    _, buf = cv2.imencode('.jpg', img, [int(cv2.IMWRITE_JPEG_QUALITY), q])
    return cv2.imdecode(buf, cv2.IMREAD_COLOR)

def apply_night_glare(img, dark=0.45):
    out = np.clip(img.astype(np.float32) * dark, 0, 255).astype(np.uint8)
    # Optional headlight glare halo
    if random.random() < 0.5:
        h, w = out.shape[:2]
        cx, cy = random.randint(int(w*0.2), int(w*0.8)), random.randint(int(h*0.25), int(h*0.65))
        overlay = out.copy()
        cv2.circle(overlay, (cx, cy), random.randint(25, 55), (220, 235, 255), -1)
        out = cv2.addWeighted(out, 0.78, cv2.GaussianBlur(overlay, (41, 41), 15), 0.22, 0)
    return out

def apply_rain_haze(img):
    h, w = img.shape[:2]
    out = img.copy()
    for _ in range(180):
        x = random.randint(0, w - 1)
        y = random.randint(0, h - 1)
        cv2.line(out, (x, y), (x + 2, y + random.randint(10, 20)), (195, 205, 215), 1)
    return cv2.addWeighted(img, 0.80, out, 0.20, 0)

def paste_distant(bg_img, veh_crop, scale_w, blur_sigma=0.7):
    bh, bw = bg_img.shape[:2]
    tw = max(48, int(bw * scale_w))
    th = max(36, int(tw * veh_crop.shape[0] / max(1, veh_crop.shape[1])))
    if th > int(bh * 0.65):
        th = int(bh * 0.65)
        tw = max(48, int(th * veh_crop.shape[1] / max(1, veh_crop.shape[0])))
    small = cv2.resize(veh_crop, (tw, th), interpolation=cv2.INTER_AREA)
    # Match slight brightness to road background for natural blending
    bg_luma = np.mean(bg_img)
    veh_luma = max(20.0, np.mean(small))
    gain = np.clip((0.7 * veh_luma + 0.3 * bg_luma) / veh_luma, 0.72, 1.32)
    small = np.clip(small.astype(np.float32) * gain, 0, 255).astype(np.uint8)

    px = random.randint(max(4, int(bw*0.08)), max(8, bw - tw - int(bw*0.08)))
    py = random.randint(max(10, int(bh*0.22)), max(14, bh - th - int(bh*0.06)))
    out = bg_img.copy()
    # Soft 4px feathered mask so edges blend cleanly into Indian road backgrounds
    mask = np.ones((th, tw), dtype=np.float32)
    fe = min(4, tw // 10, th // 10)
    if fe > 0:
        for i in range(fe):
            a = (i + 1) / (fe + 1)
            mask[i, :] *= a; mask[th-1-i, :] *= a
            mask[:, i] *= a; mask[:, tw-1-i] *= a
    m3 = mask[:, :, None]
    roi = out[py:py+th, px:px+tw].astype(np.float32)
    out[py:py+th, px:px+tw] = np.clip(small.astype(np.float32)*m3 + roi*(1.0 - m3), 0, 255).astype(np.uint8)
    if blur_sigma > 0:
        out = cv2.GaussianBlur(out, (3, 3), blur_sigma)
    box = [px/bw, py/bh, (px+tw)/bw, (py+th)/bh]
    return out, box

def save_sample(split, tag, img, cid=None, box=None):
    ip = os.path.join(DS_DIR, f'images/{split}/{tag}.jpg')
    lp = os.path.join(DS_DIR, f'labels/{split}/{tag}.txt')
    cv2.imwrite(ip, img, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
    if cid is not None and box is not None:
        x1, y1, x2, y2 = [max(0.0, min(1.0, float(v))) for v in box]
        bw, bh = max(0.01, x2 - x1), max(0.01, y2 - y1)
        cx, cy = (x1 + x2) / 2.0, (y1 + y2) / 2.0
        with open(lp, 'w') as f:
            f.write(f"{cid} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}\n")
    else:
        open(lp, 'w').close()

# Load strictly TRAIN-only Indian street backgrounds for distant compositing
train_bgs = []
for it in splits['train']['negative']:
    im = cv2.imread(os.path.join(IMG_DIR, it['file']))
    if im is not None:
        train_bgs.append(cv2.resize(im, (640, 480)))

val_bgs = []
for it in splits['val']['negative']:
    im = cv2.imread(os.path.join(IMG_DIR, it['file']))
    if im is not None:
        val_bgs.append(cv2.resize(im, (640, 480)))

# Target ~1,580+ balanced train images (~270 per EV class + ~500 hard negatives!)
n_train_pos, n_train_neg, n_val_pos, n_val_neg = 0, 0, 0, 0

for cls in CLASSES:
    cid = CLS_ID[cls]
    items = splits['train'][cls]
    # Aim for ~270 samples per class regardless of slight base count differences
    aug_per_item = max(18, int(round(270 / max(1, len(items)))))
    for idx, it in enumerate(items):
        im = cv2.resize(cv2.imread(os.path.join(IMG_DIR, it['file'])), (640, 480))
        bx = it['box']
        x1, y1, x2, y2 = int(bx[0]*640), int(bx[1]*480), int(bx[2]*640), int(bx[3]*480)
        crop = im[max(0,y1):min(480,y2), max(0,x1):min(640,x2)]
        if crop.size == 0:
            crop = im
        flip_im = cv2.flip(im, 1)
        flip_bx = [1.0 - bx[2], bx[1], 1.0 - bx[0], bx[3]]

        variants = [
            ('clr', im, bx),
            ('flp', flip_im, flip_bx),
            ('mb1', apply_motion_blur(im, 9, random.uniform(-18, 18)), bx),
            ('mb2', apply_motion_blur(flip_im, 13, random.uniform(-22, 22)), flip_bx),
            ('mb3', apply_motion_blur(cv2.GaussianBlur(im, (5, 5), 1.2), 11, random.uniform(-15, 15)), bx),
            ('def1', cv2.GaussianBlur(im, (7, 7), 1.8), bx),
            ('def2', cv2.GaussianBlur(flip_im, (9, 9), 2.3), flip_bx),
            ('jpg1', apply_jpeg(cv2.GaussianBlur(im, (3, 3), 0.9), 28), bx),
            ('ngt1', apply_night_glare(im, 0.48), bx),
            ('ngt2', apply_night_glare(apply_motion_blur(flip_im, 9, 8), 0.52), flip_bx),
            ('rain', apply_rain_haze(im), bx),
            ('lowr', cv2.resize(cv2.resize(im, (192, 144)), (640, 480)), bx),
        ]
        # Fill remaining quota with multi-scale distant Indian street composites (far & medium + blur/night)!
        n_dist = max(8, aug_per_item - len(variants))
        for d_i in range(n_dist):
            bg = random.choice(train_bgs)
            if random.random() < 0.5:
                bg = cv2.flip(bg, 1)
            src_crop = cv2.flip(crop, 1) if random.random() < 0.5 else crop
            sc = random.uniform(0.18, 0.48)
            comp, cbx = paste_distant(bg, src_crop, sc, blur_sigma=random.choice([0.0, 0.6, 1.1]))
            if d_i % 3 == 1:
                comp = apply_motion_blur(comp, random.choice([7, 9, 11]), random.uniform(-15, 15))
            elif d_i % 3 == 2:
                comp = apply_night_glare(comp, random.uniform(0.48, 0.72)) if random.random() < 0.5 else apply_jpeg(comp, 35)
            variants.append((f'dst{d_i}', comp, cbx))

        for vname, vim, vbx in variants[:aug_per_item]:
            save_sample('train', f'{cls}_{idx}_{vname}', vim, cid, vbx)
            n_train_pos += 1

    # Validation set: clear + heavy blur + distant (on val_bgs!) -> measures real generalization!
    for idx, it in enumerate(splits['val'][cls]):
        im = cv2.resize(cv2.imread(os.path.join(IMG_DIR, it['file'])), (640, 480))
        bx = it['box']
        x1, y1, x2, y2 = int(bx[0]*640), int(bx[1]*480), int(bx[2]*640), int(bx[3]*480)
        crop = im[max(0,y1):min(480,y2), max(0,x1):min(640,x2)]
        save_sample('val', f'{cls}_v{idx}_clr', im, cid, bx)
        save_sample('val', f'{cls}_v{idx}_blur', apply_motion_blur(cv2.GaussianBlur(im, (5, 5), 1.3), 11, 10), cid, bx)
        comp, cbx = paste_distant(val_bgs[idx % len(val_bgs)], crop, 0.30, blur_sigma=0.8)
        save_sample('val', f'{cls}_v{idx}_dist', comp, cid, cbx)
        n_val_pos += 3

# Generate ~500+ diverse HARD NEGATIVES (White Travellers, White Boleros, White Innovas, Red Buses, Red Trucks, Traffic!)
neg_items = splits['train']['negative']
neg_augs = max(14, int(round(510 / max(1, len(neg_items)))))
for idx, it in enumerate(neg_items):
    im = cv2.resize(cv2.imread(os.path.join(IMG_DIR, it['file'])), (640, 480))
    flp = cv2.flip(im, 1)
    h, w = im.shape[:2]
    neg_vars = [
        ('clr', im),
        ('flp', flp),
        ('mb1', apply_motion_blur(im, 9, 12)),
        ('mb2', apply_motion_blur(flp, 13, -10)),
        ('def', cv2.GaussianBlur(im, (7, 7), 1.9)),
        ('ngt', apply_night_glare(im, 0.50)),
        ('rain', apply_rain_haze(flp)),
        ('jpg', apply_jpeg(im, 30)),
        ('lowr', cv2.resize(cv2.resize(im, (200, 150)), (640, 480))),
        ('zm1', cv2.resize(im[int(h*0.15):int(h*0.85), int(w*0.15):int(w*0.85)], (640, 480))),
        ('zm2', cv2.resize(flp[int(h*0.10):int(h*0.80), int(w*0.10):int(w*0.90)], (640, 480))),
        ('zm3', apply_motion_blur(cv2.resize(im[int(h*0.20):int(h*0.90), int(w*0.20):int(w*0.90)], (640, 480)), 9, 5)),
        ('q1', cv2.resize(im[0:int(h*0.65), 0:int(w*0.65)], (640, 480))),
        ('q2', cv2.resize(im[0:int(h*0.65), int(w*0.35):w], (640, 480))),
        ('q3', cv2.resize(im[int(h*0.35):h, 0:int(w*0.65)], (640, 480))),
        ('q4', cv2.resize(im[int(h*0.35):h, int(w*0.35):w], (640, 480))),
        ('ngt2', apply_night_glare(cv2.resize(im[int(h*0.15):int(h*0.85), int(w*0.15):int(w*0.85)], (640, 480)), 0.55)),
    ]
    for vname, vim in neg_vars[:neg_augs]:
        save_sample('train', f'neg_{idx}_{vname}', vim, None, None)
        n_train_neg += 1

for idx, it in enumerate(splits['val']['negative']):
    im = cv2.resize(cv2.imread(os.path.join(IMG_DIR, it['file'])), (640, 480))
    save_sample('val', f'neg_v{idx}_clr', im, None, None)
    save_sample('val', f'neg_v{idx}_blur', apply_motion_blur(im, 9, 8), None, None)
    n_val_neg += 2

yaml_txt = f"path: {DS_DIR}\ntrain: images/train\nval: images/val\nnames:\n  0: ambulance\n  1: fire_truck\n  2: police\n  3: disaster_rescue\n"
with open(os.path.join(DS_DIR, 'data.yaml'), 'w') as f:
    f.write(yaml_txt)

with open(os.path.join(DS_DIR, 'frozen_test_manifest.json'), 'w') as f:
    json.dump(splits['frozen_test'], f, indent=2)

print(f"\n✅ BUILT PRODUCTION INDIAN V2 DATASET at {DS_DIR}:")
print(f"   TRAIN: {n_train_pos + n_train_neg} total images ({n_train_pos} balanced 4-class EV positives + {n_train_neg} Indian hard negatives)")
print(f"   VAL  : {n_val_pos + n_val_neg} total images ({n_val_pos} clear/blur/distant positives + {n_val_neg} hard negatives)")
print(f"   FROZEN UNSEEN TEST: {sum(len(v) for v in splits['frozen_test'].values())} strictly isolated Indian photos (16 EV + 8 hard negatives)")
