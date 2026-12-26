use super::{ActiveTx, TelemetryEngine};
use serde_json::{json, Value};
use std::{
    io::Write,
    sync::atomic::{AtomicU32, Ordering},
    thread,
    time::{Duration, Instant},
};

const WRITABLE: usize = 31;
const TOTAL: usize = 45;
const VERSION: u32 = 30300;
static SERIAL: AtomicU32 = AtomicU32::new(1);

fn crc(words: impl Iterator<Item = u32>) -> u32 {
    let mut c = u32::MAX;
    for b in words.flat_map(u32::to_le_bytes) {
        c ^= b as u32;
        for _ in 0..8 {
            c = (c >> 1) ^ if c & 1 == 1 { 0xedb88320 } else { 0 };
        }
    }
    !c
}
pub(super) fn check_packet(v: &[u32]) -> bool {
    v.len() == 13 && matches!(v[1], 253 | 254) && v[12] == crc(v[..12].iter().copied())
}
fn tag(v: &[f32]) -> u32 {
    crc(v.iter().map(|n| n.to_bits())) & 0xffffff
}
fn require_ok(flags: u32, tx: u32) -> Result<(), String> {
    let reason = match (flags >> 8) & 255 {
        1 => "电机未确认停机、急停锁存或标定中",
        2 => "参数已变化或操作过期，请重新读取",
        3 => "参数超出固件范围，请核对整组数据",
        4 => "Flash 写入或回读失败，保留上一份有效记录",
        0 if flags >> 16 == tx => return Ok(()),
        _ => "固件未确认本次操作，请重新读取",
    };
    Err(reason.to_owned())
}

// The serial worker remains the sole reader. Never hold TX while waiting for
// a reply, so a stop command can always preempt a transaction.
impl TelemetryEngine {
    fn tune_send(&self, ep: u64, frames: &[(u8, f32)]) -> Result<(), String> {
        let mut tx = self.active_tx.lock().unwrap();
        let link = self.foc_serial.lock().unwrap();
        if link.as_ref().map(|x| x.0) != Some(ep)
            || ep != self.stream_epoch.load(Ordering::SeqCst)
            || !self.is_streaming.load(Ordering::SeqCst)
        {
            return Err("连接已变更，请重新读取设备".into());
        }
        let Some(ActiveTx::Serial(port)) = tx.as_mut() else {
            return Err("需要 JustFloat 串口".into());
        };
        let mut bytes = Vec::new();
        for &(id, v) in frames {
            bytes.extend_from_slice(&[255, 254, id]);
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        port.write_all(&bytes).map_err(|e| e.to_string())
    }

    fn tune_page(&self, ep: u64, token: u32, page: u32) -> Result<Vec<u32>, String> {
        for _ in 0..2 {
            *self.tuning_reply.lock().unwrap() = None;
            self.tune_send(ep, &[(0x70, (token * 128 + page) as f32)])?;
            let start = Instant::now();
            while start.elapsed() < Duration::from_millis(550) {
                if let Some((epoch, v)) = self.tuning_reply.lock().unwrap().take() {
                    if epoch == ep && v[0] == token && v[1] == 254 && v[2] == page {
                        if !matches!(v[3], 30100 | 30200 | 30201 | 30202 | VERSION) || v[6] != TOTAL as u32 {
                            return Err("参数协议版本不匹配".into());
                        }
                        return Ok(v);
                    }
                }
                thread::sleep(Duration::from_millis(3));
            }
        }
        Err("未收到有效参数应答。请检查 App 3.1 / 3.2 和 USB JustFloat 连接，再重新读取".into())
    }
    fn tune_read(&self, ep: u64) -> Result<(Vec<f32>, u32, u32, u32), String> {
        let token = SERIAL.fetch_add(1, Ordering::Relaxed) % 131070 + 1;
        let mut values = Vec::new();
        let mut meta = None;
        for page in 0..TOTAL / 5 {
            let p = self.tune_page(ep, token, page as u32)?;
            if meta
                .replace((p[4], p[5], p[3]))
                .is_some_and(|m| m != (p[4], p[5], p[3]))
            {
                return Err("快照已变化，请重新读取".into());
            }
            values.extend(p[7..12].iter().copied().map(f32::from_bits));
        }
        if values.iter().any(|v| !v.is_finite()) {
            return Err("固件返回无效数值".into());
        }
        let (flags, generation, version) = meta.unwrap();
        Ok((values, flags, generation, version))
    }

    fn trace_page(&self, ep: u64, page: u32) -> Result<Vec<u32>, String> {
        let token = SERIAL.fetch_add(1, Ordering::Relaxed) % 65535 + 1;
        for _ in 0..3 {
            *self.tuning_reply.lock().unwrap() = None;
            self.tune_send(ep, &[(0x77, (token * 256 + page) as f32)])?;
            let start = Instant::now();
            while start.elapsed() < Duration::from_millis(300) {
                if let Some((e, w)) = self.tuning_reply.lock().unwrap().take() {
                    if e == ep && w[0] == token && w[1] == 253 && w[2] == page {
                        return Ok(w);
                    }
                }
                thread::sleep(Duration::from_millis(2));
            }
        }
        Err(format!(
            "捕获页 {} 无有效应答，请确认 App 3.2.0 和 USB 连接",
            page
        ))
    }

    fn fit_read(&self, ep:u64) -> Result<Vec<u32>,String> {
        let w=self.trace_page(ep,194).map_err(|_|"请确认已连接 3.3.0 固件和 USB JustFloat")?;
        if w[3]!=VERSION || w[11]!=(crc(w[7..11].iter().copied()) & 0xffffff) {
            return Err("编码器参数版本或校验不符".into());
        }
        Ok(w)
    }
    pub fn encoder_fit(&self, ep:u64, action:&str, expected:u32, values:Vec<f32>, confirmed:bool) -> Result<Value,String> {
        let _guard=self.tuning_busy.try_lock().map_err(|_|"设备查询进行中")?;
        let mut p=self.fit_read(ep)?;
        if action=="startSweep" || action=="cancelSweep" {
            let start=action=="startSweep";
            if start && (!confirmed || p[4]&512==0 || p[4]&256!=0){
                return Err("需已使能有感纯速度、组 3、关闭齿槽且 +400 RPM 稳定至少 0.5 秒".into());
            }
            self.tune_send(ep,&[(0xa0,if start{23089.}else{0.})])?;
            thread::sleep(Duration::from_millis(30));
            p=self.fit_read(ep)?;
            if (p[4]&256!=0)!=start {return Err("扫频未确认，请查看实际给定转速".into());}
        } else if action!="read" {
            if !confirmed || p[4]&1==0 || expected!=p[11] {return Err("请停机并重新读取板端系数".into());}
            let mut frames=Vec::new();
            let mut wanted=p[11];
            match action {
                "apply"=>{
                    if values.len()!=4 || !values.iter().all(|x|x.is_finite()) {return Err("无效拟合".into());}
                    let a=values[0].hypot(values[1]);let b=values[2].hypot(values[3]);
                    if a>0.6 || b>0.15 || 2.*a+8.*b>2. || a+b==0. {return Err("拟合超出幅值或斜率限制".into());}
                    wanted=tag(&values);
                    frames.push((0x78,wanted as f32));
                    for (i,v) in values.iter().enumerate(){frames.push((0x79+i as u8,*v));}
                    frames.push((0x7d,(wanted^0x3510a) as f32));
                }
                "on"=>frames.push((0x7e,1.)),
                "off"=>frames.push((0x7e,0.)),
                "reload"=>frames.push((0x7e,2.)),
                "clear"=>{frames.push((0x7e,3.));wanted=tag(&[0.;4]);}
                "save"=>{frames.push((0x7e,4.));frames.push((0x7f,(wanted^0x571abc) as f32));}
                _=>return Err("未知操作".into())
            }
            self.tune_send(ep,&frames)?;
            thread::sleep(Duration::from_millis(if action=="save"{120}else{25}));
            p=self.fit_read(ep)?;
            if p[6]!=0 || (action!="reload" && p[11]!=wanted) ||
               (action=="save" && p[4]&16==0) ||
               (action!="save" && (p[4]&4!=0)!=(action=="on")) {
                return Err(format!("板端未确认操作（{}），请核对停机、标定和系数后重读",p[6]));
            }
        }
        let c:Vec<_>=p[7..11].iter().map(|&x|f32::from_bits(x)).collect();
        Ok(json!({"flags":p[4],"seq":p[5],"values":c,"tag":p[11]}))
    }

    pub fn current_trace(&self, ep: u64, action: &str) -> Result<Value, String> {
        let _guard = self.tuning_busy.try_lock().map_err(|_| "设备查询进行中")?;
        let before = self.trace_page(ep, 0)?;
        if action == "switches" {
            // 3.2.0 page 0 is live only until a capture is frozen.
            let live = if before[4] == 3 {
                self.trace_page(ep, 193).map_err(|_|"板端未返回实时开关。若使用 App 3.2.0，完成捕获后需升级至 3.2.1 才能独立回读。")?
            } else { before };
            if live[7]!=20000 || live[8]>3 || live[4]>4 {return Err("实时开关应答无效".into())}
            return Ok(json!({"flags":live[8],"state":live[4]}));
        }
        if matches!(action, "arm" | "cancel") {
            self.tune_send(ep, &[(0x76, if action == "arm" { 1.0 } else { 0.0 })])?;
        } else if !matches!(action, "status" | "read") {
            return Err("未知采集操作".into());
        }
        let p = if matches!(action, "arm" | "cancel") {
            let after = self.trace_page(ep, 0)?;
            if after[3] == before[3] {
                return Err(
                    "未接受操作。等待阶跃需要电机已在有感电流模式运行，且无标定或锁存。".into(),
                );
            }
            after
        } else {
            before
        };
        if p[4] > 4 || p[7] != 20000 || p[8] > 3 {
            return Err("设备采集协议不匹配".into());
        }
        let mut rows = Vec::new();
        if action == "read" && p[4] == 3 {
            if p[5] != 192 || p[6] > 32 {
                return Err("采集长度或触发点无效".into());
            }
            for page in 1..=p[5] {
                let reply = self.trace_page(ep, page)?;
                if reply[3] != p[3] {
                    return Err("捕获已被替换，请重新读取".into());
                }
                let row: Vec<_> = reply[4..12].iter().copied().map(f32::from_bits).collect();
                if row.iter().any(|v| !v.is_finite()) {
                    return Err("电流捕获含无效数据".into());
                }
                rows.push(row);
            }
        }
        Ok(
            json!({"id":p[3],"state":p[4],"trigger":p[6],"hz":p[7],"flags":p[8],
            "bw":f32::from_bits(p[9]),"kp":f32::from_bits(p[10]),"ki":f32::from_bits(p[11]),"rows":rows}),
        )
    }

    pub fn tune_board(
        &self,
        ep: u64,
        action: &str,
        before: &[f32],
        values: &[f32],
        confirmed: bool,
    ) -> Result<Value, String> {
        let _guard = self.tuning_busy.try_lock().map_err(|_| "参数操作进行中")?;
        let (mut data, mut flags, mut generation, mut version) = self.tune_read(ep)?;
        if action != "read" {
            if !confirmed || !matches!(action, "ram" | "flash") {
                return Err("未确认操作".into());
            }
            if flags & 1 == 0 {
                return Err("请先停机并确认无标定或急停锁存".into());
            }
            if before != &data[..WRITABLE] {
                return Err("板端参数已变化，请重新读取".into());
            }
            let flash = action == "flash";
            if values.len() != WRITABLE
                || values.iter().any(|x| !x.is_finite())
                || (flash && values != before)
            {
                return Err("请先应用到 RAM 并核对回读".into());
            }
            if values[25..27] != before[25..27] {
                return Err("旧版低速倍率仅供兼容，不能修改".into());
            }
            let tx = if flash { 2 } else { 1 };
            let barrier = || {
                let token = SERIAL.fetch_add(1, Ordering::Relaxed) % 131070 + 1;
                require_ok(self.tune_page(ep, token, 127)?[4], tx)
            };
            self.tune_send(ep, &[(if flash { 0x73 } else { 0x71 }, tag(before) as f32)])?;
            barrier()?;
            if !flash {
                let writes: Vec<_> = values
                    .iter()
                    .enumerate()
                    .filter(|(i, x)| before[*i] != **x)
                    .map(|(i, x)| (0x80 + i as u8, *x))
                    .collect();
                for chunk in writes.chunks(7) {
                    self.tune_send(ep, chunk)?;
                    barrier()?;
                }
            }
            let check = tag(values) ^ if flash { 0x4310a5 } else { 0 };
            self.tune_send(ep, &[(if flash { 0x74 } else { 0x72 }, check as f32)])?;
            (data, flags, generation, version) = self.tune_read(ep)?;
            require_ok(flags, 0)?;
            if &data[..WRITABLE] != values || (flash && flags & 6 != 6) {
                return Err("写入后回读不一致，请重新读取".into());
            }
        }
        Ok(
            json!({"version":match version {VERSION=>"3.3.0",30202=>"3.2.2",30201=>"3.2.1",30200=>"3.2.0",_=>"3.1.0"},"values":data,"stopped":flags&1!=0,"stored":flags&2!=0,"legacy":flags&8!=0,"matched":flags&4!=0,"generation":generation}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::HybridJustFloatParser;
    #[test]
    fn trace_interleaved_with_samples() {
        use super::super::HybridJustFloatParser;
        let mut words = vec![1,253,1,1,1069547520,3217031168,1136132096,0,0,0,0,0,2145025784];
        let msg = format!("\n@4310,{}\n",words.iter().map(|x|x.to_string()).collect::<Vec<_>>().join(","));
        let mut frame=vec![0u8;48];
        frame.extend_from_slice(&[0,0,128,127]);
        let stream=[&frame[..],msg.as_bytes(),&frame[..]].concat();
        for chunk in 1..=stream.len() {
            let mut parser=HybridJustFloatParser::new(Some(12));
            parser.foc_enabled=true;
            let n:usize=stream.chunks(chunk).map(|c|parser.feed(c).0.len()).sum();
            assert_eq!(n,2);
            assert_eq!(parser.tuning_reply.as_ref(),Some(&words));
        }
        words[4]^=1;
        assert!(!check_packet(&words));
    }

    #[test]
    fn tune_reply_split_and_crc() {
        let mut words = vec![9, 254, 1, 30100, 3, 100, 45, 2, 3, 4, 5, 0xffff0000];
        words.push(crc(words.iter().copied()));
        assert!(check_packet(&words));
        let msg = format!(
            "\n@4310,{}\n",
            words
                .iter()
                .map(|v| v.to_string())
                .collect::<Vec<_>>()
                .join(",")
        );
        let mut p = HybridJustFloatParser::new(Some(12));
        p.foc_enabled = true;
        for &b in msg.as_bytes() {
            assert!(p.feed(&[b]).0.is_empty());
        }
        assert_eq!(p.tuning_reply, Some(words.clone()));
        words[10] += 1;
        assert!(!check_packet(&words));
        assert!(require_ok(4 << 8, 0).is_err());
        assert!(require_ok(0, 1).is_err());
    }
}
