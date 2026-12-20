using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace Reprise
{
    // Keep the list of grants separate from a snapshot of available files.
    // A disconnected drive cannot cause the user's grant to be discarded.
    internal sealed class Library
    {
        private readonly string home;
        private readonly object sync = new object();
        private readonly Dictionary<string,string> tracks = new Dictionary<string,string>();
        private readonly HashSet<string> singles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly HashSet<string> folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private const string FolderExtensions = "*.mp3;*.wav;*.flac;*.ogg;*.oga;*.opus;*.m4a;*.aac;*.ncm";
        // MP4 may be a movie. Only inspect explicitly selected files.
        internal const string Extensions = FolderExtensions+";*.mp4";
        internal Library(string root)
        {
            home = root;
            Directory.CreateDirectory(root);
            ReadGrants("music.list",singles);
            ReadGrants("folders.list",folders);
        }
        private void ReadGrants(string name,HashSet<string> list)
        {
            var path=Path.Combine(home,name);
            if (!File.Exists(path)) return;
            foreach (var line in File.ReadAllLines(path,Encoding.UTF8))
                if (Local(line)) list.Add(line);
        }
        private void WriteGrants(string name,HashSet<string> list)
        {
            string file=Path.Combine(home,name);
            string tmp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
            File.WriteAllLines(tmp,list,Encoding.UTF8);
            if(File.Exists(file)) File.Replace(tmp,file,null);
            else File.Move(tmp,file);
        }
        private static bool Local(string path)
        {
            return !String.IsNullOrWhiteSpace(path) && path.Length>=3 && Char.IsLetter(path[0])
                && path[1]==':' && path[2]=='\\' && path.IndexOf(':',2)<0;
        }
        private static bool Audio(string path,bool selected=false)
        {
            return (selected?Extensions:FolderExtensions).Split(';').Contains("*"+Path.GetExtension(path).ToLowerInvariant());
        }
        private static string Hex(byte[] bytes)
        {
            return BitConverter.ToString(bytes).Replace("-","").ToLowerInvariant();
        }
        internal static string Id(string path)
        {
            using (var sha=SHA256.Create()) return Hex(sha.ComputeHash(Encoding.UTF8.GetBytes(path.ToUpperInvariant())));
        }
        internal void GrantFolder(string selected)
        {
            if(!Local(selected) || !Directory.Exists(selected)) throw new IOException("请选择本机或移动磁盘的文件夹。");
            lock(sync) {
                folders.Add(Path.GetFullPath(selected));
                WriteGrants("folders.list",folders);
            }
        }
        internal void Forget(string id)
        {
            lock(sync) {
                string file;
                if (tracks.TryGetValue(id,out file) && singles.Remove(file)) WriteGrants("music.list",singles);
                tracks.Remove(id);
            }
        }
        private static bool Linked(string path)
        {
            return (File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0;
        }
        private static IEnumerable<string> Enumerate(string root)
        {
            var pending=new Stack<string>();
            pending.Push(root);
            while(pending.Count>0) {
                var dir=pending.Pop();
                string[] names;
                try {
                    if(Linked(dir))continue;
                    foreach(var sub in Directory.GetDirectories(dir)) pending.Push(sub);
                    names=Directory.GetFiles(dir);
                } catch(IOException){continue;}
                catch(UnauthorizedAccessException){continue;}
                Array.Sort(names,StringComparer.OrdinalIgnoreCase);
                foreach(var file in names)if(Audio(file))yield return file;
            }
        }
        private static string Cover(string song)
        {
            foreach(var ext in new[]{".jpg",".jpeg",".png",".webp"}) {
                var name=Path.ChangeExtension(song,ext);
                try {
                    var file=new FileInfo(name);
                    if(file.Exists && !Linked(name) && file.Length>0 && file.Length<=8000000)return name;
                } catch(IOException){} catch(UnauthorizedAccessException){}
            }
            return null;
        }
        internal string Index(string[] selected)
        {
            string[] loose,roots;
            lock(sync) {
                if(selected!=null) {
                    foreach(var path in selected)
                        if(Local(path)&&Audio(path,true)&&File.Exists(path)) singles.Add(Path.GetFullPath(path));
                    WriteGrants("music.list",singles);
                }
                loose=selected??singles.ToArray();
                roots=selected!=null?new string[0]:folders.ToArray();
            }
            var output=new List<object>();
            var found=new Dictionary<string,string>();
            Action<string,string> visit=(path,root)=>{
                try {
                    if(!Local(path)||!Audio(path,root==null)||!File.Exists(path)||Linked(path))return;
                    var item=new FileInfo(path);
                    var id=Id(item.FullName);
                    if(found.ContainsKey(id))return;
                    found.Add(id,item.FullName);
                    var lrc=Path.ChangeExtension(path,".lrc");
                    var cover=Cover(path);
                    string relative=root==null?item.Name:path.Substring(root.TrimEnd('\\').Length+1).Replace('\\','/');
                    output.Add(new {id=id,name=item.Name,size=item.Length,
                        path=relative,root=root==null?"":Id(root),modified=item.LastWriteTimeUtc.Ticks/10000L,
                        cover=cover==null?null:File.GetLastWriteTimeUtc(cover).Ticks.ToString(),
                        lyrics=File.Exists(lrc)&&!Linked(lrc)});
                } catch(IOException){}
                catch(UnauthorizedAccessException){}
            };
            foreach(var root in roots)foreach(var file in Enumerate(root))visit(file,root);
            foreach(var path in loose)visit(path,null);
            lock(sync) {
                if(selected==null)tracks.Clear();
                foreach(var pair in found)tracks[pair.Key]=pair.Value;
            }
            return new JavaScriptSerializer{MaxJsonLength=64*1024*1024}.Serialize(output);
        }

        // Byte offsets are bounded and URLs never contain user file paths.
        internal byte[] Read(Uri uri)
        {
            if(uri.AbsolutePath=="/library")return Encoding.UTF8.GetBytes(Index(null));
            var parts=uri.AbsolutePath.Split('/');
            if(parts.Length!=3)return null;
            string path;
            lock(sync) { if (!tracks.TryGetValue(parts[2],out path)) return null; }
            if(parts[1]=="lyric")path=Path.ChangeExtension(path,".lrc");
            if(parts[1]=="cover")path=Cover(path);
            if(!File.Exists(path)||Linked(path))return null;
            using(var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete,65536)) {
                if (parts[1]=="digest") {
                    using(var sha=SHA256.Create()) return Encoding.ASCII.GetBytes(Hex(sha.ComputeHash(file)));
                }
                long pos=0;
                int count;
                if(parts[1]=="lyric" || parts[1]=="cover") {
                    if(file.Length>(parts[1]=="cover"?8000000:2097152))return null;
                    count=(int)file.Length;
                } else if(parts[1]=="part") {
                    var q=System.Web.HttpUtility.ParseQueryString(uri.Query);
                    if(!long.TryParse(q["offset"],out pos)||!int.TryParse(q["count"],out count)
                        || count<1 || count>1048576 || pos<0 || pos>file.Length-count)return null;
                } else return null;
                file.Position=pos;
                using(var reader=new BinaryReader(file))return reader.ReadBytes(count);
            }
        }
    }
}
