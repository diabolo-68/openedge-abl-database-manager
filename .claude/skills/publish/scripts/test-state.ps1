<#
.SYNOPSIS
    Tracks whether the tests passed for the current source state of DataDigger Reloaded.
.DESCRIPTION
    Computes a fingerprint over the extension, webview, ABL backend, test and build configuration files
    (the "version" field of package.json and package-lock.json is ignored, so a version bump alone does
    not invalidate a test run).

    -Check  prints UP_TO_DATE when the last passing run matches the current fingerprint, STALE otherwise.
    -Run    runs the typecheck, the unit tests, the integration tests (real ABL backend) and the e2e tests
            (VS Code); when all pass, records the fingerprint. The integration and e2e tests need an
            OpenEdge installation ($DLC): DD_REQUIRE_OPENEDGE=1 makes them fail instead of skipping.
.EXAMPLE
    .\.claude\skills\publish\scripts\test-state.ps1 -Check
    .\.claude\skills\publish\scripts\test-state.ps1 -Run
#>
param(
    [switch]$Check,
    [switch]$Run
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..')).Path
$stampFile = Join-Path $PSScriptRoot '..\.test-stamp'
Set-Location $repoRoot

function Get-SourceFingerprint {
    $paths = @('src', 'webview', 'abl', 'media', 'test/unit', 'test/integration', 'test/e2e', 'test/support', 'test/abl', 'test/fixtures',
               'package.json', 'package-lock.json', 'tsconfig.json', 'esbuild.mjs', 'vitest.config.ts', '.vscodeignore')
    $files = git ls-files --cached --others --exclude-standard -- $paths | Where-Object { Test-Path $_ -PathType Leaf } | Sort-Object
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $builder = New-Object System.Text.StringBuilder
    foreach ($file in $files) {
        $content = [System.IO.File]::ReadAllText((Join-Path $repoRoot $file))
        if ($file -eq 'package.json' -or $file -eq 'package-lock.json') {
            $content = $content -replace '"version":\s*"[^"]*"', '"version": ""'
        }
        $hash = [BitConverter]::ToString($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($content))) -replace '-', ''
        [void]$builder.AppendLine("$file $hash")
    }
    $total = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($builder.ToString()))
    return ([BitConverter]::ToString($total) -replace '-', '')
}

if ($Check) {
    $current = Get-SourceFingerprint
    $recorded = if (Test-Path $stampFile) { (Get-Content $stampFile -Raw).Trim() } else { '' }
    if ($recorded -eq $current) { Write-Output 'UP_TO_DATE' } else { Write-Output 'STALE' }
    exit 0
}

if ($Run) {
    # A VS Code-spawned shell may carry ELECTRON_RUN_AS_NODE, which breaks the VS Code test instance.
    Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    # The OpenEdge suites must run, not skip themselves.
    $env:DD_REQUIRE_OPENEDGE = '1'

    $fingerprint = Get-SourceFingerprint
    if (Test-Path $stampFile) { Remove-Item $stampFile -Force }

    # npm and VS Code write progress to stderr: with 'Stop', Windows PowerShell 5.1 would turn that into a
    # terminating error. Failures are detected through $LASTEXITCODE below.
    $ErrorActionPreference = 'Continue'

    & npm run typecheck
    if ($LASTEXITCODE -ne 0) { Write-Output 'TYPECHECK_FAILED'; exit 1 }

    & npm run test:unit
    if ($LASTEXITCODE -ne 0) { Write-Output 'UNIT_TESTS_FAILED'; exit 1 }

    & npm run test:integration
    if ($LASTEXITCODE -ne 0) { Write-Output 'INTEGRATION_TESTS_FAILED'; exit 1 }

    # test:e2e builds dist/ (esbuild) and compiles the e2e tests first
    & npm run test:e2e
    if ($LASTEXITCODE -ne 0) { Write-Output 'E2E_TESTS_FAILED'; exit 1 }

    Set-Content -Path $stampFile -Value $fingerprint -Encoding ascii
    Write-Output 'TESTS_PASSED'
    exit 0
}

Write-Output 'Usage: test-state.ps1 -Check | -Run'
exit 2
