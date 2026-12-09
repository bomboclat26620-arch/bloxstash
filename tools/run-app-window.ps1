# Runs `npm run dev` in the BloxStash window. QuickEdit is turned off for this window first: with it on, one click
# in the window starts a text selection and Windows pauses every program writing to it (the app would freeze).
$Host.UI.RawUI.WindowTitle = 'BloxStash (close this window or run stop-bloxstash.bat to stop)'
try {
  Add-Type -Namespace BX -Name Con -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern System.IntPtr GetStdHandle(int h);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(System.IntPtr h, out uint m);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(System.IntPtr h, uint m);
'@
  $h = [BX.Con]::GetStdHandle(-10); $m = 0
  if ([BX.Con]::GetConsoleMode($h, [ref]$m)) { [void][BX.Con]::SetConsoleMode($h, (($m -band (-bnot 0x40)) -bor 0x80)) }  # clear QUICK_EDIT, keep EXTENDED_FLAGS
} catch { Write-Host "Could not turn off QuickEdit: $($_.Exception.Message)" }
Set-Location (Split-Path $PSScriptRoot -Parent)
npm run dev
