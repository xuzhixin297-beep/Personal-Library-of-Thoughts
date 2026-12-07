param([string]$FileName = 'weixin-direct.png')
# Capture only a Weixin main window, without input, foreground changes, or database access.
$ErrorActionPreference = 'Stop'
if ([IO.Path]::GetFileName($FileName) -ne $FileName -or [IO.Path]::GetExtension($FileName) -ne '.png') { throw 'FileName must be a PNG basename.' }
$outputDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\data\capture'))
if (!(Test-Path -LiteralPath $outputDirectory)) { throw 'Expected data/capture directory is missing.' }
$output = Join-Path $outputDirectory $FileName
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WeixinWindowCapture {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll", SetLastError=true)] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
}
'@
$targets = @(Get-Process -Name Weixin | Where-Object { $_.MainWindowHandle -ne 0 })
if ($targets.Count -ne 1) { throw 'Expected exactly one Weixin process with a main window.' }
$target = $targets[0]
$windowHandle = $target.MainWindowHandle
[uint32]$ownerId = 0
[void][WeixinWindowCapture]::GetWindowThreadProcessId($windowHandle, [ref]$ownerId)
if ($ownerId -ne $target.Id -or (Get-Process -Id $ownerId).ProcessName -ne 'Weixin') { throw 'Window owner verification failed.' }
$rect = New-Object WeixinWindowCapture+RECT
if (![WeixinWindowCapture]::GetWindowRect($windowHandle, [ref]$rect)) { throw 'GetWindowRect failed.' }
$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top
if ($width -le 0 -or $height -le 0) { throw 'Invalid window dimensions.' }
$bitmap = New-Object Drawing.Bitmap($width, $height)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
try {
    $graphics.Clear([Drawing.Color]::Black)
    $hdc = $graphics.GetHdc()
    try { $ok = [WeixinWindowCapture]::PrintWindow($windowHandle, $hdc, 2) }
    finally { $graphics.ReleaseHdc($hdc) }
    $bitmap.Save($output, [Drawing.Imaging.ImageFormat]::Png)
    $allBlack = $true
    for ($y = 0; $y -lt $height -and $allBlack; $y++) {
        for ($x = 0; $x -lt $width; $x++) {
            $pixel = $bitmap.GetPixel($x, $y)
            if ($pixel.R -gt 3 -or $pixel.G -gt 3 -or $pixel.B -gt 3) { $allBlack = $false; break }
        }
    }
    [ordered]@{ processName = 'Weixin'; processId = $ownerId; printWindowSucceeded = $ok; allBlack = $allBlack; width = $width; height = $height; outputPath = $output; qtRenderingGuaranteed = $false } | ConvertTo-Json -Compress
} finally { $graphics.Dispose(); $bitmap.Dispose() }
