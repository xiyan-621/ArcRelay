// Build with build-launcher.cmd on Windows x64. All application paths are relative to this EXE.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("定位台")]
[assembly: AssemblyProduct("LocationDesk")]
[assembly: AssemblyDescription("定位台三场地版 Windows x64 启动器")]
[assembly: AssemblyVersion("2.0.0.0")]
[assembly: AssemblyFileVersion("2.0.0.0")]

static class LocationDesk {
    [STAThread]
    static int Main(string[] args) {
        bool verify = args.Length == 1 && args[0] == "--verify";
        if (args.Length != 0 && !verify) return 2;
        try {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            string python = Path.Combine(root, ".runtime", "python", "pythonw.exe");
            string localVenv = Path.Combine(root, ".venv", "Scripts", "pythonw.exe");
            if (!Directory.Exists(Path.Combine(root, ".runtime", "python", "Lib", "site-packages", "webview"))
                && File.Exists(localVenv)) python = localVenv;
            string script = verify ? @"developer\verify-window.py" : @"location_ui\app.py";
            if (!File.Exists(python) || !File.Exists(Path.Combine(root,script)))
                throw new FileNotFoundException("请先把压缩包完整解压到可写文件夹，保留 .runtime 和 location_ui 目录。");
            var start = new ProcessStartInfo(python, "-E -s -B \""+script+"\"") {
                WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true
            };
            using (var worker = Process.Start(start)) {
                if (worker == null) throw new InvalidOperationException("无法启动随附的 Python 运行时。");
                if (!verify) return 0;
                worker.WaitForExit();
                return worker.ExitCode;
            }
        } catch (Exception e) {
            if (!verify) MessageBox.Show(e.Message, "定位台启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
