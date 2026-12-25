# Runs the signed Windows build with a temporary certificate in place of Azure.
# Use only on disposable CI runners because it trusts that certificate machine-wide.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Run this only in GitHub Actions.' }

$publisher = 'Blasto Signing Rehearsal'
$env:AZURE_SIGNER_NAME = $publisher
$env:AZURE_SIGNING_ENDPOINT = 'https://rehearsal.codesigning.azure.net'
$env:AZURE_SIGNING_ACCOUNT = 'rehearsal'
$env:AZURE_CERTIFICATE_PROFILE = 'rehearsal'
$env:AZURE_CLIENT_ID = $env:AZURE_TENANT_ID = $env:AZURE_SUBSCRIPTION_ID = [guid]::Empty.ToString()

New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=$publisher" -CertStoreLocation Cert:\CurrentUser\My | Out-Null
$certificate = Get-ChildItem Cert:\CurrentUser\My | Where-Object Subject -eq "CN=$publisher" | Select-Object -First 1
$store = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root', 'LocalMachine')
$store.Open('ReadWrite')
$store.Add($certificate)
$store.Close()

$module = Join-Path ($env:PSModulePath -split ';')[0] 'ArtifactSigning'
New-Item -ItemType Directory -Path $module -Force | Out-Null
Set-Content (Join-Path $module 'ArtifactSigning.psm1') @"
function Invoke-ArtifactSigning(`$Files) {
    `$certificate = Get-ChildItem Cert:\CurrentUser\My | Where-Object Subject -eq "CN=$publisher" | Select-Object -First 1
    Set-AuthenticodeSignature -LiteralPath `$Files -Certificate `$certificate -HashAlgorithm SHA256 -TimestampServer 'http://timestamp.digicert.com' | Out-Null
}
"@

$env:SIGN_STAGE = 'app'
npm.cmd run build:signed
$env:SIGN_STAGE = $null
Get-ChildItem dist/win-unpacked -Recurse -Filter *.exe | ForEach-Object { ./scripts/sign-windows.ps1 -Path $_.FullName }
$signed = Get-ChildItem dist/win-unpacked -Filter *.exe | Select-Object -First 1
$env:AZURE_SIGNER_NAME = (Get-AuthenticodeSignature -LiteralPath $signed.FullName).SignerCertificate.GetNameInfo(
    [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
npm.cmd run build:signed -- --prepackaged dist/win-unpacked
node scripts/signing.js pin-publisher dist/win-unpacked/resources/app-update.yml $env:AZURE_SIGNER_NAME
node scripts/verify-updates.js

if (!(Select-String -Path dist/win-unpacked/resources/app-update.yml -SimpleMatch $env:AZURE_SIGNER_NAME)) {
    throw 'The packaged app does not pin its update publisher.'
}
