using System;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using System.Threading;

class PixelProbe : Form {
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rectangle rect);
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override void OnPaint(PaintEventArgs e) {
        var g = e.Graphics;
        int w = ClientSize.Width, h = ClientSize.Height;
        g.Clear(Color.Black);
        g.FillRectangle(Brushes.Red,0,0,32,32);
        g.FillRectangle(Brushes.Lime,w-32,0,32,32);
        g.FillRectangle(Brushes.Blue,0,h-32,32,32);
        g.FillRectangle(Brushes.Yellow,w-32,h-32,32,32);
        g.FillRectangle(Brushes.White,40,45,160,80);
        g.FillRectangle(Brushes.Teal,w/2,h/2,100,48);
    }
    [STAThread] static void Main(string[] args) {
        SetThreadDpiAwarenessContext(new IntPtr(int.Parse(args[0])));
        var f = new PixelProbe { Text="NM DPI probe", ClientSize=new Size(600,360), AutoScaleMode=AutoScaleMode.None };
        f.Shown += delegate {
            f.Refresh();
            Rectangle rect;
            GetWindowRect(f.Handle,out rect);
            Point origin=f.PointToScreen(Point.Empty);
            Console.WriteLine("0x{0:X} {1} {2} {3} {4} {5} {6}", f.Handle.ToInt64(),
                rect.Width-rect.X,rect.Height-rect.Y,origin.X-rect.X,origin.Y-rect.Y,f.ClientSize.Width,f.ClientSize.Height);
            new Thread(delegate() {Console.ReadLine(); f.BeginInvoke((Action)f.Close);}) { IsBackground=true }.Start();
        };
        Application.Run(f);
    }
}
