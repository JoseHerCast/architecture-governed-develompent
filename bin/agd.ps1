# agd launcher (PowerShell). Add this repository's bin\ to PATH.
node (Join-Path $PSScriptRoot "..\tools\agd\agd.mjs") @args
exit $LASTEXITCODE
