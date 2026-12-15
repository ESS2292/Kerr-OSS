// Native Windows on-demand single-window capture, optional UI Automation accessibility text,
// and user-scoped reversible Windows Share / Explorer Send-To registration (Proposals 17 & 18).
// Security & safety invariants:
// - Strictly on-demand single-window capture (continuous: false, zero background polling).
// - Captured PNGs live inside `<dataDir>/kerr/pilot/captures/` and are physically deleted on cancel.
// - Share registration writes ONLY under HKCU\Software\Classes\kerr-share and `%APPDATA%\Microsoft\Windows\SendTo`
//   (no elevation, no HKLM edits, completely reversible via unregisterWindowsShareTarget).
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface NativeWindowInfo {
  hwnd: string;
  title: string;
  processName: string;
  width: number;
  height: number;
}

export interface NativeWindowCaptureResult {
  hwnd: string;
  windowTitle: string;
  processName: string;
  imagePath: string;
  imageDataUrl: string;
  rawAccessibilityText: string;
  width: number;
  height: number;
  continuous: false;
}

export interface WindowsShareStatus {
  platformSupported: boolean;
  protocolRegistered: boolean;
  sendToShortcutPath: string;
  sendToRegistered: boolean;
  helperScriptPath: string;
  executablePath: string;
}

function runPowerShell(script: string, timeoutMs = 15_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  if (process.platform !== "win32") {
    return Promise.resolve({ ok: false, stdout: "", stderr: "Native Windows capture is only available on Windows." });
  }
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((res) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        res({
          ok: !error,
          stdout: String(stdout ?? "").trim(),
          stderr: String(stderr ?? "").trim() || (error?.message ?? ""),
        });
      },
    );
  });
}

/** Lists currently visible, titled desktop windows on Windows (on demand, zero background timers). */
export async function listVisibleWindows(): Promise<{ ok: true; windows: NativeWindowInfo[] } | { ok: false; error: string }> {
  const ps = `
Add-Type -ReferencedAssemblies System.Drawing @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public class KerrWinEnum {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public static List<object> List() {
    var result = new List<object>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      int len = GetWindowTextLength(hWnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hWnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (string.IsNullOrEmpty(title)) return true;
      RECT r;
      if (!GetWindowRect(hWnd, out r)) return true;
      int w = r.Right - r.Left;
      int h = r.Bottom - r.Top;
      if (w < 80 || h < 50) return true;
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      string proc = "";
      try { proc = Process.GetProcessById((int)pid).ProcessName; } catch {}
      result.Add(new { hwnd = hWnd.ToInt64().ToString(), title = title, processName = proc, width = w, height = h });
      return true;
    }, IntPtr.Zero);
    return result;
  }
}
"@
[KerrWinEnum]::List() | ConvertTo-Json -Compress
`;
  const run = await runPowerShell(ps, 12_000);
  if (!run.ok) return { ok: false, error: run.stderr || "Could not enumerate open Windows desktop windows." };
  if (!run.stdout) return { ok: true, windows: [] };
  try {
    const raw = JSON.parse(run.stdout) as unknown;
    const arr = Array.isArray(raw) ? raw : [raw];
    const windows: NativeWindowInfo[] = arr.flatMap((item): NativeWindowInfo[] => {
      if (!item || typeof item !== "object") return [];
      const o = item as Record<string, unknown>;
      if (typeof o.hwnd !== "string" || typeof o.title !== "string") return [];
      return [{
        hwnd: o.hwnd,
        title: o.title.slice(0, 200),
        processName: typeof o.processName === "string" ? o.processName : "",
        width: Number(o.width) || 0,
        height: Number(o.height) || 0,
      }];
    }).slice(0, 40);
    return { ok: true, windows };
  } catch (err) {
    return { ok: false, error: `Could not parse window list: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export function capturesDir(dataDir: string): string {
  return join(dataDir, "kerr", "pilot", "captures");
}

/** Deletes a single captured PNG file safely if it lives inside Kerr's pilot captures directory. */
export function deleteCaptureFile(dataDir: string, imagePath: string | undefined): boolean {
  if (!imagePath) return false;
  const root = resolve(capturesDir(dataDir));
  const target = resolve(imagePath);
  if (!target.toLowerCase().startsWith(`${root.toLowerCase()}\\`) && !target.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
    return false;
  }
  try {
    if (existsSync(target)) {
      rmSync(target, { force: true });
      return true;
    }
  } catch {}
  return false;
}

/**
 * Captures ONE selected desktop window on demand to a local PNG (never continuous),
 * optionally extracting Windows UI Automation accessibility text separately.
 */
export async function captureLiveWindow(
  dataDir: string,
  input: {
    hwnd: string;
    includeAccessibilityText?: boolean;
    crop?: { x: number; y: number; width: number; height: number };
  },
  now = Date.now(),
): Promise<{ ok: true; capture: NativeWindowCaptureResult } | { ok: false; error: string }> {
  const cleanHwnd = input.hwnd.trim();
  if (!/^\d{1,20}$/.test(cleanHwnd)) {
    return { ok: false, error: "Valid numeric window handle (hwnd) is required." };
  }
  const outDir = capturesDir(dataDir);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const fileName = `win-${cleanHwnd}-${now.toString(36)}.png`;
  const outPath = join(outDir, fileName);
  const safePath = outPath.replace(/'/g, "''");
  const wantText = input.includeAccessibilityText === true ? "$true" : "$false";
  const cropX = input.crop ? Math.max(0, Math.floor(input.crop.x)) : -1;
  const cropY = input.crop ? Math.max(0, Math.floor(input.crop.y)) : -1;
  const cropW = input.crop ? Math.max(8, Math.floor(input.crop.width)) : -1;
  const cropH = input.crop ? Math.max(8, Math.floor(input.crop.height)) : -1;

  const ps = `
Add-Type -AssemblyName System.Drawing
$wantText = ${wantText}
if ($wantText) {
  try {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
  } catch {}
}
Add-Type -ReferencedAssemblies System.Drawing @"
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
public class KerrWinCap {
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public static object Capture(long hwndNum, string outPath, int cx, int cy, int cw, int ch) {
    IntPtr hWnd = new IntPtr(hwndNum);
    if (!IsWindow(hWnd)) throw new Exception("Window is no longer open.");
    RECT r;
    if (!GetWindowRect(hWnd, out r)) throw new Exception("Could not read window bounds.");
    int w = Math.Max(16, Math.Min(3840, r.Right - r.Left));
    int h = Math.Max(16, Math.Min(2160, r.Bottom - r.Top));
    var sb = new StringBuilder(512);
    GetWindowText(hWnd, sb, sb.Capacity);
    string title = sb.ToString().Trim();
    uint pid = 0;
    GetWindowThreadProcessId(hWnd, out pid);
    string proc = "";
    try { proc = Process.GetProcessById((int)pid).ProcessName; } catch {}

    using (var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
      using (var g = Graphics.FromImage(bmp)) {
        IntPtr hdc = g.GetHdc();
        bool printed = PrintWindow(hWnd, hdc, 2);
        g.ReleaseHdc(hdc);
        if (!printed) {
          g.CopyFromScreen(r.Left, r.Top, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
        }
      }
      Bitmap toSave = bmp;
      bool ownsCrop = false;
      if (cx >= 0 && cy >= 0 && cw > 0 && ch > 0) {
        int rx = Math.Min(cx, w - 8);
        int ry = Math.Min(cy, h - 8);
        int rw = Math.Min(cw, w - rx);
        int rh = Math.Min(ch, h - ry);
        toSave = bmp.Clone(new Rectangle(rx, ry, rw, rh), bmp.PixelFormat);
        ownsCrop = true;
      }
      try {
        toSave.Save(outPath, ImageFormat.Png);
        return new { title = title, processName = proc, width = toSave.Width, height = toSave.Height };
      } finally {
        if (ownsCrop) toSave.Dispose();
      }
    }
  }
}
"@
$meta = [KerrWinCap]::Capture([Int64]'${cleanHwnd}', '${safePath}', ${cropX}, ${cropY}, ${cropW}, ${cropH})
$a11y = ""
if ($wantText) {
  try {
    $el = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][Int64]'${cleanHwnd}')
    if ($null -ne $el) {
      $all = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
      $parts = New-Object System.Collections.Generic.List[string]
      $limit = [Math]::Min($all.Count, 80)
      for ($i = 0; $i -lt $limit; $i++) {
        $n = $all.Item($i).Current.Name
        if (-not [string]::IsNullOrWhiteSpace($n)) { $parts.Add($n.Trim()) }
      }
      $a11y = ($parts | Select-Object -Unique) -join [Environment]::NewLine
      if ($a11y.Length -gt 4000) { $a11y = $a11y.Substring(0, 4000) }
    }
  } catch {}
}
[PSCustomObject]@{ title = $meta.title; processName = $meta.processName; width = $meta.width; height = $meta.height; a11y = $a11y } | ConvertTo-Json -Compress
`;
  const run = await runPowerShell(ps, 15_000);
  if (!run.ok || !existsSync(outPath)) {
    deleteCaptureFile(dataDir, outPath);
    return { ok: false, error: run.stderr || "Window capture failed." };
  }
  try {
    const meta = JSON.parse(run.stdout) as { title?: string; processName?: string; width?: number; height?: number; a11y?: string };
    const pngBytes = readFileSync(outPath);
    const imageDataUrl = `data:image/png;base64,${pngBytes.toString("base64")}`;
    return {
      ok: true,
      capture: {
        hwnd: cleanHwnd,
        windowTitle: (meta.title || `Window ${cleanHwnd}`).slice(0, 200),
        processName: meta.processName || "",
        imagePath: outPath,
        imageDataUrl,
        rawAccessibilityText: typeof meta.a11y === "string" ? meta.a11y : "",
        width: Number(meta.width) || 0,
        height: Number(meta.height) || 0,
        continuous: false,
      },
    };
  } catch (err) {
    deleteCaptureFile(dataDir, outPath);
    return { ok: false, error: `Could not read captured image: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function defaultSendToDir(): string {
  const appData = process.env.APPDATA || "";
  return join(appData, "Microsoft", "Windows", "SendTo");
}

function defaultKerrExe(): string {
  const localAppData = process.env.LOCALAPPDATA || "";
  return join(localAppData, "Programs", "Kerr", "Kerr.exe");
}

/** Checks current user-scoped Windows Share (`kerr-share://` HKCU protocol + Explorer Send-To) status. */
export async function getWindowsShareStatus(
  dataDir: string,
  options: { sendToDir?: string; executablePath?: string; skipRegistry?: boolean } = {},
): Promise<WindowsShareStatus> {
  const sendToDir = options.sendToDir ?? defaultSendToDir();
  const sendToShortcutPath = join(sendToDir, "Send to Kerr Quick Ask.lnk");
  const helperScriptPath = join(dataDir, "kerr", "pilot", "kerr-share-bridge.ps1");
  const executablePath = options.executablePath ?? defaultKerrExe();

  if (process.platform !== "win32") {
    return {
      platformSupported: false,
      protocolRegistered: false,
      sendToShortcutPath,
      sendToRegistered: false,
      helperScriptPath,
      executablePath,
    };
  }

  let protocolRegistered = false;
  if (!options.skipRegistry) {
    const check = await runPowerShell(`Test-Path 'HKCU:\\Software\\Classes\\kerr-share\\shell\\open\\command'`, 5_000);
    protocolRegistered = check.ok && /^true$/i.test(check.stdout);
  }
  return {
    platformSupported: true,
    protocolRegistered,
    sendToShortcutPath,
    sendToRegistered: existsSync(sendToShortcutPath),
    helperScriptPath,
    executablePath,
  };
}

/**
 * Proposal 17: Opt-in user-scoped Windows Share / Explorer Send-To registration.
 * Creates a small local PowerShell bridge that stages shared files/links directly into Kerr's
 * `/api/kerr/pilot/capture` endpoint (`stagedLocally: true`, never auto-sent!) and opens Kerr.
 * Reversible via `unregisterWindowsShareTarget`.
 */
export async function registerWindowsShareTarget(
  dataDir: string,
  options: { sendToDir?: string; serverUrl?: string; executablePath?: string; skipRegistry?: boolean } = {},
): Promise<{ ok: true; status: WindowsShareStatus } | { ok: false; error: string }> {
  if (process.platform !== "win32") {
    return { ok: false, error: "Windows Share registration is only supported on Windows." };
  }
  const sendToDir = options.sendToDir ?? defaultSendToDir();
  const sendToShortcutPath = join(sendToDir, "Send to Kerr Quick Ask.lnk");
  const helperScriptPath = join(dataDir, "kerr", "pilot", "kerr-share-bridge.ps1");
  const serverUrl = (options.serverUrl ?? "http://127.0.0.1:18799").replace(/\/+$/, "");
  const executablePath = options.executablePath ?? defaultKerrExe();

  mkdirSync(join(dataDir, "kerr", "pilot"), { recursive: true, mode: 0o700 });
  mkdirSync(sendToDir, { recursive: true });

  // Bridge script receives a file path, link, or kerr-share:// URI and stages it locally in Kerr Quick Ask (never auto-sends).
  const bridgeScript = `param([string]$Target)
if ([string]::IsNullOrWhiteSpace($Target)) { exit 0 }
$kind = 'file'
$label = Split-Path -Leaf $Target
$payload = @{ action = 'stage-share'; projectId = 'default'; jobId = 'default-job'; questionId = 'main'; via = 'windows-share'; label = $label }
if ($Target -match '^kerr-share://') {
  Add-Type -AssemblyName System.Web
  $uri = [System.Uri]$Target
  $qs = [System.Web.HttpUtility]::ParseQueryString($uri.Query)
  $payload.kind = if ($qs['kind']) { $qs['kind'] } else { 'selection' }
  if ($qs['label']) { $payload.label = $qs['label'] }
  if ($qs['url']) { $payload.url = $qs['url'] }
  if ($qs['path']) { $payload.path = $qs['path'] }
  if ($qs['text']) { $payload.content = $qs['text'] }
} elseif ($Target -match '^https?://') {
  $payload.kind = 'link'
  $payload.url = $Target
  $payload.label = $Target
} else {
  $payload.kind = if ($Target -match '\\.(png|jpe?g|webp|gif|bmp)$') { 'image' } else { 'file' }
  $payload.path = $Target
}
try {
  $json = $payload | ConvertTo-Json -Compress
  Invoke-RestMethod -Uri '${serverUrl}/api/kerr/pilot/capture' -Method Post -ContentType 'application/json' -Body $json -TimeoutSec 3 | Out-Null
} catch {}
`;
  writeFileSync(helperScriptPath, bridgeScript, "utf8");

  const safeShortcut = sendToShortcutPath.replace(/'/g, "''");
  const safeHelper = helperScriptPath.replace(/'/g, "''");
  const safeExe = executablePath.replace(/'/g, "''");
  const regBlock = options.skipRegistry
    ? ""
    : `
New-Item -Path 'HKCU:\\Software\\Classes\\kerr-share' -Force | Out-Null
Set-ItemProperty -Path 'HKCU:\\Software\\Classes\\kerr-share' -Name '(default)' -Value 'URL:Kerr Share Target'
Set-ItemProperty -Path 'HKCU:\\Software\\Classes\\kerr-share' -Name 'URL Protocol' -Value ''
New-Item -Path 'HKCU:\\Software\\Classes\\kerr-share\\shell\\open\\command' -Force | Out-Null
Set-ItemProperty -Path 'HKCU:\\Software\\Classes\\kerr-share\\shell\\open\\command' -Name '(default)' -Value ('powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${safeHelper}" "%1"')
`;
  const ps = `
$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut('${safeShortcut}')
$sc.TargetPath = 'powershell.exe'
$sc.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${safeHelper}"'
if (Test-Path '${safeExe}') { $sc.IconLocation = '${safeExe},0' }
$sc.Description = 'Stage a file or link locally in Kerr Quick Ask (never auto-sends)'
$sc.Save()
${regBlock}
`;
  const run = await runPowerShell(ps, 10_000);
  if (!run.ok) return { ok: false, error: run.stderr || "Could not register Windows Share target." };
  const status = await getWindowsShareStatus(dataDir, { sendToDir, executablePath, skipRegistry: options.skipRegistry });
  return { ok: true, status };
}

/** Cleanly removes the user-scoped Windows Share protocol and Explorer Send-To shortcut. */
export async function unregisterWindowsShareTarget(
  dataDir: string,
  options: { sendToDir?: string; executablePath?: string; skipRegistry?: boolean } = {},
): Promise<{ ok: true; status: WindowsShareStatus }> {
  const sendToDir = options.sendToDir ?? defaultSendToDir();
  const sendToShortcutPath = join(sendToDir, "Send to Kerr Quick Ask.lnk");
  const helperScriptPath = join(dataDir, "kerr", "pilot", "kerr-share-bridge.ps1");
  try { if (existsSync(sendToShortcutPath)) rmSync(sendToShortcutPath, { force: true }); } catch {}
  try { if (existsSync(helperScriptPath)) rmSync(helperScriptPath, { force: true }); } catch {}
  if (process.platform === "win32" && !options.skipRegistry) {
    await runPowerShell(`if (Test-Path 'HKCU:\\Software\\Classes\\kerr-share') { Remove-Item -Path 'HKCU:\\Software\\Classes\\kerr-share' -Recurse -Force }`, 8_000);
  }
  const status = await getWindowsShareStatus(dataDir, options);
  return { ok: true, status };
}
