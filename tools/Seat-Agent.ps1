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
while($true){
 Set-SeatState ($clock.Elapsed.TotalSeconds -lt $end)
 try{
  $os=Get-CimInstance Win32_OperatingSystem
  $vol=Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='"+$env:SystemDrive+"'")
  $data=@{disk=[math]::Round(100*(1-$vol.FreeSpace/$vol.Size),1);ram=[math]::Round(100*(1-$os.FreePhysicalMemory/$os.TotalVisibleMemorySize),1)}
  $start=$clock.Elapsed.TotalSeconds
  $r=Invoke-RestMethod -Method Post -Uri ($cfg.server+'/api/agent') -Headers @{Authorization=('Bearer '+$cfg.token)} -ContentType application/json -Body ($data|ConvertTo-Json) -TimeoutSec 4
  $end=$start+[math]::Max(0,[long]$r.until_ts-[long]$r.now)
 }catch{ # The cached lease remains valid only until its original monotonic deadline.
 }
 Set-SeatState ($clock.Elapsed.TotalSeconds -lt $end)
 Start-Sleep -Seconds 3
}
