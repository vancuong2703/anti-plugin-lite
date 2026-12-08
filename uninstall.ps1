$ErrorActionPreference = 'Stop'
node (Join-Path $PSScriptRoot 'scripts\uninstall.mjs') @args
exit $LASTEXITCODE
