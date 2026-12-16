import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import * as crypto from 'crypto';
import * as readline from 'readline';

type HelperLane = 'action' | 'uia' | 'windows' | 'uia_advisory' | 'windows_advisory' | 'window_capture' | 'sparse';

interface PendingRequest {
  resolve: (result: PowerShellResult) => void;
  timer: NodeJS.Timeout;
}

interface ReadinessWaiter {
  child: ChildProcessWithoutNullStreams;
  resolve: (ready: boolean) => void;
  timer: NodeJS.Timeout;
}

export interface PowerShellResult {
  ok: boolean;
  output: string;
  elapsedMs: number;
}

const NATIVE_EXTENDED_CSHARP = `using System;
using System.Text;
using System.Runtime.InteropServices;
public static class NewmarkComputerUseExtendedNative {
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="GetClassNameW")] static extern int GetClassNameW(IntPtr hWnd, StringBuilder className, int maxCount);
  static readonly Random MotionRandom = new Random();
  static readonly object MotionLock = new object();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll", EntryPoint="PostMessageW", SetLastError=true)] static extern bool PostMessageW(IntPtr hWnd, uint msg, UIntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr hWnd, POINT point, uint flags);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hWnd, ref POINT point);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  public static uint GetProcessId(IntPtr hWnd) { uint processId=0; GetWindowThreadProcessId(hWnd,out processId); return processId; }
  static bool IsNativeButtonControl(IntPtr hWnd) { StringBuilder className=new StringBuilder(256); if(GetClassNameW(hWnd,className,className.Capacity)<=0) return false; string value=className.ToString(); return String.Equals(value,"Button",StringComparison.OrdinalIgnoreCase) || value.IndexOf(".BUTTON.",StringComparison.OrdinalIgnoreCase)>=0; }
  static IntPtr EnterPhysicalDpi() { try { return SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch(EntryPointNotFoundException) { return IntPtr.Zero; } }
  static void LeavePhysicalDpi(IntPtr previous) { if(previous!=IntPtr.Zero) SetThreadDpiAwarenessContext(previous); }
  public static bool MoveCursorSmooth(int x, int y) {
    IntPtr previous=EnterPhysicalDpi();
    try {
    POINT start; if (!GetCursorPos(out start)) return false;
    double dx=x-start.X, dy=y-start.Y, length=Math.Sqrt(dx*dx+dy*dy);
    double nx=length<1 ? 0 : -dy/length, ny=length<1 ? 0 : dx/length;
    double arc; lock(MotionLock) { arc=(3+MotionRandom.NextDouble()*9)*(MotionRandom.Next(2)==0 ? -1 : 1); }
    long begin=Environment.TickCount; const int duration=50; const int points=10;
    for(int i=1;i<=points;i++) {
      double t=i/(double)points, eased=0.5-0.5*Math.Cos(Math.PI*t), inv=1-eased;
      double p1x=start.X+dx*0.30+nx*arc, p1y=start.Y+dy*0.30+ny*arc;
      double p2x=start.X+dx*0.70+nx*arc*0.55, p2y=start.Y+dy*0.70+ny*arc*0.55;
      double c1=3*inv*inv*eased, c2=3*inv*eased*eased;
      double px=inv*inv*inv*start.X+c1*p1x+c2*p2x+eased*eased*eased*x;
      double py=inv*inv*inv*start.Y+c1*p1y+c2*p2y+eased*eased*eased*y;
      double jitter; lock(MotionLock) { jitter=(MotionRandom.NextDouble()-0.5)*1.4*Math.Sin(Math.PI*t); }
      if(!SetCursorPos(i==points ? x : (int)Math.Round(px+nx*jitter), i==points ? y : (int)Math.Round(py+ny*jitter))) return false;
      int remaining=i*duration/points-(int)(Environment.TickCount-begin); if(remaining>0) System.Threading.Thread.Sleep(remaining);
    }
    return true;
    } finally { LeavePhysicalDpi(previous); }
  }
  public static IntPtr DeepestChildAtScreenPoint(IntPtr root, int screenX, int screenY) {
    IntPtr previous=EnterPhysicalDpi(); try {
    IntPtr current=root; if(current==IntPtr.Zero) return current;
    for(int i=0;i<24;i++) { POINT p=new POINT { X=screenX, Y=screenY }; if(!ScreenToClient(current,ref p)) break; IntPtr child=ChildWindowFromPointEx(current,p,0x7); if(child==IntPtr.Zero || child==current) break; current=child; }
    return current;
    } finally { LeavePhysicalDpi(previous); }
  }
  public static bool ScreenToClientPoint(IntPtr hWnd, ref int x, ref int y) { IntPtr previous=EnterPhysicalDpi(); try { POINT p=new POINT { X=x, Y=y }; if(!ScreenToClient(hWnd,ref p)) return false; x=p.X; y=p.Y; return true; } finally { LeavePhysicalDpi(previous); } }
  public static bool IsClientPoint(IntPtr hWnd, int x, int y) { IntPtr previous=EnterPhysicalDpi(); try { RECT r; if(!IsWindow(hWnd) || !GetClientRect(hWnd,out r)) return false; POINT origin=new POINT { X=0, Y=0 }; if(!ClientToScreen(hWnd,ref origin)) return false; return x>=origin.X && y>=origin.Y && x<origin.X+r.Right && y<origin.Y+r.Bottom; } finally { LeavePhysicalDpi(previous); } }
  public static bool PostWindowMessage(IntPtr hWnd, uint msg, uint wParam, int lParam) { return IsWindow(hWnd) && PostMessageW(hWnd,msg,new UIntPtr(wParam),new IntPtr(lParam)); }
  public static int KeyMessageLParam(uint virtualKey, bool keyUp) { uint value=1u|((MapVirtualKey(virtualKey,0)&0xffu)<<16); if(keyUp) value|=(1u<<30)|(1u<<31); return unchecked((int)value); }
  public static int PackPoint(int x, int y) { return ((y & 0xffff) << 16) | (x & 0xffff); }
  public static bool PostMousePath(IntPtr root, int fromX, int fromY, int toX, int toY, bool click, bool right) {
    if(!IsClientPoint(root,toX,toY)) return false;
    double dx=toX-fromX, dy=toY-fromY, length=Math.Sqrt(dx*dx+dy*dy), nx=length<1?0:-dy/length, ny=length<1?0:dx/length;
    double arc; lock(MotionLock) { arc=(2+MotionRandom.NextDouble()*6)*(MotionRandom.Next(2)==0?-1:1); }
    long begin=Environment.TickCount; const int duration=50; const int points=10;
    for(int i=1;i<=points;i++) {
      double t=i/(double)points, eased=0.5-0.5*Math.Cos(Math.PI*t), inv=1-eased;
      double p1x=fromX+dx*0.30+nx*arc, p1y=fromY+dy*0.30+ny*arc, p2x=fromX+dx*0.70+nx*arc*0.55, p2y=fromY+dy*0.70+ny*arc*0.55;
      double c1=3*inv*inv*eased,c2=3*inv*eased*eased;
      double px=inv*inv*inv*fromX+c1*p1x+c2*p2x+eased*eased*eased*toX, py=inv*inv*inv*fromY+c1*p1y+c2*p2y+eased*eased*eased*toY;
      double jitter; lock(MotionLock) { jitter=(MotionRandom.NextDouble()-0.5)*1.2*Math.Sin(Math.PI*t); }
      int sx=i==points?toX:(int)Math.Round(px+nx*jitter), sy=i==points?toY:(int)Math.Round(py+ny*jitter);
      IntPtr target=DeepestChildAtScreenPoint(root,sx,sy); int cx=sx,cy=sy; if(!ScreenToClientPoint(target,ref cx,ref cy) || !PostWindowMessage(target,0x0200,0,PackPoint(cx,cy))) return false;
      int remaining=i*duration/points-(int)(Environment.TickCount-begin); if(remaining>0) System.Threading.Thread.Sleep(remaining);
    }
    if(!click) return true;
    int x=toX,y=toY; IntPtr finalTarget=DeepestChildAtScreenPoint(root,toX,toY); if(!ScreenToClientPoint(finalTarget,ref x,ref y)) return false;
    uint down=right?0x0204u:0x0201u, up=right?0x0205u:0x0202u, state=right?0x0002u:0x0001u; int packed=PackPoint(x,y);
    if(!PostWindowMessage(finalTarget,down,state,packed)) return false; System.Threading.Thread.Sleep(35); if(!PostWindowMessage(finalTarget,up,0,packed)) return false;
    if(!right && GetForegroundWindow()!=root && IsNativeButtonControl(finalTarget)) { System.Threading.Thread.Sleep(10); return PostWindowMessage(finalTarget,0x00F5u,0,0); }
    return true;
  }
  public static bool PostMouseDrag(IntPtr root, int fromX, int fromY, int startX, int startY, int endX, int endY, bool right) {
    if(!IsClientPoint(root,startX,startY) || !IsClientPoint(root,endX,endY)) return false;
    if(!PostMousePath(root,fromX,fromY,startX,startY,false,false)) return false;
    IntPtr capture=DeepestChildAtScreenPoint(root,startX,startY); if(capture==IntPtr.Zero) return false;
    int sx=startX,sy=startY; if(!ScreenToClientPoint(capture,ref sx,ref sy)) return false;
    uint down=right?0x0204u:0x0201u, move=0x0200u, up=right?0x0205u:0x0202u;
    uint held=right?0x0002u:0x0001u; bool downQueued=false,success=false;
    try {
      downQueued=PostWindowMessage(capture,down,held,PackPoint(sx,sy));
      if(!downQueued) return false;
      System.Threading.Thread.Sleep(10);
      double dx=endX-startX,dy=endY-startY,length=Math.Sqrt(dx*dx+dy*dy),nx=length<1?0:-dy/length,ny=length<1?0:dx/length;
      double arc; lock(MotionLock) { arc=(2+MotionRandom.NextDouble()*6)*(MotionRandom.Next(2)==0?-1:1); }
      long begin=Environment.TickCount; const int duration=50; const int points=10; success=true;
      for(int i=1;i<=points;i++) {
        double t=i/(double)points,eased=0.5-0.5*Math.Cos(Math.PI*t),inv=1-eased;
        double p1x=startX+dx*0.30+nx*arc,p1y=startY+dy*0.30+ny*arc,p2x=startX+dx*0.70+nx*arc*0.55,p2y=startY+dy*0.70+ny*arc*0.55;
        double c1=3*inv*inv*eased,c2=3*inv*eased*eased;
        double px=inv*inv*inv*startX+c1*p1x+c2*p2x+eased*eased*eased*endX,py=inv*inv*inv*startY+c1*p1y+c2*p2y+eased*eased*eased*endY;
        double jitter; lock(MotionLock) { jitter=(MotionRandom.NextDouble()-0.5)*1.2*Math.Sin(Math.PI*t); }
        int screenX=i==points?endX:(int)Math.Round(px+nx*jitter),screenY=i==points?endY:(int)Math.Round(py+ny*jitter);
        int clientX=screenX,clientY=screenY;
        if(!ScreenToClientPoint(capture,ref clientX,ref clientY) || !PostWindowMessage(capture,move,held,PackPoint(clientX,clientY))) { success=false; break; }
        int remaining=i*duration/points-(int)(Environment.TickCount-begin); if(remaining>0) System.Threading.Thread.Sleep(remaining);
      }
    } finally {
      if(downQueued) { int endClientX=endX,endClientY=endY; if(!ScreenToClientPoint(capture,ref endClientX,ref endClientY) || !PostWindowMessage(capture,up,0,PackPoint(endClientX,endClientY))) success=false; }
    }
    return success;
  }
}`;

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function createHostScript(includeUiAutomation: boolean): string {
  return [
    '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    ...(includeUiAutomation ? ['Add-Type -AssemblyName UIAutomationClient', 'Add-Type -AssemblyName UIAutomationTypes'] : []),
    ...(includeUiAutomation ? [`if (-not ("NewmarkComputerUseExtendedNative" -as [type])) { Add-Type -TypeDefinition ${psQuote(NATIVE_EXTENDED_CSHARP)} }`] : []),
    ...(includeUiAutomation ? [`if (-not ("NewmarkComputerUseNative" -as [type])) { Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class NewmarkComputerUseNative { [DllImport("user32.dll")] static extern bool SetCursorPos(int X, int Y); [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext); [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr processId); [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId(); [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach); [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd); [DllImport("user32.dll")] static extern IntPtr SetActiveWindow(IntPtr hWnd); public static bool SetCursorPosPhysical(int x, int y) { IntPtr previous = IntPtr.Zero; try { previous = SetThreadDpiAwarenessContext(new IntPtr(-4)); return SetCursorPos(x, y); } catch (EntryPointNotFoundException) { return SetCursorPos(x, y); } finally { if (previous != IntPtr.Zero) SetThreadDpiAwarenessContext(previous); } } public static bool ActivateWindow(IntPtr hWnd) { if (hWnd == IntPtr.Zero) return false; ShowWindow(hWnd, 9); uint own = GetCurrentThreadId(); uint foreground = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero); uint target = GetWindowThreadProcessId(hWnd, IntPtr.Zero); bool attachedForeground = false; bool attachedTarget = false; try { if (foreground != 0 && foreground != own) attachedForeground = AttachThreadInput(own, foreground, true); if (target != 0 && target != own && target != foreground) attachedTarget = AttachThreadInput(own, target, true); BringWindowToTop(hWnd); SetActiveWindow(hWnd); for (int attempt = 0; attempt < 5; attempt++) { SetForegroundWindow(hWnd); if (GetForegroundWindow() == hWnd) return true; System.Threading.Thread.Sleep(20); } return GetForegroundWindow() == hWnd; } finally { if (attachedTarget) AttachThreadInput(own, target, false); if (attachedForeground) AttachThreadInput(own, foreground, false); } } }' }`] : []),
    ...(!includeUiAutomation ? [`if (-not ("NewmarkSparseCapture" -as [type])) { Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class NewmarkSparseCapture { [StructLayout(LayoutKind.Sequential)] struct BitmapInfoHeader { public uint Size; public int Width; public int Height; public ushort Planes; public ushort BitCount; public uint Compression; public uint SizeImage; public int XPelsPerMeter; public int YPelsPerMeter; public uint ColorsUsed; public uint ColorsImportant; } [StructLayout(LayoutKind.Sequential)] struct BitmapInfo { public BitmapInfoHeader Header; public uint Colors; } [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hWnd); [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr hdc); [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc); [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc); [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr hdc, ref BitmapInfo info, uint usage, out IntPtr bits, IntPtr section, uint offset); [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj); [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj); [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr hdc, int mode); [DllImport("gdi32.dll")] static extern bool SetBrushOrgEx(IntPtr hdc, int x, int y, IntPtr oldOrigin); [DllImport("gdi32.dll", SetLastError=true)] static extern bool StretchBlt(IntPtr dst, int dx, int dy, int dw, int dh, IntPtr src, int sx, int sy, int sw, int sh, int operation); [DllImport("gdi32.dll")] static extern bool GdiFlush(); public sealed class Capture : IDisposable { private int width; private byte[] pixels; internal Capture(int w, byte[] p) { width=w; pixels=p; } public byte GetLuma(int x, int y) { int offset=(y*width+x)*4; return (byte)Math.Round((pixels[offset+2]*0.299)+(pixels[offset+1]*0.587)+(pixels[offset]*0.114)); } public void Dispose() { pixels=null; } } public static Capture CaptureScaled(int x, int y, int width, int height, int targetWidth, int targetHeight) { IntPtr screen=GetDC(IntPtr.Zero); if (screen == IntPtr.Zero) throw new InvalidOperationException("Could not read desktop DC."); IntPtr memory=IntPtr.Zero; IntPtr bitmap=IntPtr.Zero; IntPtr previous=IntPtr.Zero; IntPtr bits=IntPtr.Zero; try { memory=CreateCompatibleDC(screen); BitmapInfo info=new BitmapInfo(); info.Header.Size=(uint)System.Runtime.InteropServices.Marshal.SizeOf(typeof(BitmapInfoHeader)); info.Header.Width=targetWidth; info.Header.Height=-targetHeight; info.Header.Planes=1; info.Header.BitCount=32; info.Header.Compression=0; info.Header.SizeImage=(uint)(targetWidth*targetHeight*4); bitmap=CreateDIBSection(screen,ref info,0,out bits,IntPtr.Zero,0); if (memory == IntPtr.Zero || bitmap == IntPtr.Zero || bits == IntPtr.Zero) throw new InvalidOperationException("Could not allocate sparse DIB section."); previous=SelectObject(memory,bitmap); if (previous == IntPtr.Zero) throw new InvalidOperationException("Could not select sparse DIB section."); if (SetStretchBltMode(memory,4)==0 || !SetBrushOrgEx(memory,0,0,IntPtr.Zero)) throw new InvalidOperationException("Could not configure sparse capture scaling."); if (!StretchBlt(memory,0,0,targetWidth,targetHeight,screen,x,y,width,height,0x00CC0020)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()); if (!GdiFlush()) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()); byte[] pixels=new byte[targetWidth*targetHeight*4]; Marshal.Copy(bits,pixels,0,pixels.Length); return new Capture(targetWidth,pixels); } finally { if (memory != IntPtr.Zero && previous != IntPtr.Zero) SelectObject(memory,previous); if (bitmap != IntPtr.Zero) DeleteObject(bitmap); if (memory != IntPtr.Zero) DeleteDC(memory); ReleaseDC(IntPtr.Zero,screen); } } }' }`] : []),
    '$hostReady = @{ id="__newmark_ready__"; ready=$true }; [Console]::Out.WriteLine(($hostReady | ConvertTo-Json -Compress)); [Console]::Out.Flush()',
    'while (($line = [Console]::In.ReadLine()) -ne $null) {',
    '  $id = ""',
    '  $timer = [System.Diagnostics.Stopwatch]::StartNew()',
    '  try {',
    '    $request = $line | ConvertFrom-Json',
    '    $id = [string]$request.id',
    '    $source = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String([string]$request.script))',
    '    $previousPreference = $ErrorActionPreference',
    '    $ErrorActionPreference = "Stop"',
    '    try { $output = (& ([scriptblock]::Create($source)) 2>&1 | Out-String -Width 1048576).Trim() } finally { $ErrorActionPreference = $previousPreference }',
    '    $response = @{ id=$id; ok=$true; output=$output; elapsed_ms=[int]$timer.ElapsedMilliseconds }',
    '  } catch {',
    '    $response = @{ id=$id; ok=$false; output=[string]$_; elapsed_ms=[int]$timer.ElapsedMilliseconds }',
    '  }',
    '  [Console]::Out.WriteLine(($response | ConvertTo-Json -Compress -Depth 6))',
    '  [Console]::Out.Flush()',
    '}',
  ].join('; ');
}

const HOST_SCRIPT = createHostScript(true);
const SPARSE_HOST_SCRIPT = createHostScript(false);

class PowerShellWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private readyChild: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<string, PendingRequest>();
  private readinessWaiters = new Set<ReadinessWaiter>();
  private restarting = false;
  private unavailableUntil = 0;
  private consecutiveTimeouts = 0;

  constructor(private readonly lane: HelperLane) {}

  ready(): boolean {
    return Date.now() >= this.unavailableUntil
      && !!this.child
      && !this.child.killed
      && this.child.exitCode === null
      && this.readyChild === this.child;
  }

  async prepare(timeoutMs: number): Promise<{ ready: boolean; elapsedMs: number }> {
    const startedAt = Date.now();
    if (Date.now() < this.unavailableUntil) return { ready: false, elapsedMs: 0 };
    const child = this.ensureChild();
    if (this.readyChild === child) return { ready: true, elapsedMs: Date.now() - startedAt };
    const ready = await new Promise<boolean>(resolve => {
      let settled = false;
      let waiter: ReadinessWaiter;
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(waiter.timer);
        this.readinessWaiters.delete(waiter);
        resolve(value);
      };
      waiter = {
        child,
        resolve: finish,
        timer: setTimeout(() => finish(false), Math.max(0, Math.floor(timeoutMs))),
      };
      this.readinessWaiters.add(waiter);
      if (this.readyChild === child) finish(true);
    });
    return { ready, elapsedMs: Date.now() - startedAt };
  }

  async run(script: string, timeoutMs: number): Promise<PowerShellResult> {
    const startedAt = Date.now();
    if (Date.now() < this.unavailableUntil) {
      return { ok: false, output: `Computer Use ${this.lane} helper is cooling down after a timeout.`, elapsedMs: 0 };
    }
    try {
      const result = await this.send(script, timeoutMs);
      this.unavailableUntil = 0;
      this.consecutiveTimeouts = 0;
      return result;
    } catch (error) {
      if (error instanceof Error && /timed out after/i.test(error.message)) {
        // A timed-out PowerShell script is still occupying the single lane.
        // Restart the helper, but do not replay the same advisory UIA query and
        // double its tail latency. Advisory lanes use a short, bounded backoff
        // so a transient UIA provider stall does not hide semantic controls for
        // a full minute; action lanes retain the longer safety cooldown.
        this.stop();
        this.consecutiveTimeouts += 1;
        const cooldownMs = this.lane.endsWith('_advisory')
          ? Math.min(500 * (2 ** Math.min(this.consecutiveTimeouts - 1, 3)), 4000)
          : 60_000;
        this.unavailableUntil = Date.now() + cooldownMs;
        return { ok: false, output: error.message, elapsedMs: Date.now() - startedAt };
      }
      if (this.restarting) throw error;
      this.restarting = true;
      try {
        this.stop();
        const retried = await this.send(script, timeoutMs);
        this.consecutiveTimeouts = 0;
        return { ...retried, elapsedMs: Date.now() - startedAt };
      } finally {
        this.restarting = false;
      }
    }
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    this.readyChild = null;
    if (child) this.resolveReadiness(child, false);
    if (child && !child.killed) child.kill();
    this.rejectPending(`Computer Use ${this.lane} helper stopped.`);
  }

  private async send(script: string, timeoutMs: number): Promise<PowerShellResult> {
    const child = this.ensureChild();
    const id = crypto.randomUUID();
    const startedAt = Date.now();
    return await new Promise<PowerShellResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Computer Use ${this.lane} helper timed out after ${timeoutMs} ms.`));
      }, Math.max(100, timeoutMs));
      this.pending.set(id, {
        timer,
        resolve: result => resolve({ ...result, elapsedMs: Date.now() - startedAt }),
      });
      const request = JSON.stringify({
        id,
        script: Buffer.from(script, 'utf8').toString('base64'),
      });
      child.stdin.write(`${request}\n`, 'utf8', error => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    const child = spawn('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      this.lane === 'sparse' ? SPARSE_HOST_SCRIPT : HOST_SCRIPT,
    ], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.setDefaultEncoding('utf8');
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', line => this.handleLine(line, child));
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr = `${stderr}${String(chunk)}`.slice(-8192);
    });
    child.once('error', error => {
      if (this.child !== child) return;
      this.child = null;
      this.readyChild = null;
      this.resolveReadiness(child, false);
      this.rejectPending(error.message);
    });
    child.once('exit', (code, signal) => {
      lines.close();
      if (this.child !== child) return;
      this.child = null;
      this.readyChild = null;
      this.resolveReadiness(child, false);
      this.rejectPending(`Computer Use ${this.lane} helper exited (${code ?? signal ?? 'unknown'}).${stderr ? ` ${stderr.trim()}` : ''}`);
    });
    this.child = child;
    return child;
  }

  private handleLine(line: string, child: ChildProcessWithoutNullStreams): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (String(parsed.id || '') === '__newmark_ready__' && parsed.ready === true) {
      if (this.child === child) {
        this.readyChild = child;
        this.resolveReadiness(child, true);
      }
      return;
    }
    const id = String(parsed.id || '');
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    pending.resolve({
      ok: parsed.ok === true,
      output: String(parsed.output || ''),
      elapsedMs: Math.max(0, Number(parsed.elapsed_ms || 0)),
    });
  }

  private rejectPending(message: string): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, output: message, elapsedMs: 0 });
    }
    this.pending.clear();
  }

  private resolveReadiness(child: ChildProcessWithoutNullStreams, ready: boolean): void {
    for (const waiter of [...this.readinessWaiters]) {
      if (waiter.child === child) waiter.resolve(ready);
    }
  }
}

const workers: Record<HelperLane, PowerShellWorker> = {
  action: new PowerShellWorker('action'),
  uia: new PowerShellWorker('uia'),
  windows: new PowerShellWorker('windows'),
  uia_advisory: new PowerShellWorker('uia_advisory'),
  windows_advisory: new PowerShellWorker('windows_advisory'),
  window_capture: new PowerShellWorker('window_capture'),
  sparse: new PowerShellWorker('sparse'),
};

let cleanupRegistered = false;

function registerCleanup(): void {
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  const stop = () => {
    workers.action.stop();
    workers.uia.stop();
    workers.windows.stop();
    workers.uia_advisory.stop();
    workers.windows_advisory.stop();
    workers.window_capture.stop();
    workers.sparse.stop();
  };
  process.once('exit', stop);
}

export async function runPersistentPowerShell(script: string, timeoutMs = 30000, lane: HelperLane = 'action'): Promise<PowerShellResult> {
  if (process.platform !== 'win32') {
    return { ok: false, output: 'Persistent PowerShell helper is Windows-only.', elapsedMs: 0 };
  }
  registerCleanup();
  return await workers[lane].run(script, timeoutMs);
}

export function computerUsePowerShellLaneReady(lane: HelperLane): boolean {
  return process.platform === 'win32' && workers[lane].ready();
}

export async function prepareComputerUsePowerShellLane(lane: HelperLane, timeoutMs: number): Promise<{ ready: boolean; elapsedMs: number }> {
  if (process.platform !== 'win32') return { ready: false, elapsedMs: 0 };
  registerCleanup();
  return await workers[lane].prepare(timeoutMs);
}

export function stopComputerUsePowerShellLane(lane: HelperLane): void {
  workers[lane].stop();
}

export function stopComputerUsePowerShellHost(): void {
  workers.action.stop();
  workers.uia.stop();
  workers.windows.stop();
  workers.uia_advisory.stop();
  workers.windows_advisory.stop();
  workers.window_capture.stop();
  workers.sparse.stop();
}
