// 独立补偿事务与有限测试。所有请求绑定同一个 USB 会话，不选择模式或使能。
fn pair_word(offset: f32, ratio: f32, initial: f32) -> Result<f32,String> {
    let k=(ratio*1000.).round();
    if !(1.0..=90.0).contains(&offset.abs()) || offset.fract()!=0. ||
        !(0.0..=1.0).contains(&ratio) || (k/1000.-initial).abs()<0.0005 {
        return Err("双档往返需要 1～90 整度偏移和不同的前馈比例".into());
    }
    Ok(0x360000 as f32 + (offset+90.)*1024. + k)
}

// 页面字序与 CompConfig 相同，只有前馈用 float 位模式。
fn comp_words(v:&[f32])->Result<[u32;4],String>{
    if v.len()!=4 || !(0.0..=15.).contains(&v[0]) || v[0].fract()!=0. ||
       !(0.0..=1.).contains(&v[1]) || !v[2..].iter().all(|x|(0.0..=1000.).contains(x)&&x.fract()==0.) {
        return Err("补偿位、前馈、比例或延迟越界".into());
    }
    Ok([v[0] as u32,v[1].to_bits(),v[2] as u32,v[3] as u32])
}

fn comp_decode(p:&[u32])->Result<[f32;4],String>{
    let values=[p[6] as f32,f32::from_bits(p[7]),p[8] as f32,p[9] as f32];
    if !matches!(p[3],30600|30700|30800|30900|VERSION) || comp_words(&values)?!=p[6..10] || crc(p[6..10].iter().copied())&0xffffff!=p[10] {
        return Err("配置摘要不一致，请确认固件版本后重读".into());
    }
    Ok(values)
}

impl TelemetryEngine {
    pub fn bench_board(&self,ep:u64,action:&str,expected:u32,values:&[f32],confirmed:bool)->Result<Value,String>{
        // 停止必须能抢占采集和分页读取。
        if action=="stop" {
            self.tune_send(ep,&[(2,0.)])?;
            return Ok(json!({}));
        }
        let _guard=self.tuning_busy.try_lock().map_err(|_|"设备查询进行中")?;
        let read=|page|->Result<Vec<u32>,String>{
            let w=self.trace_page(ep,page).map_err(|_|"请确认已连接 3.6.0～3.9.1 固件的 USB JustFloat 串口")?;
            if !matches!(w[3],30600|30700|30800|30900|VERSION) {return Err("此操作需要 3.6.0～3.9.1 固件".into());}
            Ok(w)
        };
        if matches!(action,"status"|"pulse"|"cog"){
            let mut w=read(204)?;
            let mut capture=0;
            if action!="status" {
                if !confirmed || w[9]!=1 {return Err("测试条件已变化".into());}
                if action=="pulse" {
                    let prev=self.trace_page(ep,0)?;
                    if w[4]&1==0 || matches!(prev[4],1|2) {return Err("请核对组 2、静止零目标、齿槽关和捕获状态".into());}
                    self.tune_send(ep,&[(0xd7,13825.)])?;
                    thread::sleep(Duration::from_millis(30));
                    let p=self.trace_page(ep,0)?;
                    if p[3]!=prev[3].wrapping_add(1) || p[4]!=3 || p[6]!=32 {
                        return Err("未确认本次 Id 脉冲，不能使用旧捕获".into());
                    }
                    capture=p[3];
                } else {
                    if w[4]&2==0 || w[5]!=0 || w[7]!=expected {return Err("请核对组 9 运行条件及目标转速".into());}
                    self.tune_send(ep,&[(0xd8,13826.)])?;
                    thread::sleep(Duration::from_millis(30));
                    w=read(204)?;
                    if w[5]==0 {return Err("板端未确认本次齿槽试验".into());}
                }
            }
            let st=self.store.read().unwrap();
            return Ok(json!({"ready":w[4],"remaining":w[5],"group":w[6],"rpm":f32::from_bits(w[7]),
                "rpmBits":w[7],"sweeping":w[8]!=0,"running":w[9]==1,"auto":w[10]!=0,
                "phase":w[11],"capture":capture,"time":st.timestamps.last(),"frames":st.timestamps.len()}));
        }
        let mut p=read(203)?;
        let mut v=comp_decode(&p)?;
        if action!="read" {
            if !confirmed || p[4]&1==0 || p[10]!=expected || !matches!(action,"apply"|"save") {
                return Err("请停机后重新读取，配置已变化或未确认".into());
            }
            let words=comp_words(values)?;
            let wanted=crc(words.into_iter())&0xffffff;
            if action=="apply" {
                self.tune_send(ep,&[(0xc2,expected as f32),(0xc3,values[0]),(0xc4,values[1]),
                    (0xc5,values[2]),(0xc6,values[3]),(0xc7,(wanted^0x361001) as f32)])?;
            } else {
                if v!=values {return Err("请先应用到 RAM 并回读".into());}
                self.tune_send(ep,&[(0xc8,expected as f32),(0xc9,(wanted^0x361002) as f32)])?;
            }
            thread::sleep(Duration::from_millis(if action=="save"{120}else{35}));
            p=read(203)?;
            v=comp_decode(&p)?;
            match p[4]>>8 {
                0=>(),
                1=>return Err("固件未确认安全停机".into()),
                3=>return Err("补偿配置超出范围".into()),
                4=>return Err("Flash 写入失败，重新读取并核对".into()),
                5=>return Err("缺少有效校准、齿槽表或同向拟合".into()),
                6=>return Err("请先在编码器辨识面板独立保存当前拟合系数".into()),
                7=>return Err("请先核对并独立保存匹配的电机校准和齿槽表".into()),
                _=>return Err("补偿事务过期或中断，请重读".into())
            }
            if p[4]&1==0 || p[10]!=wanted || v!=values ||
                (action=="save" && (p[4]&6!=6 || p[11]!=wanted)) {
                return Err("回读未确认本次操作，请重新读取".into());
            }
        }
        Ok(json!({"flags":p[4]&255,"generation":p[5],"values":v,"tag":p[10]}))
    }
}

#[cfg(test)]
mod bench_tests {
    use super::*;
    #[test]
    fn transaction_and_pair_limits(){
        let v=[15.,0.88,850.,420.];
        let mut p=[0;13];
        p[3]=30600;
        p[6..10].copy_from_slice(&comp_words(&v).unwrap());
        p[10]=crc(p[6..10].iter().copied())&0xffffff;
        assert_eq!(comp_decode(&p).unwrap(),v);
        p[6]^=1;
        assert!(comp_decode(&p).is_err());
        assert!(comp_words(&[3.,f32::NAN,0.,0.]).is_err());
        assert!(comp_words(&[1.5,1.,0.,0.]).is_err());
        assert_eq!(pair_word(-90.,0.88,0.8).unwrap(),(0x360000+880) as f32);
        assert!(pair_word(91.,0.88,0.8).is_err());
        assert!(pair_word(5.,0.88,0.88).is_err());
    }
}
