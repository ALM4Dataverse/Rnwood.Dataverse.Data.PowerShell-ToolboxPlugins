param(
    [string]$ModuleVersion = "4.0.0",
    [string]$ModulePath = $env:RNWOOD_MODULE_PATH,
    [switch]$SkipNpm,
    [switch]$SkipModuleDownload
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$workerProject = Join-Path $root "worker/Rnwood.Dataverse.Data.PowerShell.ToolboxWorker/Rnwood.Dataverse.Data.PowerShell.ToolboxWorker.csproj"
$workerDirectory = Split-Path -Parent $workerProject
$workspaceDirectory = Join-Path $root "workspace"
$moduleOutput = Join-Path $workerDirectory "module"
$wwwroot = Join-Path $workerDirectory "wwwroot"
$artifacts = Join-Path $root "artifacts"
$workerArtifacts = Join-Path $artifacts "worker"
$localFeed = Join-Path $artifacts "local-nuget-feed"
$cache = Join-Path $artifacts "cache"

function Write-Step([string]$Message) {
    Write-Host ""
    Write-Host "==> $Message" -ForegroundColor Cyan
}

New-Item -ItemType Directory -Force -Path $artifacts, $workerArtifacts, $localFeed, $cache | Out-Null

if (-not $SkipNpm) {
    Write-Step "Building the workspace UI"
    Push-Location $root
    try {
        if (-not (Test-Path (Join-Path $root "node_modules"))) {
            npm install
            if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE." }
        }
        npm run build:workspace
        if ($LASTEXITCODE -ne 0) { throw "Workspace UI build failed with exit code $LASTEXITCODE." }
    }
    finally {
        Pop-Location
    }
}

$dist = Join-Path $workspaceDirectory "dist"
if (-not (Test-Path (Join-Path $dist "index.html"))) {
    throw "The workspace UI build output was not found at '$dist'."
}

Write-Step "Copying the workspace UI into the worker"
if (Test-Path $wwwroot) { Remove-Item -Recurse -Force $wwwroot }
New-Item -ItemType Directory -Force -Path $wwwroot | Out-Null
Copy-Item -Path (Join-Path $dist "*") -Destination $wwwroot -Recurse -Force

Write-Step "Preparing the Rnwood.Dataverse.Data.PowerShell module payload"
if (Test-Path $moduleOutput) { Remove-Item -Recurse -Force $moduleOutput }
New-Item -ItemType Directory -Force -Path $moduleOutput | Out-Null

if (-not [string]::IsNullOrWhiteSpace($ModulePath)) {
    $source = (Resolve-Path -LiteralPath $ModulePath).Path
    if (-not (Test-Path (Join-Path $source "Rnwood.Dataverse.Data.PowerShell.psd1"))) {
        throw "RNWOOD_MODULE_PATH '$source' does not contain Rnwood.Dataverse.Data.PowerShell.psd1."
    }

    Copy-Item -Path (Join-Path $source "*.psd1") -Destination $moduleOutput -Force
    Copy-Item -Path (Join-Path $source "*.psm1") -Destination $moduleOutput -Force
    Copy-Item -Path (Join-Path $source "*.dll") -Destination $moduleOutput -Force
    Copy-Item -Path (Join-Path $source "*.json") -Destination $moduleOutput -Force
    foreach ($optional in @("ValidateVersion.ps1", "buildhelp.hash")) {
        $file = Join-Path $source $optional
        if (Test-Path $file) { Copy-Item $file $moduleOutput -Force }
    }

    $loaderDirectory = Join-Path $moduleOutput "loader/net8.0"
    New-Item -ItemType Directory -Force -Path $loaderDirectory | Out-Null
    $loaderDll = Join-Path $source "loader/net8.0/Rnwood.Dataverse.Data.PowerShell.Loader.dll"
    if (-not (Test-Path $loaderDll)) { throw "The module payload is missing loader/net8.0/Rnwood.Dataverse.Data.PowerShell.Loader.dll." }
    Copy-Item $loaderDll $loaderDirectory -Force

    foreach ($folder in @("cmdlets/net8.0", "runtimes")) {
        $from = Join-Path $source $folder
        if (Test-Path $from) {
            $to = Join-Path $moduleOutput $folder
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null
            Copy-Item -Path $from -Destination $to -Recurse -Force
        }
    }
}
else {
    if ($SkipModuleDownload) {
        throw "No module payload was supplied and -SkipModuleDownload was specified."
    }

    $packageName = "Rnwood.Dataverse.Data.PowerShell.$ModuleVersion.nupkg"
    $nupkg = Join-Path $cache $packageName
    $extracted = Join-Path $cache "Rnwood.Dataverse.Data.PowerShell.$ModuleVersion"

    if (-not (Test-Path $nupkg)) {
        Write-Host "Downloading $packageName from PowerShell Gallery..." -ForegroundColor Gray
        $url = "https://www.powershellgallery.com/api/v2/package/Rnwood.Dataverse.Data.PowerShell/$ModuleVersion"
        Invoke-WebRequest -Uri $url -OutFile $nupkg -UseBasicParsing
    }

    if (-not (Test-Path $extracted)) {
        New-Item -ItemType Directory -Force -Path $extracted | Out-Null
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($nupkg, $extracted)
    }

    # The gallery redirects an unknown version to the latest stable one. Reject a cached
    # package whose manifest does not match the requested version, otherwise a failed
    # download can silently pin an older module under the new version's name.
    $manifestPath = Join-Path $extracted "Rnwood.Dataverse.Data.PowerShell.psd1"
    $manifestVersion = [regex]::Match(
        (Get-Content $manifestPath -Raw),
        '(?m)^\s*ModuleVersion\s*=\s*[''"]([^''"]+)[''"]'
    ).Groups[1].Value
    if ($manifestVersion -ne $ModuleVersion) {
        throw "The cached module $extracted contains version '$manifestVersion' but '$ModuleVersion' was requested. Delete '$nupkg' and '$extracted' and retry."
    }

    Copy-Item -Path (Join-Path $extracted "*.psd1") -Destination $moduleOutput -Force
    Copy-Item -Path (Join-Path $extracted "*.psm1") -Destination $moduleOutput -Force
    Copy-Item -Path (Join-Path $extracted "*.dll") -Destination $moduleOutput -Force
    Copy-Item -Path (Join-Path $extracted "*.json") -Destination $moduleOutput -Force
    foreach ($optional in @("ValidateVersion.ps1", "buildhelp.hash")) {
        $file = Join-Path $extracted $optional
        if (Test-Path $file) { Copy-Item $file $moduleOutput -Force }
    }

    $loaderDirectory = Join-Path $moduleOutput "loader/net8.0"
    New-Item -ItemType Directory -Force -Path $loaderDirectory | Out-Null
    $loaderDll = Join-Path $extracted "loader/net8.0/Rnwood.Dataverse.Data.PowerShell.Loader.dll"
    if (-not (Test-Path $loaderDll)) { throw "The module package is missing loader/net8.0/Rnwood.Dataverse.Data.PowerShell.Loader.dll." }
    Copy-Item $loaderDll $loaderDirectory -Force

    foreach ($folder in @("cmdlets/net8.0", "runtimes")) {
        $from = Join-Path $extracted $folder
        if (Test-Path $from) {
            $to = Join-Path $moduleOutput $folder
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null
            Copy-Item -Path $from -Destination $to -Recurse -Force
        }
    }
}

# Debug symbols and test fixtures only add weight to the worker package.
Get-ChildItem -Path $moduleOutput -Recurse -File -Include *.pdb | Remove-Item -Force -ErrorAction SilentlyContinue
$testData = Join-Path $moduleOutput "TestData"
if (Test-Path $testData) { Remove-Item -Recurse -Force $testData }

Write-Step "Building the ToolBox host-proxy client"
$hostProxyClientProject = Join-Path $root "worker/Rnwood.Dataverse.Data.PowerShell.HostProxy.Client/Rnwood.Dataverse.Data.PowerShell.HostProxy.Client.csproj"
$hostProxyClientOutput = Join-Path $root "worker/Rnwood.Dataverse.Data.PowerShell.HostProxy.Client/bin/Release/net8.0"
dotnet build $hostProxyClientProject -c Release -f net8.0 | Out-Null
if ($LASTEXITCODE -ne 0) { throw "The ToolBox host-proxy client build failed with exit code $LASTEXITCODE." }
$hostProxyClientDir = Join-Path $moduleOutput "hostproxy"
New-Item -ItemType Directory -Force -Path $hostProxyClientDir | Out-Null
Copy-Item (Join-Path $hostProxyClientOutput "Rnwood.Dataverse.Data.PowerShell.HostProxy.Client.dll") $hostProxyClientDir -Force

$manifest = Join-Path $moduleOutput "Rnwood.Dataverse.Data.PowerShell.psd1"
if (-not (Test-Path $manifest)) {
    throw "The module payload is missing Rnwood.Dataverse.Data.PowerShell.psd1."
}
if (-not (Test-Path (Join-Path $moduleOutput "cmdlets/net8.0/Rnwood.Dataverse.Data.PowerShell.Cmdlets.dll"))) {
    throw "The module payload is missing cmdlets/net8.0/Rnwood.Dataverse.Data.PowerShell.Cmdlets.dll."
}

Write-Step "Packing the .NET 10 worker"
dotnet pack $workerProject -c Release -o $workerArtifacts
if ($LASTEXITCODE -ne 0) { throw "dotnet pack failed with exit code $LASTEXITCODE." }

$nupkgs = Get-ChildItem -Path $workerArtifacts -Filter "Rnwood.Dataverse.Data.PowerShell.ToolboxWorker.*.nupkg"
if (-not $nupkgs) { throw "No worker package was produced." }

$package = $nupkgs | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Copy-Item $package.FullName $localFeed -Force

Write-Step "Validating the worker package"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::OpenRead($package.FullName)
try {
    $names = $archive.Entries | ForEach-Object FullName
    foreach ($required in @(
        "tools/net10.0/any/DotnetToolSettings.xml",
        "tools/net10.0/any/Rnwood.Dataverse.Data.PowerShell.ToolboxWorker.dll",
        "tools/net10.0/any/Rnwood.Dataverse.Data.PowerShell.ToolboxWorker.runtimeconfig.json",
        "tools/net10.0/any/module/Rnwood.Dataverse.Data.PowerShell.psd1",
        "tools/net10.0/any/wwwroot/index.html"
    )) {
        if ($names -notcontains $required) {
            throw "The worker package is missing '$required'."
        }
    }
}
finally {
    $archive.Dispose()
}

$sizeMb = [math]::Round($package.Length / 1MB, 1)
Write-Host ""
Write-Host "Worker package: $($package.FullName) ($sizeMb MB)" -ForegroundColor Green
Write-Host "Local feed:     $localFeed" -ForegroundColor Green
Write-Host ""
Write-Host "For a local ToolBox test set:" -ForegroundColor Yellow
Write-Host "  `$env:PPTB_DOTNET_LOCAL_NUGET_FEED = '$localFeed'" -ForegroundColor Yellow
Write-Host "  `$env:PPTB_DEVELOPER_BUILD = '1'" -ForegroundColor Yellow
Write-Host ""


