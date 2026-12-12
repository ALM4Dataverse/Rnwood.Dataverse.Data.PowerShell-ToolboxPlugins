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

Set-Alias -Name Connect-Workspace -Value Connect-DataverseWorkspace -Scope Global

if (-not [string]::IsNullOrWhiteSpace($ConnectionUrl)) {
    Write-Host "Environment: $ConnectionName" -ForegroundColor Gray
}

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
    # The worker passes each console its own token through the environment so a
    # connection switch only affects consoles created after the switch. The file
    # fallback remains for older workers.
    $accessToken = [string]$env:RNWOOD_CONNECTION_TOKEN
    Remove-Item Env:\RNWOOD_CONNECTION_TOKEN -Force -Confirm:$false -ErrorAction SilentlyContinue
    if ([string]::IsNullOrWhiteSpace($accessToken) -and (Test-Path $accessTokenPath)) {
        $accessToken = (Get-Content -LiteralPath $accessTokenPath -Raw).Trim()
        Remove-Item -LiteralPath $accessTokenPath -Force -Confirm:$false -ErrorAction SilentlyContinue
    }

    # ToolBox connection-API mode: the worker has no access token. The thin client
    # forwards SDK requests to the worker, which translates them and asks ToolBox to
    # execute them through its own connection.
    $hostProxy = $env:RNWOOD_PROXY -eq '1'
    $hostProxyUrl = [string]$env:RNWOOD_PROXY_URL
    $hostProxyToken = [string]$env:RNWOOD_PROXY_TOKEN
    Remove-Item Env:\RNWOOD_PROXY -Force -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item Env:\RNWOOD_PROXY_URL -Force -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item Env:\RNWOOD_PROXY_TOKEN -Force -Confirm:$false -ErrorAction SilentlyContinue

    $tokenAttempted = $false
    if ($hostProxy -and -not [string]::IsNullOrWhiteSpace($ConnectionUrl)) {
        $tokenAttempted = $true
        Write-RnwoodWorkspaceStatus -State 'connecting'
        try {
            Write-Host 'Connecting...' -ForegroundColor Gray
            $clientAssembly = Join-Path (Split-Path -Parent $ModulePath) 'hostproxy\Rnwood.Dataverse.Data.PowerShell.HostProxy.Client.dll'
            Add-Type -Path $clientAssembly -ErrorAction Stop
            $connection = [Rnwood.Dataverse.Data.PowerShell.HostProxy.Client.HostProxyConnectionFactory]::Create(
                $ConnectionUrl,
                $ConnectionName,
                $hostProxyUrl,
                $hostProxyToken,
                'primary')
            $connection | Set-DataverseConnectionAsDefault -ErrorAction Stop
            Write-RnwoodWorkspaceStatus -State 'connected' -Connection $connection
            Write-Host 'OK' -ForegroundColor Green
        }
        catch {
            Write-RnwoodWorkspaceStatus -State 'error' -ErrorText $_.Exception.Message
            Write-Host "ToolBox connection API sign-in failed: $($_.Exception.ToString())" -ForegroundColor Red
        }
    }
    elseif ((-not [string]::IsNullOrWhiteSpace($accessToken)) -and -not [string]::IsNullOrWhiteSpace($ConnectionUrl)) {
        $tokenAttempted = $true
        Write-RnwoodWorkspaceStatus -State 'connecting'
        try {
            if (-not [string]::IsNullOrWhiteSpace($accessToken)) {
                Write-Host 'Connecting...' -ForegroundColor Gray
                # Get-DataverseConnection expects a script block that returns the token.
                $script:WorkspaceAccessToken = $accessToken
                $connection = Get-DataverseConnection -Url $ConnectionUrl -AccessToken { $script:WorkspaceAccessToken } -SetAsDefault -ErrorAction Stop
                Write-RnwoodWorkspaceStatus -State 'connected' -Connection $connection
                Write-Host 'OK' -ForegroundColor Green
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
}
catch {
    Write-Host "Failed to import the module: $($_.Exception.Message)" -ForegroundColor Red
    Write-RnwoodWorkspaceStatus -State 'error' -ErrorText $_.Exception.Message
}

# Tell the worker this console has finished importing the module and connecting.
# Run and Connect wait for this marker so a script is never injected before the
# default connection exists.
$readyFile = [string]$env:RNWOOD_TERMINAL_READY_FILE
Remove-Item Env:\RNWOOD_TERMINAL_READY_FILE -Force -Confirm:$false -ErrorAction SilentlyContinue
if (-not [string]::IsNullOrWhiteSpace($readyFile)) {
    try {
        New-Item -ItemType Directory -Force -Confirm:$false -Path (Split-Path -Parent $readyFile) | Out-Null
        [IO.File]::WriteAllText($readyFile, 'ready')
    }
    catch {
    }
}
