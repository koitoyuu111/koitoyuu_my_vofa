# Koitoyuu Scope 3.0.0 上位机源码

| 文件或目录 | 用法 |
| --- | --- |
| [Koitoyuu-Scope/](Koitoyuu-Scope/) | 已解压的完整公开版工程。用 VS Code 打开这个目录，或把目录内的文件提交到 GitHub，包括隐藏的 .github 目录。 |
| [标准源码包](Koitoyuu-Scope-3.0.0-source.zip) | 适合分享及二次开发。首次构建由 Cargo 按 Cargo.lock 下载依赖。 |
| [Windows x64 GNU 离线源码包](Koitoyuu-Scope-3.0.0-full-source-win64-gnu.zip) | 同一份工程，另附 251 个原始 Cargo 依赖包、索引、校验清单和离线脚本。 |
| [SHA256SUMS.txt](SHA256SUMS.txt) | 两个压缩包的 SHA-256。可在此目录执行 Get-FileHash *.zip -Algorithm SHA256 核对。 |
| [SOURCE-SHA256.txt](SOURCE-SHA256.txt) | 标准源码包中 84 份文件的 SHA-256。 |

在本目录用 PowerShell 7 执行 `pwsh -File ./verify-source.ps1` 可检查两个压缩包和已解压的 84 份文件是否与清单一致。修改代码后对应文件的校验值会改变。

## 从哪里看代码

- [界面](Koitoyuu-Scope/ui/index.html)、[前端入口](Koitoyuu-Scope/ui/app.js)、[示波器](Koitoyuu-Scope/ui/scopechart.js) 和 [工作区](Koitoyuu-Scope/ui/workbench.js) 使用原生 HTML、CSS 和 JavaScript。
- [桌面端入口](Koitoyuu-Scope/src-tauri/src/main.rs) 与 [后端模块](Koitoyuu-Scope/src-tauri/src/) 使用 Rust 和 Tauri 2。Cargo 的内部构建目标仍叫 FluxScope。发布脚本生成 Koitoyuu Scope.exe。
- [工程文档](Koitoyuu-Scope/docs/工程文档.md)、[使用手册](Koitoyuu-Scope/docs/使用手册.md)、[测试](Koitoyuu-Scope/tests/) 和 [示例](Koitoyuu-Scope/examples/) 随源码提供。

## 如何编译

标准包解压后进入 Koitoyuu-Scope，按 [README](Koitoyuu-Scope/README.md) 配置 Windows 构建环境，执行以下命令。

~~~powershell
pwsh -File ./scripts/build-windows.ps1
~~~

离线包请整体解压到可写的英文短路径，如 C:\KS。进入含 build-offline.ps1 的文件夹，保留 cargo-offline 与 Koitoyuu-Scope 两个子目录。准备 PowerShell 7、Rust stable-x86_64-pc-windows-gnu、x64 GNU 链接工具。运行桌面软件需要 WebView2 Runtime。开发工具和运行时需另行安装。

~~~powershell
pwsh -File ./build-offline.ps1
~~~

两种方式的输出都在各自工程的 Koitoyuu-Scope/dist/ 下。含中文的绝对路径可能导致 GNU windres 读取 icon.ico 失败。离线缓存仅覆盖上述 Windows GNU 构建，其他工具链请用标准流程。

## 分享范围

两个包内的上位机项目文件完全一致。公开版保留头像、下载功能和两个 Keil 下载模板。与个人版相比，公开版使用独立的数据目录，并默认关闭 HTTP MCP 服务及 4310 自动查询。个人采集记录和本机设置未打包。电机 MCU App 和 Bootloader 是独立工程。请保留 [LICENSE](Koitoyuu-Scope/LICENSE)、[NOTICE](Koitoyuu-Scope/NOTICE.md) 及 [第三方声明](Koitoyuu-Scope/THIRD_PARTY_NOTICES.txt)。
