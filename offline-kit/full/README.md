# Koitoyuu Scope 3.0.0 完整上位机源码

## 包内内容

- Koitoyuu-Scope/ 是可直接复制到代码仓库的公开版项目根目录。保留 84 份源文件、资源、文档、测试及构建配置。该目录与独立的 3.0.0-source.zip 解压内容逐字节一致。
- cargo-offline/registry/ 存放本次 Windows x64 GNU 编译实际需要的 251 个 crates.io 原始源码归档及对应的公开索引缓存。每个 .crate 都与 Cargo.lock 的 SHA-256 校验值一致。第三方包包括它们各自的许可证，也可能包含平台相关的加载器、导入库及测试数据。
- build-offline.ps1 从本目录中的本地缓存离线构建 Windows 便携包。SOURCE-SHA256.txt 记录上位机工程内每份文件的校验值。CRATES-SHA256.txt 按文件列出依赖校验值。

## 用哪些工具打开

使用 VS Code 或其他编辑器打开 Koitoyuu-Scope 目录。它是 Rust + Tauri 2 与原生 HTML、CSS 和 JavaScript 工程，无需 .sln、Qt 或 Keil 即可编译上位机。Keil 仅用于相应的电机固件下载功能。

| 入口 | 用途 |
| --- | --- |
| Koitoyuu-Scope/ui/index.html | 主窗口与各功能页 |
| Koitoyuu-Scope/ui/app.js | 应用入口、数据请求、连接、页面切换 |
| Koitoyuu-Scope/ui/scopechart.js、scope-group.js | 示波绘制、通道显隐及多图联动 |
| Koitoyuu-Scope/ui/workbench.js、workbench-commands.js | 工作区、控件与发送策略 |
| Koitoyuu-Scope/ui/project.js、src-tauri/src/project.rs | 工程导入与导出 |
| Koitoyuu-Scope/src-tauri/src/main.rs | 桌面端入口与前后端命令 |
| Koitoyuu-Scope/src-tauri/src/engine.rs | 采集、数据解析与视窗 |
| Koitoyuu-Scope/src-tauri/Cargo.toml、Cargo.lock | Rust 包及依赖锁定 |
| Koitoyuu-Scope/src-tauri/src/4310_DAP_Download.* | 烧录模块编译时嵌入的两个下载模板 |
| Koitoyuu-Scope/docs | 工程文档、使用手册和示意界面 |

## 离线编译

1. 将整个 ZIP 解压到可写的纯英文短目录，例如 C:\KS。GNU windres 在含中文的绝对路径下可能无法读取 icon.ico，请检查所有上级目录，保留 Koitoyuu-Scope 和 cargo-offline 两个目录相邻。不要在压缩包中直接启动脚本。
2. 准备 PowerShell 7、Rust 的 x86_64-pc-windows-gnu 工具链、对应 x64 链接工具和 Microsoft Edge WebView2 Runtime。本包不含开发工具、Windows、WebView2 Runtime 或完整的跨平台依赖镜像。
3. 在本文件所在目录打开 PowerShell，运行 pwsh -File ./build-offline.ps1。脚本先检查构建目标，再调用工程原有的打包脚本。首次编译会在本地解开依赖源文件。输出在 Koitoyuu-Scope/dist/。
4. 使用 MSVC 等其他工具链时，请在网络可用的环境进入 Koitoyuu-Scope，运行 pwsh -File ./scripts/build-windows.ps1，按 Cargo.lock 补齐该平台的依赖。

## 分发范围

要将代码推送到 GitHub，推荐使用内层 Koitoyuu-Scope 目录，仓库无需携带离线缓存。完整包面向需要离线复现 Windows GNU 编译的开发者。上位机项目保留上游版权与 MIT 许可。依赖遵循各自的许可，见 NOTICE.md 和 THIRD_PARTY_NOTICES.txt。

这是上位机代码。电机 MCU 的 App 和 Bootloader 是独立工程，不参与上位机编译。包内没有你的采集记录、真实串口参数或工作区数据。自动化桌面测试用的 playwright-core 需另备，不是上位机的编译依赖。
