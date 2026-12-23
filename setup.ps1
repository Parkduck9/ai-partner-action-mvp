param([switch]$InstallOnly)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$homeDir = Join-Path $PSScriptRoot '.local-visor'
$baseUrl = 'http://127.0.0.1:18766'
function Get-GameStatus {
    try { (Invoke-RestMethod "$baseUrl/ready" -TimeoutSec 2).doodleVisor }
    catch { return $null }
}
function Get-LocalDigest($Path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($Path)
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose(); $sha.Dispose() }
}
function Get-VerifiedFile($Name, $Url, $Hash) {
    $file = Join-Path $homeDir $Name
    if ((Test-Path -LiteralPath $file) -and (Get-LocalDigest $file) -eq $Hash) { return }
    Write-Host "Downloading $Name ..."
    $temp = "$file.partial"
    & "$env:SystemRoot\System32\curl.exe" --fail --location --retry 3 --connect-timeout 20 --proto '=https' --output $temp $Url
    if ($LASTEXITCODE -ne 0) { throw "Download failed: $Url" }
    if ((Get-LocalDigest $temp) -ne $Hash) { throw "Checksum mismatch: $Name" }
    Move-Item -LiteralPath $temp -Destination $file -Force
}
try {
    if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -and $env:PROCESSOR_ARCHITEW6432 -ne 'AMD64') { throw 'Windows x64 required.' }
    if (!$InstallOnly -and (Get-GameStatus) -eq 'ready') { Start-Process $baseUrl; exit 0 }
    [IO.Directory]::CreateDirectory($homeDir) | Out-Null
    Write-Host 'Checking Doodle Visor files ...'
    Get-VerifiedFile 'node.exe' 'https://nodejs.org/dist/v24.24.0/win-x64/node.exe' '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
    Get-VerifiedFile 'cpu-b13645.zip' 'https://github.com/ggml-org/llama.cpp/releases/download/b13645/llama-b13645-bin-win-cpu-x64.zip' '6445cb7fa04b6ecb5011a8bd2496a8b7bf9aa6d315920fdc7a3c08e4f729a147'
    Get-VerifiedFile 'small.gguf' 'https://huggingface.co/bartowski/Qwen2.5-0.5B-Instruct-GGUF/resolve/41ba88dbac95fed2528c92514c131d73eb5a174b/Qwen2.5-0.5B-Instruct-Q4_K_M.gguf' '6eb923e7d26e9cea28811e1a8e852009b21242fb157b26149d3b188f3a8c8653'
    $runtime = Join-Path $homeDir 'cpu-b13645'
    $engine = Join-Path $runtime 'llama-server.exe'
    if (!(Test-Path -LiteralPath $engine) -or !(Test-Path -LiteralPath "$runtime\.complete")) {
        Expand-Archive -LiteralPath "$homeDir\cpu-b13645.zip" -DestinationPath $runtime -Force
        if (!(Test-Path -LiteralPath $engine)) { throw 'Missing llama-server.exe' }
        [IO.File]::WriteAllText("$runtime\.complete",'ok')
    }
    $missing = @('msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll') | Where-Object {
        !(Test-Path -LiteralPath "$env:SystemRoot\System32\$_")
    }
    if ($missing) {
        Write-Host 'Microsoft Visual C++ x64 runtime required. Follow the installer prompts.'
        $vc = Join-Path $homeDir 'vc_redist.x64.exe'
        & "$env:SystemRoot\System32\curl.exe" --fail --location --retry 3 --proto '=https' --output $vc 'https://aka.ms/vs/17/release/vc_redist.x64.exe'
        if ($LASTEXITCODE -ne 0) { throw 'Microsoft runtime download failed.' }
        $signature = Get-AuthenticodeSignature -LiteralPath $vc
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'Microsoft Corporation') {
            throw 'Microsoft signature check failed.'
        }
        $installer = Start-Process -FilePath $vc -ArgumentList '/install /norestart' -Wait -PassThru
        if ($installer.ExitCode -eq 3010) { throw 'Restart Windows and run again.' }
        if ($installer.ExitCode -ne 0) { throw 'Microsoft runtime installation did not complete.' }
    }
    if ($InstallOnly) { exit 0 }
    Write-Host 'Starting local AI ...'
    $proc = Start-Process -FilePath "$homeDir\node.exe" -ArgumentList 'visor.cjs' -WorkingDirectory $PSScriptRoot -NoNewWindow -PassThru
    for ($i=0; $i -lt 90; $i++) {
        if ($proc.HasExited) { throw 'Startup failed. Check ports 18765 and 18766 and Visual C++ x64 runtime.' }
        if ((Get-GameStatus) -eq 'ready') {
            Write-Host 'Game ready. Keep this window open. Press Ctrl+C to stop.'
            Start-Process "$baseUrl/"
            $proc.WaitForExit()
            exit 0
        }
        Start-Sleep -Milliseconds 500
    }
    if (!$proc.HasExited) { $proc.Kill() }
    throw 'AI startup timed out.'
} catch {
    Write-Host $_ -ForegroundColor Red
    exit 1
}
