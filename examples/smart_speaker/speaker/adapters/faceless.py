"""顔を送らない: 撮った写真から顔を探し、その人のあごから下だけを残す。処理はこの機械の中で済ませる。

人が写る写真を API に送る前に、個人を識別できる顔を切る（送ってよいかは、利用規約を確かめること）。
顔が見つからない写真は送らない。「誰もいない」のか「顔を見逃した」のかを区別できないため。
左右も、その人のまわりだけに絞る。周りの物まで写すと、目の説明が物の一覧になり、人が埋もれる。
カメラか、顔を探す部品（OpenCV とモデル）が無ければ、カメラそのものを使わない。写真は残さない。

    python -m speaker.adapters.faceless out.jpg [撮影の追加指定]
        1枚撮って、送るはずの画像を保存する（確認と、replay に渡す写真づくりに使う）
"""
from __future__ import annotations

import sys
from pathlib import Path
from typing import Callable

from .camera import camera_available, snapper

MODEL = Path.home() / ".cache/sarashina-speaker/face_detection_yunet_2023mar.onnx"  # setup.sh が置く
MARGIN = 0.4          # あごの下に、顔の高さのこの割合だけ余裕を取る（検出の枠は実際の顔より小さめに出る）
REACH = 3.0           # 顔の中心から左右に、顔の幅のこの倍数までを残す（腕と、手に持った物が入る幅）
MIN_PIXELS = 50_176   # これより小さい画像は、目のモデルが受け付けない
MAX_PIXELS = 480_000  # これより大きい画像は縮める（大きいほど、送るのも見るのも遅い）
NOTHING = b""         # 送れる写真が無い

Box = tuple[float, float, float, float]  # 顔の位置（左, 上, 幅, 高さ）


def faceless_camera(options: str = "", model: Path = MODEL) -> Callable[[], bytes] | None:
    """顔を切ってから渡すカメラ。カメラか、顔を探す部品が無ければ None。"""
    if not (camera_available() and model.exists()):
        return None
    try:
        import cv2  # noqa: F401
    except ImportError:
        return None
    snap, faces = snapper(options), yunet(model)
    return lambda: faceless(snap(), faces)


def yunet(model: Path, confidence: float = 0.6) -> Callable[[object], list[Box]]:
    """顔を探す関数を作る。YuNet は OpenCV に入っている顔検出器で、モデルは 230KB ほど。"""
    import cv2
    detector = cv2.FaceDetectorYN.create(str(model), "", (320, 320), confidence)

    def faces(image) -> list[Box]:
        detector.setInputSize((image.shape[1], image.shape[0]))
        found = detector.detect(image)[1]
        return [] if found is None else [tuple(float(v) for v in face[:4]) for face in found]
    return faces


def faceless(jpeg: bytes, faces: Callable[[object], list[Box]]) -> bytes:
    """顔より下だけの JPEG を返す。顔が見つからないか、残りが小さすぎれば NOTHING。"""
    import cv2
    import numpy
    image = cv2.imdecode(numpy.frombuffer(jpeg, numpy.uint8), cv2.IMREAD_COLOR)
    body = None if image is None else below_faces(image, faces(image))
    if body is None:
        return NOTHING
    if (pixels := body.shape[0] * body.shape[1]) > MAX_PIXELS:
        scale = (MAX_PIXELS / pixels) ** 0.5
        body = cv2.resize(body, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    return cv2.imencode(".jpg", body, [cv2.IMWRITE_JPEG_QUALITY, 90])[1].tobytes()


def below_faces(image, faces: list[Box]):
    """いちばん下にある顔の、あごより下を、人のいる幅だけ切り出す。何人写っていても、全員の顔が外れる。"""
    if not faces:
        return None
    chin = int(max(top + height * (1 + MARGIN) for _, top, _, height in faces))
    left = int(max(min(x + width * (0.5 - REACH) for x, _, width, _ in faces), 0))
    right = int(max(x + width * (0.5 + REACH) for x, _, width, _ in faces))
    body = image[max(chin, 0):, left:right]
    return body if body.shape[0] * body.shape[1] >= MIN_PIXELS else None


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("使い方: python -m speaker.adapters.faceless out.jpg [撮影の追加指定]")
    snap = faceless_camera(" ".join(sys.argv[2:]))
    if snap is None:
        sys.exit("カメラか、顔を探す部品（OpenCV とモデル）がありません")
    photo = snap()
    if photo:
        Path(sys.argv[1]).write_bytes(photo)
    print(f"{len(photo)} バイトを保存しました" if photo else "送る写真はありません（顔が見つからないか、切った残りが小さすぎます）")
