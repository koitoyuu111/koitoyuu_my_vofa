// MIT 仅接受一次显式提交。查询可以重发，写入和运动事务不能自动重试。
struct MitRead {
    flags: u32,
    params: [f32; 6],
    tag: u32,
}

impl MitRead {
    fn decode(page: &[u32]) -> Result<Self, String> {
        if page.len() < 12 || page[2] != 205 || !matches!(page[3], 30700 | 30800 | 30900 | 30901) {
            return Err("MIT 需要 4310 App 3.7.0～3.9.1".into());
        }
        let params = std::array::from_fn(|i| f32::from_bits(page[i + 5]));
        let flags = page[4];
        if !(1..=65535).contains(&page[11]) || flags >> 24 > 5 || flags & 3 == 3 ||
            params.iter().any(|v| !v.is_finite()) {
            return Err("MIT 状态页无效".into());
        }
        Ok(Self { flags, params, tag: page[11] })
    }

    fn group(&self) -> u32 { self.flags >> 8 & 255 }
    fn mode(&self) -> u32 { self.flags >> 16 & 255 }
    fn phase(&self) -> u32 { self.flags >> 24 }

    fn frames(&self, action: &str, values: &[f32], expected: u32) -> Result<Vec<(u8,f32)>,String> {
        if expected != self.tag || self.group() != 12 || self.flags & 4 == 0 {
            return Err("请重读状态，核对组 12、标定、编码器及急停状态".into());
        }
        if action == "config" {
            if self.flags & 3 != 1 || values.len() != 1 || !(0.001..=5.).contains(&values[0]) {
                return Err("需要停机并填写实际 Kt（0.001～5 N·m/A）".into());
            }
            return Ok(vec![(0x0a, values[0])]);
        }
        let ranges = [(-1.,1.),(-10.,10.),(0.,5.),(0.,0.5),(-0.5,0.5)];
        if action != "apply" || self.flags & 3 != 2 || self.mode() != 10 || self.phase() != 2 ||
           !(0.001..=5.).contains(&self.params[0]) || values.len() != 5 ||
           !values.iter().zip(ranges).all(|(&v,(lo,hi))| v>=lo && v<=hi) {
            return Err("请核对 MIT 五项输入，需手动使能且处于等待阶段".into());
        }
        let mut frames = vec![(0xe0,self.tag as f32)];
        frames.extend((0xe1..=0xe5).zip(values.iter().copied()));
        frames.push((0xe6,self.tag as f32));
        Ok(frames)
    }
}

impl TelemetryEngine {
    pub fn mit_board(&self, ep:u64, action:&str, expected:u32, values:Vec<f32>, confirmed:bool) -> Result<Value,String> {
        let _guard = self.tuning_busy.try_lock().map_err(|_|"设备查询进行中")?;
        let read = || MitRead::decode(&self.trace_page(ep,205).map_err(|_| "请检查 USB JustFloat 和 4310 App 3.7.0～3.9.1")?);
        let mut state = read()?;
        if action != "read" {
            if !confirmed { return Err("操作未确认".into()); }
            let frames = state.frames(action,&values,expected)?;
            self.tune_send(ep,&frames)?;
            thread::sleep(Duration::from_millis(25));
            let after = read().map_err(|_|"未收到 MIT 回读，请核对设备状态，不要重复发送")?;
            let matches = if action=="config" {
                after.phase()==1 && after.flags&3==1 && after.params[0]==values[0]
            } else {
                after.phase()==3 && after.flags&3==2 && after.params[0]==state.params[0] && after.params[1..]==values[..]
            };
            if !matches || after.tag!=state.tag%65535+1 || after.mode()!=10 || after.group()!=12 {
                return Err("MIT 未确认或已结束，请先停机核对状态，不要重复发送".into());
            }
            state=after;
        }
        let p=state.params;
        Ok(json!({"mode":state.mode(),"group":state.group(),"phase":state.phase(),
            "stopped":state.flags&1!=0,"running":state.flags&2!=0,"ready":state.flags&4!=0,
            "kt":p[0],"q":p[1],"v":p[2],"kp":p[3],"kd":p[4],"ff":p[5],"tag":state.tag}))
    }
}

#[cfg(test)]
mod mit_tests {
    use super::*;
    #[test]
    fn mit_gates_and_sequence() {
        let mut p=[0u32;13];
        p[2]=205;p[3]=30600;p[4]=5|(12<<8);p[11]=7;
        assert!(MitRead::decode(&p).is_err());
        p[3]=30800;assert!(MitRead::decode(&p).is_ok());
        p[3]=30700;
        let mut m=MitRead::decode(&p).unwrap();
        assert_eq!(m.frames("config",&[0.1],7).unwrap(),vec![(10,0.1)]);
        assert!(m.frames("config",&[0.],7).is_err());
        assert!(m.frames("apply",&[0.;5],7).is_err());
        m.flags=6|(12<<8)|(10<<16)|(2<<24);m.params[0]=0.1;
        assert!(m.frames("apply",&[0.;5],6).is_err());
        assert!(m.frames("apply",&[0.,0.,-1.,0.,0.],7).is_err());
        assert!(m.frames("apply",&[0.,0.,0.,0.,f32::NAN],7).is_err());
        let f=m.frames("apply",&[0.2,-1.,1.,0.1,0.05],7).unwrap();
        assert_eq!(f,vec![(0xe0,7.),(0xe1,0.2),(0xe2,-1.),(0xe3,1.),(0xe4,0.1),(0xe5,0.05),(0xe6,7.)]);
    }
}
