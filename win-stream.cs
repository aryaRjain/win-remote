using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace WinRemoteStream
{
    internal static class Native
    {
        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();
    }

    internal static class Program
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        private static volatile bool Running = true;

        private static ImageCodecInfo GetJpegCodec()
        {
            ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
            for (int i = 0; i < codecs.Length; i++)
            {
                if (codecs[i].FormatID == ImageFormat.Jpeg.Guid) return codecs[i];
            }
            return null;
        }

        private static void EmitStderr(Dictionary<string, object> payload)
        {
            Console.Error.WriteLine(Json.Serialize(payload));
            Console.Error.Flush();
        }

        private static byte[] CaptureJpeg(Screen screen, int maxW, long quality, ImageCodecInfo codec, out int outW, out int outH)
        {
            Rectangle bounds = screen.Bounds;
            double scale = Math.Min(1.0, (double)maxW / Math.Max(1, bounds.Width));
            outW = Math.Max(2, ((int)Math.Round(bounds.Width * scale)) & ~1);
            outH = Math.Max(2, ((int)Math.Round(bounds.Height * scale)) & ~1);

            using (Bitmap src = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(src))
                {
                    g.CopyFromScreen(bounds.X, bounds.Y, 0, 0, bounds.Size, CopyPixelOperation.SourceCopy);
                }

                using (MemoryStream ms = new MemoryStream())
                {
                    EncoderParameters encParams = new EncoderParameters(1);
                    encParams.Param[0] = new EncoderParameter(Encoder.Quality, quality);

                    if (outW != bounds.Width || outH != bounds.Height)
                    {
                        using (Bitmap dst = new Bitmap(outW, outH, PixelFormat.Format24bppRgb))
                        {
                            using (Graphics gd = Graphics.FromImage(dst))
                            {
                                gd.InterpolationMode = InterpolationMode.Bilinear;
                                gd.DrawImage(src, 0, 0, outW, outH);
                            }
                            dst.Save(ms, codec, encParams);
                        }
                    }
                    else
                    {
                        src.Save(ms, codec, encParams);
                    }
                    return ms.ToArray();
                }
            }
        }

        private static void WriteFrame(Stream stdout, byte[] jpeg)
        {
            uint len = (uint)jpeg.Length;
            byte[] header = new byte[8];
            header[0] = 0x4D; // 'M'
            header[1] = 0x52; // 'R'
            header[2] = 0x53; // 'S'
            header[3] = 0x46; // 'F'
            header[4] = (byte)((len >> 24) & 0xFF);
            header[5] = (byte)((len >> 16) & 0xFF);
            header[6] = (byte)((len >> 8) & 0xFF);
            header[7] = (byte)(len & 0xFF);
            stdout.Write(header, 0, 8);
            stdout.Write(jpeg, 0, jpeg.Length);
            stdout.Flush();
        }

        [STAThread]
        public static void Main(string[] args)
        {
            try { Native.SetProcessDPIAware(); } catch { }

            int displayIndex = 1;
            int maxW = 1280;
            int fps = 15;
            double quality = 0.62;
            string snapshotPath = null;

            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--display-id" && i + 1 < args.Length) { int.TryParse(args[++i], out displayIndex); }
                else if (args[i] == "--display" && i + 1 < args.Length) { int.TryParse(args[++i], out displayIndex); }
                else if (args[i] == "--max-w" && i + 1 < args.Length) { int.TryParse(args[++i], out maxW); }
                else if (args[i] == "--fps" && i + 1 < args.Length) { int.TryParse(args[++i], out fps); }
                else if (args[i] == "--quality" && i + 1 < args.Length) { double.TryParse(args[++i], out quality); }
                else if (args[i] == "--snapshot" && i + 1 < args.Length) { snapshotPath = args[++i]; }
            }

            maxW = Math.Max(320, Math.Min(2560, maxW));
            fps = Math.Max(1, Math.Min(30, fps));
            long jpegQuality = Math.Max(20L, Math.Min(95L, (long)Math.Round(quality <= 1.0 ? quality * 100.0 : quality)));

            Screen[] screens = Screen.AllScreens;
            if (screens.Length == 0)
            {
                Dictionary<string, object> err = new Dictionary<string, object>();
                err["event"] = "error";
                err["code"] = "NO_DISPLAY";
                err["message"] = "No active displays available.";
                EmitStderr(err);
                Environment.Exit(2);
            }

            int idx = Math.Max(1, Math.Min(screens.Length, displayIndex)) - 1;
            Screen target = screens[idx];
            ImageCodecInfo jpegCodec = GetJpegCodec();

            if (!string.IsNullOrEmpty(snapshotPath))
            {
                int sw, sh;
                byte[] bytes = CaptureJpeg(target, maxW, jpegQuality, jpegCodec, out sw, out sh);
                File.WriteAllBytes(snapshotPath, bytes);
                return;
            }

            // Stop cleanly if parent closes stdin (prevents orphaned processes).
            Thread stdinWatcher = new Thread(delegate ()
            {
                try
                {
                    while (Console.ReadLine() != null) { }
                }
                catch { }
                Running = false;
            });
            stdinWatcher.IsBackground = true;
            stdinWatcher.Start();

            int ow = 0, oh = 0;
            byte[] first = CaptureJpeg(target, maxW, jpegQuality, jpegCodec, out ow, out oh);

            Dictionary<string, object> ready = new Dictionary<string, object>();
            ready["event"] = "ready";
            ready["codec"] = "jpeg";
            ready["displayId"] = idx + 1;
            ready["width"] = ow;
            ready["height"] = oh;
            ready["sourceWidth"] = target.Bounds.Width;
            ready["sourceHeight"] = target.Bounds.Height;
            ready["fps"] = fps;
            EmitStderr(ready);

            Stream stdout = Console.OpenStandardOutput();
            try
            {
                WriteFrame(stdout, first);
            }
            catch
            {
                return;
            }

            int frameIntervalMs = Math.Max(16, 1000 / fps);
            Stopwatch swTimer = new Stopwatch();
            while (Running)
            {
                swTimer.Restart();
                try
                {
                    byte[] frame = CaptureJpeg(target, maxW, jpegQuality, jpegCodec, out ow, out oh);
                    WriteFrame(stdout, frame);
                }
                catch
                {
                    break;
                }
                int wait = frameIntervalMs - (int)swTimer.ElapsedMilliseconds;
                if (wait > 0) Thread.Sleep(wait);
            }
        }
    }
}
