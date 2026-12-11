param(
    [string]$ModuleVersion = "4.0.0",
    [string]$Version = "1.0.0",
    [switch]$SkipModuleDownload
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pluginDirectory = Join-Path $root "xrmtoolbox/Plugin"
$moduleDirectory = Join-Path $pluginDirectory "module"
$cache = Join-Path $root "artifacts/cache"
$artifacts = Join-Path $root "artifacts/xrmtoolbox"
$loaderProject = Join-Path $root "xrmtoolbox/Loader/Loader.csproj"

New-Item -ItemType Directory -Force -Path $cache, $artifacts | Out-Null

if (-not $SkipModuleDownload) {
    $packageName = "Rnwood.Dataverse.Data.PowerShell.$ModuleVersion.nupkg"
    $nupkg = Join-Path $cache $packageName
    $extracted = Join-Path $cache "Rnwood.Dataverse.Data.PowerShell.$ModuleVersion"

    if (-not (Test-Path $nupkg)) {
        Write-Host "Downloading $packageName from PowerShell Gallery..." -ForegroundColor Gray
        Invoke-WebRequest -Uri "https://www.powershellgallery.com/api/v2/package/Rnwood.Dataverse.Data.PowerShell/$ModuleVersion" -OutFile $nupkg -UseBasicParsing
    }

    if (-not (Test-Path $extracted)) {
        New-Item -ItemType Directory -Force -Path $extracted | Out-Null
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($nupkg, $extracted)
    }

    # The gallery redirects an unknown version to the latest stable one. Reject a cached
    # package whose manifest does not match the requested version.
    $manifestPath = Join-Path $extracted "Rnwood.Dataverse.Data.PowerShell.psd1"
    $manifestVersion = [regex]::Match(
        (Get-Content $manifestPath -Raw),
        '(?m)^\s*ModuleVersion\s*=\s*[''"]([^''"]+)[''"]'
    ).Groups[1].Value
    if ($manifestVersion -ne $ModuleVersion) {
        throw "The cached module $extracted contains version '$manifestVersion' but '$ModuleVersion' was requested. Delete '$nupkg' and '$extracted' and retry."
    }

    if (Test-Path $moduleDirectory) { Remove-Item -Recurse -Force $moduleDirectory }
    New-Item -ItemType Directory -Force -Path $moduleDirectory | Out-Null

    foreach ($pattern in @("*.psd1", "*.psm1", "*.dll", "*.json", "ValidateVersion.ps1", "buildhelp.hash")) {
        Get-ChildItem -Path $extracted -Filter $pattern -File -ErrorAction SilentlyContinue |
            Copy-Item -Destination $moduleDirectory -Force
    }
    # The XrmToolBox plugin runs on PowerShell 5.1 and 7.x, so keep the net462 and net8.0
    # cmdlets/loader payloads only.
    foreach ($folder in @("cmdlets/net462", "cmdlets/net8.0", "loader/net462", "loader/net8.0", "runtimes")) {
        $from = Join-Path $extracted $folder
        if (Test-Path $from) {
            $to = Join-Path $moduleDirectory $folder
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null
            Copy-Item -Path $from -Destination $to -Recurse -Force
        }
    }
    Get-ChildItem -Path $moduleDirectory -Recurse -File -Include *.pdb | Remove-Item -Force -ErrorAction SilentlyContinue
    # The nested XrmToolBox host copies are not used by this plugin and add long paths.
    Get-ChildItem -Path $moduleDirectory -Recurse -Directory -Filter "XrmToolboxPluginHost" -ErrorAction SilentlyContinue |
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "Publishing the shared workspace worker..." -ForegroundColor Cyan
$workerProject = Join-Path $root "worker/Rnwood.Dataverse.Data.PowerShell.ToolboxWorker/Rnwood.Dataverse.Data.PowerShell.ToolboxWorker.csproj"
$workerOutput = Join-Path $root "xrmtoolbox/PluginWorker"
if (Test-Path $workerOutput) { Remove-Item -Recurse -Force $workerOutput }
dotnet publish $workerProject -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false -o $workerOutput
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed with exit code $LASTEXITCODE." }
if (Test-Path $moduleDirectory) {
    Copy-Item -Path $moduleDirectory -Destination (Join-Path $workerOutput "module") -Recurse -Force
}
$workspaceDist = Join-Path $root "workspace/dist"
if (-not (Test-Path (Join-Path $workspaceDist "index.html"))) { throw "The workspace UI build output was not found." }
$wwwrootTarget = Join-Path $workerOutput "wwwroot"
if (Test-Path $wwwrootTarget) { Remove-Item -Recurse -Force $wwwrootTarget }
New-Item -ItemType Directory -Force -Path $wwwrootTarget | Out-Null
Copy-Item -Path (Join-Path $workspaceDist "*") -Destination $wwwrootTarget -Recurse -Force

$parts = $Version.Split('.')
while ($parts.Count -lt 4) { $parts += '0' }
$assemblyVersion = ($parts | Select-Object -First 4) -join '.'

Write-Host "Packing XrmToolBox plugin $assemblyVersion..." -ForegroundColor Cyan
Remove-Item (Join-Path $artifacts "Rnwood.Dataverse.Data.PowerShell.XrmToolboxPluginLoader.*.nupkg") -Force -ErrorAction SilentlyContinue
dotnet pack $loaderProject -c Release -p:Version=$assemblyVersion -p:PackageVersion=$assemblyVersion -o $artifacts
if ($LASTEXITCODE -ne 0) { throw "dotnet pack failed with exit code $LASTEXITCODE." }

$package = Get-ChildItem $artifacts -Filter "Rnwood.Dataverse.Data.PowerShell.XrmToolboxPluginLoader.*.nupkg" |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $package) { throw "No XrmToolBox package was produced." }
Write-Host "XrmToolBox package: $($package.FullName) ($([math]::Round($package.Length / 1MB, 1)) MB)" -ForegroundColor Green
