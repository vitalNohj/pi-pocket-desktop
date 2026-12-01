# Transparency on Windows builds before 22H2 (src/main/window/windows-blur.ts), in the installed app.
# Windows Server 2022 is build 20348, so it takes the same blur-behind path as Windows 10.
# It installs the app, turns Transparency on and off, resizes, drags, maximizes, minimizes, and restores the window,
# checks the restart row and the crash guard, and saves screenshots over a striped wallpaper to -Out.
param(
    [Parameter(Mandatory)] [string] $Artifacts,
    [Parameter(Mandatory)] [string] $Out
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$build = [int](Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').CurrentBuild
Write-Host "Windows build $build ($([System.Environment]::OSVersion.VersionString))"
if ($build -ge 22621) { throw "Build $build uses the backdrop material, not the Windows 10 path this test is for." }

Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Win {
    public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool SystemParametersInfo(uint action, uint param, string value, uint flags);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

    // The app's largest visible top-level window: the main window.
    public static IntPtr MainWindow(int pid) {
        IntPtr best = IntPtr.Zero; long area = 0;
        EnumWindows((hwnd, l) => {
            uint owner; GetWindowThreadProcessId(hwnd, out owner);
            if (owner != pid || !IsWindowVisible(hwnd)) return true;
            RECT r; GetWindowRect(hwnd, out r);
            long a = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
            if (a > area) { area = a; best = hwnd; }
            return true;
        }, IntPtr.Zero);
        return best;
    }
    public static string Title(IntPtr hwnd) { var b = new StringBuilder(256); GetWindowText(hwnd, b, 256); return b.ToString(); }
}
'@

# A wallpaper of wide red and blue stripes: through the window they stay red and blue, even blurred.
$wallpaper = Join-Path $Out 'stripes.bmp'
$bitmap = New-Object System.Drawing.Bitmap 1920, 1080
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$red = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(220, 40, 40))
$blue = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(40, 40, 220))
for ($x = 0; $x -lt 1920; $x += 160) {
    $graphics.FillRectangle($red, $x, 0, 80, 1080)
    $graphics.FillRectangle($blue, $x + 80, 0, 80, 1080)
}
$bitmap.Save($wallpaper, [System.Drawing.Imaging.ImageFormat]::Bmp)
$graphics.Dispose(); $bitmap.Dispose()
[void][Win]::SystemParametersInfo(20, 0, $wallpaper, 3) # SPI_SETDESKWALLPAPER, update and broadcast

$root = Join-Path $env:RUNNER_TEMP "pi-pocket-transparency-$([Guid]::NewGuid().ToString('N'))"
$install = Join-Path $root 'Pi Pocket'
$env:PI_POCKET_GUI_USER_DATA = Join-Path $root 'desktop'
$configPath = Join-Path $env:PI_POCKET_GUI_USER_DATA 'config.json'
$log = Join-Path $env:PI_POCKET_GUI_USER_DATA 'diagnostics.log'
$marker = Join-Path $env:PI_POCKET_GUI_USER_DATA 'transparency-pending'
$devToolsPort = 19334
$driver = Join-Path $PSScriptRoot 'windows-transparency.mjs'
New-Item -ItemType Directory -Path $env:PI_POCKET_GUI_USER_DATA | Out-Null

function Write-Config([bool] $translucent) {
    # Another server, at an address with nothing on it: the window shows Desktop Settings and starts nothing.
    @{
        server = @{ mode = 'remote'; url = 'http://127.0.0.1:9' }
        appearance = @{ translucent = $translucent; opacity = 40 }
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $configPath -Encoding utf8
}

function Drive([string[]] $arguments) {
    $output = node $driver $devToolsPort @arguments
    if ($LASTEXITCODE -ne 0) { throw "Driver failed: $arguments" }
    return $output
}

function Get-State { return (Drive @('state')) | ConvertFrom-Json }

$script:app = $null
function Start-App([switch] $AfterCrash) {
    # Each stop here is a kill. Only the crash guard's own check keeps the file that a kill can leave.
    if (-not $AfterCrash) { Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue }
    $script:app = Start-Process -FilePath (Join-Path $install 'pi-pocket-gui.exe') -ArgumentList "--remote-debugging-port=$devToolsPort" -WorkingDirectory $root -PassThru
    $state = Get-State
    $end = (Get-Date).AddSeconds(30)
    do {
        Start-Sleep -Milliseconds 500
        $script:hwnd = [Win]::MainWindow($script:app.Id)
    } while ($script:hwnd -eq [IntPtr]::Zero -and (Get-Date) -lt $end)
    if ($script:hwnd -eq [IntPtr]::Zero) { throw 'The app showed no window.' }
    [void][Win]::ShowWindow($script:hwnd, 9)
    [void][Win]::SetWindowPos($script:hwnd, [IntPtr]::Zero, 60, 40, 900, 640, 0x0044) # SWP_NOZORDER | SWP_SHOWWINDOW
    [void][Win]::SetForegroundWindow($script:hwnd)
    Drive @('scroll') | Out-Null
    Start-Sleep -Seconds 1
    return $state
}

function Stop-App {
    if ($script:app -ne $null -and -not $script:app.HasExited) {
        Stop-Process -Id $script:app.Id -Force
        $script:app.WaitForExit(15000) | Out-Null
    }
    Get-Process -Name 'pi-pocket-gui' -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 2
}

function Assert-Running([string] $when) {
    if ($script:app.HasExited) { throw "The app exited $when (code $($script:app.ExitCode))." }
}

# A screenshot of the screen, and how much the red and blue stripes show in the window's empty middle.
function Shoot([string] $name) {
    Start-Sleep -Milliseconds 1500
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $shot = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $g = [System.Drawing.Graphics]::FromImage($shot)
    $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $g.Dispose()
    $shot.Save((Join-Path $Out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $r = New-Object Win+RECT
    [void][Win]::GetWindowRect($script:hwnd, [ref] $r)
    # A row near the bottom, right of the side bar: the page's ground, between and under the cards.
    $y = [Math]::Min($r.Bottom - 24, $bounds.Height - 1)
    $values = @()
    for ($x = $r.Left + 300; $x -lt [Math]::Min($r.Right - 30, $bounds.Width); $x += 4) {
        $p = $shot.GetPixel($x, $y)
        $values += ($p.R - $p.B)
    }
    $shot.Dispose()
    $mean = ($values | Measure-Object -Average).Average
    $spread = [Math]::Sqrt((($values | ForEach-Object { ($_ - $mean) * ($_ - $mean) }) | Measure-Object -Average).Average)
    $reds = @($values | Where-Object { $_ -gt 25 }).Count
    $blues = @($values | Where-Object { $_ -lt -25 }).Count
    $result = [pscustomobject]@{ name = $name; window = "$($r.Left),$($r.Top),$($r.Right),$($r.Bottom)"; samples = $values.Count; spread = [Math]::Round($spread, 1); reds = $reds; blues = $blues }
    Write-Host ($result | ConvertTo-Json -Compress)
    return $result
}

function Assert-SeeThrough($shot) {
    if ($shot.spread -lt 20 -or $shot.reds -lt 5 -or $shot.blues -lt 5) { throw "$($shot.name): the desktop does not show through the window." }
}

function Assert-Solid($shot) {
    # Pi Pocket's colors vary a little across cards and ground; the stripes do not show through.
    if ($shot.reds -ge 5 -and $shot.blues -ge 5) { throw "$($shot.name): the window is not solid." }
}

Add-Type -AssemblyName System.Windows.Forms
$setup = @(Get-ChildItem -LiteralPath $Artifacts -Filter 'pi-pocket-gui-win-*.exe' -File)
if ($setup.Count -ne 1) { throw "Expected one Windows installer, found $($setup.Count)." }

try {
    $setupProcess = Start-Process -FilePath $setup[0].FullName -ArgumentList '/S', '--currentuser', "/D=$install" -Wait -PassThru
    if ($setupProcess.ExitCode -ne 0) { throw "Setup exited with $($setupProcess.ExitCode)." }

    # The installer carries koffi's compiled part for both Windows architectures, outside the asar archive.
    foreach ($arch in 'win32_x64', 'win32_arm64') {
        $node = Join-Path $install "resources\app.asar.unpacked\node_modules\koffi\build\koffi\$arch\koffi.node"
        if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { throw "The installed app has no $arch koffi.node." }
    }
    Write-Host 'The installed app carries koffi for x64 and arm64.'

    # 1. Transparency on at start: the window is made see-through, and the blur turns on.
    Write-Config $true
    $state = Start-App
    Write-Host ($state | ConvertTo-Json -Compress)
    if ($state.label -ne 'Transparency') { throw "The setting is labelled '$($state.label)'." }
    if ($state.windowsPath -ne 'blur-behind' -or $state.support.kind -ne 'live' -or $state.live -ne 'on') { throw 'Transparency is not on.' }
    if ($state.restartRow -or $state.materialRow) { throw 'The restart row or the Acrylic/Mica choice shows on the blur-behind path.' }
    Assert-SeeThrough (Shoot '01-on-at-start')

    # 2. Off and on at once, twenty times, then off: solid; then on again: see-through.
    Drive @('toggle', '20') | Out-Host
    Assert-Running 'while Transparency was turned on and off'
    Drive @('toggle', '1') | Out-Host
    Assert-Solid (Shoot '02-off')
    Drive @('toggle', '1') | Out-Host
    Assert-SeeThrough (Shoot '03-on-again')

    # 3. Resize, drag by the title strip, maximize, minimize, and restore.
    [void][Win]::SetWindowPos($script:hwnd, [IntPtr]::Zero, 80, 60, 780, 560, 0x0004)
    Start-Sleep -Milliseconds 500
    [void][Win]::SetWindowPos($script:hwnd, [IntPtr]::Zero, 60, 40, 900, 640, 0x0004)
    $before = New-Object Win+RECT; [void][Win]::GetWindowRect($script:hwnd, [ref] $before)
    [void][Win]::SetForegroundWindow($script:hwnd)
    $grabX = $before.Left + 400; $grabY = $before.Top + 12
    [Win]::SetCursorPos($grabX, $grabY) | Out-Null
    [Win]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero) # left down
    for ($step = 1; $step -le 30; $step++) {
        [Win]::SetCursorPos($grabX + $step * 3, $grabY + $step * 2) | Out-Null
        Start-Sleep -Milliseconds 30
    }
    [Win]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero) # left up
    Start-Sleep -Milliseconds 500
    $after = New-Object Win+RECT; [void][Win]::GetWindowRect($script:hwnd, [ref] $after)
    Write-Host "Dragged the window from $($before.Left),$($before.Top) to $($after.Left),$($after.Top)."
    if ($after.Left -eq $before.Left -and $after.Top -eq $before.Top) { throw 'Dragging the title strip did not move the window.' }
    Assert-SeeThrough (Shoot '04-after-drag')
    [void][Win]::ShowWindow($script:hwnd, 3) # maximize
    Start-Sleep -Seconds 1
    if (-not [Win]::IsZoomed($script:hwnd)) { throw 'The window did not maximize.' }
    Assert-SeeThrough (Shoot '05-maximized')
    [void][Win]::ShowWindow($script:hwnd, 9) # restore
    [void][Win]::ShowWindow($script:hwnd, 6) # minimize
    Start-Sleep -Seconds 1
    if (-not [Win]::IsIconic($script:hwnd)) { throw 'The window did not minimize.' }
    [void][Win]::ShowWindow($script:hwnd, 9)
    [void][Win]::SetForegroundWindow($script:hwnd)
    Assert-Running 'after resize, drag, maximize, minimize, and restore'
    Assert-SeeThrough (Shoot '06-restored')

    # The blur proved safe: the crash guard's file goes 10 s after the window showed with it.
    Start-Sleep -Seconds 11
    if (Test-Path -LiteralPath $marker) { throw 'The crash guard left its file after the window showed with the blur.' }
    Assert-Running 'at the end of the live checks'
    Stop-App

    # 4. Off at start: turning it on shows the restart row; Restart app brings the window back see-through.
    Write-Config $false
    $state = Start-App
    Assert-Solid (Shoot '07-off-at-start')
    Drive @('toggle', '1') | Out-Null
    $state = Get-State
    Write-Host ($state | ConvertTo-Json -Compress)
    if (-not $state.restartRow -or $state.support.kind -ne 'restart' -or $state.live -ne 'off') { throw 'Turning it on in a solid window did not ask for a restart.' }
    Shoot '08-restart-row' | Out-Null
    Stop-App
    $state = Start-App
    if ($state.live -ne 'on' -or $state.restartRow) { throw 'After the restart, Transparency is not on.' }
    Assert-SeeThrough (Shoot '09-on-after-restart')
    Stop-App

    # 5. The crash guard: an app that goes down within 10 s of the blur starts solid next time and says why.
    Write-Config $true
    Start-App | Out-Null
    if (-not (Test-Path -LiteralPath $marker)) { throw 'The crash guard wrote no file while the blur was new.' }
    Stop-App
    $state = Start-App -AfterCrash
    Write-Host ($state | ConvertTo-Json -Compress)
    if ($state.setting -or $state.live -ne 'off' -or -not $state.stopped -or $state.note -ne $state.stopped) { throw 'The start after a crash did not turn Transparency off and say why.' }
    Assert-Solid (Shoot '10-after-crash')
    Stop-App

    # The log says the blur turned on, and has no failures, crashes, or stalls.
    $text = Get-Content -LiteralPath $log -Raw
    Copy-Item -LiteralPath $log -Destination (Join-Path $Out 'diagnostics.log')
    if ($text -notmatch 'transparency: blur-behind on \(Windows ') { throw 'The log does not say the blur turned on.' }
    if ($text -match 'transparency: (could not|SetWindowCompositionAttribute|the blur failed)') { throw 'The log has a blur failure.' }
    if ($text -match 'render-process-gone|child-process-gone|main process stalled') { throw 'The log has a crash or a stall.' }
    Write-Host 'Transparency works on this build: on, off, on again, after a drag, maximized, restored, after a restart, and the crash guard.'
} catch {
    foreach ($path in @($log)) {
        if (Test-Path -LiteralPath $path) {
            Write-Host "--- $path ---"
            Get-Content -LiteralPath $path -Tail 80
        }
    }
    throw
} finally {
    Stop-App
    $uninstaller = @(Get-ChildItem -LiteralPath $install -Filter 'Uninstall *.exe' -File -ErrorAction SilentlyContinue)
    if ($uninstaller.Count -eq 1) { Start-Process -FilePath $uninstaller[0].FullName -ArgumentList '/S' -Wait | Out-Null }
}
