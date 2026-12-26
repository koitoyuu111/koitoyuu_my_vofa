[CmdletBinding()]
param()
$ErrorActionPreference = "Stop"
$repo = Join-Path $PSScriptRoot "Koitoyuu-Scope"
$homePath = Join-Path $PSScriptRoot "cargo-offline"
$envBefore = @{}
foreach($n in 'CARGO_HOME','CARGO_NET_OFFLINE','RUSTUP_TOOLCHAIN','CARGO_TARGET_DIR'){
    $envBefore[$n] = [Environment]::GetEnvironmentVariable($n, 'Process')
}
try {
    if ($PSScriptRoot -match '[^\x00-\x7f]') { throw 'GNU windres needs an ASCII-only project path. Extract all files under C:\KS and run the script again.' }
    $hostSpec = 'x86_64-pc-windows-gnu'
    $toolchain = (& rustc -vV) -join [Environment]::NewLine
    if ($toolchain -notmatch "host: $hostSpec") {
        $env:RUSTUP_TOOLCHAIN = "stable-$hostSpec"
        $toolchain = (& rustc -vV) -join [Environment]::NewLine
        if ($toolchain -notmatch "host: $hostSpec") { throw 'This offline cache requires Rust stable-x86_64-pc-windows-gnu. See README.md.' }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $homePath 'registry/cache'))) { throw 'Missing offline crate cache.' }
    $env:CARGO_HOME = $homePath
    $env:CARGO_NET_OFFLINE = 'true'
    if (-not $env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR = Join-Path $repo 'src-tauri/target' }
    & (Join-Path $repo 'scripts/build-windows.ps1') -Offline
} finally {
    foreach ($n in $envBefore.Keys) { [Environment]::SetEnvironmentVariable($n, $envBefore[$n], 'Process') }
}
