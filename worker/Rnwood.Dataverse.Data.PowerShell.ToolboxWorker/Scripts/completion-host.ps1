param(
    [Parameter(Mandatory = $true)][string]$ModulePath
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'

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

try {
    $null = Import-Module $ModulePath -ErrorAction Stop -WarningAction SilentlyContinue 6>$null
    $module = Get-Module -Name 'Rnwood.Dataverse.Data.PowerShell' | Select-Object -First 1
}
catch {
    Send-Response @{ id = 0; ok = $false; error = "Failed to load module: $($_.Exception.Message)" }
    exit 1
}

Send-Response @{
    id       = 0
    ok       = $true
    type     = 'ready'
    module   = if ($module) { $module.Version.ToString() } else { '' }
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
                Send-Response @{ id = $request.id; ok = $true; items = $items }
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

