"""Synthetic checks for the ordered-character worker's known scenery."""
import base64
import importlib.util
import io
import unittest
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

spec = importlib.util.spec_from_file_location("zto_ocr", Path(__file__).with_name("zto-ocr.py"))
ocr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ocr)

MIDDLES = [(40, 35), (190, 30), (60, 115), (200, 120)]


def scenery(width=250, height=160, shift=0):
    rows, columns = np.mgrid[:height, :width]
    return np.stack((120 + 60 * np.sin((columns + shift) / 9), 120 + 60 * np.cos(rows / 7), 90 + (rows + columns) / 4),
                    axis=2).astype("uint8")


def puzzle(plain):
    drawn = plain.copy()
    for x, y in MIDDLES:
        for offset in (-9, 0, 9):
            cv2.line(drawn, (x - 10, y + offset), (x + 10, y + offset), (20, 5, 30), 3)
        cv2.line(drawn, (x, y - 11), (x, y + 11), (20, 5, 30), 3)
    cv2.line(drawn, (45, 40), (205, 110), (240, 240, 240), 1)
    return drawn


def encoded(pixels):
    stream = io.BytesIO()
    Image.fromarray(pixels).save(stream, "WEBP", quality=80)
    return base64.b64encode(stream.getvalue()).decode()


class Scenery(unittest.TestCase):
    def test_finds_the_characters_drawn_on_known_scenery(self):
        plain = scenery()
        away = ocr.drawn(Image.fromarray(puzzle(plain)), [encoded(scenery(240, 150)), encoded(scenery(shift=14)), encoded(plain)])
        found = ocr.glyph_middles(away)
        self.assertEqual(len(found), 4)
        for x, y in MIDDLES:
            self.assertTrue(any(abs(x - left) < 4 and abs(y - top) < 4 for left, top in found), (x, y, found))

    def test_leaves_a_puzzle_on_other_scenery_alone(self):
        self.assertIsNone(ocr.drawn(Image.fromarray(puzzle(scenery())), [encoded(scenery(shift=14)), encoded(scenery(240, 150))]))
        self.assertIsNone(ocr.drawn(Image.fromarray(puzzle(scenery())), []))


if __name__ == "__main__":
    unittest.main()
