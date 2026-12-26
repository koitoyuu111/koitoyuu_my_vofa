# Verify the two ZIPs and extracted project without writing to them.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$checked = 0
foreach ($manifest in 'SHA256SUMS.txt', 'SOURCE-SHA256.txt') {
    $lines = Get-Content -LiteralPath (Join-Path $PSScriptRoot $manifest) -Encoding UTF8
    foreach ($line in $lines) {
        if ($line -notmatch '^([A-Fa-f0-9]{64})  (.+)$') { throw "Invalid line in $manifest" }
        $expected = $Matches[1]
        $relative = $Matches[2]
        $path = Join-Path $PSScriptRoot $relative
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $expected) {
            throw "SHA-256 mismatch: $relative"
        }
        $checked++
    }
    Write-Output ("PASS {0} ({1} files)" -f $manifest, $lines.Count)
}
if ($checked -ne 86) { throw "Expected 2 archives and 84 files, got $checked" }
