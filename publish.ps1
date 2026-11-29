<#
.SYNOPSIS
    Package and publish OpenEdge ABL - Database Manager to VS Code Marketplace and OpenVSX.
.DESCRIPTION
    Windows wrapper around publish.js, which has the logic.
    Tokens are read from environment variables VSCE_PAT and OVSX_PAT.
.PARAMETER SkipMarketplace
    Skip publishing to VS Code Marketplace.
.PARAMETER SkipOpenVSX
    Skip publishing to OpenVSX.
.PARAMETER DryRun
    Package only, do not publish anywhere.
.PARAMETER Force
    Do not ask for confirmation when there are uncommitted changes (for non-interactive use).
.PARAMETER CheckTokens
    Report whether the tokens are available, without printing them.
.EXAMPLE
    .\publish.ps1
    .\publish.ps1 -DryRun
    .\publish.ps1 -SkipOpenVSX
#>
param(
    [switch]$SkipMarketplace,
    [switch]$SkipOpenVSX,
    [switch]$DryRun,
    [switch]$Force,
    [switch]$CheckTokens
)

$nodeArgs = @()
if ($SkipMarketplace) { $nodeArgs += '--skip-marketplace' }
if ($SkipOpenVSX) { $nodeArgs += '--skip-openvsx' }
if ($DryRun) { $nodeArgs += '--dry-run' }
if ($Force) { $nodeArgs += '--force' }
if ($CheckTokens) { $nodeArgs += '--check-tokens' }

& node (Join-Path $PSScriptRoot 'publish.js') @nodeArgs
exit $LASTEXITCODE
