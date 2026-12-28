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
const VERSION: u32 = 30901;
fn valid_servo(v:&[f32])->bool {
    v.len()==6 && (10.0..=5000.0).contains(&v[0]) && (5.0..=2000.0).contains(&v[1]) &&
    (10.0..=3000.0).contains(&v[2]) && (0.0..=1.0).contains(&v[3]) &&
    (v[4]==0. || v[4]==1.) && (0.0..=3.0).contains(&v[5]) && v[5].fract()==0.
}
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

fn fit_frames(version:u32, values:&[f32]) -> Result<(u32,Vec<(u8,f32)>),String> {
    let modern=matches!(version,30400|30500|30501|30600|30700|30800|30900|VERSION);
    let count=if modern {14}else{4};
    if !(values.len()==count || (!modern && values.len()==14 && values[4..].iter().all(|&v|v==0.))) {
        return Err("系数数量与固件不符。高阶补偿需 App 3.4.0".into());
    }
    let mut sum=0.;
    for (ab,n) in values[..count].chunks_exact(2).zip([2.,8.,16.,24.,32.,40.,48.]) {
        let slope=ab[0].hypot(ab[1])*n;
        if !slope.is_finite() || slope>1.2 {return Err("单阶斜率超限".into());}
        sum+=slope;
    }
    if sum==0. || sum>2. {return Err("补偿为空或总斜率超限".into());}
    let wanted=tag(&values[..count]);
    let first=if modern {0xb0}else{0x78};
    let mut frames=vec![(first,wanted as f32)];
    for (i,v) in values[..count].iter().enumerate(){frames.push((first+1+i as u8,*v));}
    frames.push((first+1+count as u8,(wanted^0x3510a) as f32));
    Ok((wanted,frames))
}

fn health_summary(version:u32,a:&[u32],b:&[u32])->Value{
    let delta=|i:usize| b[i].wrapping_sub(a[i]);
    let ms=delta(5);
    let hz=1000.0*delta(6) as f64 / ms.max(1) as f64;
    let valid=a[4]&7==7 && b[4]&7==7 && a[11]==0 && b[11]==0;
    let ok=valid && b[4]>>8==2 && (800..=1200).contains(&ms) && (19000.0..=21000.0).contains(&hz)
        && delta(8)==0 && delta(9)==0 && delta(10)==0 && a[7]<(1<<21) && b[7]<(1<<21);
    let detail=format!("采样链路{} · {} ms / {} 帧 / {:.0} Hz · 原始码 {} → {} · 超时 +{} / 野值 +{} / 失效 +{} · 末端连续漏采 {}。仅检查采样，未验证角精度与机械跟随。",
        if ok {"通过"} else {"异常，请核对停机状态、采样使能和编码器连接"},ms,delta(6),hz,a[7],b[7],delta(8),delta(9),delta(10),b[11]);
    json!({"version":version,"ok":ok,"detail":detail})
}

fn cog_pack(v:&[f32])->Result<u32,String>{
    if v.len()!=2 || !(0.0..=1.0).contains(&v[0]) || !(0.0..=1000.0).contains(&v[1]) {
        return Err("齿槽比例须为 0～100%，延迟须为 0～1000 µs".into());
    }
    Ok((v[0]*1000.).round() as u32*1024+v[1].round() as u32)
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
                        if !matches!(v[3], 30100 | 30200 | 30201 | 30202 | 30300 | 30400 | 30500 | 30501 | 30600 | 30700 | 30800 | 30900 | VERSION) || v[6] != TOTAL as u32 {
                            return Err("参数协议版本不匹配".into());
                        }
                        return Ok(v);
                    }
                }
                thread::sleep(Duration::from_millis(3));
            }
        }
        Err("未收到有效参数应答。请检查 App 3.1～3.6 和 USB JustFloat 连接，再重新读取".into())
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
        let mut w=self.trace_page(ep,194).map_err(|_|"请连接 App 3.3 及以上 和 USB JustFloat")?;
        let mut raw=w[7..11].to_vec();
        match w[3] {
            30400 | 30500 | 30501 | 30600 | 30700 | 30800 | 30900 | VERSION => for page in 195..=197 {
                let next=self.trace_page(ep,page)?;
                if next[3..7]!=w[3..7] || next[11]!=w[11] {
                    return Err("读取中板端状态已变更，请重新读取".into());
                }
                raw.extend_from_slice(&next[7..if page==197 {9}else{11}]);
            },
            30300=>{},
            _=>return Err("编码器参数版本不符".into())
        }
        if w[11]!=(crc(raw.iter().copied())&0xffffff) || raw.iter().any(|&n|!f32::from_bits(n).is_finite()){
            return Err("编码器参数校验失败".into());
        }
        w.truncate(12);
        w.extend(raw);
        Ok(w)
    }

    fn sensor_tools(&self,ep:u64,action:&str,expected:u32,values:&[f32],confirmed:bool)->Result<Value,String>{
        let page=if action=="selfTest"{198}else{199};
        let read=|| -> Result<Vec<u32>,String>{
            let w=self.trace_page(ep,page).map_err(|_|"未收到应答，请确认已连接 App 3.4.0 至 3.9.1 和 USB JustFloat")?;
            if !matches!(w[3],30400|30500|30501|30600|30700|30800|30900|VERSION){return Err("该功能需要 3.4.0 至 3.9.1 固件".into());}
            Ok(w)
        };
        let mut p=read()?;
        if action=="selfTest" {
            if p[4]&1==0{return Err("请先停机并退出标定".into());}
            let id=SERIAL.fetch_add(1,Ordering::Relaxed)%0xffffff+1;
            self.tune_send(ep,&[(0xc1,id as f32)])?;
            thread::sleep(Duration::from_millis(850));
            let mut end=self.trace_page(ep,201)?;
            for _ in 0..5 {
                if end[3]==id && end[4]>>8!=1 {break;}
                thread::sleep(Duration::from_millis(100));
                end=self.trace_page(ep,201)?;
            }
            let start=self.trace_page(ep,200)?;
            if start[3]!=id || end[3]!=id || !matches!(end[4]>>8,2|3) || start[4]>>8!=end[4]>>8 {
                return Err("板端未完成本次编码器自检，请核对停机状态后重试".into());
            }
            return Ok(health_summary(p[3],&start,&end));
        }
        if action=="cogApply" {
            if !confirmed || p[4]&1==0 || p[11]!=expected {return Err("请停机并重新读取齿槽参数".into());}
            let wanted=cog_pack(values)?;
            self.tune_send(ep,&[(0xc0,wanted as f32)])?;
            thread::sleep(Duration::from_millis(25));
            p=read()?;
            if p[11]!=wanted || p[4]&1==0 {return Err("板端未确认更新，请重新读取".into());}
        }
        if p[5]>1000 || p[6]>1000 || p[5]*1024+p[6]!=p[11]{return Err("齿槽参数回读异常".into());}
        let friction=if p[8]!=0 && p[4]&2!=0 {Some(p[7] as i32 as f64/1000.)}else{None};
        Ok(json!({"version":p[3],"stopped":p[4]&1!=0,"valid":p[4]&2!=0,"enabled":p[4]&4!=0,
            "ratio":p[5] as f64/1000.,"delayUs":p[6],"tag":p[11],"frictionMa":friction}))
    }
    // A position action never selects a mode, enables the drive or saves Flash.
    pub fn servo_board(&self, ep:u64, action:&str, before:Vec<f32>, values:Vec<f32>, confirmed:bool) -> Result<Value,String> {
        let _guard=self.tuning_busy.try_lock().map_err(|_|"设备查询进行中")?;
        let read=|| -> Result<(u32,Vec<f32>,f32),String>{
            let p=self.trace_page(ep,202).map_err(|_|"请确认已连接 3.5.0～3.9.1 固件和 USB JustFloat")?;
            if !matches!(p[3],30500|30501|30600|30700|30800|30900|VERSION){return Err("位置工作区需要 3.5.0～3.9.1 固件".into());}
            let cfg=vec![f32::from_bits(p[5]),f32::from_bits(p[6]),f32::from_bits(p[7]),
                f32::from_bits(p[8]),p[10] as f32,p[11] as f32];
            let goal=f32::from_bits(p[9]);
            if !valid_servo(&cfg) || !goal.is_finite(){return Err("位置数据异常".into());}
            Ok((p[4],cfg,goal))
        };
        let (mut flags,mut cfg,mut goal)=read()?;
        if action!="read" {
            if !confirmed || before!=cfg {return Err("参数已变化，请重新读取".into());}
            if action=="apply" {
                if flags&1==0 || !valid_servo(&values) || (values[5]!=0. && flags&8==0) {
                    return Err("请确认停机、参数范围及编码器系数".into());
                }
                let frames: Vec<_>=[0x59u8,0x5a,0xd0,0xd1,0xd2,0xd3].into_iter().zip(values.iter().copied()).collect();
                self.tune_send(ep,&frames)?;
            } else {
                let id=match action{"absolute"=>0xd4,"relative"=>0xd5,"return"=>0xd6,"pair"=>0xd9,_=>return Err("未知位置指令".into())};
                if flags&22!=6 || (flags>>8)&255!=11 || flags>>16!=5 || values.len()!=if id==0xd9 {3}else{2} || values[1]!=goal {
                    return Err("需组 11、位置模式已使能并到位，目标未变".into());
                }
                let v=values[0];
                let end=if id==0xd4{v}else{goal+v};
                if !v.is_finite() || v.abs()>5760. || end.abs()>5760. ||
                    (id>=0xd6 && !(1.0..=90.0).contains(&v.abs())) {return Err("目标超出位置测试范围".into());}
                let command=if id==0xd9 {pair_word(v,values[2],cfg[3])?}else{v};
                self.tune_send(ep,&[(id,command)])?;
            }
            thread::sleep(Duration::from_millis(35));
            let old_goal=goal;
            (flags,cfg,goal)=read()?;
            if action=="apply" {
                if cfg!=values || flags&1==0 {return Err("板端参数与请求不符，请停机重新读取".into());}
            } else {
                let expected=if action=="absolute"{values[0]}else{old_goal+values[0]};
                if flags&6!=6 || (expected-goal).abs()>0.002 || (matches!(action,"return"|"pair") && flags&16==0) {
                    return Err("未确认目标，请检查组 11 状态，不要重复发送".into());
                }
            }
        }
        Ok(json!({"cfg":cfg,"goal":goal,"stopped":flags&1!=0,"position":flags&2!=0,"running":flags&4!=0,
                  "table":flags&8!=0,"auto":flags&16!=0,"group":(flags>>8)&255,"phase":flags>>16}))
    }
    pub fn encoder_fit(&self, ep:u64, action:&str, expected:u32, values:Vec<f32>, confirmed:bool) -> Result<Value,String> {
        let _guard=self.tuning_busy.try_lock().map_err(|_|"设备查询进行中")?;
        if matches!(action,"selfTest"|"cogRead"|"cogApply") {
            return self.sensor_tools(ep,action,expected,&values,confirmed);
        }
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
                    (wanted,frames)=fit_frames(p[3],&values)?;
                }
                "on"=>frames.push((0x7e,1.)),
                "off"=>frames.push((0x7e,0.)),
                "reload"=>frames.push((0x7e,2.)),
                "clear"=>{frames.push((0x7e,3.));wanted=if matches!(p[3],30400|30500|30501|30600|30700|30800|30900|VERSION) {tag(&[0.;14])}else{tag(&[0.;4])};}
                "save"=>{frames.push((0x7e,4.));frames.push((0x7f,(wanted^0x571abc) as f32));}
                _=>return Err("未知操作".into())
            }
            // Each USB burst leaves room for STOP and the status query in the 16-frame FIFO.
            for (i,part) in frames.chunks(6).enumerate(){
                if i!=0 { thread::sleep(Duration::from_millis(10)); }
                self.tune_send(ep,part)?;
            }
            thread::sleep(Duration::from_millis(if action=="save"{120}else{40}));
            p=self.fit_read(ep)?;
            if p[6]!=0 || (action!="reload" && p[11]!=wanted) ||
               (action=="save" && p[4]&16==0) ||
               (action!="save" && (p[4]&4!=0)!=(action=="on")) {
                return Err(format!("板端未确认操作（{}），请核对停机、标定和系数后重读",p[6]));
            }
        }
        let c:Vec<_>=p[12..].iter().map(|&x|f32::from_bits(x)).collect();
        Ok(json!({"version":p[3],"flags":p[4],"seq":p[5],"values":c,"tag":p[11]}))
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
        // 分组 5 的旧协议把 Park 角放在 CH1。只读一页确认布局，禁止把旧值当作编码器。
        if action == "smo_version" {
            let token = SERIAL.fetch_add(1, Ordering::Relaxed) % 65535 + 1;
            let page = self.tune_page(ep, token, 0)?;
            return Ok(json!({"version":page[3]}));
        }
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
            json!({"version":match version {VERSION=>"3.9.1",30900=>"3.9.0",30800=>"3.8.0",30700=>"3.7.0",30600=>"3.6.0",30501=>"3.5.1",30500=>"3.5.0",30400=>"3.4.0",30300=>"3.3.0",30202=>"3.2.2",30201=>"3.2.1",30200=>"3.2.0",_=>"3.1.0"},"values":data,"stopped":flags&1!=0,"stored":flags&2!=0,"legacy":flags&8!=0,"matched":flags&4!=0,"generation":generation}),
        )
    }
}

include!("bench.rs");
include!("mit.rs");

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::HybridJustFloatParser;
    #[test]
    fn servo_range_and_compatibility(){
        let mut v=[480.,60.,900.,0.,0.,0.];
        assert!(valid_servo(&v));
        for n in 0..6 {let mut bad=v;bad[n]=f32::NAN;assert!(!valid_servo(&bad));}
        v[5]=1.5;assert!(!valid_servo(&v));
        let mut coef=[0.;14];coef[2]=0.02;
        for v in [30400,30500,30501,30600,30700,30800,30900,VERSION] { assert_eq!(fit_frames(v,&coef).unwrap().1.len(),16); }
    }
    #[test]
    fn fit_versions_limits_and_health(){
        let mut v=[0.;14];v[2]=0.02;
        let legacy=fit_frames(30300,&v).unwrap().1;
        assert_eq!((legacy.len(),legacy[0].0,legacy[5].0),(6,0x78,0x7d));
        v[13]=0.003;
        assert!(fit_frames(30300,&v).is_err());
        let (hash,frames)=fit_frames(VERSION,&v).unwrap();
        assert_eq!((frames.len(),frames[0].0,frames[15].0),(16,0xb0,0xbf));
        assert_eq!(frames[15].1 as u32,hash^0x3510a);
        v[13]=0.04;assert!(fit_frames(VERSION,&v).is_err());
        v[13]=f32::NAN;assert!(fit_frames(VERSION,&v).is_err());
        assert_eq!(cog_pack(&[0.5,420.0]).unwrap(),512420);
        assert!(cog_pack(&[0.5,1001.0]).is_err());
        let mut a=[0u32;12];a[4]=7|(2<<8);a[6]=u32::MAX-99;
        let mut b=a;b[5]=800;b[6]=15900;
        assert_eq!(health_summary(VERSION,&a,&b)["ok"],true);
        assert_eq!(health_summary(30500,&a,&b)["version"],30500);
        b[8]=1;assert_eq!(health_summary(VERSION,&a,&b)["ok"],false);
        b[8]=0;b[6]=a[6];assert_eq!(health_summary(VERSION,&a,&b)["ok"],false);
    }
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
