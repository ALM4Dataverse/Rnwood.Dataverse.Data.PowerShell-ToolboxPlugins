param(
    [string]$ModulePath = $env:RNWOOD_MODULE_PATH,
    [string]$ConnectionUrl = $env:RNWOOD_CONNECTION_URL,
    [string]$ConnectionName = $env:RNWOOD_CONNECTION_NAME,
    [string]$WorkspaceDirectory = $env:RNWOOD_WORKSPACE_DIR
)

if ([string]::IsNullOrWhiteSpace($ModulePath)) {
    throw 'RNWOOD_MODULE_PATH was not supplied.'
}
if ([string]::IsNullOrWhiteSpace($WorkspaceDirectory)) {
    throw 'RNWOOD_WORKSPACE_DIR was not supplied.'
}

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'Continue'

try {
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
}
catch {
    # The host may not expose a console encoding.
}

$env:POWERSHELL_TELEMETRY_OPTOUT = '1'
$env:POWERSHELL_UPDATECHECK = 'Off'

$moduleDirectory = Split-Path -Parent $ModulePath
$env:PSModulePath = $moduleDirectory + [IO.Path]::PathSeparator + $env:PSModulePath

$script:WorkspaceStatusPath = Join-Path $WorkspaceDirectory 'connection-status.json'

function Write-RnwoodWorkspaceStatus {
    param(
        [Parameter(Mandatory = $true)][string]$State,
        [string]$ErrorText,
        $Connection
    )

    $payload = [ordered]@{
        state     = $State
        url       = $ConnectionUrl
        name      = $ConnectionName
        at        = [DateTimeOffset]::UtcNow.ToString('o')
        error     = $ErrorText
    }

    if ($null -ne $Connection) {
        try { $payload.name = $Connection.ConnectedOrgFriendlyName } catch { }
        try { $payload.uniqueName = $Connection.ConnectedOrgUniqueName } catch { }
        try { $payload.organizationId = $Connection.ConnectedOrgId.ToString() } catch { }
        try { $payload.environmentId = $Connection.EnvironmentId } catch { }
        try { $payload.userId = $Connection.OAuthUserId } catch { }
        try { $payload.url = $Connection.ConnectedOrgUriActual.ToString() } catch { }
    }

    try {
        $json = $payload | ConvertTo-Json -Depth 5
        [IO.File]::WriteAllText($script:WorkspaceStatusPath, $json, [Text.UTF8Encoding]::new($false))
    }
    catch {
        # Status reporting must never break the session.
    }
}

function Connect-DataverseWorkspace {
    <#
    .SYNOPSIS
        Connects this workspace to the Dataverse environment selected in the host application.
    .DESCRIPTION
        Uses the interactive browser by default. Use -UseWAM to opt in to Web Account
        Manager on Windows. WAM may open behind the host window because the module
        cannot inherit the Electron/XrmToolBox window handle.
    #>
    [CmdletBinding()]
    param(
        [switch]$Interactive,
        [switch]$UseWAM
    )

    $url = $ConnectionUrl
    if ([string]::IsNullOrWhiteSpace($url)) {
        throw 'No Dataverse environment was supplied by the host application.'
    }

    Write-Host ''
    Write-Host 'Connecting to Dataverse' -ForegroundColor Cyan
    Write-Host "  Environment: $ConnectionName" -ForegroundColor Gray
    Write-Host "  URL:         $url" -ForegroundColor Gray

    $parameters = @{
        Url          = $url
        SetAsDefault = $true
        ErrorAction  = 'Stop'
    }

    $useWam = $UseWAM -and -not $Interactive -and $IsWindows
    if ($useWam) {
        $parameters.UseWAM = $true
        Write-Host '  Sign-in:     Windows Account Manager' -ForegroundColor Gray
    }
    else {
        $parameters.Interactive = $true
        Write-Host '  Sign-in:     interactive browser' -ForegroundColor Gray
    }

    try {
        Write-RnwoodWorkspaceStatus -State 'connecting'
        $connection = Get-DataverseConnection @parameters
        Write-RnwoodWorkspaceStatus -State 'connected' -Connection $connection
        Write-Host 'Connected successfully.' -ForegroundColor Green
        Write-Host ''
        return $connection
    }
    catch {
        $message = $_.Exception.Message
        if ($useWam) {
            Write-Warning "Windows Account Manager sign-in failed: $message"
            Write-Host 'Falling back to the interactive browser sign-in...' -ForegroundColor Yellow
            try {
                $connection = Get-DataverseConnection -Url $url -Interactive -SetAsDefault -ErrorAction Stop
                Write-RnwoodWorkspaceStatus -State 'connected' -Connection $connection
                Write-Host 'Connected successfully.' -ForegroundColor Green
                Write-Host ''
                return $connection
            }
            catch {
                $message = $_.Exception.Message
            }
        }

        Write-RnwoodWorkspaceStatus -State 'error' -ErrorText $message
        Write-Host "Connection failed: $message" -ForegroundColor Red
        Write-Host 'You can retry with:' -ForegroundColor Yellow
        Write-Host "  Get-DataverseConnection -Url '$url' -Interactive -SetAsDefault" -ForegroundColor Cyan
        return
    }
}

function global:Set-RnwoodWorkspaceConfirmation {
    <#
    .SYNOPSIS
        Controls PowerShell confirmation prompts in this workspace.
    .DESCRIPTION
        The workspace uses PowerShell's built-in $ConfirmPreference / ConfirmImpact support.
        Standard (the default) sets $ConfirmPreference to Medium, so module commands that declare
        ConfirmImpact.Medium (Set-/Remove-DataverseRecord, Invoke-DataverseSql, metadata and
        solution mutations) ask before they make changes.
        PowerShellDefault restores the normal PowerShell value (High). None disables prompts.
    #>
    [CmdletBinding()]
    param(
        [ValidateSet('Standard', 'PowerShellDefault', 'None')]
        [string]$Level = 'Standard'
    )

    switch ($Level) {
        'Standard' {
            $global:ConfirmPreference = 'Medium'
            Write-Host 'Confirmation level: Standard (ConfirmPreference = Medium). Destructive commands will prompt.' -ForegroundColor Green
        }
        'PowerShellDefault' {
            $global:ConfirmPreference = 'High'
            Write-Host 'Confirmation level: PowerShell default (ConfirmPreference = High).' -ForegroundColor Yellow
        }
        'None' {
            $global:ConfirmPreference = 'None'
            Write-Warning 'Confirmation prompts are disabled. Destructive commands will run immediately.'
        }
    }
}

function global:Reset-RnwoodWorkspaceConfirmation {
    <#
    .SYNOPSIS
        Restores the workspace's standard confirmation level (ConfirmPreference = Medium).
    #>
    [CmdletBinding()]
    param()
    Set-RnwoodWorkspaceConfirmation -Level Standard
}

function global:Get-RnwoodWorkspaceConfirmation {
    <#
    .SYNOPSIS
        Shows the current PowerShell confirmation preference for this workspace.
    #>
    [CmdletBinding()]
    param()
    [pscustomobject]@{
        ConfirmPreference = $global:ConfirmPreference
        Level = switch ($global:ConfirmPreference) {
            'Medium' { 'Standard' }
            'High' { 'PowerShellDefault' }
            'None' { 'None' }
            default { [string]$global:ConfirmPreference }
        }
    }
}

Set-Alias -Name Connect-Workspace -Value Connect-DataverseWorkspace -Scope Global

Write-Host ''
Write-Host 'Dataverse PowerShell Scripting Workspace' -ForegroundColor Cyan
Write-Host 'Rnwood.Dataverse.Data.PowerShell is loaded.' -ForegroundColor Gray
if (-not [string]::IsNullOrWhiteSpace($ConnectionUrl)) {
    Write-Host "Environment: $ConnectionName" -ForegroundColor Gray
    Write-Host "Run Connect-DataverseWorkspace to sign in, or use the Connect button in the workspace." -ForegroundColor Yellow
}
else {
    Write-Host 'No host connection was supplied. Use Get-DataverseConnection to connect.' -ForegroundColor Yellow
}
Write-Host ''

try {
    $null = Import-Module $ModulePath -ErrorAction Stop -WarningAction SilentlyContinue 6>$null

    # The workspace renders its own completion list from the parsed input. PSReadLine's
    # inline predictions write uncommitted text into the terminal buffer, which the
    # workspace would read back as if the user had typed it.
    try { Set-PSReadLineOption -PredictionSource None -ErrorAction Stop } catch { }

    # The module's mutation cmdlets use SupportsShouldProcess with ConfirmImpact.Medium.
    # PowerShell's normal default is High, which would not prompt for them.
    $global:ConfirmPreference = 'Medium'

    $accessTokenPath = Join-Path $WorkspaceDirectory 'access-token.txt'
    $tokenAttempted = $false
    if ((Test-Path $accessTokenPath) -and -not [string]::IsNullOrWhiteSpace($ConnectionUrl)) {
        $tokenAttempted = $true
        Write-RnwoodWorkspaceStatus -State 'connecting'
        try {
            $accessToken = (Get-Content -LiteralPath $accessTokenPath -Raw).Trim()
            Remove-Item -LiteralPath $accessTokenPath -Force -Confirm:$false -ErrorAction SilentlyContinue
            if (-not [string]::IsNullOrWhiteSpace($accessToken)) {
                Write-Host 'Connecting with the host connection token...' -ForegroundColor Gray
                # Get-DataverseConnection expects a script block that returns the token.
                $script:WorkspaceAccessToken = $accessToken
                $connection = Get-DataverseConnection -Url $ConnectionUrl -AccessToken { $script:WorkspaceAccessToken } -SetAsDefault -ErrorAction Stop
                Write-RnwoodWorkspaceStatus -State 'connected' -Connection $connection
                Write-Host 'Connected successfully.' -ForegroundColor Green
            }
        }
        catch {
            Write-RnwoodWorkspaceStatus -State 'error' -ErrorText $_.Exception.Message
            Write-Host "Connection token sign-in failed: $($_.Exception.Message)" -ForegroundColor Red
        }
    }

    if (-not $tokenAttempted) {
        Write-RnwoodWorkspaceStatus -State 'ready'
    }
    Write-Host 'Module ready. Ctrl+Space completes commands; use the editor for multi-line scripts.' -ForegroundColor DarkGray
    Write-Host 'Confirmation: Standard (ConfirmPreference = Medium). Destructive commands will prompt.' -ForegroundColor Green
    Write-Host 'Use Set-RnwoodWorkspaceConfirmation -Level PowerShellDefault (or None) to change it; Reset-RnwoodWorkspaceConfirmation restores Standard.' -ForegroundColor DarkGray
    Write-Host ''
}
catch {
    Write-Host "Failed to import the module: $($_.Exception.Message)" -ForegroundColor Red
    Write-RnwoodWorkspaceStatus -State 'error' -ErrorText $_.Exception.Message
}
