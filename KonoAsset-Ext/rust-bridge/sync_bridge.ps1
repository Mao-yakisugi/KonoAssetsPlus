param(
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"

$BridgeRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$ExtRoot = Split-Path -Parent $BridgeRoot
$Src = Join-Path $BridgeRoot "target\x86_64-pc-windows-msvc\release\KonoAsset-Bridge.exe"
$Dst = Join-Path $ExtRoot "KonoAsset-Bridge.exe"
$StaleDup = Join-Path $BridgeRoot "KonoAsset-Bridge.exe"

if ($SkipBuild) {
    Write-Warning "Skipping cargo build (-SkipBuild specified). Existing binary may be stale."
    if (-not (Test-Path $Src)) {
        throw "Bridge binary not found at '$Src'. Run without -SkipBuild to build it from source."
    }
} else {
    Write-Host "Building KonoAsset-Bridge release binary..."
    Push-Location $BridgeRoot
    $prevRustFlags = $env:RUSTFLAGS
    try {
        $env:RUSTFLAGS = "-D warnings -C target-feature=+crt-static"
        cargo build --locked --release --target x86_64-pc-windows-msvc
        if ($LASTEXITCODE -ne 0) {
            throw "cargo build failed with exit code $LASTEXITCODE."
        }
    } finally {
        if ($null -eq $prevRustFlags) {
            Remove-Item Env:RUSTFLAGS -ErrorAction SilentlyContinue
        } else {
            $env:RUSTFLAGS = $prevRustFlags
        }
        Pop-Location
    }
    if (-not (Test-Path $Src)) {
        throw "Expected release binary not found after build: '$Src'"
    }
}

Copy-Item -Path $Src -Destination $Dst -Force

if (Test-Path $StaleDup) {
    Remove-Item -Path $StaleDup -Force
    Write-Host "Removed stale duplicate: $StaleDup"
}

$srcHash = (Get-FileHash -Path $Src -Algorithm SHA256).Hash
$dstHash = (Get-FileHash -Path $Dst -Algorithm SHA256).Hash

if ($srcHash -ne $dstHash) {
    throw "KonoAsset-Bridge.exe SHA-256 mismatch! src=$srcHash dst=$dstHash"
}

Write-Host "KonoAsset-Bridge.exe synced and verified."
Write-Host "SHA256: $dstHash"
