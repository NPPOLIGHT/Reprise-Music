using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using Reprise;

// Compile this separate probe with LyricDrawing.cs and LyricWindow.cs.
// It uses only a private test window and a pair of synthetic lyric lines.
internal static class LyricProbe
{
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hwnd,int msg,IntPtr data,IntPtr xy);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    static readonly string path=AppDomain.CurrentDomain.BaseDirectory;
    static void Check(bool condition,string text) {
        if(!condition)throw new Exception(text);
    }
    static void Preview(LyricDrawing style,float reveal,string name) {
        style.Width=760;
        using(var image=new Bitmap(1140,201,PixelFormat.Format32bppPArgb)){
            using(var g=Graphics.FromImage(image))style.Draw(g,1.5f,reveal,-1);
            int ink=0,upper=0,absent=0;
            for(int y=0;y<image.Height;y++)
                for(int x=0;x<image.Width;x++){
                    int a=image.GetPixel(x,y).A;
                    if(a==0)absent++;
                    else if(y<64)upper++;
                    else if(a>220)ink++;
                }
            image.Save(Path.Combine(path,name+".png"),ImageFormat.Png);
            // The hover strip occupies the upper 64 pixels. Evaluate the
            // lyric background independently and require clear margins.
            Check(absent+upper>image.Width*image.Height*.80 && ink>1300,"text alpha "+name+" empty "+absent+" opaque "+ink);
            for(int y=0;y<image.Height;y++)
                Check(image.GetPixel(30,y).A==0 && image.GetPixel(image.Width-30,y).A==0,"opaque margin");
            Check(reveal==0?upper==0:upper>4000,"toolbar alpha");
        }
    }
    static IntPtr At(int x,int y){return new IntPtr((y<<16)|x);}
    static void Click(LyricWindow w,LyricDrawing style,int action) {
        float ratio=GetDpiForWindow(w.Handle)/96f;
        var hit=style.Ink;
        for(int i=0;i<6;i++)SendMessage(w.Handle,0x200,IntPtr.Zero,At((int)(hit.X*ratio+5),(int)(hit.Y*ratio+5)));
        var rect=style.ControlAt(action);
        IntPtr pos=At((int)((rect.X+rect.Width*.5f)*ratio),(int)((rect.Y+rect.Height*.5f)*ratio));
        SendMessage(w.Handle,0x201,new IntPtr(1),pos);
        SendMessage(w.Handle,0x202,IntPtr.Zero,pos);
    }
    [STAThread]
    static int Main() {
        var log=new StringBuilder();
        try {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var style=new LyricDrawing{Text="潮声渐远，星光落在海面",Following="风正吹过安静的船帆",Playing=true};
            Preview(style,0,"lyrics-clear");
            Preview(style,1,"lyrics-tools");
            log.AppendLine("Transparent background and hover toolbar passed");
            using(var under=new Form())
            using(var overlay=new LyricWindow(style,s=>log.AppendLine("Command "+s),b=>log.AppendLine("Locked "+b))) {
                var area=Screen.PrimaryScreen.WorkingArea;
                under.FormBorderStyle=FormBorderStyle.None;under.StartPosition=FormStartPosition.Manual;
                under.Bounds=area;under.BackColor=Color.White;under.Show();
                var center=new Point(area.Left+area.Width/2,area.Top+area.Height/2);
                overlay.Present(area,center,GetDpiForWindow(under.Handle)/96f);
                Application.DoEvents();
                var empty=new Point(overlay.Left+8,overlay.Top+8);
                Check(WindowFromPoint(empty)==under.Handle,"transparent margin");
                var ink=Point.Empty;
                for(int y=overlay.Top+60;y<overlay.Bottom && ink.IsEmpty;y+=3)
                    for(int x=overlay.Left+30;x<overlay.Right-30;x+=3)
                        if(WindowFromPoint(new Point(x,y))==overlay.Handle) {ink=new Point(x,y);break;}
                Check(!ink.IsEmpty,"foreground text");
                overlay.LockWindow(true);
                Check(WindowFromPoint(ink)==under.Handle,"locked pass-through");
                overlay.LockWindow(false);
                Check(WindowFromPoint(ink)==overlay.Handle,"unlocked passthrough");
                foreach(int action in new[]{0,1,2,3,4,5,6,7})Click(overlay,style,action);
                Check(overlay.Locked && style.Tone==1 && style.FontSize==30 && !style.TwoLines,"toolbar toggles");
                foreach(string command in new[]{"previous","playPause","next"})
                    Check(log.ToString().Contains("Command "+command),"control "+command);
                overlay.LockWindow(false);
                Click(overlay,style,8);
                Check(overlay.IsDisposed,"close button");
            }
            log.AppendLine("PASS");
            return 0;
        }catch(Exception e){log.AppendLine(e.ToString());return 1;}
        finally {File.WriteAllText(Path.Combine(path,"result.txt"),log.ToString(),Encoding.UTF8);}
    }
}
