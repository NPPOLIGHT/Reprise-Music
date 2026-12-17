using System;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace Reprise
{
    internal sealed class LyricWindow : Form
    {
        private const int Layered=0x80000,Transparent=0x20,NoActivate=0x08000000;
        private readonly LyricDrawing style;
        private readonly Action<string> command;
        private readonly Action<bool> setLocked;
        private readonly Timer hoverTimer=new Timer();
        private readonly ToolTip tips=new ToolTip{ShowAlways=true,InitialDelay=500};
        private bool dragging,locked,attached;
        private int over=-1,pressed=-1;
        private float scale=1,reveal;
        private Point dragMouse,dragWindow;
        private Bitmap bitmap;
        private IntPtr dc,dib,previous;
        private readonly string[] labels={"上一首","播放","下一首","单行或双行","减小字号","增大字号","切换歌词颜色","锁定穿透 · 在托盘解锁","关闭桌面歌词"};

        [StructLayout(LayoutKind.Sequential,Pack=1)]
        private struct Blend {public byte op,flags,alpha,format;}
        [StructLayout(LayoutKind.Sequential)]
        private struct Header {
            public uint cb; public int width,height;public ushort planes,bits;
            public uint compression,size;public int xppm,yppm;public uint colors,important;
        }
        [DllImport("user32.dll",SetLastError=true)]
        private static extern bool UpdateLayeredWindow(IntPtr window,IntPtr target,ref Point origin,ref Size size,
            IntPtr source,ref Point from,int key,ref Blend blend,int style);
        [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr h,int index);
        [DllImport("user32.dll")] private static extern int SetWindowLong(IntPtr h,int index,int value);
        [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr h);
        [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr hdc);
        [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr hdc,IntPtr obj);
        [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
        [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr hdc);
        [DllImport("gdi32.dll",SetLastError=true)]
        private static extern IntPtr CreateDIBSection(IntPtr hdc,ref Header info,uint usage,out IntPtr pixels,IntPtr file,uint offset);

        protected override bool ShowWithoutActivation {get{return true;}}
        protected override CreateParams CreateParams {
            get{
                var p=base.CreateParams;
                p.ExStyle|=Layered|NoActivate|0x80;
                if(locked)p.ExStyle|=Transparent;
                return p;
            }
        }
        internal LyricWindow(LyricDrawing drawing,Action<string> send,Action<bool> onLock) {
            command=send;style=drawing;setLocked=onLock;
            FormBorderStyle=FormBorderStyle.None;
            StartPosition=FormStartPosition.Manual;
            Text="余韵桌面歌词";ShowInTaskbar=false;TopMost=true;
            AutoScaleMode=AutoScaleMode.None;
            hoverTimer.Interval=135;
            hoverTimer.Tick+=(s,e)=>CheckPointer(PointToClient(Cursor.Position));
        }
        internal void Present(Rectangle area,Point? center,float dpiScale) {
            scale=dpiScale;
            var p=center??new Point(area.Left+area.Width/2,area.Bottom-(int)(105*scale));
            Arrange(p,area);
            Show();
            attached=true;
            UpdateScale();
            RefreshPixels();
            hoverTimer.Start();
        }
        internal Point Center {get{return new Point(Left+Width/2,Top+Height/2);}}
        private void Arrange(Point p,Rectangle area) {
            int w=Math.Min((int)Math.Round(1100*scale),Math.Max(1,area.Width-20));
            int h=(int)Math.Ceiling(style.Height*scale);
            Left=Math.Max(area.Left,Math.Min(area.Right-w,p.X-w/2));
            Top=Math.Max(area.Top,Math.Min(area.Bottom-h,p.Y-h/2));
            Size=new Size(w,h);
            style.Width=w/scale;
        }
        private void UpdateScale() {
            float next=scale;
            try{next=Math.Max(96u,GetDpiForWindow(Handle))/96f;}catch(EntryPointNotFoundException){}
            if(Math.Abs(next-scale)<.01f)return;
            var center=Center;scale=next;
            Arrange(center,Screen.FromPoint(center).WorkingArea);
        }
        private void FreePixels(){
            if(bitmap!=null){bitmap.Dispose();bitmap=null;}
            if(previous!=IntPtr.Zero)SelectObject(dc,previous);
            if(dib!=IntPtr.Zero)DeleteObject(dib);
            if(dc!=IntPtr.Zero)DeleteDC(dc);
            dc=dib=previous=IntPtr.Zero;
        }
        private void AllocatePixels(){
            if(bitmap!=null && bitmap.Size==Size)return;
            FreePixels();
            dc=CreateCompatibleDC(IntPtr.Zero);
            var info=new Header{cb=40,width=Width,height=-Height,planes=1,bits=32};
            IntPtr pixels;
            dib=CreateDIBSection(dc,ref info,0,out pixels,IntPtr.Zero,0);
            if(dc==IntPtr.Zero || dib==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error());
            previous=SelectObject(dc,dib);
            bitmap=new Bitmap(Width,Height,Width*4,PixelFormat.Format32bppPArgb,pixels);
        }
        internal void RefreshPixels(){
            if(!attached || IsDisposed)return;
            AllocatePixels();
            using(var g=Graphics.FromImage(bitmap))style.Draw(g,scale,reveal,over);
            var from=Point.Empty;
            var pos=Location;
            var dimensions=Size;
            var operation=new Blend{alpha=255,format=1};
            if(!UpdateLayeredWindow(Handle,IntPtr.Zero,ref pos,ref dimensions,dc,ref from,0,ref operation,2))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        internal bool Locked {get{return locked;}}
        internal void LockWindow(bool on) {
            if(locked==on)return;
            locked=on;
            int attributes=GetWindowLong(Handle,-20);
            SetWindowLong(Handle,-20,on?attributes|Transparent:attributes&~Transparent);
            if(on){
                hoverTimer.Stop();
                reveal=0;over=pressed=-1;dragging=Capture=false;
                tips.RemoveAll();RefreshPixels();
            }else hoverTimer.Start();
            setLocked(on);
        }
        private PointF Logical(Point point) {return new PointF(point.X/scale,point.Y/scale);}
        private void CheckPointer(Point client){
            if(locked || !attached)return;
            var p=Logical(client);
            var hit=style.Ink;
            hit.Inflate(22,13);
            bool show=dragging || hit.Contains(p);
            if(reveal>0) {
                var bridge=RectangleF.Union(hit,style.Toolbar);
                bridge.Inflate(5,6);
                show|=bridge.Contains(p);
            }
            int next=show && reveal>.25f?style.Hit(p):-1;
            float blend=show?Math.Min(1f,reveal+.22f):Math.Max(0f,reveal-.13f);
            hoverTimer.Interval=blend>0 && blend<1?24:show?65:145;
            if(next==over && Math.Abs(blend-reveal)<.005)return;
            if(next!=over) {
                over=next;
                Cursor=over>=0?Cursors.Hand:Cursors.SizeAll;
                tips.SetToolTip(this,over<0?"":over==1 && style.Playing?"暂停":labels[over]);
            }
            reveal=blend;RefreshPixels();
        }
        protected override void OnMouseDown(MouseEventArgs e) {
            base.OnMouseDown(e);
            if(locked || e.Button!=MouseButtons.Left)return;
            int hit=style.Hit(Logical(e.Location));
            if(reveal>.3f && hit>=0){pressed=hit;Capture=true;return;}
            dragging=true;dragMouse=Cursor.Position;dragWindow=Location;Capture=true;
        }
        protected override void OnMouseMove(MouseEventArgs e) {
            base.OnMouseMove(e);
            if(!dragging || locked){if(!locked)CheckPointer(e.Location);return;}
            var at=Cursor.Position;
            var area=Screen.FromPoint(at).WorkingArea;
            int x=dragWindow.X+at.X-dragMouse.X,y=dragWindow.Y+at.Y-dragMouse.Y;
            Location=new Point(Math.Max(area.Left,Math.Min(area.Right-Width,x)),
                Math.Max(area.Top,Math.Min(area.Bottom-Height,y)));
        }
        protected override void OnMouseUp(MouseEventArgs e) {
            base.OnMouseUp(e);
            if(e.Button!=MouseButtons.Left)return;
            bool moved=dragging;
            int hit=pressed;
            pressed=-1;dragging=false;Capture=false;
            if(locked)return;
            if(moved){UpdateScale();RefreshPixels();return;}
            if(hit<0 || style.Hit(Logical(e.Location))!=hit)return;
            switch(hit) {
                case 0:command("previous");return;
                case 1:command("playPause");return;
                case 2:command("next");return;
                case 3:style.TwoLines=!style.TwoLines;break;
                case 4:case 5:
                    style.FontSize=Math.Max(18,Math.Min(56,style.FontSize+(hit==4?-2:2)));
                    var center=Center;
                    Arrange(center,Screen.FromPoint(center).WorkingArea);break;
                case 6:style.Tone=(style.Tone+1)%style.Tones.Length;break;
                case 7:LockWindow(true);return;
                case 8:Close();return;
            }
            RefreshPixels();
        }
        protected override void WndProc(ref Message m) {
            if(m.Msg==0x21){m.Result=new IntPtr(3);return;} // MA_NOACTIVATE
            if(m.Msg==0x84 && locked){m.Result=new IntPtr(-1);return;}
            base.WndProc(ref m);
            if(m.Msg==0x02e0 && attached && !dragging){
                UpdateScale();RefreshPixels();
            }
        }
        protected override void Dispose(bool disposing){
            if(disposing && attached) {
                attached=false;hoverTimer.Dispose();tips.Dispose();FreePixels();
            }
            base.Dispose(disposing);
        }
    }
}
