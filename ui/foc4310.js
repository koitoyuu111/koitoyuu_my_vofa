/* FluxScope — koitoyuu 24V 4310 FOC Firmware Control & 8-Group VOFA Preset Module
 *
 * 对应固件：koitoyuu_FOC_4310 (STM32G431CBU6 + STSPIN32G4 + MT6835 + INA240A1)
 * 上行协议：VOFA+ JustFloat, 12 float 通道 + {00 00 80 7F}, 5kHz (VOFA_DIV=4)
 * 下行协议：定长 7 字节二进制帧 FF FE <cmd_id:u8> <value:f32_le>
 * 安全约定：任何切模式命令(0x03/0x04/0x07/0x08/0x09/0x63/0x66)下位机均强制失能(moto_Stop)，
 *          必须点击「使能(0x01)」才真正进入 moto_Start 输出 PWM。
 */

(function () {
  const PALETTE = [
    "#38BDF8", "#10B981", "#F59E0B", "#EF4444", "#A855F7", "#EC4899",
    "#14B8A6", "#FB923C", "#6366F1", "#84CC16", "#EAB308", "#06B6D4"
  ];

  const ENUM_STATE = {
    "0": { label: "STOP 停止/失能", color: "#71717A" },
    "1": { label: "CALIB 校准中", color: "#0EA5E9" },
    "2": { label: "START 运行中", color: "#10B981" }
  };

  const ENUM_MODE = {
    "0": { label: "IDLE 空闲", color: "#71717A" },
    "1": { label: "V/F 开环", color: "#F59E0B" },
    "2": { label: "CURRENT 电流环", color: "#38BDF8" },
    "3": { label: "SPEED 速度环", color: "#10B981" },
    "4": { label: "IDENTIFY 辨识", color: "#6366F1" },
    "5": { label: "POSITION 位置环", color: "#A855F7" },
    "8": { label: "IF 强拖", color: "#FB923C" },
    "9": { label: "SL_SPEED 无感", color: "#14B8A6" }
  };

  const ENUM_OL_STAGE = {
    "0": { label: "ALIGN 对齐", color: "#F59E0B" },
    "1": { label: "RAMP 升频", color: "#38BDF8" },
    "2": { label: "RUN 匀速", color: "#10B981" }
  };

  const ENUM_CALIB_RES = {
    "0": { label: "未标定", color: "#71717A" },
    "1": { label: "标定成功", color: "#10B981" },
    "2": { label: "标定失败", color: "#EF4444" }
  };

  const ENUM_COG_STATE = {
    "0": { label: "IDLE 空闲", color: "#71717A" },
    "1": { label: "ALIGN 对齐", color: "#F59E0B" },
    "2": { label: "SCAN 扫描采样", color: "#38BDF8" },
    "3": { label: "DONE 完成", color: "#10B981" },
    "4": { label: "FAIL 失败", color: "#EF4444" }
  };

  // 8 个 VOFA 显示组（与 Moto.c 中 Moto_VOFA_Update() 的 switch(vofa_grp) 完全一致）
  const VOFA_GROUPS = [
    {
      id: 0,
      key: "grp_0",
      name: "组0: V/F 开环",
      shortName: "V/F开环",
      plots: [
        { id: "plot_1", title: "V/F 转速与电频率", y_label: "RPM / Hz", height_weight: 1.0 },
        { id: "plot_2", title: "相电流与 dq 轴电流 (A)", y_label: "A / V", height_weight: 1.0 }
      ],
      channels: [
        ["目标电频率", "ol_fe", "Hz", true, "plot_1", true, 2],
        ["设定转速", "n_cmd", "RPM", true, "plot_1", true, 1],
        ["实测转速", "rpm_dir", "RPM", true, "plot_1", true, 1],
        ["开环电角度", "wt", "rad", false, "none", false, 3],
        ["A相电流Ia", "Ia", "A", false, "plot_2", false, 3],
        ["B相电流Ib", "Ib", "A", false, "plot_2", false, 3],
        ["C相电流Ic", "Ic", "A", false, "plot_2", false, 3],
        ["d轴电流Id", "Id", "A", true, "plot_2", true, 3],
        ["q轴电流Iq", "Iq", "A", true, "plot_2", true, 3],
        ["V/F输出Uq", "Uq", "V", false, "plot_2", false, 2],
        ["电压矢量|U|", "cur_umag", "V", true, "plot_2", true, 2],
        ["开环阶段", "ol_stage", "", false, "none", true, 0, "enum", ENUM_OL_STAGE]
      ],
      math: [
        { id: "M0", name: "电压调制比(24V)", alias: "mod_idx", expression: "cur_umag / 13.8564", unit: "ratio", color: "#EC4899", plot_id: "plot_2", visible: false, show_card: true, decimals: 3 }
      ],
      stateCh: 11,
      stateEnum: ENUM_OL_STAGE,
      umagCh: 10
    },
    {
      id: 1,
      key: "grp_1",
      name: "组1: I/F 强拖",
      shortName: "I/F强拖",
      plots: [
        { id: "plot_1", title: "I/F 转速与 SMO 观测转速 (RPM)", y_label: "RPM", height_weight: 1.1 },
        { id: "plot_2", title: "dq 电流与反电势 E_mag", y_label: "A / V", height_weight: 0.9 }
      ],
      channels: [
        ["I/F目标转速", "if_tgt", "RPM", true, "plot_1", true, 1],
        ["编码器实测转速", "rpm_dir", "RPM", true, "plot_1", true, 1],
        ["I/F Iq指令", "if_iq", "A", true, "plot_2", true, 3],
        ["Iq实测", "Iq", "A", true, "plot_2", true, 3],
        ["Id实测", "Id", "A", true, "plot_2", false, 3],
        ["开环电角度wt", "wt", "rad", false, "none", false, 3],
        ["编码器电角度", "enc_th", "rad", false, "none", false, 3],
        ["SMO反电势E_mag", "E_mag", "V", true, "plot_2", true, 3],
        ["SMO观测转速", "smo_rpm", "RPM", true, "plot_1", true, 1],
        ["电压矢量|U|", "cur_umag", "V", false, "plot_2", true, 2],
        ["I/F升频斜率", "if_acc", "rpm/s", false, "none", false, 1],
        ["电机状态State", "state", "", false, "none", true, 0, "enum", ENUM_STATE]
      ],
      math: [],
      stateCh: 11,
      stateEnum: ENUM_STATE,
      umagCh: 9
    },
    {
      id: 2,
      key: "grp_2",
      name: "组2: 电流环整定",
      shortName: "电流环",
      plots: [
        { id: "plot_1", title: "dq 轴电流跟踪 (A)", y_label: "A", height_weight: 1.15 },
        { id: "plot_2", title: "dq 轴输出电压与 |U| (V)", y_label: "V", height_weight: 0.85 }
      ],
      channels: [
        ["Id实测", "Id", "A", true, "plot_1", true, 3],
        ["Iq实测", "Iq", "A", true, "plot_1", true, 3],
        ["Id目标", "Id_tgt", "A", true, "plot_1", true, 3],
        ["Iq目标", "Iq_tgt", "A", true, "plot_1", true, 3],
        ["Ud输出", "Ud", "V", true, "plot_2", false, 3],
        ["Uq输出", "Uq", "V", true, "plot_2", false, 3],
        ["电压矢量|U|", "cur_umag", "V", true, "plot_2", true, 3],
        ["电流环Kp", "cur_kp", "V/A", false, "none", false, 3],
        ["电流环Ki", "cur_ki", "V/A", false, "none", false, 4],
        ["A相电流Ia", "Ia", "A", false, "plot_1", false, 3],
        ["B相电流Ib", "Ib", "A", false, "plot_1", false, 3],
        ["C相电流Ic", "Ic", "A", false, "plot_1", false, 3]
      ],
      math: [
        { id: "M0", name: "Iq跟踪误差", alias: "iq_err", expression: "Iq_tgt - Iq", unit: "A", color: "#EC4899", plot_id: "plot_1", visible: false, show_card: true, decimals: 3 },
        { id: "M1", name: "电压调制比(24V)", alias: "mod_idx", expression: "cur_umag / 13.8564", unit: "ratio", color: "#14B8A6", plot_id: "plot_2", visible: false, show_card: true, decimals: 3 }
      ],
      stateCh: null,
      umagCh: 6
    },
    {
      id: 3,
      key: "grp_3",
      name: "组3: 速度环整定",
      shortName: "速度环",
      plots: [
        { id: "plot_1", title: "速度环响应 (RPM)", y_label: "RPM", height_weight: 1.15 },
        { id: "plot_2", title: "q轴电流与电压矢量 (A / V)", y_label: "A / V", height_weight: 0.85 }
      ],
      channels: [
        ["目标转速", "spd_tgt", "RPM", true, "plot_1", true, 1],
        ["实测转速", "rpm_dir", "RPM", true, "plot_1", true, 1],
        ["实际给定转速", "spd_ref", "RPM", true, "plot_1", false, 1],
        ["Iq目标", "Iq_tgt", "A", true, "plot_2", true, 3],
        ["Iq实测", "Iq", "A", true, "plot_2", true, 3],
        ["速度环积分", "spd_integ", "A", false, "none", false, 3],
        ["速度环Kp", "spd_kp", "A/rpm", false, "none", false, 4],
        ["速度环Ki", "spd_ki", "A/rpm·s", false, "none", false, 4],
        ["电压矢量|U|", "cur_umag", "V", true, "plot_2", true, 2],
        ["Iq限幅", "spd_iq_max", "A", false, "none", false, 2],
        ["速度外环使能", "spd_en", "", false, "none", false, 0],
        ["转速低通fc", "lpf_fc", "Hz", false, "none", false, 1]
      ],
      math: [
        { id: "M0", name: "电压调制比(24V)", alias: "mod_idx", expression: "cur_umag / 13.8564", unit: "ratio", color: "#EC4899", plot_id: "plot_2", visible: false, show_card: true, decimals: 3 },
        { id: "M1", name: "转速跟踪误差", alias: "spd_err", expression: "spd_tgt - rpm_dir", unit: "RPM", color: "#14B8A6", plot_id: "plot_1", visible: false, show_card: true, decimals: 1 }
      ],
      stateCh: null,
      umagCh: 8
    },
    {
      id: 4,
      key: "grp_4",
      name: "组4: 位置环整定",
      shortName: "位置环",
      plots: [
        { id: "plot_1", title: "机械位置跟踪 (rad)", y_label: "rad", height_weight: 1.15 },
        { id: "plot_2", title: "位置误差 · 转速与 Iq", y_label: "rad / RPM / A", height_weight: 0.85 }
      ],
      channels: [
        ["目标机械角", "pos_tgt", "rad", true, "plot_1", true, 3],
        ["斜坡目标角", "pos_ref", "rad", true, "plot_1", false, 3],
        ["实测机械角", "th_enc", "rad", true, "plot_1", true, 3],
        ["位置误差", "pos_err", "rad", true, "plot_2", true, 4],
        ["速度环给定", "spd_ref", "RPM", false, "plot_2", false, 1],
        ["实测转速", "rpm_dir", "RPM", true, "plot_2", true, 1],
        ["Iq实测", "Iq", "A", true, "plot_2", true, 3],
        ["电压矢量|U|", "cur_umag", "V", false, "none", true, 2],
        ["位置环Kp", "pos_kp", "rpm/rad", false, "none", false, 1],
        ["位置环限速", "pos_vmax", "RPM", false, "none", false, 1],
        ["工作模式Mode", "mode", "", false, "none", true, 0, "enum", ENUM_MODE],
        ["电机状态State", "state", "", false, "none", true, 0, "enum", ENUM_STATE]
      ],
      math: [],
      stateCh: 11,
      stateEnum: ENUM_STATE,
      umagCh: 7
    },
    {
      id: 5,
      key: "grp_5",
      name: "组5: 无感 SMO",
      shortName: "无感SMO",
      plots: [
        { id: "plot_1", title: "SMO 观测转速 vs 编码器转速 (RPM)", y_label: "RPM", height_weight: 1.1 },
        { id: "plot_2", title: "SMO 反电势 · 相位误差与锁定质量", y_label: "V / rad", height_weight: 0.9 }
      ],
      channels: [
        ["SMO对齐电角度", "smo_th", "rad", false, "none", false, 3],
        ["Park实际电角度", "wt", "rad", false, "none", false, 3],
        ["速度/角度误差", "sl_err", "rpm/rad", true, "plot_2", true, 3],
        ["SMO观测转速", "smo_rpm", "RPM", true, "plot_1", true, 1],
        ["编码器实测转速", "rpm_dir", "RPM", true, "plot_1", true, 1],
        ["反电势幅值E_mag", "E_mag", "V", true, "plot_2", true, 3],
        ["PLL相位误差", "pll_err", "rad", true, "plot_2", true, 3],
        ["锁定质量", "lock_q", "", true, "plot_2", true, 3],
        ["重捕获计数", "reacq_cnt", "cnt", false, "none", true, 0],
        ["切换相位对齐量", "align_off", "rad", false, "none", false, 3],
        ["无感速度斜坡", "sl_spd_ref", "RPM", true, "plot_1", false, 1],
        ["自动切换诊断", "auto_dbg", "", false, "none", true, 0]
      ],
      math: [],
      stateCh: null,
      umagCh: null
    },
    {
      id: 6,
      key: "grp_6",
      name: "组6: 零点校准",
      shortName: "零点校准",
      plots: [
        { id: "plot_1", title: "电角度与标定角差 (rad)", y_label: "rad", height_weight: 1.0 },
        { id: "plot_2", title: "标定电流 Id / Iq (A)", y_label: "A", height_weight: 1.0 }
      ],
      channels: [
        ["电角度零点", "theta_off", "rad", false, "none", true, 4],
        ["编码器方向", "enc_dir", "", false, "none", true, 0],
        ["Flash校准有效", "calib_ok", "", false, "none", true, 0],
        ["标定结果/进度", "calib_res", "", false, "none", true, 0, "enum", ENUM_CALIB_RES],
        ["实测机械角", "th_enc", "rad", true, "plot_1", false, 3],
        ["命令电角度wt", "wt", "rad", true, "plot_1", false, 3],
        ["角差(Enc-wt)", "ang_diff", "rad", true, "plot_1", true, 4],
        ["d轴电流Id", "Id", "A", true, "plot_2", true, 3],
        ["q轴电流Iq", "Iq", "A", true, "plot_2", true, 3],
        ["电流环Kp", "cur_kp", "V/A", false, "none", false, 3],
        ["工作模式Mode", "mode", "", false, "none", true, 0, "enum", ENUM_MODE],
        ["电机状态State", "state", "", false, "none", true, 0, "enum", ENUM_STATE]
      ],
      math: [],
      stateCh: 11,
      stateEnum: ENUM_STATE,
      umagCh: null
    },
    {
      id: 7,
      key: "grp_7",
      name: "组7: 齿槽标定",
      shortName: "齿槽标定",
      plots: [
        { id: "plot_1", title: "齿槽补偿电流与实测 Iq (A)", y_label: "A", height_weight: 1.05 },
        { id: "plot_2", title: "当前 Bin 与位置误差", y_label: "bin / rad", height_weight: 0.95 }
      ],
      channels: [
        ["齿槽状态机", "cog_st", "", false, "none", true, 0, "enum", ENUM_COG_STATE],
        ["作废Bin数", "cog_bad", "cnt", false, "none", true, 0],
        ["标定实时保持Iq", "cog_raw", "A", true, "plot_1", true, 3],
        ["补偿峰值Amp", "cog_amp", "A", false, "none", true, 3],
        ["实时补偿量", "cog_comp", "A", true, "plot_1", true, 3],
        ["当前Bin号", "cog_bin", "bin", true, "plot_2", true, 0],
        ["已覆盖Bin数", "cog_cov", "bin", false, "none", true, 0],
        ["当前表项Raw", "cog_tbl", "", false, "none", false, 0],
        ["位置保持误差", "pos_err", "rad", true, "plot_2", true, 4],
        ["实测转速", "rpm_dir", "RPM", false, "none", true, 1],
        ["Iq实测", "Iq", "A", true, "plot_1", true, 3],
        ["标定Iq垫底", "hold_iq", "A", false, "none", false, 3]
      ],
      math: [],
      stateCh: 0,
      stateEnum: ENUM_COG_STATE,
      umagCh: null
    }
  ];

  // 所有下位机命令表（与 vofa.h 完全一致）
  const CMD_CATALOG = [
    { id: 0x01, name: "启动/使能 (START)", defVal: 0 },
    { id: 0x02, name: "停止/失能 (STOP)", defVal: 0 },
    { id: 0x03, name: "切空闲模式 (IDLE)", defVal: 0 },
    { id: 0x04, name: "切 V/F 开环模式", defVal: 0 },
    { id: 0x05, name: "电流零点校准", defVal: 0 },
    { id: 0x06, name: "复位开环流程", defVal: 0 },
    { id: 0x07, name: "切电流环模式", defVal: 0 },
    { id: 0x08, name: "切速度环模式", defVal: 0 },
    { id: 0x09, name: "切位置环模式", defVal: 0 },
    { id: 0x10, name: "开环电频率 Hz", defVal: 10 },
    { id: 0x11, name: "开环升频斜率 Hz/s", defVal: 5 },
    { id: 0x12, name: "开环对齐电流 A", defVal: 0.3 },
    { id: 0x13, name: "V/F 低频补偿电压 V", defVal: 0.8 },
    { id: 0x14, name: "V/F 斜率 V/Hz", defVal: 0.05 },
    { id: 0x15, name: "目标转速 RPM (V/F/速度/无感)", defVal: 200 },
    { id: 0x20, name: "Id 目标电流 A (±1.5)", defVal: 0 },
    { id: 0x21, name: "Iq 目标电流 A (±1.5)", defVal: 0.2 },
    { id: 0x30, name: "编码器使能 (0/1)", defVal: 1 },
    { id: 0x31, name: "VOFA 显示组 (0~7)", defVal: 3 },
    { id: 0x32, name: "速度外环开关 (0/1)", defVal: 1 },
    { id: 0x33, name: "转速低通截止 fc Hz", defVal: 40 },
    { id: 0x34, name: "角度环 Kp (rpm/rad)", defVal: 100 },
    { id: 0x35, name: "角度环启用阈值 rpm", defVal: 5 },
    { id: 0x36, name: "角度环限幅 rpm", defVal: 20 },
    { id: 0x37, name: "齿槽前馈开关 (0/1)", defVal: 1 },
    { id: 0x38, name: "一键测齿槽表", defVal: 1 },
    { id: 0x39, name: "擦除齿槽表", defVal: 1 },
    { id: 0x40, name: "电流环 Kp (V/A)", defVal: 3.34 },
    { id: 0x41, name: "电流环 Ki (V/A)", defVal: 0.168 },
    { id: 0x42, name: "角度源 (0=开环 1=编码器)", defVal: 1 },
    { id: 0x43, name: "清电流环积分", defVal: 0 },
    { id: 0x44, name: "电流环带宽 fc Hz", defVal: 100 },
    { id: 0x46, name: "速度环 Kp (A/rpm)", defVal: 0.002 },
    { id: 0x47, name: "速度环 Ki (A/rpm·s)", defVal: 0.01 },
    { id: 0x50, name: "校准参数存 Flash", defVal: 1 },
    { id: 0x51, name: "擦除 Flash 校准", defVal: 1 },
    { id: 0x54, name: "一键全自动零点标定", defVal: 1 },
    { id: 0x56, name: "手动设电角度零点 rad", defVal: 0 },
    { id: 0x57, name: "位置目标机械角 rad", defVal: 0 },
    { id: 0x58, name: "位置环使能 (0/1)", defVal: 1 },
    { id: 0x59, name: "位置环 Kp (rpm/rad)", defVal: 80 },
    { id: 0x5A, name: "位置环限速 Vmax rpm", defVal: 300 },
    { id: 0x5B, name: "SMO 观测器开关 (0/1)", defVal: 1 },
    { id: 0x5C, name: "SMO 零偏校准", defVal: 1 },
    { id: 0x5D, name: "Rs/Ls 在线辨识", defVal: 1 },
    { id: 0x5E, name: "母线电压 Vdc V", defVal: 24 },
    { id: 0x5F, name: "编码器方向 (+1/-1)", defVal: 1 },
    { id: 0x60, name: "查询 STSPIN32G4 故障状态", defVal: 0 },
    { id: 0x63, name: "切 I/F 强拖模式", defVal: 0 },
    { id: 0x64, name: "I/F 目标转速 rpm", defVal: 300 },
    { id: 0x65, name: "退出 I/F 强拖", defVal: 0 },
    { id: 0x66, name: "切无感速度环模式", defVal: 0 },
    { id: 0x67, name: "手动切入 SMO 闭环", defVal: 1 },
    { id: 0x68, name: "I/F q轴电流 A", defVal: 0.45 },
    { id: 0x69, name: "I/F 升频斜率 rpm/s", defVal: 150 },
    { id: 0x6A, name: "SMO PLL Kp", defVal: 120 },
    { id: 0x6B, name: "SMO PLL Ki", defVal: 3600 },
    { id: 0x6C, name: "无感自动切换开关 (0/1)", defVal: 1 },
    { id: 0x6D, name: "上行链路 (0=UART 1=USB 2=BOTH)", defVal: 1 },
    { id: 0xFF, name: "紧急急停 (E-STOP)", defVal: 0 }
  ];

  // 模式按钮 → 对应命令与推荐 VOFA 组
  const MODE_MAP = {
    idle: { cmd: 0x03, label: "IDLE 空闲", grp: null },
    vf: { cmd: 0x04, label: "V/F 开环", grp: 0 },
    if_mode: { cmd: 0x63, label: "I/F 强拖", grp: 1 },
    current: { cmd: 0x07, label: "电流环", grp: 2 },
    speed: { cmd: 0x08, label: "速度环", grp: 3 },
    position: { cmd: 0x09, label: "位置环", grp: 4 },
    sensorless: { cmd: 0x66, label: "无感速度环", grp: 5 }
  };

  function buildFrameHex(cmdId, value) {
    const buf = new ArrayBuffer(7);
    const dv = new DataView(buf);
    dv.setUint8(0, 0xFF);
    dv.setUint8(1, 0xFE);
    dv.setUint8(2, cmdId & 0xFF);
    dv.setFloat32(3, Number(value) || 0, true);
    const bytes = new Uint8Array(buf);
    return Array.from(bytes)
      .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
      .join(" ");
  }

  function applyGroupToProfile(profile, grpIdx) {
    const grp = VOFA_GROUPS[grpIdx] || VOFA_GROUPS[3];
    profile.operating_mode = grp.key;
    profile.profile_name = `koitoyuu_4310_${grp.shortName}`;
    profile.plots = grp.plots.map((p) => ({ ...p }));

    profile.channels = grp.channels.map((spec, idx) => {
      const [name, alias, unit, visible, plot_id, show_card, decimals, decType, enumMap] = spec;
      return {
        index: idx,
        name,
        alias,
        unit,
        color: PALETTE[idx % PALETTE.length],
        width: 1.5,
        display_gain: 1.0,
        visible: !!visible,
        plot_id,
        show_card: !!show_card,
        decimals: decimals ?? 2,
        decoder_type: decType || "float",
        enum_map: enumMap ? JSON.parse(JSON.stringify(enumMap)) : {},
        bitmask_map: {}
      };
    });

    profile.math_channels = (grp.math || []).map((m) => ({
      id: m.id,
      name: m.name,
      alias: m.alias,
      expression: m.expression,
      unit: m.unit,
      color: m.color,
      width: 1.5,
      visible: !!m.visible,
      plot_id: m.plot_id,
      show_card: !!m.show_card,
      decimals: m.decimals ?? 3
    }));

    if (profile.status_decode) {
      profile.status_decode.initialized = true;
      profile.status_decode.fault_enabled = false;
      profile.status_decode.fault_channel = null;
      if (grp.stateCh !== null && grp.stateCh !== undefined) {
        profile.status_decode.state_enabled = true;
        profile.status_decode.state_channel = grp.stateCh;
        profile.status_decode.state_enum_map = JSON.parse(JSON.stringify(grp.stateEnum || ENUM_STATE));
      } else {
        profile.status_decode.state_enabled = false;
        profile.status_decode.state_channel = null;
      }
      if (grp.umagCh !== null && grp.umagCh !== undefined) {
        profile.status_decode.isr_enabled = true;
        profile.status_decode.isr_channel = grp.umagCh;
        profile.status_decode.isr_label = "电压矢量|U| (上限13.86V)";
        profile.status_decode.isr_full_scale = 13.86;
        profile.status_decode.isr_unit = "V";
      } else {
        profile.status_decode.isr_enabled = false;
        profile.status_decode.isr_channel = null;
      }
    }

    // 同步更新右侧栏数字网格卡片与状态徽章（保留用户自定义控件，仅刷新默认控件绑定）
    if (Array.isArray(profile.drawer_widgets)) {
      const cards = [];
      profile.channels.forEach((ch) => {
        if (ch.show_card && ch.decoder_type === "float") {
          cards.push({ ch: `CH${ch.index}`, dec: ch.decimals, sub: "none", rules: [] });
        }
      });
      profile.math_channels.forEach((mc) => {
        if (mc.show_card) {
          cards.push({ ch: mc.id, dec: mc.decimals, sub: "none", rules: [] });
        }
      });
      profile.drawer_widgets.forEach((w) => {
        if (w.id === "w_num_1" && w.type === "num_grid") {
          w.cards = cards;
        } else if (w.id === "w_enum_1" && w.type === "enum_badge") {
          if (grp.stateCh !== null && grp.stateCh !== undefined) {
            w.enabled = true;
            w.channel = `CH${grp.stateCh}`;
            w.enumMap = Object.entries(grp.stateEnum || ENUM_STATE).map(([k, v]) => ({
              k,
              label: v.label,
              color: v.color
            }));
          } else {
            w.enabled = false;
          }
        } else if (w.id === "w_bar_1" && w.type === "linear_bar") {
          if (grp.umagCh !== null && grp.umagCh !== undefined) {
            w.enabled = true;
            w.title = "电压矢量 |U| (24V上限13.86V)";
            w.channel = `CH${grp.umagCh}`;
            w.min = 0;
            w.max = 13.86;
            w.decimals = 2;
            w.unitOverride = "V";
          } else {
            w.enabled = false;
          }
        }
      });
    }

    return grp;
  }

  function createController(deps) {
    const { invoke, showToast, getProfile, onProfileChanged } = deps;
    let activeModeKey = "idle";
    let motorEnabled = false;
    const txHistory = [];

    function pushTxLog(text, ok) {
      const now = new Date();
      const ts = now.toTimeString().slice(0, 8);
      txHistory.unshift({ ts, text, ok });
      if (txHistory.length > 40) txHistory.pop();
      const box = document.getElementById("focTxLog");
      if (box) {
        box.innerHTML = txHistory
          .map(
            (it) =>
              `<div class="foc-tx-row ${it.ok ? "" : "err"}"><span class="mono">${it.ts}</span><span>${it.text}</span></div>`
          )
          .join("");
      }
    }

    function updateSafetyBadge() {
      const mInfo = MODE_MAP[activeModeKey] || MODE_MAP.idle;
      const topPill = document.getElementById("focTopStatePill");
      const ctrlPill = document.getElementById("focCtrlStatePill");
      const text = motorEnabled
        ? `已使能 · ${mInfo.label}`
        : `已失能(待按使能) · ${mInfo.label}`;
      [topPill, ctrlPill].forEach((el) => {
        if (!el) return;
        el.textContent = text;
        el.classList.toggle("is-enabled", motorEnabled);
        el.classList.toggle("is-disabled", !motorEnabled);
      });

      document.querySelectorAll("[data-foc-mode]").forEach((btn) => {
        btn.classList.toggle("is-active", btn.dataset.focMode === activeModeKey);
      });
    }

    async function sendCmd(cmdId, value, label) {
      const numVal = Number(value);
      const val = Number.isFinite(numVal) ? numVal : 0;
      const hex = buildFrameHex(cmdId, val);
      const tag = label || `0x${cmdId.toString(16).toUpperCase().padStart(2, "0")}`;
      try {
        const res = await invoke("serial_action", {
          args: { action: "send_foc_cmd", cmd_id: cmdId, value: val }
        });
        if (res && res.status === "sent") {
          pushTxLog(`[OK] ${tag} = ${val}  (${hex})`, true);
          showToast(`已发送 ${tag} = ${val}`);
          return true;
        } else {
          const detail = (res && res.detail) || "通信未连接";
          pushTxLog(`[未连接] ${tag} = ${val}  (${hex})`, false);
          showToast(`发送失败: ${detail}`);
          return false;
        }
      } catch (e) {
        pushTxLog(`[错误] ${tag}: ${String(e)}`, false);
        showToast(String(e));
        return false;
      }
    }

    async function sendHex(hexStr, label) {
      try {
        const res = await invoke("serial_action", {
          args: { action: "send_hex", hex: hexStr }
        });
        if (res && res.status === "sent") {
          pushTxLog(`[OK] ${label || "HEX"}: ${hexStr}`, true);
          showToast(`已发送 ${label || "HEX"}`);
          return true;
        } else {
          const detail = (res && res.detail) || "通信未连接";
          pushTxLog(`[未连接] ${label || "HEX"}: ${hexStr}`, false);
          showToast(`发送失败: ${detail}`);
          return false;
        }
      } catch (e) {
        pushTxLog(`[错误] ${String(e)}`, false);
        showToast(String(e));
        return false;
      }
    }

    async function switchVofaGroup(grpIdx, sendToMcu) {
      const prof = getProfile();
      if (!prof) return;
      const grp = applyGroupToProfile(prof, grpIdx);
      const selTop = document.getElementById("selMode");
      if (selTop) selTop.value = grp.key;
      const selCtrl = document.getElementById("focSelVofaGrp");
      if (selCtrl) selCtrl.value = String(grp.id);
      if (onProfileChanged) {
        await onProfileChanged(true);
      }
      if (sendToMcu) {
        await sendCmd(0x31, grp.id, `切换VOFA组${grp.id}(${grp.shortName})`);
      }
    }

    function bindRangePair(rngId, inpId, cmdId, label, clampMin, clampMax) {
      const rng = document.getElementById(rngId);
      const inp = document.getElementById(inpId);
      if (!rng || !inp) return;
      const clamp = (v) => {
        let n = parseFloat(v);
        if (!Number.isFinite(n)) n = 0;
        if (clampMin !== undefined) n = Math.max(clampMin, n);
        if (clampMax !== undefined) n = Math.min(clampMax, n);
        return n;
      };
      rng.addEventListener("input", () => {
        inp.value = rng.value;
      });
      rng.addEventListener("change", () => {
        const v = clamp(rng.value);
        inp.value = String(v);
        sendCmd(cmdId, v, label);
      });
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          const v = clamp(inp.value);
          inp.value = String(v);
          rng.value = String(v);
          sendCmd(cmdId, v, label);
        }
      });
    }

    function initDom() {
      // 1. 顶部全局安全控制条（使能 / 停止 / 急停）
      const bindEnable = () => {
        motorEnabled = true;
        updateSafetyBadge();
        sendCmd(0x01, 0, "使能 START (0x01)");
      };
      const bindStop = () => {
        motorEnabled = false;
        updateSafetyBadge();
        sendCmd(0x02, 0, "停止 STOP (0x02)");
      };
      const bindEstop = () => {
        motorEnabled = false;
        updateSafetyBadge();
        sendCmd(0xFF, 0, "急停 E-STOP (0xFF)");
      };

      ["btnFocEnableTop", "btnFocEnableCtrl"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener("click", bindEnable);
      });
      ["btnFocStopTop", "btnFocStopCtrl"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener("click", bindStop);
      });
      ["btnFocEstopTop", "btnFocEstopCtrl"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener("click", bindEstop);
      });

      // 2. 模式切换按钮（切模式必失能，且可选自动同步 VOFA 显示组）
      document.querySelectorAll("[data-foc-mode]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const key = btn.dataset.focMode;
          const m = MODE_MAP[key];
          if (!m) return;
          activeModeKey = key;
          motorEnabled = false; // 严格同步固件行为：切模式必失能
          updateSafetyBadge();
          await sendCmd(m.cmd, 0, `切模式 ${m.label}`);
          const chkAutoGrp = document.getElementById("focChkAutoGrp");
          if (chkAutoGrp && chkAutoGrp.checked && m.grp !== null) {
            await switchVofaGroup(m.grp, true);
          }
        });
      });

      // 3. 控制页内的 VOFA 组切换下拉框
      const selCtrlGrp = document.getElementById("focSelVofaGrp");
      if (selCtrlGrp) {
        selCtrlGrp.addEventListener("change", () => {
          const idx = parseInt(selCtrlGrp.value, 10);
          if (!Number.isNaN(idx)) switchVofaGroup(idx, true);
        });
      }

      // 4. 滑块 + 输入框联动（含电流 ±1.5A 安全钳位）
      bindRangePair("focRngRpm", "focInpRpm", 0x15, "目标转速 RPM", -2000, 2000);
      bindRangePair("focRngId", "focInpId", 0x20, "Id 目标电流 A", -1.5, 1.5);
      bindRangePair("focRngIq", "focInpIq", 0x21, "Iq 目标电流 A", -1.5, 1.5);
      bindRangePair("focRngPos", "focInpPos", 0x57, "位置目标 rad", -628, 628);

      // 发送按钮绑定（通用 data-foc-send-input）
      document.querySelectorAll("[data-foc-send-input]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const cmdId = parseInt(btn.dataset.focCmd, 16);
          const inp = document.getElementById(btn.dataset.focSendInput);
          if (!inp || Number.isNaN(cmdId)) return;
          let val = parseFloat(inp.value);
          if (!Number.isFinite(val)) val = 0;
          if (cmdId === 0x20 || cmdId === 0x21 || cmdId === 0x68 || cmdId === 0x12) {
            val = Math.max(-1.5, Math.min(1.5, val));
            inp.value = String(val);
          }
          sendCmd(cmdId, val, btn.dataset.focLabel || undefined);
        });
      });

      // 快捷固定值按钮（通用 data-foc-quick-cmd）
      document.querySelectorAll("[data-foc-quick-cmd]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const cmdId = parseInt(btn.dataset.focQuickCmd, 16);
          const val = parseFloat(btn.dataset.focVal || "0");
          const label = btn.dataset.focLabel || btn.textContent.trim();
          const confirmMsg = btn.dataset.focConfirm;
          if (confirmMsg && !window.confirm(confirmMsg)) return;
          // 某些命令会导致下位机停机（如标定/存Flash/擦Flash/辨识）
          if ([0x05, 0x50, 0x51, 0x54, 0x5D, 0x65].includes(cmdId)) {
            motorEnabled = false;
            updateSafetyBadge();
          }
          // 同步更新归零/快捷位置输入框
          if (cmdId === 0x15) {
            const inp = document.getElementById("focInpRpm");
            const rng = document.getElementById("focRngRpm");
            if (inp) inp.value = String(val);
            if (rng) rng.value = String(val);
          } else if (cmdId === 0x21) {
            const inp = document.getElementById("focInpIq");
            const rng = document.getElementById("focRngIq");
            if (inp) inp.value = String(val);
            if (rng) rng.value = String(val);
          } else if (cmdId === 0x57) {
            const inp = document.getElementById("focInpPos");
            const rng = document.getElementById("focRngPos");
            if (inp) inp.value = String(val);
            if (rng) rng.value = String(Math.max(-12.56, Math.min(12.56, val)));
          }
          sendCmd(cmdId, val, label);
        });
      });

      // 5. USB OTA 引导触发按钮
      const btnOta = document.getElementById("btnFocTriggerOta");
      if (btnOta) {
        btnOta.addEventListener("click", () => {
          if (!window.confirm("确定发送 USB OTA 引导命令 (4F 54 41 01)？\n下位机将立即复位并进入 Bootloader 等待固件烧录。")) {
            return;
          }
          motorEnabled = false;
          updateSafetyBadge();
          sendHex("4F 54 41 01", "USB OTA 引导触发");
        });
      }

      // 6. 自定义 7 字节指令发送器
      const selCustom = document.getElementById("focCustomCmdSel");
      const inpCustomVal = document.getElementById("focCustomCmdVal");
      const lblPreview = document.getElementById("focCustomHexPreview");
      const btnCustomSend = document.getElementById("btnFocCustomSend");
      if (selCustom && inpCustomVal) {
        selCustom.innerHTML = CMD_CATALOG.map(
          (c) =>
            `<option value="${c.id}">0x${c.id.toString(16).toUpperCase().padStart(2, "0")} — ${c.name}</option>`
        ).join("");
        const refreshPreview = () => {
          const cid = parseInt(selCustom.value, 10) || 0;
          const v = parseFloat(inpCustomVal.value) || 0;
          if (lblPreview) lblPreview.textContent = buildFrameHex(cid, v);
        };
        selCustom.addEventListener("change", () => {
          const cid = parseInt(selCustom.value, 10);
          const hit = CMD_CATALOG.find((c) => c.id === cid);
          if (hit) inpCustomVal.value = String(hit.defVal);
          refreshPreview();
        });
        inpCustomVal.addEventListener("input", refreshPreview);
        if (btnCustomSend) {
          btnCustomSend.addEventListener("click", () => {
            const cid = parseInt(selCustom.value, 10);
            const v = parseFloat(inpCustomVal.value) || 0;
            const hit = CMD_CATALOG.find((c) => c.id === cid);
            sendCmd(cid, v, hit ? hit.name : undefined);
          });
        }
        refreshPreview();
      }

      updateSafetyBadge();
    }

    return {
      initDom,
      sendCmd,
      sendHex,
      switchVofaGroup,
      syncGroupSelector(opMode) {
        const m = String(opMode || "grp_3").match(/^grp_(\d)$/);
        if (m) {
          const selCtrl = document.getElementById("focSelVofaGrp");
          if (selCtrl) selCtrl.value = m[1];
        }
      }
    };
  }

  window.Foc4310 = {
    GROUPS: VOFA_GROUPS,
    CMD_CATALOG,
    applyGroupToProfile,
    buildFrameHex,
    createController
  };
})();
