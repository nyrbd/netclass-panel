# Local seat controller. Invoked by Task Scheduler as SYSTEM.
$ErrorActionPreference='Stop'
$cfg=Get-Content (Join-Path $PSScriptRoot 'config.json') -Raw | ConvertFrom-Json
$sid=[System.Security.Principal.SecurityIdentifier]::new($cfg.sid)
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ClassroomSessions {
 [StructLayout(LayoutKind.Sequential)] struct Session {public int id; public IntPtr name; public int state;}
 [DllImport("Wtsapi32.dll", CharSet=CharSet.Unicode)] static extern bool WTSEnumerateSessionsW(IntPtr h, int reserved, int version, out IntPtr sessions, out int count);
 [DllImport("Wtsapi32.dll", CharSet=CharSet.Unicode)] static extern bool WTSQuerySessionInformationW(IntPtr h, int id, int cls, out IntPtr data, out int bytes);
 [DllImport("Wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr p);
 [DllImport("Wtsapi32.dll")] static extern bool WTSDisconnectSession(IntPtr h,int id,bool wait);
 static string Value(int id,int cls) {IntPtr p;int n;if(!WTSQuerySessionInformationW(IntPtr.Zero,id,cls,out p,out n))return "";try{return Marshal.PtrToStringUni(p) ?? "";}finally{WTSFreeMemory(p);}}
 public static void DisconnectLocal(string user) {
  IntPtr p;int count;if(!WTSEnumerateSessionsW(IntPtr.Zero,0,1,out p,out count))return;
  try{for(int i=0;i<count;i++){var s=(Session)Marshal.PtrToStructure(IntPtr.Add(p,i*Marshal.SizeOf(typeof(Session))),typeof(Session));
   if(s.id!=0 && s.state==0 && String.Equals(Value(s.id,5),user,StringComparison.OrdinalIgnoreCase) && String.Equals(Value(s.id,7),Environment.MachineName,StringComparison.OrdinalIgnoreCase))
     WTSDisconnectSession(IntPtr.Zero,s.id,true);
  }}finally{WTSFreeMemory(p);}
 }
}
'@
$clock=[Diagnostics.Stopwatch]::StartNew()
$end=0
function Set-SeatState([bool]$allow){
 $account=Get-LocalUser -SID $sid
 if($allow){if(-not $account.Enabled){Enable-LocalUser -SID $sid}}
 else{if($account.Enabled){Disable-LocalUser -SID $sid};[ClassroomSessions]::DisconnectLocal($account.Name)}
}
# Report the preferred IPv4 interface on the default route. An access port's
# untagged VLAN cannot be discovered from its IPv4 address.
function Get-SeatNetwork {
 $routes = Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -ErrorAction Stop |
   Sort-Object { [int]$_.RouteMetric + [int]$_.InterfaceMetric }
 foreach ($route in $routes) {
   $address = Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $route.InterfaceIndex -ErrorAction SilentlyContinue |
     Where-Object { $_.AddressState -eq 'Preferred' -and -not $_.SkipAsSource } |
     Select-Object -First 1
   if (-not $address) { continue }
   $isDhcp = $null
   if ($address.PrefixOrigin -eq 'Dhcp') { $isDhcp = $true }
   if ($address.PrefixOrigin -eq 'Manual') { $isDhcp = $false }
   $vlan = $null
   $property = Get-NetAdapterAdvancedProperty -Name $address.InterfaceAlias -RegistryKeyword 'VlanID' -ErrorAction SilentlyContinue
   if ($property) {
     $tag = 0
     if ([int]::TryParse([string]($property.RegistryValue | Select-Object -First 1), [ref]$tag) -and $tag -ge 1 -and $tag -le 4094) { $vlan = $tag }
   }
   return @{ip=$address.IPAddress; gateway=$route.NextHop; dhcp=$isDhcp; vlan=$vlan}
 }
}
$nextNetworkRead = 0
$network = $null
while($true){
 Set-SeatState ($clock.Elapsed.TotalSeconds -lt $end)
 try{
  $os=Get-CimInstance Win32_OperatingSystem
  $vol=Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='"+$env:SystemDrive+"'")
  $data=@{disk=[math]::Round(100*(1-$vol.FreeSpace/$vol.Size),1);ram=[math]::Round(100*(1-$os.FreePhysicalMemory/$os.TotalVisibleMemorySize),1)}
  if ($clock.Elapsed.TotalSeconds -ge $nextNetworkRead) {
    try { $network = Get-SeatNetwork } catch { $network = $null }
    $nextNetworkRead = $clock.Elapsed.TotalSeconds + 12
  }
  if ($network) { $data.network = $network }
  $start=$clock.Elapsed.TotalSeconds
  $r=Invoke-RestMethod -Method Post -Uri ($cfg.server+'/api/agent') -Headers @{Authorization=('Bearer '+$cfg.token)} -ContentType application/json -Body ($data|ConvertTo-Json) -TimeoutSec 4
  $end=$start+[math]::Max(0,[long]$r.until_ts-[long]$r.now)
 }catch{ # The cached lease remains valid only until its original monotonic deadline.
 }
 Set-SeatState ($clock.Elapsed.TotalSeconds -lt $end)
 Start-Sleep -Seconds 3
}
