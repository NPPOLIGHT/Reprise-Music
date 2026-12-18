using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace Reprise
{
    internal sealed partial class Player
    {
        // Keep a normal sizable top-level window and its native system menu.
        // WebView2 draws the header and forwards caption gestures to Windows.
        private bool integratedFrame = !SystemInformation.HighContrast;
        private bool frameConnected, previousMaximized;
        private const int WM_NCCALCSIZE=0x83, WM_NCHITTEST=0x84, WM_NCACTIVATE=0x86;
        private const int HTCLIENT=1, HTLEFT=10, HTRIGHT=11, HTTOP=12,
            HTTOPLEFT=13, HTTOPRIGHT=14, HTBOTTOM=15, HTBOTTOMLEFT=16, HTBOTTOMRIGHT=17;
        [StructLayout(LayoutKind.Sequential)]
        private struct BoundsRect { public int Left,Top,Right,Bottom; }
        [StructLayout(LayoutKind.Sequential)]
        private struct Glass { public int Left,Right,Top,Bottom; }

        [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr window);
        [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window,IntPtr after,
            int x,int y,int width,int height,uint flags);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)]
        private static extern IntPtr DefWindowProc(IntPtr window,int message,IntPtr w,IntPtr l);
        [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(
            IntPtr window,int attribute,ref int value,int size);
        [DllImport("dwmapi.dll")] private static extern int DwmExtendFrameIntoClientArea(
            IntPtr window,ref Glass margins);

        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window,out BoundsRect rect);
        private bool restoringSize, wasMinimizedOrMaximized;
        protected override void SetBoundsCore(int x,int y,int w,int h,BoundsSpecified specified)
        {
            // WinForms RestoreWindowBoundsIfNecessary adds the standard caption
            // metrics to a client size that already includes the whole window.
            // Preserve the bounds Windows just chose during this transition.
            BoundsRect bounds;
            if(restoringSize && GetWindowRect(Handle,out bounds)){
                w=bounds.Right-bounds.Left;
                h=bounds.Bottom-bounds.Top;
            }
            base.SetBoundsCore(x,y,w,h,specified);
        }

        private double CurrentScale()
        {
            try {return Math.Max(96u,GetDpiForWindow(Handle))/96.0;}
            catch(EntryPointNotFoundException){return 1.0;}
        }
        private void LimitFrame(Rectangle area,double scale)
        {
            MinimumSize=new Size(Math.Min(area.Width,(int)Math.Round(810*scale)),
                                 Math.Min(area.Height,(int)Math.Round(560*scale)));
        }
        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            if(!integratedFrame)return;
            var area=Screen.FromHandle(Handle).WorkingArea;
            double scale=CurrentScale();
            LimitFrame(area,scale);
            if(WindowState==FormWindowState.Normal) {
                int w=Math.Max(MinimumSize.Width,(int)Math.Round(Math.Min(1270*scale,area.Width*.91)));
                int h=Math.Max(MinimumSize.Height,(int)Math.Round(Math.Min(810*scale,area.Height*.90)));
                Bounds=new Rectangle(area.Left+(area.Width-w)/2,area.Top+(area.Height-h)/2,w,h);
            }
            FrameLayout();
        }

        private void FrameLayout()
        {
            if(!IsHandleCreated || WindowState==FormWindowState.Minimized)return;
            bool large=IsZoomed(Handle);
            int width=(integratedFrame && !large)?(int)Math.Round(5*CurrentScale()):0;
            // The WebView is a child HWND. Leave the resize grips in the host.
            if(Padding.All!=width) Padding=new Padding(width);
            if(previousMaximized!=large) {
                previousMaximized=large;
                PublishFrame();
            }
        }
        private void PublishFrame()
        {
            if(frameConnected) Send(previousMaximized?"window:maximized":"window:normal");
        }
        private void SetupFrame()
        {
            BackColor=Color.FromArgb(3,3,5);
            Resize+=(s,e)=>FrameLayout();
            HandleCreated+=(s,e)=>{
                if(!integratedFrame)return;
                // DWMWA_COLOR_NONE suppresses the system accent rim on Windows 11.
                int none=-2;
                DwmSetWindowAttribute(Handle,34,ref none,4);
                var margin=new Glass {Top=1};
                DwmExtendFrameIntoClientArea(Handle,ref margin);
                FrameLayout();
            };
        }
        private async Task EnableHeader(CoreWebView2 core)
        {
            if(!integratedFrame)return;
            // CSS non-client regions make WebView2 synchronize geometry with
            // the host on scroll. Forward just the actual caption gestures.
            await core.AddScriptToExecuteOnDocumentCreatedAsync(
                "if(window===window.top)window.repriseFrame=true");
        }
        [DllImport("user32.dll")] private static extern bool ReleaseCapture();
        [DllImport("user32.dll")] private static extern IntPtr GetSystemMenu(IntPtr hwnd,bool revert);
        [DllImport("user32.dll")] private static extern int TrackPopupMenu(IntPtr menu,uint flags,
            int x,int y,int reserved,IntPtr hwnd,IntPtr rect);
        [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr hwnd,int msg,IntPtr w,IntPtr l);

        private void CaptionGesture(bool menu)
        {
            if(IsDisposed || closing || !IsHandleCreated)return;
            // Query physical screen coordinates on the host. JS client pixels
            // change scale across monitors and can be stale after a DPI change.
            var point=System.Windows.Forms.Cursor.Position;
            if(menu) {
                var handle=GetSystemMenu(Handle,false);
                if(handle==IntPtr.Zero)return;
                int command=TrackPopupMenu(handle,0x102,point.X,point.Y,0,Handle,IntPtr.Zero);
                if(command!=0)PostMessage(Handle,0x0112,new IntPtr(command),IntPtr.Zero); // WM_SYSCOMMAND
            } else if((Control.MouseButtons & MouseButtons.Left)!=0) {
                ReleaseCapture();
                var xy=new IntPtr((point.X&0xffff)|(point.Y<<16));
                // WM_NCLBUTTONDOWN / HTCAPTION preserves system snap, restore
                // from maximized and the regular window move loop.
                DefWindowProc(Handle,0x00a1,new IntPtr(2),xy);
            }
        }
        private void FrameCommand(string action)
        {
            if(!integratedFrame)return;
            if(action=="ready"){
                frameConnected=true;
                FrameLayout();
                PublishFrame();
            } else if(action.StartsWith("palette:")) {
                string[] parts=action.Split(':');
                if(parts.Length!=3)return;
                bool detail=parts[2]=="detail";
                switch(parts[1]){
                    case "prism": BackColor=Color.FromArgb(3,3,5);break;
                    case "night": BackColor=Color.FromArgb(14,21,28);break;
                    case "paper": BackColor=Color.FromArgb(245,240,229);break;
                    case "lines": BackColor=Color.FromArgb(253,253,251);break;
                    case "classic": BackColor=detail?Color.FromArgb(38,42,53):Color.White;break;
                }
            } else if(action=="Drag" || action=="Menu") {
                // Native moving and menu tracking must run after WebMessageReceived.
                BeginInvoke(new Action(()=>CaptionGesture(action=="Menu")));
            } else if(action=="Minimize")BeginInvoke(new Action(MinimizeToTray));
            else if(action=="Maximize")BeginInvoke(new Action(delegate {
                WindowState=IsZoomed(Handle)?FormWindowState.Normal:FormWindowState.Maximized;
            }));
            else if(action=="Close")BeginInvoke(new Action(Close));
        }

        private bool FrameMessage(ref Message m)
        {
            if(!integratedFrame)return false;
            if(m.Msg==0x0047) { // WM_WINDOWPOSCHANGED
                bool previous=wasMinimizedOrMaximized;
                wasMinimizedOrMaximized=IsZoomed(m.HWnd) || IsIconic(m.HWnd);
                if(previous && !wasMinimizedOrMaximized){
                    restoringSize=true;
                    try {base.WndProc(ref m);}
                    finally {restoringSize=false;}
                    return true;
                }
            }
            if(m.Msg==0x02E0 && m.LParam!=IntPtr.Zero) { // WM_DPICHANGED
                var r=(BoundsRect)Marshal.PtrToStructure(m.LParam,typeof(BoundsRect));
                var suggested=Rectangle.FromLTRB(r.Left,r.Top,r.Right,r.Bottom);
                double scale=(m.WParam.ToInt64()&0xffff)/96.0;
                LimitFrame(Screen.FromRectangle(suggested).WorkingArea,scale);
                if(WindowState==FormWindowState.Normal) Bounds=suggested;
                FrameLayout();
                m.Result=IntPtr.Zero;
                return true;
            }
            if(m.Msg==WM_NCCALCSIZE) {
                // The first RECT is the proposed window in both message forms.
                // Maximizing normally extends it past the work area for the
                // invisible resize border. Keep controls inside this monitor.
                if(IsZoomed(m.HWnd) && m.LParam!=IntPtr.Zero){
                    var r=(BoundsRect)Marshal.PtrToStructure(m.LParam,typeof(BoundsRect));
                    var full=Rectangle.FromLTRB(r.Left,r.Top,r.Right,r.Bottom);
                    var area=Rectangle.Intersect(full,Screen.FromRectangle(full).WorkingArea);
                    if(area.Width>0 && area.Height>0){
                        r.Left=area.Left;r.Top=area.Top;r.Right=area.Right;r.Bottom=area.Bottom;
                        Marshal.StructureToPtr(r,m.LParam,false);
                    }
                }
                m.Result=IntPtr.Zero;
                return true;
            }
            if(m.Msg==WM_NCACTIVATE) {
                m.Result=DefWindowProc(m.HWnd,m.Msg,m.WParam,new IntPtr(-1));
                return true;
            }
            if(m.Msg!=WM_NCHITTEST)return false;
            int hit=HTCLIENT;
            if(!IsZoomed(m.HWnd)) {
                long pos=m.LParam.ToInt64();
                var pt=PointToClient(new Point((short)pos,(short)(pos>>16)));
                int edge=Padding.Left;
                int x=pt.X, y=pt.Y, w=ClientSize.Width, h=ClientSize.Height;
                if(y<edge)hit=x<edge*2?HTTOPLEFT:x>=w-edge*2?HTTOPRIGHT:HTTOP;
                else if(y>=h-edge)hit=x<edge*2?HTBOTTOMLEFT:x>=w-edge*2?HTBOTTOMRIGHT:HTBOTTOM;
                else if(x<edge)hit=y<edge*2?HTTOPLEFT:y>=h-edge*2?HTBOTTOMLEFT:HTLEFT;
                else if(x>=w-edge)hit=y<edge*2?HTTOPRIGHT:y>=h-edge*2?HTBOTTOMRIGHT:HTRIGHT;
            }
            m.Result=new IntPtr(hit);
            return true;
        }
    }
}
