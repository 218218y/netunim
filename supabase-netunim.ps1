
$ErrorActionPreference = "Stop"

$dir = "$env:LOCALAPPDATA\SupabaseCredentials"

$previous = $env:SUPABASE_ACCESS_TOKEN

$secure = Get-Content "$dir\netunim.token" |
    ConvertTo-SecureString

try {
    $env:SUPABASE_ACCESS_TOKEN = (
        [System.Net.NetworkCredential]::new("", $secure)
    ).Password

    $cliArgs = @($args)

    if ($cliArgs -contains "--remote") {
        $dbSecure = Get-Content "$dir\netunim.dburl" |
            ConvertTo-SecureString

        $dbUrl = (
            [System.Net.NetworkCredential]::new("", $dbSecure)
        ).Password

        $cliArgs = @($cliArgs | ForEach-Object {
            if ($_ -eq "--remote") {
                "--remote=$dbUrl"
            } else {
                $_
            }
        })
    }

    Push-Location $PSScriptRoot
    try {
        & supabase @cliArgs
        $result = $LASTEXITCODE
    }
    finally {
        Pop-Location
    }
}
finally {
    $env:SUPABASE_ACCESS_TOKEN = $previous
}

exit $result
