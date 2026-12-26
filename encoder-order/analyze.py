"""Koitoyuu Scope 4310 CSV: mechanical order analysis, offline only."""

import argparse
import csv
import math
from pathlib import Path

import numpy as np

TAU = 2 * math.pi
COUNTS = 1 << 21
MAX_ORDER = 96


def read_csv(path, group=None):
    with path.open(encoding="utf-8-sig", newline="") as file:
        header = next(csv.reader(file), [])
        if len(header) != 13 or header[0] != "time_s":
            raise ValueError("请使用 Scope 导出的 time_s + 12 通道 CSV")
        if group is None:
            if "机械角" in header[3] and "补偿" in header[6]:
                group = 9
            elif "实际给定转速" in header[3] and "速度外环" in header[11]:
                group = 3
            else:
                raise ValueError("需要组 9 或组 3 的转速记录。仅当通道改名时指定 --group")
        data = np.loadtxt(file, delimiter=",", ndmin=2)
    if data.shape[1] != 13 or not np.isfinite(data).all():
        raise ValueError("通道数不匹配或存在非有限值")
    return group, data


def segments(data, group, settle):
    # Column 0 is time_s. Do not pool different switch states, even at the same RPM.
    cols = [1, 7, 8, 11] if group == 9 else [1, 11]
    cut = np.any(np.diff(data[:, cols], axis=0) != 0, axis=1)
    dt = np.diff(data[:, 0])
    cut |= (dt < 0) | (dt > .01)
    for block in np.split(data, np.flatnonzero(cut) + 1):
        if not block[0, 1] or (group == 3 and block[0, 11] != 1):
            continue
        i = np.searchsorted(block[:, 0], block[0, 0] + settle)
        yield block[0, 0], block[i:]


def mechanical_turns(x, group):
    elapsed = x[-1, 0] - x[0, 0]
    if elapsed <= 0:
        raise ValueError("无有效时间跨度")
    if group == 3:
        # USB batches have interpolated host timestamps. Use mean sample spacing.
        increments = (x[1:, 2] + x[:-1, 2]) * elapsed / (120 * (len(x) - 1))
        return np.r_[0, np.cumsum(increments)]
    if not np.isin(x[:, [7, 8, 11]], [0, 1]).all():
        raise ValueError("开关字段异常")
    code = x[:, 12]
    if np.any((code < 0) | (code >= COUNTS) | (code != np.floor(code))):
        raise ValueError("21 位角码异常")
    angle = x[:, 3]
    if np.any((angle < 0) | (angle > TAU + 1e-6)):
        raise ValueError("机械角超出弧度范围")
    # enc_dir may mirror the raw code. Require one fixed orientation for the block.
    mismatch = min(np.max(np.abs(np.angle(np.exp(1j * (angle - sign * TAU * code / COUNTS)))))
                   for sign in (1, -1))
    if mismatch > 2e-5:
        raise ValueError("机械角与原始角码不一致")
    turns = np.unwrap(angle) / TAU
    rpm = (turns[-1] - turns[0]) * 60 / elapsed
    if abs(rpm - x[:, 2].mean()) > max(1, abs(rpm) * .05):
        raise ValueError("角度变化与转速不一致")
    return turns


def spectra(turns, signals, order):
    """Equal-angle interpolation and coherent averaging across complete turns."""
    if turns[-1] < turns[0]:
        turns = turns[::-1]
        signals = {name: y[::-1] for name, y in signals.items()}
    if np.max(np.maximum.accumulate(turns) - turns) > .0005:
        raise ValueError("角度回退过大，请分开分析正反转")
    keep = np.r_[True, np.diff(np.maximum.accumulate(turns)) > 0]
    turns = turns[keep]
    span = turns[-1] - turns[0]
    if span < 2:
        raise ValueError("不足两整圈")
    limit = min(MAX_ORDER, math.ceil(0.5 / np.max(np.diff(turns))) - 1)
    if order > limit:
        raise ValueError(f"角度采样过稀，仅可分析至 {limit} 阶")
    bins = math.ceil(len(turns) / span)
    first = math.ceil(turns[0] * bins)
    n = (math.floor(turns[-1] * bins) - first + 1) // bins
    grid = (first + np.arange(n * bins)) / bins
    result = {}
    for name, signal in signals.items():
        sampled = np.interp(grid, turns, signal[keep]).reshape(n, bins)
        # Phase zero is the encoder zero, also when the first sample is mid-turn.
        cycles = np.roll(sampled, first % bins, axis=1)
        fft = np.fft.rfft(cycles, axis=1)[:, :limit + 1] * (2 / bins)
        result[name] = fft
    return n, result


def analyze(x, group, order=24):
    if len(x) < 3:
        raise ValueError("稳态段过短")
    target, rpm = x[0, 1], x[:, 2]
    if abs(rpm.mean() / target - 1) > .15:
        raise ValueError("平均转速偏离目标超过 15%")
    signals = dict(speed_rpm=rpm, iq_mA=x[:, 5] * 1000,
                   iq_minus_target_mA=(x[:, 5] - x[:, 4]) * 1000)
    if group == 9:
        signals.update(raw_rpm=x[:, 9], comp_mA=x[:, 6] * 1000,
                       iq_ref_mA=x[:, 10] * 1000)
    turns = mechanical_turns(x, group)
    n, fft = spectra(turns, signals, order)
    amp = {name: np.abs(z.mean(axis=0)) for name, z in fft.items()}
    mean_amp = np.abs(fft["speed_rpm"]).mean(axis=0)
    peak = int(np.argmax(mean_amp[1:])) + 1 if mean_amp[1:].max() > 1e-10 else 0
    metadata = dict(group=group, target_rpm=target, start_s=x[0, 0], end_s=x[-1, 0],
                    cog_en="", table_valid="", damping="", turns=n,
                    mean_rpm=rpm.mean(), sd_rpm=rpm.std(), peak_order=peak)
    if group == 9:
        metadata.update(cog_en=int(x[0, 7]), table_valid=int(x[0, 8]), damping=int(x[0, 11]))
    rows = []
    for k in range(1, len(amp["speed_rpm"])):
        z = fft["speed_rpm"][:, k]
        norm = np.abs(z).mean()
        row = dict(metadata, order=k, freq_hz=abs(rpm.mean()) * k / 60,
                   **{key: a[k] for key, a in amp.items()},
                   speed_turn_mean_rpm=norm,
                   speed_coherence=abs(z.mean()) / norm if norm > 1e-10 else "",
                   speed_phase_deg=np.angle(z.mean(), deg=True)
                   if group == 9 and abs(z.mean()) > 1e-10 else "")
        rows.append(row)
    return rows


def main():
    p = argparse.ArgumentParser(description="4310 编码器机械阶次分析")
    p.add_argument("file", type=Path)
    p.add_argument("--group", type=int, choices=(3, 9), help="通道改名时指定原组号")
    p.add_argument("--settle", type=float, default=1, help="每个片段略去的秒数，默认 1")
    p.add_argument("--order", type=int, default=24, help="控制台关注阶次，默认 24")
    p.add_argument("--out", type=Path, help="另存所有有效阶次 CSV，须使用新文件名")
    args = p.parse_args()
    if not 1 <= args.order <= MAX_ORDER or not math.isfinite(args.settle) or args.settle < 0:
        p.error("--order 范围 1~96，--settle 须为非负秒数")
    try:
        group, data = read_csv(args.file, args.group)
        print("组 3 · 转速积分估算，无绝对角度和补偿记录" if group == 3
              else "组 9 · 编码器机械角同步，开关 / 表有效 / 阻尼分别列出")
        all_rows = []
        for t, x in segments(data, group, args.settle):
            try:
                rows = analyze(x, group, args.order)
            except ValueError as error:
                print(f"{t:.3f}s 略过 · {error}")
                continue
            all_rows.extend(rows)
            r = rows[args.order - 1]
            print(f"{t:7.3f}s {r['target_rpm']:7g} RPM  {r['turns']:3} 圈  "
                  f"σ {r['sd_rpm']:.3f} RPM  逐圈主阶 {r['peak_order']:2}  "
                  f"{args.order} 阶同步幅值 {r['speed_rpm']:.3f} RPM", end="")
            if group == 9:
                print(f"  {r['cog_en']}/{r['table_valid']}/{r['damping']}  "
                      f"补偿同阶幅值 {r['comp_mA']:.3f} mA", end="")
            print()
        if not all_rows:
            p.error("未找到有效转速平台，请检查分组、持续时间或 --settle")
        if args.out:
            with args.out.open("x", encoding="utf-8-sig", newline="") as file:
                writer = csv.DictWriter(file, fieldnames=all_rows[0])
                writer.writeheader()
                writer.writerows(all_rows)
    except (OSError, ValueError, csv.Error) as error:
        p.error(str(error))


if __name__ == "__main__":
    main()
