import io
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from analyze import analyze, COUNTS, read_csv, segments, TAU


def record(direction=1, enc_dir=1):
    t = np.arange(4097) / 1024
    ticks = np.round((direction * (t + .001 * np.sin(t * TAU)) + .31) * COUNTS)
    theta = (ticks % COUNTS) * TAU / COUNTS
    x = np.zeros((len(t), 13))
    x[:, 0] = t
    x[:, 1] = 60 * direction
    x[:, 2] = x[:, 1] + 2 * np.cos(24 * theta + np.pi / 3)
    x[:, 3] = theta
    x[:, 4] = .01
    x[:, 6] = .005 * np.sin(24 * theta)
    x[:, 5] = x[:, 10] = x[:, 4] + x[:, 6]
    x[:, 7:9] = 1
    x[:, 9] = x[:, 2]
    x[:, 12] = (ticks * enc_dir) % COUNTS
    return x


class OrderTests(unittest.TestCase):
    def test_phase_anchor_and_direction(self):
        for direction in (-1, 1):
            for enc_dir in (-1, 1):
                row = analyze(record(direction, enc_dir), 9)[23]
                self.assertEqual(row["peak_order"], 24)
                self.assertAlmostEqual(row["speed_rpm"], 2, delta=.01)
                self.assertAlmostEqual(row["speed_phase_deg"], 60, delta=.1)
                self.assertAlmostEqual(row["comp_mA"], 5, delta=.02)
                self.assertGreater(row["speed_coherence"], .999)

    def test_group3_no_absolute_phase(self):
        x = record()
        x[:, 11] = 1
        row = analyze(x, 3)[23]
        self.assertEqual(row["peak_order"], 24)
        self.assertEqual(row["speed_phase_deg"], "")
        self.assertNotIn("comp_mA", row)

    def test_switch_and_gap_split(self):
        x = record()
        x[1024:, 7] = 0
        x[2048:, 11] = 1
        x[3072:, 0] += .1
        blocks = list(segments(x, 9, .25))
        self.assertEqual(len(blocks), 4)
        self.assertEqual(len(blocks[0][1]), 768)

    def test_reject_invalid_records(self):
        x = record()
        with self.assertRaisesRegex(ValueError, "采样过稀"):
            analyze(x[::32], 9)
        with self.assertRaisesRegex(ValueError, "不足两整圈"):
            analyze(x[:1024], 9)
        x[0, 12] += 100
        with self.assertRaisesRegex(ValueError, "角码不一致"):
            analyze(x, 9)

    def test_header_detection_and_override(self):
        header = ["time_s"] + ["x"] * 12
        for group in (3, 9, None):
            header[3] = {3: "实际给定转速 (RPM)", 9: "机械角 (rad)"}.get(group, "Id目标")
            header[6] = "齿槽补偿 (A)"
            header[11] = "速度外环使能"
            csv = ",".join(header) + "\n" + ",".join(["0"] * 13)
            with patch.object(Path, "open", return_value=io.StringIO(csv)):
                if group:
                    self.assertEqual(read_csv(Path())[0], group)
                else:
                    with self.assertRaisesRegex(ValueError, "转速记录"):
                        read_csv(Path())
            with patch.object(Path, "open", return_value=io.StringIO(csv)):
                self.assertEqual(read_csv(Path(), 9)[0], 9)


if __name__ == "__main__":
    unittest.main()
