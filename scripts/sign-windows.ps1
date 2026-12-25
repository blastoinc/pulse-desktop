param(
    [Parameter(Mandatory)][string] $Path,
    [switch] $VerifyOnly
)
$ErrorActionPreference = 'Stop'

if (!$VerifyOnly) {
    # azure/artifact-signing-action installs this module. azure/login supplies the Azure CLI credential.
    $parameters = @{
        Endpoint                            = $env:AZURE_SIGNING_ENDPOINT
        CodeSigningAccountName              = $env:AZURE_SIGNING_ACCOUNT
        CertificateProfileName              = $env:AZURE_CERTIFICATE_PROFILE
        Files                               = $Path
        FileDigest                          = 'SHA256'
        TimestampRfc3161                    = 'http://timestamp.acs.microsoft.com'
        TimestampDigest                     = 'SHA256'
        ExcludeEnvironmentCredential        = $true
        ExcludeWorkloadIdentityCredential   = $true
        ExcludeManagedIdentityCredential    = $true
        ExcludeSharedTokenCacheCredential   = $true
        ExcludeVisualStudioCredential       = $true
        ExcludeVisualStudioCodeCredential   = $true
        ExcludeAzurePowerShellCredential    = $true
        ExcludeAzureDeveloperCliCredential  = $true
        ExcludeInteractiveBrowserCredential = $true
    }
    Invoke-ArtifactSigning @parameters
}

$signature = Get-AuthenticodeSignature -LiteralPath $Path
if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate) {
    throw "Expected a trusted, timestamped signature on $Path. Status is $($signature.Status)."
}
$name = $signature.SignerCertificate.GetNameInfo(
    [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
if ([string]::IsNullOrWhiteSpace($name)) {
    throw "The certificate on $Path has no publisher name."
}
if (![string]::IsNullOrWhiteSpace($env:AZURE_SIGNER_NAME) -and $name -cne $env:AZURE_SIGNER_NAME) {
    throw "The certificate name on $Path differs from the signed app publisher."
}
Write-Host "Verified $Path"
