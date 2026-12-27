param(
    [Parameter(Mandatory = $true)]
    [string]$Tag,

    [Parameter(Mandatory = $true)]
    [string]$BundleDir,

    [Parameter(Mandatory = $true)]
    [string]$OutputDir,

    [string]$RepoRoot = "",

    [switch]$IncludeSignedArtifacts
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($Tag -notmatch '^v([0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?)$') {
    throw "Invalid release tag format: '$Tag' (expected ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$)."
}
$version = $Matches[1]

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
} else {
    $RepoRoot = (Resolve-Path $RepoRoot).Path
}

if (-not (Test-Path -LiteralPath $BundleDir -PathType Container)) {
    throw "Bundle directory not found: $BundleDir"
}
$resolvedBundleDir = (Resolve-Path $BundleDir).Path

$extRoot = Join-Path $RepoRoot 'KonoAsset-Ext'
$bridgeExe = Join-Path $extRoot 'KonoAsset-Bridge.exe'
if (-not (Test-Path -LiteralPath $bridgeExe -PathType Leaf)) {
    throw "Required bridge binary not found: $bridgeExe"
}

if (Test-Path -LiteralPath $OutputDir) {
    Remove-Item -LiteralPath $OutputDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$resolvedOutputDir = (Resolve-Path $OutputDir).Path

function Copy-CleanTree {
    param(
        [Parameter(Mandatory = $true)][string]$SourceDir,
        [Parameter(Mandatory = $true)][string]$DestDir
    )
    if (-not (Test-Path -LiteralPath $SourceDir -PathType Container)) {
        throw "Required directory not found: $SourceDir"
    }
    New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
    $excludedDirs = @('__pycache__', '.pytest_cache', '.git', 'node_modules')
    $excludedExts = @('.pyc', '.pyo', '.sqlite3', '.sqlite3-wal', '.sqlite3-shm')

    Get-ChildItem -LiteralPath $SourceDir -Force | ForEach-Object {
        if ($_.PSIsContainer) {
            if ($excludedDirs -contains $_.Name) {
                return
            }
            Copy-CleanTree -SourceDir $_.FullName -DestDir (Join-Path $DestDir $_.Name)
        } else {
            if ($_.Name -eq '.DS_Store' -or ($excludedExts -contains $_.Extension.ToLowerInvariant())) {
                return
            }
            Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $DestDir $_.Name) -Force
        }
    }
}

# 1. Build clean KonoAsset-Ext Addon ZIP (recommended docked mode)
$addonName = "KonoAsset-Ext_${version}_windows_x64"
$stagingParent = Join-Path ([System.IO.Path]::GetTempPath()) ("kap-release-" + [System.Guid]::NewGuid().ToString('N'))
$stagingRoot = Join-Path $stagingParent $addonName
$stagingExt = Join-Path $stagingRoot 'KonoAsset-Ext'
$stagingDocs = Join-Path $stagingRoot 'docs'
$stagingExtDocs = Join-Path $stagingExt 'docs'

try {
    New-Item -ItemType Directory -Force -Path $stagingExt, $stagingDocs, $stagingExtDocs | Out-Null

    foreach ($rootFile in @('LICENSE', 'LICENSE (icon)', 'README.md')) {
        $src = Join-Path $RepoRoot $rootFile
        if (-not (Test-Path -LiteralPath $src -PathType Leaf)) {
            throw "Required root file not found: $src"
        }
        Copy-Item -LiteralPath $src -Destination (Join-Path $stagingRoot $rootFile) -Force
    }

    $docsDir = Join-Path $RepoRoot 'docs'
    foreach ($pattern in @('README.*.md', 'SETUP_GUIDE.*.md')) {
        Get-ChildItem -LiteralPath $docsDir -Filter $pattern -File | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $stagingDocs $_.Name) -Force
        }
    }

    $minorMatch = [regex]::Match($Tag, '^v[0-9]+\.[0-9]+')
    $candidateNotes = @("RELEASE_NOTES_${Tag}.md")
    if ($minorMatch.Success) {
        $candidateNotes += "RELEASE_NOTES_$($minorMatch.Value).md"
    }
    foreach ($noteName in $candidateNotes) {
        $notePath = Join-Path $docsDir $noteName
        if (Test-Path -LiteralPath $notePath -PathType Leaf) {
            Copy-Item -LiteralPath $notePath -Destination (Join-Path $stagingDocs $noteName) -Force
            break
        }
    }

    $extGuide = Join-Path $docsDir 'extension-setup-guide.html'
    if (-not (Test-Path -LiteralPath $extGuide -PathType Leaf)) {
        throw "Required extension setup guide not found: $extGuide"
    }
    Copy-Item -LiteralPath $extGuide -Destination (Join-Path $stagingDocs 'extension-setup-guide.html') -Force
    Copy-Item -LiteralPath $extGuide -Destination (Join-Path $stagingExtDocs 'extension-setup-guide.html') -Force

    foreach ($extFile in @('KonoAsset-Bridge.exe', 'Start_Windows.bat', 'Start_Windows_Test.bat', 'Start_Bridge.bat', 'README.md')) {
        $src = Join-Path $extRoot $extFile
        if (-not (Test-Path -LiteralPath $src -PathType Leaf)) {
            throw "Required KonoAsset-Ext file not found: $src"
        }
        Copy-Item -LiteralPath $src -Destination (Join-Path $stagingExt $extFile) -Force
    }

    foreach ($extDir in @('bundled_plugins', 'sample_plugins', 'extension')) {
        Copy-CleanTree -SourceDir (Join-Path $extRoot $extDir) -DestDir (Join-Path $stagingExt $extDir)
    }

    $addonZipPath = Join-Path $resolvedOutputDir "${addonName}.zip"
    Compress-Archive -Path $stagingRoot -DestinationPath $addonZipPath -CompressionLevel Optimal -Force
} finally {
    if (Test-Path -LiteralPath $stagingParent) {
        Remove-Item -LiteralPath $stagingParent -Recurse -Force
    }
}

# 2. Collect version-matched NSIS installer and optional signed updater artifacts
$installers = @(Get-ChildItem -LiteralPath $resolvedBundleDir -Filter "*_${version}_*.exe" -File | Sort-Object Name)
if ($installers.Count -ne 1) {
    throw "Expected exactly 1 NSIS installer matching '*_${version}_*.exe' in '$resolvedBundleDir', found $($installers.Count)."
}
$installer = $installers[0]
Copy-Item -LiteralPath $installer.FullName -Destination (Join-Path $resolvedOutputDir $installer.Name) -Force

if ($IncludeSignedArtifacts) {
    $sigPath = "$($installer.FullName).sig"
    $latestPath = Join-Path $resolvedBundleDir 'latest.json'
    if (-not (Test-Path -LiteralPath $sigPath -PathType Leaf)) {
        throw "Missing updater signature file: $sigPath"
    }
    if (-not (Test-Path -LiteralPath $latestPath -PathType Leaf)) {
        throw "Missing updater manifest file: $latestPath"
    }
    Copy-Item -LiteralPath $sigPath -Destination (Join-Path $resolvedOutputDir "$($installer.Name).sig") -Force
    Copy-Item -LiteralPath $latestPath -Destination (Join-Path $resolvedOutputDir 'latest.json') -Force
}

# 3. Generate SHA256SUMS.txt covering all staged release artifacts
$assetFiles = @(Get-ChildItem -LiteralPath $resolvedOutputDir -File | Where-Object { $_.Name -ne 'SHA256SUMS.txt' } | Sort-Object Name)
if ($assetFiles.Count -eq 0) {
    throw "No release assets staged in $resolvedOutputDir"
}

$hashLines = foreach ($file in $assetFiles) {
    $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $($file.Name)"
}

$checksumPath = Join-Path $resolvedOutputDir 'SHA256SUMS.txt'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($checksumPath, ($hashLines -join "`n") + "`n", $utf8NoBom)

Write-Host "[package-release-assets] Staged $($assetFiles.Count) asset(s) + SHA256SUMS.txt in ${resolvedOutputDir}:"
foreach ($line in $hashLines) {
    Write-Host "  $line"
}
