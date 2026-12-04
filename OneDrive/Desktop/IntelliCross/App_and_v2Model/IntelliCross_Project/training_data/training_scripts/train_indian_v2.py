import os, time, shutil, gc
import torch
torch.set_num_threads(4)
from ultralytics import YOLO

t0 = time.time()
print("Training IntelliCross India EV v2 (1,583 train images: 1,073 EV + 510 Indian Hard Negatives)...")
print("Unfreezing deep semantic backbone layers (freeze=6) + cls=1.25 for sharp 4-class separation & 0% FPR!")

model = YOLO('/home/user/.cache/weights/yolov8n.pt')
model.train(
    data='/home/user/.cache/indian_ev_v2_ds/data.yaml',
    epochs=6,
    imgsz=416,
    batch=4,
    device='cpu',
    workers=0,
    cache=False,
    freeze=6,
    cos_lr=True,
    lr0=0.0015,
    lrf=0.05,
    optimizer='AdamW',
    cls=1.25,
    box=7.5,
    project='/home/user/.cache/runs',
    name='indian_ev_v2',
    exist_ok=True,
    mosaic=0.5,
    close_mosaic=2,
    fliplr=0.5,
    hsv_h=0.012,
    hsv_s=0.35,
    hsv_v=0.30,
    scale=0.45,
    translate=0.1,
    plots=False,
    verbose=True,
)
print(f"Training completed in {time.time() - t0:.1f}s!")

best_pt = '/home/user/.cache/runs/indian_ev_v2/weights/best.pt'
dst_pt = '/home/user/IntelliCross/ml/weights/intellicross_india_v2.pt'
shutil.copy2(best_pt, dst_pt)

gc.collect()
trained = YOLO(dst_pt)
exported = trained.export(format='onnx', imgsz=416, opset=12, simplify=False)
dst_onnx = '/home/user/IntelliCross/frontend/public/models/intellicross_india_v2.onnx'
shutil.copy2(exported, dst_onnx)
print(f"Exported production ONNX: {dst_onnx} ({os.path.getsize(dst_onnx)/(1024*1024):.2f} MB)")
