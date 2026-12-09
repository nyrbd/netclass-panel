# Run in 64-bit Windows PowerShell as an administrator on the managed PC.
#Requires -RunAsAdministrator
#Requires -Version 5.1
param([Parameter(Mandatory)][uri]$Server, [Parameter(Mandatory)][string]$CaFile)
$ErrorActionPreference='Stop'
if ($Server.Scheme -ne 'https') {throw 'HTTPS required'}
$name='NetClassSeat'
if (Get-LocalUser -Name $name -ErrorAction SilentlyContinue) {throw 'NetClassSeat exists. Setup only creates a new dedicated account.'}
$destination=Join-Path $env:ProgramFiles 'NetClass-Agent'
if (Test-Path $destination) {throw 'Agent directory already exists'}
if (Get-ScheduledTask -TaskName NetClassSeatGuard -ErrorAction SilentlyContinue) {throw 'Task name already in use'}
$ca=Get-Item -LiteralPath $CaFile
Write-Host 'Verify that this is your own classroom CA. Certificate fingerprint:'
Get-FileHash -Algorithm SHA256 -LiteralPath $ca.FullName | Format-List
if ((Read-Host 'Trust this classroom CA on this PC? Type YES') -cne 'YES') {return}
$credential=Read-Host 'Paste the PC enrollment code' -AsSecureString
$token=[Net.NetworkCredential]::new('',$credential).Password.Trim()
if ($token -notmatch '^[A-Za-z0-9_-]{25,60}$') {throw 'Invalid enrollment code'}
$password=Read-Host 'Choose the local NetClassSeat sign-in password' -AsSecureString
$rootCert=Import-Certificate -FilePath $ca.FullName -CertStoreLocation Cert:\LocalMachine\Root
New-Item -ItemType Directory -Path $destination | Out-Null
& icacls.exe $destination /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) {throw 'Could not protect the agent directory'}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Seat-Agent.ps1') -Destination $destination
$acct=New-LocalUser -Name $name -Password $password -Disabled -Description 'NetClass managed classroom seat'
$users=Get-LocalGroup -SID 'S-1-5-32-545'
if (-not (Get-LocalGroupMember $users | Where-Object {$_.SID -eq $acct.SID})) {Add-LocalGroupMember -Group $users -Member $acct}
@{server=$Server.GetLeftPart([UriPartial]::Authority);token=$token;sid=$acct.SID.Value;ca=$rootCert.Thumbprint} | ConvertTo-Json | Set-Content (Join-Path $destination 'config.json') -Encoding UTF8
$script=Join-Path $destination 'Seat-Agent.ps1'
$exe=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action=New-ScheduledTaskAction -Execute $exe -Argument ('-NoProfile -ExecutionPolicy RemoteSigned -File "'+$script+'"')
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
Unblock-File -LiteralPath $script
Register-ScheduledTask -TaskName NetClassSeatGuard -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Settings $settings -User 'SYSTEM' -RunLevel Highest | Out-Null
Start-ScheduledTask -TaskName NetClassSeatGuard
Write-Host 'Seat guard installed. Grant time in NetClass, then sign in as .\NetClassSeat.'
