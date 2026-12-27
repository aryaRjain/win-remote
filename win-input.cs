using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace WinRemoteInput
{
    internal static class Native
    {
        public const int INPUT_MOUSE = 0;
        public const int INPUT_KEYBOARD = 1;

        public const uint MOUSEEVENTF_MOVE = 0x0001;
        public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        public const uint MOUSEEVENTF_LEFTUP = 0x0004;
        public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
        public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
        public const uint MOUSEEVENTF_WHEEL = 0x0800;
        public const uint MOUSEEVENTF_HWHEEL = 0x1000;
        public const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
        public const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;

        public const uint KEYEVENTF_KEYUP = 0x0002;
        public const uint KEYEVENTF_UNICODE = 0x0004;

        public const int SM_XVIRTUALSCREEN = 76;
        public const int SM_YVIRTUALSCREEN = 77;
        public const int SM_CXVIRTUALSCREEN = 78;
        public const int SM_CYVIRTUALSCREEN = 79;

        public const ushort VK_BACK = 0x08;
        public const ushort VK_TAB = 0x09;
        public const ushort VK_RETURN = 0x0D;
        public const ushort VK_SHIFT = 0x10;
        public const ushort VK_CONTROL = 0x11;
        public const ushort VK_MENU = 0x12; // Alt
        public const ushort VK_CAPITAL = 0x14;
        public const ushort VK_ESCAPE = 0x1B;
        public const ushort VK_SPACE = 0x20;
        public const ushort VK_PRIOR = 0x21; // Page Up
        public const ushort VK_NEXT = 0x22;  // Page Down
        public const ushort VK_END = 0x23;
        public const ushort VK_HOME = 0x24;
        public const ushort VK_LEFT = 0x25;
        public const ushort VK_UP = 0x26;
        public const ushort VK_RIGHT = 0x27;
        public const ushort VK_DOWN = 0x28;
        public const ushort VK_DELETE = 0x2E;
        public const ushort VK_LWIN = 0x5B;
        public const ushort VK_VOLUME_MUTE = 0xAD;
        public const ushort VK_VOLUME_DOWN = 0xAE;
        public const ushort VK_VOLUME_UP = 0xAF;
        public const ushort VK_MEDIA_NEXT_TRACK = 0xB0;
        public const ushort VK_MEDIA_PREV_TRACK = 0xB1;
        public const ushort VK_MEDIA_PLAY_PAUSE = 0xB3;

        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT
        {
            public int type;
            public InputUnion u;
        }

        [StructLayout(LayoutKind.Explicit)]
        public struct InputUnion
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X;
            public int Y;
        }

        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        [DllImport("user32.dll")]
        public static extern bool GetCursorPos(out POINT lpPoint);

        [DllImport("user32.dll")]
        public static extern bool SetCursorPos(int X, int Y);

        [DllImport("user32.dll")]
        public static extern int GetSystemMetrics(int nIndex);

        [DllImport("user32.dll")]
        public static extern bool LockWorkStation();

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();
    }

    internal static class Program
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        private static readonly object StdoutLock = new object();
        private static string ActiveButton = null;

        private static readonly Dictionary<string, ushort> KeyMap = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase)
        {
            // Letters
            {"a", 0x41}, {"b", 0x42}, {"c", 0x43}, {"d", 0x44}, {"e", 0x45}, {"f", 0x46},
            {"g", 0x47}, {"h", 0x48}, {"i", 0x49}, {"j", 0x4A}, {"k", 0x4B}, {"l", 0x4C},
            {"m", 0x4D}, {"n", 0x4E}, {"o", 0x4F}, {"p", 0x50}, {"q", 0x51}, {"r", 0x52},
            {"s", 0x53}, {"t", 0x54}, {"u", 0x55}, {"v", 0x56}, {"w", 0x57}, {"x", 0x58},
            {"y", 0x59}, {"z", 0x5A},
            // Digits
            {"0", 0x30}, {"1", 0x31}, {"2", 0x32}, {"3", 0x33}, {"4", 0x34},
            {"5", 0x35}, {"6", 0x36}, {"7", 0x37}, {"8", 0x38}, {"9", 0x39},
            // Punctuation (US layout OEM keys)
            {"minus", 0xBD}, {"-", 0xBD},
            {"equal", 0xBB}, {"=", 0xBB},
            {"leftbracket", 0xDB}, {"[", 0xDB},
            {"rightbracket", 0xDD}, {"]", 0xDD},
            {"backslash", 0xDC}, {"\\", 0xDC},
            {"semicolon", 0xBA}, {";", 0xBA},
            {"quote", 0xDE}, {"'", 0xDE},
            {"grave", 0xC0}, {"`", 0xC0},
            {"comma", 0xBC}, {",", 0xBC},
            {"period", 0xBE}, {".", 0xBE},
            {"slash", 0xBF}, {"/", 0xBF},
            // Editing & navigation
            {"enter", Native.VK_RETURN}, {"return", Native.VK_RETURN},
            {"tab", Native.VK_TAB},
            {"space", Native.VK_SPACE}, {" ", Native.VK_SPACE},
            {"backspace", Native.VK_BACK},
            {"delete", Native.VK_DELETE}, {"forwarddelete", Native.VK_DELETE},
            {"esc", Native.VK_ESCAPE}, {"escape", Native.VK_ESCAPE},
            {"capslock", Native.VK_CAPITAL},
            {"left", Native.VK_LEFT}, {"arrowleft", Native.VK_LEFT},
            {"right", Native.VK_RIGHT}, {"arrowright", Native.VK_RIGHT},
            {"up", Native.VK_UP}, {"arrowup", Native.VK_UP},
            {"down", Native.VK_DOWN}, {"arrowdown", Native.VK_DOWN},
            {"home", Native.VK_HOME},
            {"end", Native.VK_END},
            {"pageup", Native.VK_PRIOR},
            {"pagedown", Native.VK_NEXT},
            // Function keys
            {"f1", 0x70}, {"f2", 0x71}, {"f3", 0x72}, {"f4", 0x73},
            {"f5", 0x74}, {"f6", 0x75}, {"f7", 0x76}, {"f8", 0x77},
            {"f9", 0x78}, {"f10", 0x79}, {"f11", 0x7A}, {"f12", 0x7B},
            // Media & volume
            {"volumeup", Native.VK_VOLUME_UP},
            {"volumedown", Native.VK_VOLUME_DOWN},
            {"volumemute", Native.VK_VOLUME_MUTE},
            {"mediaplaypause", Native.VK_MEDIA_PLAY_PAUSE},
            {"medianext", Native.VK_MEDIA_NEXT_TRACK},
            {"mediaprev", Native.VK_MEDIA_PREV_TRACK}
        };

        private static void Emit(Dictionary<string, object> payload)
        {
            lock (StdoutLock)
            {
                Console.WriteLine(Json.Serialize(payload));
                Console.Out.Flush();
            }
        }

        private static void EmitError(string message, string cmd)
        {
            Dictionary<string, object> p = new Dictionary<string, object>();
            p["ok"] = false;
            p["error"] = message;
            if (cmd != null) p["cmd"] = cmd;
            Emit(p);
        }

        private static double GetDouble(Dictionary<string, object> msg, string key, double fallback)
        {
            object val;
            if (!msg.TryGetValue(key, out val) || val == null) return fallback;
            try { return Convert.ToDouble(val); } catch { return fallback; }
        }

        private static int GetInt(Dictionary<string, object> msg, string key, int fallback)
        {
            object val;
            if (!msg.TryGetValue(key, out val) || val == null) return fallback;
            try { return Convert.ToInt32(val); } catch { return fallback; }
        }

        private static bool GetBool(Dictionary<string, object> msg, string key, bool fallback)
        {
            object val;
            if (!msg.TryGetValue(key, out val) || val == null) return fallback;
            try { return Convert.ToBoolean(val); } catch { return fallback; }
        }

        private static string GetString(Dictionary<string, object> msg, string key, string fallback)
        {
            object val;
            if (!msg.TryGetValue(key, out val) || val == null) return fallback;
            return Convert.ToString(val);
        }

        private static void SendMouse(uint flags, int dx, int dy, uint mouseData)
        {
            Native.INPUT input = new Native.INPUT();
            input.type = Native.INPUT_MOUSE;
            input.u.mi.dx = dx;
            input.u.mi.dy = dy;
            input.u.mi.mouseData = mouseData;
            input.u.mi.dwFlags = flags;
            Native.SendInput(1, new Native.INPUT[] { input }, Marshal.SizeOf(typeof(Native.INPUT)));
        }

        private static void SendKey(ushort vk, bool keyUp)
        {
            Native.INPUT input = new Native.INPUT();
            input.type = Native.INPUT_KEYBOARD;
            input.u.ki.wVk = vk;
            input.u.ki.dwFlags = keyUp ? Native.KEYEVENTF_KEYUP : 0;
            Native.SendInput(1, new Native.INPUT[] { input }, Marshal.SizeOf(typeof(Native.INPUT)));
        }

        private static void PressKeyCombo(ushort vk, ushort[] mods)
        {
            if (mods != null)
            {
                for (int i = 0; i < mods.Length; i++) SendKey(mods[i], false);
            }
            SendKey(vk, false);
            Thread.Sleep(5);
            SendKey(vk, true);
            if (mods != null)
            {
                for (int i = mods.Length - 1; i >= 0; i--) SendKey(mods[i], true);
            }
        }

        private static ushort[] ParseMods(Dictionary<string, object> msg)
        {
            object raw;
            if (!msg.TryGetValue("mods", out raw) || raw == null) return new ushort[0];
            IEnumerable list = raw as IEnumerable;
            if (list == null || raw is string) return new ushort[0];
            List<ushort> result = new List<ushort>();
            foreach (object item in list)
            {
                string m = Convert.ToString(item).ToLowerInvariant();
                if (m == "cmd" || m == "command" || m == "meta" || m == "win" || m == "super") result.Add(Native.VK_LWIN);
                else if (m == "ctrl" || m == "control") result.Add(Native.VK_CONTROL);
                else if (m == "opt" || m == "option" || m == "alt") result.Add(Native.VK_MENU);
                else if (m == "shift") result.Add(Native.VK_SHIFT);
            }
            return result.ToArray();
        }

        private static void TypeUnicode(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            for (int i = 0; i < text.Length; i++)
            {
                char ch = text[i];
                if (ch == '\r')
                {
                    PressKeyCombo(Native.VK_RETURN, null);
                    if (i + 1 < text.Length && text[i + 1] == '\n') i++;
                    continue;
                }
                if (ch == '\n')
                {
                    PressKeyCombo(Native.VK_RETURN, null);
                    continue;
                }
                if (ch == '\t')
                {
                    PressKeyCombo(Native.VK_TAB, null);
                    continue;
                }

                Native.INPUT down = new Native.INPUT();
                down.type = Native.INPUT_KEYBOARD;
                down.u.ki.wVk = 0;
                down.u.ki.wScan = ch;
                down.u.ki.dwFlags = Native.KEYEVENTF_UNICODE;

                Native.INPUT up = new Native.INPUT();
                up.type = Native.INPUT_KEYBOARD;
                up.u.ki.wVk = 0;
                up.u.ki.wScan = ch;
                up.u.ki.dwFlags = Native.KEYEVENTF_UNICODE | Native.KEYEVENTF_KEYUP;

                Native.SendInput(2, new Native.INPUT[] { down, up }, Marshal.SizeOf(typeof(Native.INPUT)));
            }
        }

        private static uint ButtonDownFlag(string btn)
        {
            if (btn == "right") return Native.MOUSEEVENTF_RIGHTDOWN;
            if (btn == "middle" || btn == "center") return Native.MOUSEEVENTF_MIDDLEDOWN;
            return Native.MOUSEEVENTF_LEFTDOWN;
        }

        private static uint ButtonUpFlag(string btn)
        {
            if (btn == "right") return Native.MOUSEEVENTF_RIGHTUP;
            if (btn == "middle" || btn == "center") return Native.MOUSEEVENTF_MIDDLEUP;
            return Native.MOUSEEVENTF_LEFTUP;
        }

        private static void ReleaseAll()
        {
            if (ActiveButton != null)
            {
                SendMouse(ButtonUpFlag(ActiveButton), 0, 0, 0);
                ActiveButton = null;
            }
            else
            {
                SendMouse(Native.MOUSEEVENTF_LEFTUP, 0, 0, 0);
            }
            // Clear any potentially held modifiers.
            SendKey(Native.VK_SHIFT, true);
            SendKey(Native.VK_CONTROL, true);
            SendKey(Native.VK_MENU, true);
            SendKey(Native.VK_LWIN, true);
        }

        private static List<Dictionary<string, object>> GetDisplays()
        {
            Screen[] screens = Screen.AllScreens;
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            for (int i = 0; i < screens.Length; i++)
            {
                Rectangle b = screens[i].Bounds;
                Dictionary<string, object> origin = new Dictionary<string, object>();
                origin["x"] = b.X;
                origin["y"] = b.Y;
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["id"] = i + 1;
                d["index"] = i + 1;
                d["width"] = b.Width;
                d["height"] = b.Height;
                d["origin"] = origin;
                d["isMain"] = screens[i].Primary;
                list.Add(d);
            }
            return list;
        }

        private static void HandleCommand(Dictionary<string, object> msg)
        {
            string cmd = GetString(msg, "cmd", null);
            if (string.IsNullOrEmpty(cmd))
            {
                EmitError("Missing cmd field", null);
                return;
            }

            switch (cmd)
            {
                case "status":
                {
                    Dictionary<string, object> p = new Dictionary<string, object>();
                    p["ok"] = true;
                    p["cmd"] = "status";
                    p["accessibility"] = true;
                    p["displays"] = Screen.AllScreens.Length;
                    p["dragging"] = ActiveButton != null;
                    Emit(p);
                    break;
                }
                case "displays":
                {
                    Dictionary<string, object> p = new Dictionary<string, object>();
                    p["ok"] = true;
                    p["cmd"] = "displays";
                    p["displays"] = GetDisplays();
                    Emit(p);
                    break;
                }
                case "move":
                {
                    double dx = GetDouble(msg, "dx", 0);
                    double dy = GetDouble(msg, "dy", 0);
                    Native.POINT cur;
                    if (Native.GetCursorPos(out cur))
                    {
                        int minX = Native.GetSystemMetrics(Native.SM_XVIRTUALSCREEN);
                        int minY = Native.GetSystemMetrics(Native.SM_YVIRTUALSCREEN);
                        int maxX = minX + Math.Max(1, Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN)) - 1;
                        int maxY = minY + Math.Max(1, Native.GetSystemMetrics(Native.SM_CYVIRTUALSCREEN)) - 1;
                        int nx = Math.Max(minX, Math.Min(maxX, cur.X + (int)Math.Round(dx)));
                        int ny = Math.Max(minY, Math.Min(maxY, cur.Y + (int)Math.Round(dy)));
                        Native.SetCursorPos(nx, ny);
                    }
                    break;
                }
                case "tapAbs":
                {
                    double nx = Math.Max(0.0, Math.Min(1.0, GetDouble(msg, "nx", 0.5)));
                    double ny = Math.Max(0.0, Math.Min(1.0, GetDouble(msg, "ny", 0.5)));
                    Screen[] screens = Screen.AllScreens;
                    int reqId = GetInt(msg, "displayId", 0);
                    Screen target = Screen.PrimaryScreen;
                    if (reqId >= 1 && reqId <= screens.Length) target = screens[reqId - 1];
                    Rectangle b = target.Bounds;
                    int px = b.X + (int)Math.Round(nx * Math.Max(0, b.Width - 1));
                    int py = b.Y + (int)Math.Round(ny * Math.Max(0, b.Height - 1));
                    Native.SetCursorPos(px, py);

                    if (GetBool(msg, "click", true))
                    {
                        string btn = GetString(msg, "button", "left").ToLowerInvariant();
                        bool isDouble = GetBool(msg, "double", false);
                        int count = isDouble ? 2 : Math.Max(1, Math.Min(3, GetInt(msg, "count", 1)));
                        uint downFlag = ButtonDownFlag(btn);
                        uint upFlag = ButtonUpFlag(btn);
                        for (int i = 0; i < count; i++)
                        {
                            SendMouse(downFlag, 0, 0, 0);
                            Thread.Sleep(8);
                            SendMouse(upFlag, 0, 0, 0);
                            if (i + 1 < count) Thread.Sleep(45);
                        }
                    }
                    break;
                }
                case "click":
                {
                    string btn = GetString(msg, "button", "left").ToLowerInvariant();
                    bool isDouble = GetBool(msg, "double", false);
                    int count = isDouble ? 2 : Math.Max(1, Math.Min(3, GetInt(msg, "count", 1)));
                    uint downFlag = ButtonDownFlag(btn);
                    uint upFlag = ButtonUpFlag(btn);
                    for (int i = 0; i < count; i++)
                    {
                        SendMouse(downFlag, 0, 0, 0);
                        Thread.Sleep(8);
                        SendMouse(upFlag, 0, 0, 0);
                        if (i + 1 < count) Thread.Sleep(45);
                    }
                    break;
                }
                case "down":
                {
                    string btn = GetString(msg, "button", "left").ToLowerInvariant();
                    ActiveButton = btn;
                    SendMouse(ButtonDownFlag(btn), 0, 0, 0);
                    break;
                }
                case "up":
                {
                    string btn = GetString(msg, "button", "left").ToLowerInvariant();
                    SendMouse(ButtonUpFlag(btn), 0, 0, 0);
                    if (ActiveButton == btn) ActiveButton = null;
                    break;
                }
                case "scroll":
                {
                    int dx = (int)Math.Round(GetDouble(msg, "dx", 0));
                    int dy = (int)Math.Round(GetDouble(msg, "dy", 0));
                    if (dy != 0) SendMouse(Native.MOUSEEVENTF_WHEEL, 0, 0, unchecked((uint)(dy * 4)));
                    if (dx != 0) SendMouse(Native.MOUSEEVENTF_HWHEEL, 0, 0, unchecked((uint)(-dx * 4)));
                    break;
                }
                case "key":
                {
                    string rawKey = GetString(msg, "key", null);
                    if (string.IsNullOrEmpty(rawKey))
                    {
                        EmitError("Missing key field", "key");
                        return;
                    }
                    ushort vk;
                    if (!KeyMap.TryGetValue(rawKey, out vk))
                    {
                        EmitError("Unknown key: " + rawKey, "key");
                        return;
                    }
                    PressKeyCombo(vk, ParseMods(msg));
                    break;
                }
                case "type":
                {
                    TypeUnicode(GetString(msg, "text", ""));
                    break;
                }
                case "mission":
                    PressKeyCombo(Native.VK_TAB, new ushort[] { Native.VK_LWIN });
                    break;
                case "expose":
                    PressKeyCombo(0x44 /* D */, new ushort[] { Native.VK_LWIN });
                    break;
                case "spaceLeft":
                    PressKeyCombo(Native.VK_LEFT, new ushort[] { Native.VK_CONTROL, Native.VK_LWIN });
                    break;
                case "spaceRight":
                    PressKeyCombo(Native.VK_RIGHT, new ushort[] { Native.VK_CONTROL, Native.VK_LWIN });
                    break;
                case "lock":
                    Native.LockWorkStation();
                    break;
                case "releaseAll":
                    ReleaseAll();
                    break;
                default:
                    EmitError("Unknown command: " + cmd, cmd);
                    break;
            }
        }

        [STAThread]
        public static void Main()
        {
            try { Native.SetProcessDPIAware(); } catch { }

            Dictionary<string, object> ready = new Dictionary<string, object>();
            ready["ok"] = true;
            ready["ready"] = true;
            ready["event"] = "ready";
            ready["accessibility"] = true;
            ready["displays"] = Screen.AllScreens.Length;
            ready["dragging"] = false;
            Emit(ready);

            string line;
            while ((line = Console.ReadLine()) != null)
            {
                string trimmed = line.Trim();
                if (trimmed.Length == 0) continue;
                try
                {
                    Dictionary<string, object> msg = Json.Deserialize<Dictionary<string, object>>(trimmed);
                    if (msg != null) HandleCommand(msg);
                }
                catch
                {
                    EmitError("Invalid JSON", null);
                }
            }
        }
    }
}
