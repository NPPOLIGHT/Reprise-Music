using System;
using System.Drawing;
using System.Linq;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace Reprise
{
    internal sealed partial class Player
    {
        private NotifyIcon tray;
        private ToolStripMenuItem play;
        private Label words;
        private Form desktop;
        private string currentLine="余韵";
        private bool hidden;
        private string output="";
        private Timer devices;
        private static readonly int[] KeysMedia={0xB3,0xB1,0xB0,0xB2};
        private static readonly string[] Commands={"playPause","previous","next","pause"};
        [DllImport("user32.dll")] private static extern bool RegisterHotKey(IntPtr hwnd,int id,uint modifiers,uint key);
        [DllImport("user32.dll")] private static extern bool UnregisterHotKey(IntPtr hwnd,int id);

        private void Send(string data)
        {
            if(!IsDisposed && web.CoreWebView2!=null) web.CoreWebView2.PostWebMessageAsString(data);
        }
        private void SetupDesktop()
        {
            tray=new NotifyIcon {Icon=Icon,Text="余韵 · Reprise",Visible=true};
            var menu=new ContextMenuStrip();
            menu.Items.Add("打开余韵",null,(s,e)=>Restore());
            play=new ToolStripMenuItem("播放",null,(s,e)=>Send("playPause"));
            menu.Items.Add(play);
            menu.Items.Add("上一首",null,(s,e)=>Send("previous"));
            menu.Items.Add("下一首",null,(s,e)=>Send("next"));
            menu.Items.Add("桌面歌词",null,(s,e)=>ToggleWords());
            menu.Items.Add("退出",null,(s,e)=>Close());
            tray.ContextMenuStrip=menu;
            tray.DoubleClick+=(s,e)=>Restore();
            Resize+=(s,e)=>{
                if(WindowState==FormWindowState.Minimized && Visible)MinimizeToTray();
            };
            devices=new Timer {Interval=4500};
            devices.Tick+=(s,e)=>RefreshDevice();
            devices.Start();
            FormClosed+=(s,e)=>{
                devices.Dispose();
                if(desktop!=null)desktop.Dispose();
                tray.Visible=false;
                tray.Dispose();
                menu.Dispose();
            };
        }
        private void MinimizeToTray()
        {
            if(hidden)return;
            hidden=true;
            Hide();
            for(int i=0;i<KeysMedia.Length;i++)RegisterHotKey(Handle,201+i,0x4000,(uint)KeysMedia[i]);
        }
        private void Restore()
        {
            if(hidden) {
                for(int i=0;i<KeysMedia.Length;i++)UnregisterHotKey(Handle,201+i);
                hidden=false;
            }
            bool large=previousMaximized;
            Show();
            WindowState=large?FormWindowState.Maximized:FormWindowState.Normal;
            Activate();
        }
        protected override void WndProc(ref Message m)
        {
            if(FrameMessage(ref m))return;
            if(m.Msg==0x0312 && hidden) {
                int id=m.WParam.ToInt32()-201;
                if(id>=0 && id<Commands.Length){Send(Commands[id]);m.Result=new IntPtr(1);return;}
            }
            if(m.Msg==0x0319) {
                int key=(int)((m.LParam.ToInt64()>>16)&0xfff);
                if(key>=11 && key<=14) {
                    Send(new string[]{"next","previous","pause","playPause"}[key-11]);
                    m.Result=new IntPtr(1);return;
                }
            }
            base.WndProc(ref m);
        }

        private void ToggleWords()
        {
            if(desktop!=null && !desktop.IsDisposed) {
                desktop.Close();desktop=null;words=null;return;
            }
            var area=Screen.FromControl(this).WorkingArea;
            int w=Math.Min(800,area.Width-36);
            desktop=new Form {Text="余韵桌面歌词",ShowInTaskbar=false,FormBorderStyle=FormBorderStyle.None,
                BackColor=Color.FromArgb(17,18,23),TopMost=true,Opacity=.91,StartPosition=FormStartPosition.Manual,
                Bounds=new Rectangle(area.Left+(area.Width-w)/2,area.Bottom-132,w,76)};
            words=new Label {Text=currentLine,Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleCenter,
                Font=new Font("Microsoft YaHei UI",18,FontStyle.Bold),ForeColor=Color.FromArgb(147,236,240),
                AutoEllipsis=true,UseMnemonic=false,Padding=new Padding(14,0,14,0)};
            var close=new Button {Text="×",Dock=DockStyle.Right,Width=40,FlatStyle=FlatStyle.Flat,
                Font=new Font("Segoe UI",14),ForeColor=Color.White};
            close.FlatAppearance.BorderSize=0;
            close.Click+=(s,e)=>ToggleWords();
            Point origin=Point.Empty;
            words.MouseDown+=(s,e)=>{origin=e.Location;};
            words.MouseMove+=(s,e)=>{
                if(e.Button==MouseButtons.Left)desktop.Location=new Point(
                    desktop.Left+e.X-origin.X,desktop.Top+e.Y-origin.Y);
            };
            desktop.Controls.Add(words);
            desktop.Controls.Add(close);
            desktop.Show();
        }
        private void UpdateDisplay(string data,bool lyric)
        {
            if(data.Length>100000)return;
            var state=json.Deserialize<System.Collections.Generic.Dictionary<string,object>>(data);
            string title=state.ContainsKey("title")?Convert.ToString(state["title"]):"余韵";
            if(lyric) {
                string text=Convert.ToString(state["line"]);
                currentLine=String.IsNullOrWhiteSpace(text)?title:text;
                if(words!=null && !words.IsDisposed)words.Text=currentLine;
            } else {
                play.Text=Convert.ToBoolean(state["playing"])?"暂停":"播放";
                tray.Text=("余韵 · "+title).Substring(0,Math.Min(58,("余韵 · "+title).Length));
            }
        }
        private void RefreshDevice()
        {
            string name=OutputName.Read();
            if(name!=output && !String.IsNullOrEmpty(name)){output=name;Send("route:"+name);}
        }

        private void Export(string data)
        {
            var doc=json.Deserialize<System.Collections.Generic.Dictionary<string,string>>(data);
            var name=Path.GetFileName(doc["name"]);
            var ext=Path.GetExtension(name).ToLowerInvariant();
            if(!new string[]{".csv",".json",".m3u8"}.Contains(ext)) return;
            using(var dialog=new SaveFileDialog {
                Title="从余韵导出", FileName=name,Filter="余韵导出文件|*"+ext,DefaultExt=ext.TrimStart('.'),
                OverwritePrompt=true,AddExtension=true,RestoreDirectory=true
            }) {
                if(dialog.ShowDialog(this)!=DialogResult.OK)return;
                if(!String.Equals(Path.GetExtension(dialog.FileName),ext,StringComparison.OrdinalIgnoreCase)) {
                    Send("notice:导出文件的扩展名需要为 "+ext);return;
                }
                File.WriteAllText(dialog.FileName,doc["text"],new System.Text.UTF8Encoding(false));
                Send("notice:已保存到所选位置。");
            }
        }
    }
    // Read the current multimedia render endpoint only, never change system volume.
    internal static class OutputName
    {
        [ComImport,Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] private class Enumerator {}
        [ComImport,Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Devices {
            void Enumerate(int flow,uint mask,out IntPtr items);
            void Default(int flow,int role,out Device device);
        }
        [ComImport,Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Device {
            void Activate(ref Guid id,int ctx,IntPtr data,out IntPtr instance);
            void Open(int access,out Properties store);
        }
        [StructLayout(LayoutKind.Sequential)] private struct Key { public Guid fmtid; public uint pid; }
        [StructLayout(LayoutKind.Explicit,Size=24)] private struct Value {
            [FieldOffset(0)] public ushort type;
            [FieldOffset(8)] public IntPtr ptr;
        }
        [ComImport,Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Properties {
            void Count(out uint count);
            void At(uint index,out Key key);
            void Read(ref Key key,out Value value);
        }
        [DllImport("ole32.dll")] private static extern int PropVariantClear(ref Value value);
        internal static string Read() {
            Devices devices=null;Device device=null;Properties store=null;
            try {
                devices=(Devices)new Enumerator();
                devices.Default(0,1,out device);
                device.Open(0,out store);
                var key=new Key {fmtid=new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"),pid=14};
                Value value;
                store.Read(ref key,out value);
                try{return value.type==31?Marshal.PtrToStringUni(value.ptr):"";}
                finally {PropVariantClear(ref value);}
            } catch(Exception){return "";}
            finally {
                if(store!=null)Marshal.ReleaseComObject(store);
                if(device!=null)Marshal.ReleaseComObject(device);
                if(devices!=null)Marshal.ReleaseComObject(devices);
            }
        }
    }
}
