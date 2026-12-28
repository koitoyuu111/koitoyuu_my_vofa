"""在 Scope 仓库执行 python scripts/reference.py ../koitoyuu_FOC_BLDC/4310-完整固件工程-R2。"""
import argparse
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def table(headers, rows):
    def row(values):
        return "| " + " | ".join(str(v).replace("|", "｜") or "—" for v in values) + " |"
    return "\n".join([row(headers), row(["---"] * len(headers)), *map(row, rows)])


def generate(app):
    hardware = app / "koitoyuu_FOC_4310/MDK-ARM/Hardware"
    version = json.loads((ROOT/"package.json").read_text("utf8"))["version"]
    protocol = (hardware/"vofa.h").read_text("utf8")
    # 桌面补丁号可独立升级，参考固件的版本码与调参协议核对。
    fw = int(re.search(r"KOITOYUU_APP_VERSION\s+(\d+)u", protocol)[1])
    tuning = (ROOT/"src-tauri/src/tuning.rs").read_text("utf8")
    supported = re.search(r"const VERSION\s*:\s*u32\s*=\s*(\d+)", tuning)
    if not supported or fw != int(supported[1]):
        raise ValueError("参考固件与上位机支持的协议版本不同")
    reference = f"桌面端 {version}，参考 4310 App {fw//10000}.{fw//100%100}.{fw%100}（版本码 {fw}）。"
    groups, commands, fields = json.loads(subprocess.check_output(["node", "-e",
        'global.window=global;require("./ui/foc4310.js");require("./ui/workbench-commands.js");'
        'require("./ui/tune-list.js");console.log(JSON.stringify([Foc4310.GROUPS,WorkbenchCommands.catalog,TuneList]))'
    ], cwd=ROOT))
    source = (hardware/"Moto.c").read_text("utf8")
    cases = dict(re.findall(r"case VOFA_GRP_(\w+):(.*?)break;", source, re.S))
    keys = "VF IF CUR SPD POS SL CALIB COG IDENTIFY COMPARE ENCFIT SERVO MIT HANDOFF".split()
    if len(groups) != len(keys) or set(cases) != set(keys):
        raise ValueError("请核对上报组与固件分支")
    pages = [f"# 4310 上报通道速查 · {version}", reference,
             "按上位机原始组和固件 Moto.c 对照。每帧 12 个小端 float32 加 00 00 80 7F，共 52 字节。先确认上报组，再按 CH 编号找信号。仅改名不会改变槽位或单位换算。组 4 使用弧度，组 11 的位置使用度。组 5 的 CH0、CH1 为观测和编码器电角，CH2 固定为电角差（rad），CH6 为控制阶段码。CH1 为 −1 或 CH2 为 −4 时不做对照。组 13 需 3.9.0～3.9.1。3.9.1 新增 67～70 交还及 71～76 停机子码，CH11 为负数时该帧无有效测速。"]
    for group, key in zip(groups, keys):
        entries = re.findall(r"ch\[(\d+)\]\s*=\s*([^;]+);", cases[key])
        if (keys[group["id"]] != key or len(group["channels"]) != 12
                or [int(i) for i, _ in entries] != list(range(12))):
            raise ValueError("槽位不匹配 " + key)
        pages.append("## " + group["name"])
        rows = [(f"CH{i}", c[0], c[1], c[2], "`" + " ".join(expr.split()) + "`")
                for c, (i, expr) in zip(group["channels"], entries)]
        pages.append(table(["槽位", "名称", "别名", "单位", "固件取值"], rows))
    cmd = [f"# 4310 固件指令速查 · {version}", reference,
           f"工作台指令库有 {len(commands)} 条，按指令号、名称或宏名搜索。模板是编码说明，发送时机由控件配置决定。0x31 切换数据组，0x58 选择位置或速度模式，使能另用 0x01。停止 0x02，急停 0xFF 锁存。状态与实际目标请回读确认。",
           "## 帧与自定义占位符",
           "标准下行 FF FE、命令号、float32 小端数值共 7 字节。固定动作也携带四字节参数。端口写入成功不保证固件执行。请勿把查询、解锁、标定、运动、保存或擦除混作普通数值发送。",
           (ROOT/"scripts/占位符.md").read_text("utf8").strip()]
    for category in dict.fromkeys(c["category"] for c in commands):
        cmd.append("## " + category)
        rows = [(c["hex"], c["symbol"], c["name"], c["unit"], c["hint"], "`"+c["template"]+"`")
                for c in commands if c["category"] == category]
        cmd.append(table(["指令", "标识", "名称", "单位或值", "条件", "模板"], rows))
    cmd.extend(["## 面板专用事务",
        "下列事务由对应面板组织，涉及序号、快照或校验。整组使用配套界面，不要拆成连续发送的滑块。",
        table(["编号", "用途"], [
            ("0x0A", "停机配置实际 Kt 并进入 MIT 模式 10，不使能"),
            ("0x77 页 205", "MIT 读取状态、序号、Kt 与五项参数，需要 3.7.0～3.9.1"),
            ("0xE0～0xE6", "组 12 专用，序号、q、v、Kp、Kd、前馈力矩、同序号提交一次 500 ms 试验"),
            ("0x70～0x74", "关键参数快照、RAM 开始与提交、永久写入准备与确认"),
            ("0x80～0x9E", "暂存 31 个槽位，25、26 为兼容字段"),
            ("0x77", "页 0 捕获状态，1～192 样本，193 实时开关，194～197 拟合系数，198 编码器，199 齿槽，200～201 自检快照，202 位置，203 补偿配置，204 测试状态"),
            ("0x7E、0x7F", "测速补偿开关、载入与清除、独立保存"),
            ("0xA0", "组 3 有限扫频与取消，结束仍维持基速"),
            ("0xB0～0xBF", "拟合事务开始、14 个系数与校验提交"),
            ("0xC0、0xC1", "齿槽比例延迟和停机编码器自检"),
            ("0xC2～0xC7", "补偿与前馈 RAM 事务（开关位、前馈、比例千分数、延迟微秒）"),
            ("0xC8、0xC9", "单独保存已应用的补偿与前馈配置"),
            ("0xD7、0xD8、0xD9", "有感 Id 脉冲、齿槽关开对照、双档位置前馈往返，仅一键测试流程使用")]),
        "## 关键参数快照",
        "编号从 0 开始。只读值不参与用户编辑。表内范围是输入约束，不代表适合当前电机。",
        table(["编号", "分组", "字段", "名称", "单位", "可调范围"], [
            (i, f["group"], f["key"], f["name"], f["unit"],
             "保留" if f.get("reserved") else f'{f["min"]} ～ {f["max"]}' if i < 31 else "只读")
            for i, f in enumerate(fields)])])
    for file, items in [("使用指南.md", pages), ("固件指令速查.md", cmd)]:
        (ROOT/file).write_text("\n\n".join(items)+"\n", encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("project", type=Path)
    generate(parser.parse_args().project)
