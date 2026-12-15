$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (!(Test-Path 'core/node_modules/typescript/bin/tsc') -or !(Test-Path 'server/node_modules/typescript/bin/tsc')) {
    npm.cmd run setup
    if ($LASTEXITCODE) {exit $LASTEXITCODE}
}
npm.cmd start
exit $LASTEXITCODE
