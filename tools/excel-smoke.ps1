<#
.SYNOPSIS
    Real-Excel smoke test: host registration and launch only.

.DESCRIPTION
    Runs on Windows with desktop Excel installed. It verifies the parts that can
    be checked without UI automation:

      1. Excel is installed and new enough for ExcelApi 1.7.
      2. manifest.xml validates.
      3. The add-in registers under HKCU\...\Wef\Developer and reads back.
      4. The launcher produces a starter workbook whose reference matches.
      5. The bridge starts against the offline mock and reports connected.
      6. Excel opens the starter workbook (window title check).

    It does NOT click through the task pane. Ribbon button, plan review, apply,
    undo, and drift checks remain the manual steps in docs/DEVELOPMENT.md.

    Safety: refuses to run while any Excel process is open, because the add-in
    registration is only read at Excel start and because cleanup must not close
    someone else's workbooks.

.PARAMETER BridgePort
    Port for the test bridge. Default 3017. Must be free.

.PARAMETER MockPort
    Port for tools/mock-opencode.mjs. Default 28894. Must be free.

.PARAMETER LaunchWaitSeconds
    How long to wait for an Excel window with the starter workbook title.

.PARAMETER KeepRegistered
    Leave the add-in registered for later manual testing.

.PARAMETER KeepExcelOpen
    Leave Excel open after the run (for manual follow-up).

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File tools/excel-smoke.ps1

.EXAMPLE
    npm run smoke:excel
#>
[CmdletBinding()]
param(
    [int]$BridgePort = 3017,
    [int]$MockPort = 28894,
    [int]$LaunchWaitSeconds = 30,
    [int]$BridgeWaitSeconds = 90,
    [int]$MinimumMajorVersion = 16,
    [switch]$KeepRegistered,
    [switch]$KeepExcelOpen
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$manifestPath = Join-Path $root "manifest.xml"
$line = "------------------------------------------------------------"

$script:checks = 0
$script:failures = 0

function Write-Step([string]$Text) {
    Write-Host ""
    Write-Host $line
    Write-Host "  $Text"
    Write-Host $line
}

function Add-Check([string]$Name, [bool]$Condition, [string]$Detail = "") {
    $script:checks = $script:checks + 1
    if ($Condition) {
        Write-Host "  PASS  $Name"
    }
    else {
        $script:failures = $script:failures + 1
        Write-Host "  FAIL  $Name"
        if ($Detail) { Write-Host "        $Detail" }
    }
}

function Add-Info([string]$Text) {
    Write-Host "        $Text"
}

function Test-PortInUse([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $client.Connect("127.0.0.1", $Port)
        return $true
    }
    catch {
        return $false
    }
    finally {
        $client.Dispose()
    }
}

function Wait-Port([int]$Port, [int]$TimeoutSeconds) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-PortInUse $Port) { return $true }
        Start-Sleep -Milliseconds 300
    }
    return $false
}

function Get-ExcelInfo {
    $candidates = @()
    $clickToRun = "HKLM:\SOFTWARE\Microsoft\Office\ClickToRun\Configuration"
    if (Test-Path $clickToRun) {
        $config = Get-ItemProperty -Path $clickToRun
        if ($config.InstallationPath) {
            $candidates += (Join-Path $config.InstallationPath "Office16\EXCEL.EXE")
            $candidates += (Join-Path $config.InstallationPath "EXCEL.EXE")
        }
    }
    $candidates += (Join-Path $env:ProgramFiles "Microsoft Office\root\Office16\EXCEL.EXE")
    if (${env:ProgramFiles(x86)}) {
        $candidates += (Join-Path ${env:ProgramFiles(x86)} "Microsoft Office\root\Office16\EXCEL.EXE")
    }
    $candidates += (Join-Path $env:ProgramFiles "Microsoft Office\Office16\EXCEL.EXE")
    if (${env:ProgramFiles(x86)}) {
        $candidates += (Join-Path ${env:ProgramFiles(x86)} "Microsoft Office\Office16\EXCEL.EXE")
    }

    $platform = "unknown"
    if (Test-Path $clickToRun) {
        $config = Get-ItemProperty -Path $clickToRun
        if ($config.Platform) { $platform = [string]$config.Platform }
    }

    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path $candidate)) {
            $file = Get-Item $candidate
            $raw = [string]$file.VersionInfo.FileVersion
            $version = "unknown"
            $match = [regex]::Match($raw, '^(\d+\.\d+\.\d+\.\d+)')
            if ($match.Success) { $version = $match.Groups[1].Value }
            if ($platform -eq "unknown" -and $candidate -like "*Program Files (x86)*") { $platform = "x86" }
            return [pscustomobject]@{ Path = $candidate; Version = $version; Platform = $platform }
        }
    }
    return $null
}

function Get-BridgeStatus([int]$Port) {
    $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if (-not $curl) { return $null }
    $raw = & $curl.Source "-sk" "--max-time" "5" "https://localhost:$Port/api/status"
    if (-not $raw) { return $null }
    try { return ($raw | Out-String | ConvertFrom-Json) } catch { return $null }
}

$started = @{
    Bridge      = $null
    Mock        = $null
    Registered  = $false
    ExcelExisted = $false
    LogDirectory = $null
}

try {
    # ---------------------------------------------------------------- 1. host
    Write-Step "1. Host inventory"

    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
    if ($os) { Add-Info ("OS: " + $os.Caption + " " + $os.Version) }
    Add-Info ("Node: " + (& node --version))
    Add-Info ("PowerShell: " + $PSVersionTable.PSVersion.ToString())

    $excel = Get-ExcelInfo
    Add-Check "Excel is installed" ($null -ne $excel) "No EXCEL.EXE found under Program Files, Office16, or ClickToRun."
    if (-not $excel) { throw "Excel is required for this smoke test." }

    Add-Info ("Excel: " + $excel.Path)
    Add-Info ("Version: " + $excel.Version + " (" + $excel.Platform + ")")

    $major = 0
    $majorMatch = [regex]::Match($excel.Version, '^(\d+)')
    if ($majorMatch.Success) { $major = [int]$majorMatch.Groups[1].Value }
    Add-Check ("Excel major version is at least " + $MinimumMajorVersion + " (ExcelApi 1.7)") ($major -ge $MinimumMajorVersion) ("Found " + $excel.Version)

    # ------------------------------------------------------------- 2. preflight
    Write-Step "2. Preflight"

    $existingExcel = @(Get-Process -Name EXCEL -ErrorAction SilentlyContinue)
    $started.ExcelExisted = $existingExcel.Count -gt 0
    Add-Check "no Excel process is already running" (-not $started.ExcelExisted) "Close every Excel window (registration is read only at Excel start), then rerun."

    Add-Check ("bridge port " + $BridgePort + " is free") (-not (Test-PortInUse $BridgePort)) "Stop the running bridge (npm run dev) or pass -BridgePort."
    Add-Check ("mock port " + $MockPort + " is free") (-not (Test-PortInUse $MockPort)) "Stop the process using this port or pass -MockPort."

    $logBase = $env:RUNNER_TEMP
    if (-not $logBase) { $logBase = $env:TEMP }
    $started.LogDirectory = Join-Path $logBase "excel-smoke-logs"
    New-Item -ItemType Directory -Path $started.LogDirectory -Force | Out-Null
    Add-Info ("Logs: " + $started.LogDirectory)

    if ($script:failures -gt 0) {
        throw "Preflight failed. Nothing was registered or launched."
    }

    # -------------------------------------------------------------- 3. manifest
    Write-Step "3. Manifest"

    $manifestText = Get-Content -Path $manifestPath -Raw
    $idMatch = [regex]::Match($manifestText, '<Id>\s*([^<]+?)\s*</Id>')
    $versionMatch = [regex]::Match($manifestText, '<Version>\s*([^<]+?)\s*</Version>')
    $addinId = $null
    $addinVersion = $null
    if ($idMatch.Success) { $addinId = $idMatch.Groups[1].Value }
    if ($versionMatch.Success) { $addinVersion = $versionMatch.Groups[1].Value }
    Add-Check "manifest declares an add-in id" ([bool]$addinId) $idMatch.Value
    Add-Check "manifest declares a version" ([bool]$addinVersion) $versionMatch.Value

    $validateOutput = & npm run validate 2>&1
    $validateCode = $LASTEXITCODE
    Add-Check "manifest validates" ($validateCode -eq 0) (($validateOutput | Select-Object -Last 6) -join [Environment]::NewLine)

    if (-not $addinId) { throw "manifest.xml has no usable Id." }

    # ------------------------------------------------------------ 4. register
    Write-Step "4. Register the add-in"

    $wefKey = "HKCU:\Software\Microsoft\Office\16.0\Wef\Developer"
    $priorValue = $null
    if (Test-Path $wefKey) {
        try { $priorValue = (Get-ItemProperty -Path $wefKey -Name $addinId -ErrorAction Stop).$addinId } catch { $priorValue = $null }
    }
    else {
        New-Item -Path $wefKey -Force | Out-Null
    }

    New-ItemProperty -Path $wefKey -Name $addinId -Value $manifestPath -PropertyType String -Force | Out-Null
    $started.Registered = ($null -eq $priorValue) -or ($priorValue -ne $manifestPath)

    $readBack = (Get-ItemProperty -Path $wefKey -Name $addinId).$addinId
    Add-Check "registration points at manifest.xml" ($readBack -eq $manifestPath) ("Registered value: " + $readBack)
    Add-Info ("Add-in id: " + $addinId + " v" + $addinVersion)

    # ------------------------------------------------------------- 5. workbook
    Write-Step "5. Starter workbook"

    $prepareRaw = & node (Join-Path $root "tools\start.mjs") "--prepare-starter"
    $prepareCode = $LASTEXITCODE
    $prepared = $null
    try { $prepared = ($prepareRaw | Out-String).Trim() | ConvertFrom-Json } catch { $prepared = $null }

    $workbook = $null
    if ($prepared -and $prepared.ok) { $workbook = $prepared.path }
    Add-Check "launcher prepared the starter workbook" ($prepareCode -eq 0 -and $workbook -and (Test-Path $workbook)) ($prepareRaw | Out-String)
    if ($workbook) { Add-Info ("Workbook: " + $workbook) }

    # ------------------------------------------------------- 6. bridge + mock
    Write-Step "6. Bridge and offline OpenCode"

    $mockPassword = "smoke-" + [guid]::NewGuid().ToString("N").Substring(0, 10)
    $workspace = Join-Path $started.LogDirectory "workspace"
    New-Item -ItemType Directory -Path $workspace -Force | Out-Null

    $savedEnv = @{}
    function Set-ProcessEnvironment([hashtable]$Values) {
        foreach ($key in $Values.Keys) {
            if (-not $script:savedEnv.ContainsKey($key)) {
                $script:savedEnv[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
            }
            [Environment]::SetEnvironmentVariable($key, [string]$Values[$key], "Process")
        }
    }
    function Restore-ProcessEnvironment {
        foreach ($key in $script:savedEnv.Keys) {
            [Environment]::SetEnvironmentVariable($key, $script:savedEnv[$key], "Process")
        }
        $script:savedEnv = @{}
    }

    $nodePath = (Get-Command node).Source
    $mockOut = Join-Path $started.LogDirectory "mock.log"
    $mockErr = Join-Path $started.LogDirectory "mock.err.log"
    $mockScript = Join-Path $root "tools\mock-opencode.mjs"
    Set-ProcessEnvironment @{ PORT = $MockPort; MOCK_PASSWORD = $mockPassword; MOCK_DELAY = "20" }
    try {
        $started.Mock = Start-Process -FilePath $nodePath `
            -ArgumentList @('"' + $mockScript + '"') `
            -WorkingDirectory $root -PassThru -WindowStyle Hidden `
            -RedirectStandardOutput $mockOut -RedirectStandardError $mockErr
    }
    finally {
        Restore-ProcessEnvironment
    }
    Add-Check ("mock OpenCode started on " + $MockPort) (Wait-Port $MockPort 15) (Get-Content $mockErr -Raw -ErrorAction SilentlyContinue)

    $bridgeOut = Join-Path $started.LogDirectory "bridge.log"
    $bridgeErr = Join-Path $started.LogDirectory "bridge.err.log"
    $bridgeScript = Join-Path $root "bridge\server.mjs"
    Set-ProcessEnvironment @{
        PORT = $BridgePort
        OPENCODE_SERVICE_URL = ("http://127.0.0.1:" + $MockPort)
        OPENCODE_SERVICE_PASSWORD = $mockPassword
        OPENCODE_OFFICE_WORKSPACE = $workspace
        AUDIT_CONTENT = "metadata"
        BRIDGE_API_TOKEN = "excel-smoke-token"
    }
    try {
        $started.Bridge = Start-Process -FilePath $nodePath `
            -ArgumentList @('"' + $bridgeScript + '"') `
            -WorkingDirectory $root -PassThru -WindowStyle Hidden `
            -RedirectStandardOutput $bridgeOut -RedirectStandardError $bridgeErr
    }
    finally {
        Restore-ProcessEnvironment
    }

    $status = $null
    $deadline = (Get-Date).AddSeconds($BridgeWaitSeconds)
    while ((Get-Date) -lt $deadline) {
        $status = Get-BridgeStatus $BridgePort
        if ($status -and $status.connected) { break }
        Start-Sleep -Milliseconds 500
    }
    Add-Check "bridge answers /api/status" ($null -ne $status) "No HTTPS response on port $BridgePort."
    Add-Check "bridge reports a connected OpenCode service" ([bool]($status -and $status.connected)) (($status | ConvertTo-Json -Compress) + " " + (Get-Content $bridgeErr -Raw -ErrorAction SilentlyContinue))
    if ($status -and $status.workspace) { Add-Info ("Bridge workspace: " + $status.workspace) }

    # --------------------------------------------------------------- 7. Excel
    Write-Step "7. Launch Excel"

    if ($workbook) {
        $workbookName = [System.IO.Path]::GetFileNameWithoutExtension($workbook)
        $titleToken = ($workbookName -split "-")[0].Trim()
        Start-Process -FilePath $excel.Path -ArgumentList ('"' + $workbook + '"') | Out-Null

        $windowTitle = ""
        $deadline = (Get-Date).AddSeconds($LaunchWaitSeconds)
        while ((Get-Date) -lt $deadline) {
            $window = Get-Process -Name EXCEL -ErrorAction SilentlyContinue |
                Where-Object { $_.MainWindowTitle } |
                Select-Object -First 1
            if ($window) {
                $windowTitle = $window.MainWindowTitle
                if ($windowTitle -like ("*" + $titleToken + "*")) { break }
            }
            Start-Sleep -Milliseconds 500
        }

        $excelNow = @(Get-Process -Name EXCEL -ErrorAction SilentlyContinue)
        Add-Check "Excel is running" ($excelNow.Count -gt 0) "EXCEL.EXE exited during launch."
        Add-Check "Excel opened the starter workbook" ($windowTitle -like ("*" + $titleToken + "*")) ("Expected a window title containing '" + $titleToken + "'; last title was '" + $windowTitle + "'. An empty or 'Opening' title usually means Session 0 or a blocked add-in.")
        if ($windowTitle) { Add-Info ("Window: " + $windowTitle) }
    }
}
catch {
    $script:failures = $script:failures + 1
    Write-Host ""
    Write-Host "  ERROR  $($_.Exception.Message)"
}
finally {
    Write-Step "8. Cleanup"

    if (-not $KeepExcelOpen) {
        $excelProcesses = @(Get-Process -Name EXCEL -ErrorAction SilentlyContinue)
        if ($excelProcesses.Count -gt 0 -and -not $started.ExcelExisted) {
            $excelProcesses | Stop-Process -Force -ErrorAction SilentlyContinue
            Write-Host "  closed Excel"
        }
    }
    else {
        Write-Host "  Excel left open (-KeepExcelOpen)"
    }

    foreach ($name in @("Bridge", "Mock")) {
        $process = $started[$name]
        if ($process -and -not $process.HasExited) {
            Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
            Write-Host ("  stopped " + $name.ToLower() + " (pid " + $process.Id + ")")
        }
    }

    if ($started.Registered -and -not $KeepRegistered) {
        try {
            Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Office\16.0\Wef\Developer" -Name $addinId -ErrorAction Stop
            Write-Host "  removed the add-in registration"
        }
        catch {
            Write-Host "  could not remove the add-in registration: $($_.Exception.Message)"
        }
    }
    elseif ($KeepRegistered) {
        Write-Host "  registration kept (-KeepRegistered)"
    }

    if ($started.LogDirectory -and $script:failures -gt 0) {
        $bridgeErr = Join-Path $started.LogDirectory "bridge.err.log"
        if (Test-Path $bridgeErr) {
            Write-Host ""
            Write-Host "  bridge stderr (tail):"
            Get-Content $bridgeErr -Tail 20 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host ("    " + $_) }
        }
    }

    Write-Host ""
    Write-Host ("  " + ($script:checks - $script:failures) + "/" + $script:checks + " checks passed")
    Write-Host "  Scope: host registration and launch only. Pane behavior remains manual."
    Write-Host "  See docs/DEVELOPMENT.md#manual-excel-smoke-test."
}

if ($script:failures -gt 0) { exit 1 }
exit 0
