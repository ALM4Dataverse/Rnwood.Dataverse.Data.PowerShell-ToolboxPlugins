param(
    [Parameter(Mandatory = $true)][string]$ModulePath
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'

# The host passes the connection details through the child process environment
# rather than the command line so the access token is not visible in the
# process list. Take a copy and remove the secret from the environment.
$connectionUrl = [string]$env:RNDWOOD_WORKSPACE_CONNECTION_URL
$connectionName = [string]$env:RNDWOOD_CONNECTION_NAME
$accessToken = [string]$env:RNDWOOD_WORKSPACE_ACCESS_TOKEN
$hostProxy = $env:RNDWOOD_PROXY -eq '1'
$hostProxyUrl = [string]$env:RNDWOOD_PROXY_URL
$hostProxyToken = [string]$env:RNDWOOD_PROXY_TOKEN
Remove-Item Env:\RNDWOOD_WORKSPACE_CONNECTION_URL -ErrorAction SilentlyContinue
Remove-Item Env:\RNDWOOD_CONNECTION_NAME -ErrorAction SilentlyContinue
Remove-Item Env:\RNDWOOD_WORKSPACE_ACCESS_TOKEN -ErrorAction SilentlyContinue
Remove-Item Env:\RNDWOOD_PROXY -ErrorAction SilentlyContinue
Remove-Item Env:\RNDWOOD_PROXY_URL -ErrorAction SilentlyContinue
Remove-Item Env:\RNDWOOD_PROXY_TOKEN -ErrorAction SilentlyContinue

try {
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
}
catch {
}

$env:POWERSHELL_TELEMETRY_OPTOUT = '1'
$env:POWERSHELL_UPDATECHECK = 'Off'

$moduleDirectory = Split-Path -Parent $ModulePath
$env:PSModulePath = $moduleDirectory + [IO.Path]::PathSeparator + $env:PSModulePath

function Send-Response {
    param([Parameter(Mandatory = $true)]$Response)
    [Console]::Out.WriteLine(($Response | ConvertTo-Json -Depth 10 -Compress))
    [Console]::Out.Flush()
}

function Convert-HelpText {
    param($Value)
    if ($null -eq $Value) { return '' }
    try {
        return (($Value | Out-String).Trim())
    }
    catch {
        return [string]$Value
    }
}

function Connect-HostProxy {
    param(
        [string]$Url,
        [string]$Name,
        [string]$WorkerUrl,
        [string]$WorkerToken
    )
    $clientAssembly = Join-Path (Split-Path -Parent $ModulePath) 'hostproxy\Rnwood.Dataverse.Data.PowerShell.HostProxy.Client.dll'
    Add-Type -Path $clientAssembly -ErrorAction Stop
    $connection = [Rnwood.Dataverse.Data.PowerShell.HostProxy.Client.HostProxyConnectionFactory]::Create(
        $Url,
        $Name,
        $WorkerUrl,
        $WorkerToken,
        'primary')
    $connection | Set-DataverseConnectionAsDefault -ErrorAction Stop
}

try {
    $null = Import-Module $ModulePath -ErrorAction Stop -WarningAction SilentlyContinue 6>$null
    $module = Get-Module -Name 'Rnwood.Dataverse.Data.PowerShell' | Select-Object -First 1
}
catch {
    Send-Response @{ id = 0; ok = $false; error = "Failed to load module: $($_.Exception.Message)" }
    exit 1
}

# Parameter-value completers in the module (table names, column names, form
# names, ...) read DefaultConnectionManager.DefaultConnection from this
# process. Establish the same host connection as the terminal so those
# completers can query metadata instead of returning nothing.
$connected = $false
if ($hostProxy -and -not [string]::IsNullOrWhiteSpace($connectionUrl)) {
    try {
        Connect-HostProxy -Url $connectionUrl -Name $connectionName -WorkerUrl $hostProxyUrl -WorkerToken $hostProxyToken
        $connected = $true
    }
    catch {
        [Console]::Error.WriteLine("Completion host could not connect through ToolBox: $($_.Exception.Message)")
    }
}
elseif (-not [string]::IsNullOrWhiteSpace($connectionUrl) -and -not [string]::IsNullOrWhiteSpace($accessToken)) {
    try {
        $script:WorkspaceAccessToken = $accessToken
        $null = Get-DataverseConnection -Url $connectionUrl -AccessToken { $script:WorkspaceAccessToken } -SetAsDefault -ErrorAction Stop
        $connected = $true
    }
    catch {
        [Console]::Error.WriteLine("Completion host could not connect: $($_.Exception.Message)")
    }
}

Send-Response @{
    id         = 0
    ok         = $true
    type       = 'ready'
    module     = if ($module) { $module.Version.ToString() } else { '' }
    connected  = $connected
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }

    $request = $null
    try {
        $request = $line | ConvertFrom-Json -ErrorAction Stop
    }
    catch {
        Send-Response @{ id = 0; ok = $false; error = "Invalid request: $($_.Exception.Message)" }
        continue
    }

    try {
        switch ([string]$request.type) {
            'ping' {
                Send-Response @{
                    id       = $request.id
                    ok       = $true
                    module   = if ($module) { $module.Version.ToString() } else { '' }
                    commands = @(Get-Command -Module 'Rnwood.Dataverse.Data.PowerShell' -ErrorAction SilentlyContinue).Count
                }
            }

            'complete' {
                $script = [string]$request.script
                $cursor = [int]$request.cursor
                if ($cursor -lt 0) { $cursor = 0 }
                if ($cursor -gt $script.Length) { $cursor = $script.Length }
                $completion = [System.Management.Automation.CommandCompletion]::CompleteInput($script, $cursor, $null)
                $items = @($completion.CompletionMatches | ForEach-Object {
                    @{
                        completionText = $_.CompletionText
                        listItemText   = $_.ListItemText
                        toolTip        = $_.ToolTip
                        resultType     = $_.ResultType.ToString()
                    }
                })
                Send-Response @{
                    id                = $request.id
                    ok                = $true
                    replacementIndex  = $completion.ReplacementIndex
                    replacementLength = $completion.ReplacementLength
                    items             = $items
                }
            }

            'connect' {
                $url = [string]$request.url
                $token = [string]$request.accessToken
                $proxy = [bool]$request.proxy
                if ($proxy -and -not [string]::IsNullOrWhiteSpace($url)) {
                    Connect-HostProxy -Url $url -Name ([string]$request.connectionName) -WorkerUrl ([string]$request.proxyUrl) -WorkerToken ([string]$request.proxyToken)
                    Send-Response @{ id = $request.id; ok = $true; connected = $true }
                }
                elseif ([string]::IsNullOrWhiteSpace($url) -or [string]::IsNullOrWhiteSpace($token)) {
                    Send-Response @{ id = $request.id; ok = $true; connected = $false }
                }
                else {
                    $script:WorkspaceAccessToken = $token
                    $null = Get-DataverseConnection -Url $url -AccessToken { $script:WorkspaceAccessToken } -SetAsDefault -ErrorAction Stop
                    Send-Response @{ id = $request.id; ok = $true; connected = $true }
                }
            }

            'commands' {
                $items = @(Get-Command -Module 'Rnwood.Dataverse.Data.PowerShell' -CommandType Cmdlet, Function -ErrorAction SilentlyContinue |
                    Sort-Object Name |
                    ForEach-Object {
                        @{
                            name = $_.Name
                            type = $_.CommandType.ToString()
                        }
                    })
                Send-Response @{ id = $request.id; ok = $true; items = $items }
            }

            'helpcontext' {
                $script = [string]$request.script
                $cursor = [int]$request.cursor
                if ($cursor -lt 0) { $cursor = 0 }
                if ($cursor -gt $script.Length) { $cursor = $script.Length }

                $tokens = $null
                $parseErrors = $null
                $ast = [System.Management.Automation.Language.Parser]::ParseInput($script, [ref]$tokens, [ref]$parseErrors)
                $commands = @($ast.FindAll({
                    param($node)
                    $node -is [System.Management.Automation.Language.CommandAst] -and
                        $node.Extent.StartOffset -le $cursor
                }, $true))
                $commandAst = $commands | Sort-Object { $_.Extent.StartOffset } | Select-Object -Last 1

                $commandName = $null
                $parameterName = $null
                if ($commandAst) {
                    $commandName = $commandAst.GetCommandName()
                    $parameterAst = @($commandAst.CommandElements | Where-Object {
                        $_ -is [System.Management.Automation.Language.CommandParameterAst] -and $_.Extent.StartOffset -le $cursor
                    }) | Select-Object -Last 1
                    if ($parameterAst) {
                        $parameterName = $parameterAst.ParameterName
                    }
                }

                Send-Response @{
                    id        = $request.id
                    ok        = $true
                    command   = $commandName
                    parameter = $parameterName
                }
            }

            'help' {
                $name = [string]$request.name
                $help = Get-Help $name -Full -ErrorAction Stop
                $parameters = @($help.parameters.parameter | ForEach-Object {
                    $required = $false
                    if ($_.required -eq $true -or [string]$_.required -eq 'true') { $required = $true }
                    @{
                        name        = [string]$_.name
                        type        = Convert-HelpText $_.type.name
                        description = Convert-HelpText $_.description
                        required    = $required
                        position    = Convert-HelpText $_.position
                        defaultValue = Convert-HelpText $_.defaultValue
                    }
                })
                $examples = @($help.examples.example | ForEach-Object {
                    @{
                        title   = Convert-HelpText $_.title
                        code    = Convert-HelpText $_.code
                        remarks = Convert-HelpText $_.remarks
                    }
                })
                $synopsisText = Convert-HelpText $help.Synopsis
                $syntaxText = Convert-HelpText $help.Syntax
                if ($synopsisText -match '\[<CommonParameters>\]') {
                    $syntaxText = $synopsisText
                    $synopsisText = ''
                }
                Send-Response @{
                    id          = $request.id
                    ok          = $true
                    name        = [string]$help.Name
                    synopsis    = $synopsisText
                    syntax      = $syntaxText
                    description = Convert-HelpText $help.Description
                    parameters  = $parameters
                    examples    = $examples
                }
            }

            default {
                Send-Response @{ id = $request.id; ok = $false; error = "Unknown request type '$($request.type)'." }
            }
        }
    }
    catch {
        Send-Response @{ id = $request.id; ok = $false; error = $_.Exception.Message }
    }
}

