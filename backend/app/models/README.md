# Pretrained models (not trained on ArykNet data)

| File | What | Source | License | SHA-256 |
|---|---|---|---|---|
| `face_detection_yunet_2023mar.onnx` | YuNet face detector (OpenCV `FaceDetectorYN`) | [opencv/opencv_zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) | MIT | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` |

The licence-plate detector is `haarcascade_russian_plate_number.xml`, shipped inside `opencv-python-headless`
(Apache-2.0). `app/privacy.py` checks the SHA-256 above before loading the face model.
