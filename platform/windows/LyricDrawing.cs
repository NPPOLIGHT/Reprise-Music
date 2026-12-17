using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;

namespace Reprise
{
    // All geometry here is in logical pixels. The outline and faint shadow
    // keep the glyphs readable on both a white document and a dark desktop.
    internal sealed class LyricDrawing
    {
        internal int FontSize=30;
        internal int Tone;
        internal bool TwoLines=true;
        internal string Text="", Following="";
        internal bool Playing;
        internal readonly Color[] Tones={
            Color.FromArgb(109,236,255),Color.White,Color.FromArgb(255,171,198),
            Color.FromArgb(255,219,134),Color.FromArgb(135,246,191)
        };
        // A separate control strip is drawn only while the pointer is nearby.
        internal const int Count=9;
        internal float Width;
        internal int Height {get{return 54+(int)Math.Ceiling(FontSize*2.65);}}
        internal RectangleF Ink;
        internal RectangleF Toolbar {
            get {
                float w=Math.Min(Width-12,Count*36+24);
                return new RectangleF((Width-w)/2,4,w,36);
            }
        }
        internal RectangleF ControlAt(int i) {
            RectangleF bar=Toolbar;
            float step=(bar.Width-16)/Count;
            return new RectangleF(bar.Left+8+i*step,bar.Top,step,bar.Height);
        }
        internal int Hit(PointF point) {
            for(int i=0;i<Count;i++)if(ControlAt(i).Contains(point))return i;
            return -1;
        }
        private static GraphicsPath Pill(RectangleF r) {
            var path=new GraphicsPath();
            path.AddArc(r.Left,r.Top,r.Height,r.Height,90,180);
            path.AddArc(r.Right-r.Height,r.Top,r.Height,r.Height,270,180);
            path.CloseFigure();
            return path;
        }
        private static string Clean(string value) {
            if(String.IsNullOrWhiteSpace(value))return "";
            value=value.Replace('\r',' ').Replace('\n',' ').Trim();
            if(value.Length>420)value=value.Substring(0,419)+"…";
            return value;
        }
        private RectangleF DrawLine(Graphics g,string line,FontFamily face,float pixels,float center,Color lower,bool main) {
            line=Clean(line);
            if(line.Length==0)return RectangleF.Empty;
            using(var outline=new GraphicsPath())
            using(var fmt=(StringFormat)StringFormat.GenericTypographic.Clone()) {
                fmt.FormatFlags|=StringFormatFlags.NoWrap;
                int style=face.IsStyleAvailable(FontStyle.Bold)?(int)FontStyle.Bold:0;
                outline.AddString(line,face,style,pixels,PointF.Empty,fmt);
                var natural=outline.GetBounds();
                if(natural.Width<=0 || natural.Height<=0)return RectangleF.Empty;
                float factor=Math.Min(1f,Math.Min((Width-32)/natural.Width,pixels*1.28f/natural.Height));
                float left=(Width-natural.Width*factor)*.5f-natural.Left*factor;
                float top=center-(natural.Top+natural.Height*.5f)*factor;
                using(var transform=new Matrix(factor,0,0,factor,left,top))outline.Transform(transform);
                var r=outline.GetBounds();
                // Gradual falloff around the actual letter paths, never an
                // opaque or color-keyed rectangular text background.
                float border=Math.Min(4f,Math.Max(1.35f,pixels*factor*.091f));
                using(var soft=new Pen(Color.FromArgb(55,0,0,0),border+3.6f))
                using(var rim=new Pen(Color.FromArgb(main?212:174,10,13,24),border))
                using(var fill=new LinearGradientBrush(
                    new PointF(0,r.Top-1),new PointF(0,r.Bottom+1),
                    Color.FromArgb(main?255:214,Color.White),Color.FromArgb(main?255:195,lower))) {
                    soft.LineJoin=rim.LineJoin=LineJoin.Round;
                    g.DrawPath(soft,outline);
                    g.DrawPath(rim,outline);
                    g.FillPath(fill,outline);
                }
                r.Inflate(6,5);
                return r;
            }
        }
        private static void Skip(Graphics g,Brush b,int direction) {
            g.FillRectangle(b,5*direction-1,-6,2,12);
            g.FillPolygon(b,new[]{new PointF(4*direction,0),new PointF(-4*direction,-6),new PointF(-4*direction,6)});
        }
        private void PaintTool(Graphics g,int index,int alpha,bool hot) {
            var b=ControlAt(index);
            float x=b.Left+b.Width/2,y=b.Top+b.Height/2;
            var state=g.Save();
            g.TranslateTransform(x,y);
            Color white=Color.FromArgb(alpha,242,245,250);
            var accent=Color.FromArgb(alpha,Tones[Tone]);
            using(var hover=new SolidBrush(Color.FromArgb(alpha*(index==8?185:35)/255,index==8?Color.Crimson:Color.White)))
            using(var fill=new SolidBrush(hot && index!=8?accent:white))
            using(var pen=new Pen(fill,1.55f)) {
                pen.StartCap=pen.EndCap=LineCap.Round;pen.LineJoin=LineJoin.Round;
                if(hot)g.FillEllipse(hover,-14,-14,28,28);
                switch(index) {
                    case 0:Skip(g,fill,-1);break;
                    case 1:
                        if (Playing){g.FillRectangle(fill,-5,-6,3.5f,12);g.FillRectangle(fill,1.5f,-6,3.5f,12);}
                        else g.FillPolygon(fill,new[]{new PointF(-4,-7),new PointF(7,0),new PointF(-4,7)});
                        break;
                    case 2:Skip(g,fill,1);break;
                    case 3:
                        g.DrawLine(pen,-7,-3,7,-3);
                        g.DrawLine(pen,-5,3,5,3);
                        if(!TwoLines)g.DrawLine(pen,-7,7,7,-7);
                        break;
                    case 4:case 5:
                        g.DrawLines(pen,new[]{new PointF(-8,6),new PointF(-3,-6),new PointF(2,6)});
                        g.DrawLine(pen,-6,1,0,1);
                        g.DrawLine(pen,3,-2,9,-2);
                        if(index==5)g.DrawLine(pen,6,-5,6,1);
                        break;
                    case 6:
                        using(var swatch=new SolidBrush(accent))g.FillEllipse(swatch,-5,-5,10,10);
                        g.DrawEllipse(pen,-7.5f,-7.5f,15,15);
                        break;
                    case 7:
                        g.DrawArc(pen,-4,-7,8,10,180,180);
                        g.DrawRectangle(pen,-6,-2,12,9);
                        g.DrawLine(pen,0,1,0,3);
                        break;
                    case 8:g.DrawLine(pen,-5,-5,5,5);g.DrawLine(pen,-5,5,5,-5);break;
                }
            }
            g.Restore(state);
        }
        internal void Draw(Graphics g,float scale,float reveal,int hover) {
            g.CompositingMode=CompositingMode.SourceCopy;
            g.Clear(Color.Transparent);
            g.CompositingMode=CompositingMode.SourceOver;
            g.ScaleTransform(scale,scale);
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.PixelOffsetMode=PixelOffsetMode.HighQuality;
            g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
            using(var font=new Font("Microsoft YaHei UI",12,FontStyle.Bold,GraphicsUnit.Pixel))
            using(var face=font.FontFamily) {
                bool two=TwoLines && !String.IsNullOrWhiteSpace(Following);
                float mid=47+FontSize*(two?.7f:1.20f);
                Ink=DrawLine(g,Text,face,FontSize,mid,Tones[Tone],true);
                if(two){
                    var next=DrawLine(g,Following,face,FontSize*.71f,mid+FontSize*1.15f,Color.FromArgb(211,217,232),false);
                    Ink=RectangleF.Union(Ink,next);
                }
            }
            if(reveal<=0)return;
            int alpha=Math.Max(0,Math.Min(255,(int)(reveal*255)));
            using(var bar=Pill(Toolbar))
            using(var bg=new SolidBrush(Color.FromArgb(alpha*211/255,19,22,30)))
            using(var edge=new Pen(Color.FromArgb(alpha*65/255,255,255,255),1)) {
                g.FillPath(bg,bar);g.DrawPath(edge,bar);
                foreach(int n in new[]{3,7}) {
                    float x=ControlAt(n).Left;
                    g.DrawLine(edge,x,15,x,29);
                }
            }
            for(int i=0;i<Count;i++)PaintTool(g,i,alpha,i==hover);
        }
    }
}
