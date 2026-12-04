import os, json, time, random, shutil, gc
import cv2
import numpy as np
import torch
torch.set_num_threads(2)
import onnxruntime as ort
from ultralytics import YOLO

random.seed(42)
np.random.seed(42)

IMG_DIR = '/home/user/image-search'
DS_DIR = '/home/user/.cache/indian_ev_ds'
CLASSES = ['ambulance', 'fire_truck', 'police', 'disaster_rescue']

print("Step 1: Fine-tuning YOLOv8n (backbone frozen=10, low-RAM) on Indian Emergency Vehicles...")
t0 = time.time()
model = YOLO('/home/user/.cache/weights/yolov8n.pt')
model.train(
    data=f'{DS_DIR}/data.yaml',
    epochs=14,
    imgsz=416,
    batch=4,
    freeze=10,
    device='cpu',
    workers=0,
    mosaic=0.6,
    scale=0.5,
    hsv_h=0.015,
    hsv_s=0.45,
    hsv_v=0.35,
    plots=False,
    project='/home/user/.cache/runs',
    name='indian_ev_v1',
    exist_ok=True,
    verbose=True,
)
print(f"Training completed in {time.time() - t0:.1f}s!")
del model
gc.collect()

best_pt = '/home/user/.cache/runs/indian_ev_v1/weights/best.pt'
os.makedirs('/home/user/IntelliCross/ml/weights', exist_ok=True)
os.makedirs('/home/user/IntelliCross/frontend/public/models', exist_ok=True)
shutil.copy2(best_pt, '/home/user/IntelliCross/ml/weights/intellicross_india_v1.pt')

print("\nStep 2: Exporting browser-ready ONNX (640x640, opset 12)...")
trained = YOLO(best_pt)
exported = trained.export(format='onnx', imgsz=640, opset=12, simplify=False)
onnx_dst = '/home/user/IntelliCross/frontend/public/models/intellicross_india_v1.onnx'
shutil.copy2(exported, onnx_dst)
size_mb = os.path.getsize(onnx_dst) / (1024 * 1024)
sess = ort.InferenceSession(onnx_dst, providers=['CPUExecutionProvider'])
print(f"Verified ONNX: {onnx_dst} ({size_mb:.2f} MB) | input={sess.get_inputs()[0].shape} | output={sess.get_outputs()[0].shape}")
