using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("余韵")]
[assembly: AssemblyProduct("余韵 Reprise")]
[assembly: AssemblyVersion("0.2.2.0")]

namespace Reprise
{
    internal sealed partial class Player : Form
    {
        private const string Origin = "https://reprise.invalid";
        private const string Page = Origin + "/reprise.html";
        private readonly string home = Path.Combine(
            Environment.GetEnvironmentVariable("LOCALAPPDATA") ??
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Reprise");
        private readonly WebView2 web = new WebView2();
        private Library library;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer{MaxJsonLength=16*1024*1024};
        private bool closing;
        private bool ready;

        public Player()
        {
            SetupFrame();
            Text = "余韵 · Reprise";
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96,96);
            ClientSize = new Size(1180,770);
            MinimumSize = new Size(810,560);
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            web.Dock = DockStyle.Fill;
            web.DefaultBackgroundColor = BackColor;
            FormClosing += delegate(object sender, FormClosingEventArgs e) {
                if (e.CloseReason != CloseReason.UserClosing || ready || web.CoreWebView2 == null) return;
                e.Cancel = true;
                if (!closing) {
                    closing = true;
                    BeginInvoke(new Action(async delegate {
                        try {
                            await web.CoreWebView2.ExecuteScriptAsync("window.repriseClose?.()");
                            await Task.Delay(1200);
                        } catch (Exception) { }
                        if (!IsDisposed && !ready) { ready = true; Close(); }
                    }));
                }
            };
            Controls.Add(web);
            Shown += async delegate {
                try { await StartPlayer(); }
                catch (Exception error) {
                    MessageBox.Show(this,
                        "无法启动播放器。请确认已安装 Microsoft Edge WebView2 运行时。\n"+error.Message,
                        "余韵",MessageBoxButtons.OK,MessageBoxIcon.Error);
                    Close();
                }
            };
        }
        private async Task StartPlayer()
        {
            Directory.CreateDirectory(home);
            library=new Library(home);
            SetupDesktop();
            var env = await CoreWebView2Environment.CreateAsync(null,Path.Combine(home,"Browser"));
            await web.EnsureCoreWebView2Async(env);
            var core = web.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.NewWindowRequested += (s,e) => e.Handled = true;
            core.NavigationStarting += (s,e) => e.Cancel = e.Uri != Page;
            core.PermissionRequested += (s,e) => e.State = CoreWebView2PermissionState.Deny;
            core.DocumentTitleChanged += (s,e) => Text = core.DocumentTitle;
            core.AddWebResourceRequestedFilter(Origin+"/*",CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += Serve;
            core.WebMessageReceived += Receive;
            await EnableHeader(core);
            core.Navigate(Page);
        }

        private async void Receive(object sender,CoreWebView2WebMessageReceivedEventArgs e)
        {
            if(e.Source!=Page)return;
            try {
                string text=e.TryGetWebMessageAsString();
                if(text=="quit"){ ready=true;BeginInvoke(new Action(Close)); }
                else if(text=="ready"){ output=""; RefreshDevice(); }
                else if(text.StartsWith("window:"))FrameCommand(text.Substring(7));
                else if(text=="tray")BeginInvoke(new Action(MinimizeToTray));
                else if(text=="toggleLyrics")BeginInvoke(new Action(ToggleWords));
                else if(text.StartsWith("state:"))UpdateDisplay(text.Substring(6),false);
                else if(text.StartsWith("lyric:"))UpdateDisplay(text.Substring(6),true);
                else if(text.StartsWith("forget:"))library.Forget(text.Substring(7));
                else if(text=="output")System.Diagnostics.Process.Start(
                    new System.Diagnostics.ProcessStartInfo("ms-settings:apps-volume"){UseShellExecute=true});
                else if(text.StartsWith("save:") && text.Length<=16*1024*1024) {
                    BeginInvoke(new Action(delegate{
                        try{Export(text.Substring(5));}
                        catch(Exception){Send("notice:未能保存文件，请检查所选位置。");}
                    }));
                } else if(text=="folder"||text=="open") {
                    // Native modal dialogs must not nest the WebView message loop.
                    await Task.Yield();
                    if(text=="folder"){
                        using(var picker=new FolderBrowserDialog {
                            Description="选择本机音乐文件夹（包含子目录）",ShowNewFolderButton=false
                        }) {
                            if(picker.ShowDialog(this)!=DialogResult.OK)return;
                            library.GrantFolder(picker.SelectedPath);
                            Send("folderReady");
                        }
                    } else {
                        string[] selected;
                        using(var picker=new OpenFileDialog {
                            Filter="本地音乐|"+Library.Extensions,Title="添加音乐到余韵",
                            Multiselect=true,CheckFileExists=true,RestoreDirectory=true
                        }) {
                            if(picker.ShowDialog(this)!=DialogResult.OK)return;
                            selected=picker.FileNames;
                        }
                        string list=await Task.Run(()=>library.Index(selected));
                        web.CoreWebView2.PostWebMessageAsJson(list);
                    }
                }
            } catch(Exception) { if (!closing)Send("notice:操作未完成，请检查本机的文件或设备权限。"); }
        }
        private async void Serve(object sender,CoreWebView2WebResourceRequestedEventArgs e)
        {
            var wait=e.GetDeferral();
            try {
                var env=web.CoreWebView2.Environment;
                var uri=new Uri(e.Request.Uri);
                string type=uri.AbsolutePath=="/library"?"application/json; charset=utf-8":"application/octet-stream";
                Stream data=null;
                if(uri.AbsoluteUri==Page){
                    type="text/html; charset=utf-8";
                    data=Assembly.GetExecutingAssembly().GetManifestResourceStream("Reprise.html");
                } else if(e.Request.Method=="GET") {
                    try{
                        var bytes=await Task.Run(()=>library.Read(uri));
                        if(bytes!=null)data=new MemoryStream(bytes,false);
                    } catch(IOException){}
                    catch(UnauthorizedAccessException){}
                }
                if(IsDisposed)return;
                e.Response=data==null ?
                    env.CreateWebResourceResponse(null,404,"Missing","Cache-Control: no-store"):
                    env.CreateWebResourceResponse(data,200,"OK","Content-Type: "+type+
                        "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff");
            } catch(Exception){
                if(!IsDisposed && !closing)Send("notice:本地文件读取失败。");
            } finally {wait.Complete();}
        }

        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new Player());
        }
    }
}
