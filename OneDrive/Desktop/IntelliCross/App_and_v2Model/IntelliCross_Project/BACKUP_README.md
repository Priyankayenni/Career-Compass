# IntelliCross Complete Project — Multi-Part Backup (Merge-Ready)

Commit: 1c47997 (Branch: firebase-migration) — includes custom IntelliCross app icon,
polished WunderUI Dark Mode + Light Mode toggle, and Indian EV v2 & v2.1 ONNX models.

## How to Combine All Parts on Your Laptop
Extract **Part 1**, **Part 2** (and optional **Part 3 / Part 4A / Part 4B**) into the **same parent folder**.
Every zip shares the exact same `IntelliCross_Project/` folder structure, so files merge automatically into their exact paths:
- Part 1: Full app (`IntelliCross/` with custom logo, WunderUI Dark Mode, `v2.onnx`, `docs/`, `ml/`, `backend/`), training scripts, training logs, and `frozen_test_manifest.json`
- Part 2: `frontend/public/models/intellicross_india_v3.onnx` + `ml/weights/intellicross_india_v2.pt` + `ml/weights/intellicross_india_v3.pt`
- Part 3: `training_data/extra_weights/soup_a60.pt` + all 3 test videos (`approach_test.mp4`, `indian_emergency_test.mp4`, `sample_emergency_test.mp4`)
- Part 4A & 4B: `training_data/image-search/` (all 163 raw Indian EV & hard-negative source images; 24/24 frozen_test verified)

## How to Run Locally on Your Laptop
1. Install Node.js 18+ or 20+.
2. Open a terminal inside `IntelliCross_Project/IntelliCross/frontend`:
   ```bash
   npm install
   npm run dev
   ```
3. Open `http://localhost:5173` in your browser!
