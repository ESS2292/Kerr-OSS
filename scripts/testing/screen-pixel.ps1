# Reads real composited screen colours (what the person sees, Mica included) at points on the primary display.
param([string]$Points = "880,6;4,495;1600,300", [string]$Save = "")
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type 'using System;using System.Runtime.InteropServices;public class DpiP{[DllImport("user32.dll")]public static extern bool SetProcessDPIAware();}'
[DpiP]::SetProcessDPIAware() | Out-Null
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
foreach ($p in $Points.Split(';')) { $xy = $p.Split(','); $c = $bmp.GetPixel([int]$xy[0], [int]$xy[1]); "($p) = $($c.R),$($c.G),$($c.B)" }
if ($Save) {
  $s = New-Object System.Drawing.Bitmap 1100, 619
  $g = [System.Drawing.Graphics]::FromImage($s); $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($bmp, 0, 0, 1100, 619)
  $s.Save($Save, [System.Drawing.Imaging.ImageFormat]::Png); "saved $Save"
}
