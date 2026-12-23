"""Offline ordered-character matching for ZTO's Dingxiang popup."""
import base64
import io
import itertools
from concurrent.futures import ThreadPoolExecutor
import json
import re
import sys

import onnxruntime

# ddddocr constructs its own sessions. Limit them before loading any models.
_session = onnxruntime.InferenceSession


def limited_session(*args, **kwargs):
    options = kwargs.get("sess_options") or onnxruntime.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    kwargs["sess_options"] = options
    return _session(*args, **kwargs)


onnxruntime.InferenceSession = limited_session

import cv2
import ddddocr
import numpy as np
from PIL import Image, ImageOps
from rapidocr_onnxruntime import RapidOCR


# Boxes read at once by one solver, as many as ZTO's puzzles hold; the service runs at most two solvers.
WORKERS = 5
# A quick read turns the plain crop through a quarter turn alone. Its best order
# stands when it leads the next by this much per character.
QUICK_TURNS = (0, 30, 60, 90)
QUICK_MARGIN = 0.5
# The most turns a caller that knows its puzzles may name for its only read.
MAX_TURNS = 8
# Half the width of a character drawn on known scenery, in pixels, and how far a pixel must leave
# that scenery to count as drawn.
GLYPH = 15
DRAWN = 28


def drawn(image, scenery):
    """How far each pixel of the picture leaves the scenery it was drawn on, or None when it knows none."""
    pixels = np.array(image).astype("int16")
    for known in scenery:
        plain = np.array(Image.open(io.BytesIO(base64.b64decode(known, validate=True))).convert("RGB")).astype("int16")
        if plain.shape != pixels.shape:
            continue
        away = np.abs(pixels - plain).max(2)
        # Characters and lines cover a tenth of the picture; the rest is the scenery itself.
        if np.median(away) <= 8:
            return away
    return None


def glyph_middles(away):
    """The middles of the characters drawn, densest first. Lines a pixel wide do not survive the opening."""
    ink = cv2.morphologyEx((away > DRAWN).astype("uint8"), cv2.MORPH_OPEN, np.ones((2, 2), np.uint8)).astype("float32")
    side = 2 * GLYPH + 1
    dense = cv2.GaussianBlur(cv2.boxFilter(ink, -1, (side, side), normalize=False, borderType=cv2.BORDER_CONSTANT), (9, 9), 0)
    middles = []
    for _ in range(12):
        top, left = np.unravel_index(np.argmax(dense), dense.shape)
        if dense[top, left] < 60 or len(middles) == 6:
            break
        x, y = float(left), float(top)
        for _ in range(6):
            from_x, from_y = max(0, round(x) - GLYPH), max(0, round(y) - GLYPH)
            rows, columns = np.nonzero(ink[from_y:round(y) + GLYPH + 1, from_x:round(x) + GLYPH + 1])
            if not len(rows):
                break
            x, y = from_x + float(columns.mean()), from_y + float(rows.mean())
        if all(abs(x - other[0]) + abs(y - other[1]) >= GLYPH for other in middles):
            middles.append((x, y))
        cv2.circle(dense, (int(left), int(top)), 24, 0, -1)
    return middles


def solve(data):
    """Points in order, with how sure the match is, or the fixed label of what could not be read."""
    targets = data["targets"]
    if not isinstance(targets, str) or not re.fullmatch(r"[\u3400-\u9fff]{2,4}", targets):
        return {"failure": "targets"}
    image_bytes = base64.b64decode(data["image"], validate=True)
    if len(image_bytes) > 1_000_000:
        return {"failure": "image"}
    image = Image.open(io.BytesIO(image_bytes))
    if image.width > 600 or image.height > 400:
        return {"failure": "image"}
    image = image.convert("RGB")
    region = data.get("region") or {"x": 0, "y": 0, "width": image.width, "height": image.height}
    x, y, w, h = [float(region[key]) for key in ("x", "y", "width", "height")]
    if not (0 <= x < x + w <= image.width + 1 and 0 <= y < y + h <= image.height + 1):
        return {"failure": "region"}
    turns = data.get("turns")
    if turns is not None and not (isinstance(turns, list) and 0 < len(turns) <= MAX_TURNS
                                  and all(type(turn) is int and -180 <= turn <= 180 for turn in turns)):
        return {"failure": "turns"}
    # A page that shows the picture at a size of its own takes the clicks at that size.
    shown = data.get("shown") or {"width": image.width, "height": image.height}
    scale = shown["width"] / image.width, shown["height"] / image.height
    away = drawn(image, data.get("scenery") or [])
    if away is None:
        detector = ddddocr.DdddOcr(det=True, ocr=False, show_ad=False)
        boxes = [b for b in detector.detection(image_bytes)
                 if x <= b[0] < b[2] <= x + w and y <= b[1] < b[3] <= y + h]
    else:
        # Off its scenery a puzzle is dark characters on white.
        image = Image.fromarray(255 - np.clip(away * 3, 0, 255).astype("uint8")).convert("RGB")
        boxes = [(mx - GLYPH, my - GLYPH, mx + GLYPH, my + GLYPH) for mx, my in glyph_middles(away)]
    if not len(targets) <= len(boxes) <= 7:
        return {"failure": "boxes", "boxes": len(boxes)}
    ocr = ddddocr.DdddOcr(show_ad=False, beta=True)
    engine = ocr.ocr_engine
    charset = engine.charset_manager.get_charset()
    if any(c not in charset for c in targets):
        return {"failure": "charset", "boxes": len(boxes)}
    indices = [charset.index(c) for c in targets]
    input_name = engine.session.get_inputs()[0].name

    def crop(box):
        return image.crop((max(0, box[0] - 3), max(0, box[1] - 3),
                           min(image.width, box[2] + 3), min(image.height, box[3] + 3)))

    def read(picture, turns, scores):
        """Raises each target's score to the first reader's best over the picture's turns, which it returns."""
        turned = []
        for angle in turns:
            rotated = picture.rotate(angle, expand=True, fillcolor="white")
            logits = engine.session.run(None, {input_name: engine._preprocess_image(rotated, False)})[0]
            ex = np.exp(logits - np.max(logits, axis=-1, keepdims=True))
            probabilities = (ex / ex.sum(axis=-1, keepdims=True)).reshape(-1, len(charset))[:, indices]
            for j, char in enumerate(targets):
                scores[char] = max(scores[char], float(probabilities[:, j].max()))
            turned.append(rotated)
        return turned

    def answer(all_scores):
        # Relative likelihood across different positions matters more than absolute
        # OCR confidence for rotated, outlined glyphs. The server verifies the order.
        ranked = sorted(((sum(np.log(max(all_scores[i][c], 1e-9)) for i, c in zip(p, targets)), p)
                         for p in itertools.permutations(range(len(boxes)), len(targets))),
                        key=lambda pair: pair[0], reverse=True)
        (best, order), runner_up = ranked[0], ranked[1][0]
        # Per character: the geometric mean probability of the chosen order, and how far
        # the next best order trails it. Logged beside the server's verdict to tune a threshold.
        return {"points": [{"x": (boxes[i][0] + boxes[i][2]) / 2 * scale[0], "y": (boxes[i][1] + boxes[i][3]) / 2 * scale[1]}
                           for i in order],
                "boxes": len(boxes), "confidence": round(float(np.exp(best / len(targets))), 3),
                "margin": round(float((best - runner_up) / len(targets)), 3)}

    def plain_answer(turns):
        all_scores = [{c: 0 for c in targets} for _ in boxes]
        for box, scores in zip(boxes, all_scores):
            read(crop(box), turns, scores)
        return answer(all_scores)

    # Solid glyphs are settled by one reader on the plain crop, and turns they never take only
    # add false matches. A caller that names the turns its puzzles take gets that read alone,
    # with its confidence. One whose glyphs turn up to a quarter turn asks for a quick read
    # first; an order that does not clearly lead gets the full read.
    if turns:
        return plain_answer(turns)
    if data.get("quick") is True:
        quick = plain_answer(QUICK_TURNS)
        if quick["margin"] >= QUICK_MARGIN:
            return quick

    rapid = RapidOCR(intra_op_num_threads=1, inter_op_num_threads=1)

    def score(box):
        plain = crop(box)
        a = np.array(plain).astype("int16")
        red, green, blue = a[:, :, 0], a[:, :, 1], a[:, :, 2]
        masks = [
            (a.min(2) > 130) & (a.max(2) - a.min(2) < 65),
            (green - red > 25) & (blue - red > 10) & (green > 140),
            (green - red > 15) & (green - blue > 15) & (green > 140),
            (red > 130) & (green > 110) & (blue < np.minimum(red, green) * 0.65),
        ]
        variants = [plain]
        for mask in masks:
            if mask.sum() >= 20:
                closed = cv2.morphologyEx(mask.astype("uint8") * 255, cv2.MORPH_CLOSE, np.ones((2, 2), np.uint8))
                variants.append(Image.fromarray(255 - closed).convert("RGB"))
        scores = {c: 0 for c in targets}
        images = [np.array(ImageOps.expand(rotated, border=5, fill="white"))[:, :, ::-1]
                  for variant in variants for rotated in read(variant, range(0, 360, 30), scores)]
        recognized, _ = rapid.text_rec(images)
        for text, confidence in recognized:
            if text and text in scores:
                scores[text] = max(scores[text], float(confidence))
        return scores

    # Each box is read on its own thread. The models run outside the interpreter lock with one
    # inference thread each, so every box gets the scores a single thread would compute.
    with ThreadPoolExecutor(max_workers=min(WORKERS, len(boxes))) as pool:
        return answer(list(pool.map(score, boxes)))


if __name__ == "__main__":
    try:
        raw = sys.stdin.buffer.read(1_500_001)
        result = solve(json.loads(raw)) if len(raw) <= 1_500_000 else {"failure": "image"}
        print(json.dumps(result, separators=(",", ":")))
    except Exception:
        print(json.dumps({"failure": "exception"}))
