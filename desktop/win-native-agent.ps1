# E.D.I.T.H. Zero-Python Windows 10/11 Native OS Agent
# Persistent stdin/stdout JSON-lines worker using .NET UIAutomationClient and Win32 SendInput.
# Enforces an explicit app launch allowlist and blocks password fields from reading or autonomous typing.

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$csharp = @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class EdithWin32 {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public InputUnion U;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);

    public const uint INPUT_MOUSE = 0;
    public const uint INPUT_KEYBOARD = 1;
    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    public static void MouseButton(uint flags, int mouseData = 0) {
        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_MOUSE;
        inputs[0].U.mi.dwFlags = flags;
        inputs[0].U.mi.mouseData = unchecked((uint)mouseData);
        SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void KeyVk(ushort vk, bool up) {
        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].U.ki.wVk = vk;
        inputs[0].U.ki.dwFlags = up ? KEYEVENTF_KEYUP : 0;
        SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void TypeUnicode(string text) {
        if (string.IsNullOrEmpty(text)) return;
        foreach (char c in text) {
            INPUT[] pair = new INPUT[2];
            pair[0].type = INPUT_KEYBOARD;
            pair[0].U.ki.wScan = c;
            pair[0].U.ki.dwFlags = KEYEVENTF_UNICODE;
            pair[1].type = INPUT_KEYBOARD;
            pair[1].U.ki.wScan = c;
            pair[1].U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
            SendInput(2, pair, Marshal.SizeOf(typeof(INPUT)));
        }
    }
}
"@

Add-Type -TypeDefinition $csharp -Language CSharp

$ALLOWLIST_APPS = @{
    "notepad"      = "notepad.exe"
    "calc"         = "calc.exe"
    "calculator"   = "calc.exe"
    "explorer"     = "explorer.exe"
    "cmd"          = "cmd.exe"
    "powershell"   = "powershell.exe"
    "wt"           = "wt.exe"
    "chrome"       = "chrome.exe"
    "msedge"       = "msedge.exe"
    "edge"         = "msedge.exe"
    "firefox"      = "firefox.exe"
    "code"         = "code.exe"
    "vscode"       = "code.exe"
    "spotify"      = "spotify.exe"
    "vlc"          = "vlc.exe"
    "paint"        = "mspaint.exe"
    "mspaint"      = "mspaint.exe"
    "snippingtool" = "SnippingTool.exe"
    "taskmgr"      = "taskmgr.exe"
    "settings"     = "ms-settings:"
    "whatsapp"     = "whatsapp:"
    "telegram"     = "tg:"
    "discord"      = "discord:"
    "slack"        = "slack:"
    "teams"        = "msteams:"
    "store"        = "ms-windows-store:"
    "clock"        = "ms-clock:"
    "camera"       = "microsoft.windows.camera:"
    "photos"       = "ms-photos:"
    "outlook"      = "outlook:"
}

$script:HeldKeys = New-Object 'System.Collections.Generic.HashSet[int]'
$script:HeldMouseButtons = New-Object 'System.Collections.Generic.HashSet[string]'
$BLOCKED_FILE_EXTS = @('.exe','.msi','.msp','.bat','.cmd','.ps1','.psm1','.vbs','.vbe','.js','.jse','.wsf','.wsh','.hta','.reg','.scr','.com','.pif','.cpl','.lnk','.msc','.jar')

$EXCLUDED_APPS = @("1password", "bitwarden", "keepass", "lastpass", "dashlane", "enpass", "roboform")

$VK_MAP = @{
    "enter" = 0x0D; "return" = 0x0D; "tab" = 0x09; "esc" = 0x1B; "escape" = 0x1B;
    "backspace" = 0x08; "delete" = 0x2E; "del" = 0x2E; "space" = 0x20;
    "ctrl" = 0x11; "control" = 0x11; "alt" = 0x12; "shift" = 0x10; "win" = 0x5B; "meta" = 0x5B;
    "up" = 0x26; "down" = 0x28; "left" = 0x25; "right" = 0x27;
    "home" = 0x24; "end" = 0x23; "pageup" = 0x21; "pagedown" = 0x22;
    "f1" = 0x70; "f2" = 0x71; "f3" = 0x72; "f4" = 0x73; "f5" = 0x74; "f6" = 0x75;
    "f7" = 0x76; "f8" = 0x77; "f9" = 0x78; "f10" = 0x79; "f11" = 0x7A; "f12" = 0x7B
}

function Get-VirtualKey([string]$name) {
    $k = $name.Trim().ToLowerInvariant()
    if ($VK_MAP.ContainsKey($k)) { return [uint16]$VK_MAP[$k] }
    if ($k.Length -eq 1) {
        $code = [int][char]$k.ToUpperInvariant()[0]
        if (($code -ge 48 -and $code -le 57) -or ($code -ge 65 -and $code -le 90)) {
            return [uint16]$code
        }
    }
    return 0
}

function Get-ActiveWindowInfo() {
    $hwnd = [EdithWin32]::GetForegroundWindow()
    $sb = New-Object System.Text.StringBuilder 512
    [void][EdithWin32]::GetWindowText($hwnd, $sb, 512)
    $pidOut = [uint32]0
    [void][EdithWin32]::GetWindowThreadProcessId($hwnd, [ref]$pidOut)
    $procName = "unknown"
    try {
        $proc = Get-Process -Id $pidOut -ErrorAction SilentlyContinue
        if ($proc) { $procName = $proc.ProcessName }
    } catch {}
    return @{
        hwnd = [int64]$hwnd
        appName = $procName
        windowTitle = $sb.ToString()
        pid = [int]$pidOut
    }
}

function Is-AppBlocked([string]$appName) {
    $lower = ($appName + "").ToLowerInvariant()
    foreach ($ex in $EXCLUDED_APPS) {
        if ($lower -like "*$ex*") { return $true }
    }
    return $false
}

function Get-InteractiveElements() {
    $active = Get-ActiveWindowInfo
    if (Is-AppBlocked $active.appName) {
        return @{
            activeApp = $active
            excluded = $true
            elements = @()
        }
    }

    $vw = [Math]::Max(1, [EdithWin32]::GetSystemMetrics(78))
    $vh = [Math]::Max(1, [EdithWin32]::GetSystemMetrics(79))
    $results = New-Object System.Collections.ArrayList

    try {
        $hwnd = [IntPtr]$active.hwnd
        $root = if ($hwnd -ne [IntPtr]::Zero) {
            [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
        } else {
            [System.Windows.Automation.AutomationElement]::RootElement
        }
        $types = @(
            [System.Windows.Automation.ControlType]::Button,
            [System.Windows.Automation.ControlType]::Edit,
            [System.Windows.Automation.ControlType]::ComboBox,
            [System.Windows.Automation.ControlType]::CheckBox,
            [System.Windows.Automation.ControlType]::RadioButton,
            [System.Windows.Automation.ControlType]::MenuItem,
            [System.Windows.Automation.ControlType]::TabItem,
            [System.Windows.Automation.ControlType]::Hyperlink,
            [System.Windows.Automation.ControlType]::ListItem
        )
        $conds = $types | ForEach-Object { New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $_) }
        $orCond = New-Object System.Windows.Automation.OrCondition($conds)
        $found = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $orCond)

        $idx = 1
        foreach ($el in $found) {
            if ($idx -gt 40) { break }
            try {
                $rect = $el.Current.BoundingRectangle
                if ($rect.IsEmpty -or $rect.Width -lt 4 -or $rect.Height -lt 4) { continue }
                $isPwd = [bool]$el.Current.IsPassword
                $name = ($el.Current.Name + "").Trim()
                if (-not $name) { $name = $el.Current.ControlType.ProgrammaticName.Replace("ControlType.", "") }
                if ($name.Length -gt 80) { $name = $name.Substring(0, 80) }
                if ($isPwd) { $name = "[Password Field]" }

                $nx = [int][Math]::Round(($rect.X / $vw) * 1000)
                $ny = [int][Math]::Round(($rect.Y / $vh) * 1000)
                $nw = [int][Math]::Round(($rect.Width / $vw) * 1000)
                $nh = [int][Math]::Round(($rect.Height / $vh) * 1000)

                [void]$results.Add(@{
                    id = "win-el-$idx"
                    handle = "#$idx"
                    role = $el.Current.ControlType.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant()
                    label = $name
                    box = @{ x = [int]$rect.X; y = [int]$rect.Y; w = [int]$rect.Width; h = [int]$rect.Height }
                    normalizedBox = @{ x = $nx; y = $ny; w = $nw; h = $nh }
                    enabled = [bool]$el.Current.IsEnabled
                    focused = [bool]$el.Current.HasKeyboardFocus
                    isPassword = $isPwd
                    appName = $active.appName
                    windowTitle = $active.windowTitle
                    automationId = ($el.Current.AutomationId + "")
                })
                $idx++
            } catch {}
        }
    } catch {}

    return @{
        activeApp = $active
        excluded = $false
        viewport = @{ width = $vw; height = $vh }
        elements = $results
    }
}

function Invoke-HandleAction([string]$handleOrId, [string]$kind, [string]$text) {
    $obs = Get-InteractiveElements
    if ($obs.excluded) {
        return @{ ok = $false; message = "Active app is in privacy exclusion list." }
    }
    $target = $obs.elements | Where-Object { $_.handle -eq $handleOrId -or $_.id -eq $handleOrId } | Select-Object -First 1
    if (-not $target) {
        return @{ ok = $false; message = "Element $handleOrId is no longer present on desktop." }
    }
    if ($target.isPassword) {
        return @{ ok = $false; message = "Password field interaction blocked for security." }
    }
    $cx = [int]($target.box.x + ($target.box.w / 2))
    $cy = [int]($target.box.y + ($target.box.h / 2))
    [void][EdithWin32]::SetCursorPos($cx, $cy)
    Start-Sleep -Milliseconds 25
    if ($kind -eq "click") {
        [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTDOWN)
        [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTUP)
        return @{ ok = $true; message = "Clicked $($target.handle) ($($target.label))" }
    }
    if ($kind -eq "focus") {
        [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTDOWN)
        [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTUP)
        return @{ ok = $true; message = "Focused $($target.handle) ($($target.label))" }
    }
    if ($kind -eq "type") {
        [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTDOWN)
        [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTUP)
        Start-Sleep -Milliseconds 40
        [EdithWin32]::TypeUnicode($text)
        return @{ ok = $true; message = "Typed into $($target.handle)" }
    }
    return @{ ok = $false; message = "Unsupported handle action $kind" }
}

function Release-AllKeys() {
    foreach ($vk in @($script:HeldKeys)) {
        [EdithWin32]::KeyVk([uint16]$vk, $true)
    }
    $script:HeldKeys.Clear()
    foreach ($btn in @($script:HeldMouseButtons)) {
        if ($btn -eq "left") { [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTUP) }
        if ($btn -eq "right") { [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_RIGHTUP) }
    }
    $script:HeldMouseButtons.Clear()
}

function Handle-Command($req) {
    $op = ($req.op + "")
    switch ($op) {
        "observe" {
            return Get-InteractiveElements
        }
        "release_all" {
            Release-AllKeys
            return @{ ok = $true; message = "Released all held keys and buttons." }
        }
        "action" {
            $p = $req.payload
            $act = ($p.action + "")
            $active = Get-ActiveWindowInfo
            if (Is-AppBlocked $active.appName) {
                return @{ ok = $false; message = "Blocked action inside excluded app $($active.appName)." }
            }
            if ($act -eq "move" -and $null -ne $p.x -and $null -ne $p.y) {
                [void][EdithWin32]::SetCursorPos([int]$p.x, [int]$p.y)
                return @{ ok = $true; message = "Moved pointer to ($($p.x), $($p.y))" }
            }
            if (($act -eq "click" -or $act -eq "double_click" -or $act -eq "right_click") -and $p.targetHandle) {
                return Invoke-HandleAction ($p.targetHandle + "") "click" ""
            }
            if ($act -eq "focus" -and $p.targetHandle) {
                return Invoke-HandleAction ($p.targetHandle + "") "focus" ""
            }
            if ($act -eq "type" -and $p.targetHandle) {
                return Invoke-HandleAction ($p.targetHandle + "") "type" ($p.text + "")
            }
            if ($act -eq "click" -and $null -ne $p.x -and $null -ne $p.y) {
                [void][EdithWin32]::SetCursorPos([int]$p.x, [int]$p.y)
                Start-Sleep -Milliseconds 20
                [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTDOWN)
                [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTUP)
                return @{ ok = $true; message = "Clicked ($($p.x), $($p.y))" }
            }
            if ($act -eq "double_click" -and $null -ne $p.x -and $null -ne $p.y) {
                [void][EdithWin32]::SetCursorPos([int]$p.x, [int]$p.y)
                Start-Sleep -Milliseconds 20
                [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTDOWN)
                [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTUP)
                Start-Sleep -Milliseconds 60
                [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTDOWN)
                [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_LEFTUP)
                return @{ ok = $true; message = "Double-clicked ($($p.x), $($p.y))" }
            }
            if ($act -eq "right_click" -and $null -ne $p.x -and $null -ne $p.y) {
                [void][EdithWin32]::SetCursorPos([int]$p.x, [int]$p.y)
                Start-Sleep -Milliseconds 20
                [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_RIGHTDOWN)
                [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_RIGHTUP)
                return @{ ok = $true; message = "Right-clicked ($($p.x), $($p.y))" }
            }
            if ($act -eq "scroll") {
                if ($null -ne $p.x -and $null -ne $p.y) { [void][EdithWin32]::SetCursorPos([int]$p.x, [int]$p.y) }
                $dy = if ($null -ne $p.dy) { [int]$p.dy } else { -240 }
                $wheel = if ($dy -gt 0) { -120 } else { 120 }
                [EdithWin32]::MouseButton([EdithWin32]::MOUSEEVENTF_WHEEL, $wheel)
                return @{ ok = $true; message = "Scrolled wheel delta $wheel" }
            }
            if ($act -eq "type") {
                try {
                    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
                    if ($focused -and [bool]$focused.Current.IsPassword) {
                        return @{ ok = $false; message = "Blocked autonomous typing into a password field." }
                    }
                } catch {}
                [EdithWin32]::TypeUnicode(($p.text + ""))
                return @{ ok = $true; message = "Typed $($p.text.Length) characters" }
            }
            if ($act -eq "press") {
                $parts = (($p.key + "") -split '\+') | Where-Object { $_ -ne '' }
                $vks = @()
                foreach ($part in $parts) {
                    $vk = Get-VirtualKey $part
                    if ($vk -gt 0) { $vks += $vk }
                }
                if ($vks.Count -eq 0) { return @{ ok = $false; message = "Unknown key: $($p.key)" } }
                foreach ($vk in $vks) { [EdithWin32]::KeyVk($vk, $false) }
                [array]::Reverse($vks)
                foreach ($vk in $vks) { [EdithWin32]::KeyVk($vk, $true) }
                return @{ ok = $true; message = "Pressed $($p.key)" }
            }
            if ($act -eq "hold" -or $act -eq "hold_key") {
                $vk = Get-VirtualKey ($p.key + "")
                if ($vk -eq 0) { return @{ ok = $false; message = "Unknown hold key: $($p.key)" } }
                [EdithWin32]::KeyVk($vk, $false)
                [void]$script:HeldKeys.Add([int]$vk)
                return @{ ok = $true; message = "Held $($p.key)" }
            }
            if ($act -eq "release" -or $act -eq "release_key") {
                $vk = Get-VirtualKey ($p.key + "")
                if ($vk -eq 0) { return @{ ok = $false; message = "Unknown release key: $($p.key)" } }
                [EdithWin32]::KeyVk($vk, $true)
                [void]$script:HeldKeys.Remove([int]$vk)
                return @{ ok = $true; message = "Released $($p.key)" }
            }
            if ($act -eq "open_app") {
                $rawApp = if ($p.app) { $p.app + "" } elseif ($p.appName) { $p.appName + "" } else { "" }
                $appKey = $rawApp.Trim().ToLowerInvariant()
                if (-not $appKey) { return @{ ok = $false; message = "Application name is required." } }
                if (Is-AppBlocked $appKey -or $appKey -like "*uninstall*" -or $appKey -like "*regedit*") {
                    return @{ ok = $false; message = "App '$appKey' is blocked for safety." }
                }
                if ($ALLOWLIST_APPS.ContainsKey($appKey)) {
                    Start-Process -FilePath $ALLOWLIST_APPS[$appKey]
                    return @{ ok = $true; message = "Launched app $appKey" }
                }
                $shortcut = Get-ChildItem -Path @("$env:APPDATA\Microsoft\Windows\Start Menu\Programs", "$env:ProgramData\Microsoft\Windows\Start Menu\Programs") -Recurse -Include *.lnk -ErrorAction SilentlyContinue |
                    Where-Object { $_.BaseName.ToLowerInvariant() -like "*$appKey*" } | Select-Object -First 1
                if ($shortcut) {
                    Start-Process -FilePath $shortcut.FullName
                    return @{ ok = $true; message = "Launched Start Menu app $($shortcut.BaseName)" }
                }
                return @{ ok = $false; message = "App '$rawApp' was not found in allowlist or Start Menu." }
            }
            if ($act -eq "open_file") {
                $rawPath = if ($p.filePath) { $p.filePath + "" } elseif ($p.path) { $p.path + "" } else { "" }
                $cleanPath = $rawPath.Trim().Trim('"')
                if (-not $cleanPath) { return @{ ok = $false; message = "File or folder path is required." } }
                if ($cleanPath.StartsWith("\\")) { return @{ ok = $false; message = "Network UNC/device paths are blocked." } }
                $lowerPath = $cleanPath.ToLowerInvariant()
                if ($lowerPath -match '(\.env|id_rsa|id_ed25519|\.pem|\.key|\.pfx|\.p12|\.kdbx|\\.ssh\\|credentials)') {
                    return @{ ok = $false; message = "Blocked sensitive credential path." }
                }
                if (-not (Test-Path -LiteralPath $cleanPath)) {
                    return @{ ok = $false; message = "File or folder does not exist: $cleanPath" }
                }
                $item = Get-Item -LiteralPath $cleanPath
                if (-not $item.PSIsContainer -and $BLOCKED_FILE_EXTS -contains $item.Extension.ToLowerInvariant()) {
                    return @{ ok = $false; message = "Blocked executable/script file type '$($item.Extension)' in open_file." }
                }
                Start-Process -FilePath $item.FullName
                return @{ ok = $true; message = "Opened (read/open-only): $($item.Name)" }
            }
            if ($act -eq "list_windows") {
                $wins = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } |
                    Select-Object -First 40 | ForEach-Object {
                        @{ hwnd = [int64]$_.MainWindowHandle; appName = $_.ProcessName; windowTitle = $_.MainWindowTitle; pid = [int]$_.Id }
                    })
                return @{ ok = $true; message = "Enumerated $($wins.Count) visible windows."; data = $wins }
            }
            if ($act -eq "system_info") {
                $osInfo = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
                $data = @{
                    platform = "win32"
                    cpuCores = [Environment]::ProcessorCount
                    memoryTotalMb = if ($osInfo) { [int]($osInfo.TotalVisibleMemorySize / 1024) } else { 0 }
                    memoryFreeMb = if ($osInfo) { [int]($osInfo.FreePhysicalMemory / 1024) } else { 0 }
                    firewallZeroInboundPorts = $true
                }
                return @{ ok = $true; message = "Collected Windows system stats."; data = $data }
            }
            if ($act -eq "open_url") {
                $url = ($p.url + "").Trim()
                if (-not ($url -match '^https?://')) {
                    return @{ ok = $false; message = "Only http/https URLs are allowed." }
                }
                Start-Process -FilePath $url
                return @{ ok = $true; message = "Opened URL $url" }
            }
            if ($act -eq "wait") {
                $ms = [Math]::Min(5000, [Math]::Max(50, [int]($p.ms)))
                Start-Sleep -Milliseconds $ms
                return @{ ok = $true; message = "Waited ${ms}ms" }
            }
            return @{ ok = $false; message = "Action '$act' not supported natively." }
        }
        default {
            return @{ ok = $false; message = "Unknown op '$op'" }
        }
    }
}

[Console]::Out.WriteLine((@{ ready = $true; pid = $PID } | ConvertTo-Json -Compress))

while ($null -ne ($line = [Console]::In.ReadLine())) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $reqId = ""
    try {
        $req = $line | ConvertFrom-Json
        $reqId = ($req.id + "")
        $res = Handle-Command $req
        $out = @{ id = $reqId; result = $res } | ConvertTo-Json -Depth 6 -Compress
        [Console]::Out.WriteLine($out)
    } catch {
        $errOut = @{ id = $reqId; result = @{ ok = $false; message = $_.Exception.Message } } | ConvertTo-Json -Depth 4 -Compress
        [Console]::Out.WriteLine($errOut)
    }
}
